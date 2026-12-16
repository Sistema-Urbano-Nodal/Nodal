import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  decodeCatalogCursor,
  decodeCatalogInterestCursor,
  encodeCatalogCursor,
  encodeCatalogInterestCursor,
  isCatalogItemClosed,
  localizeCatalogItem,
  validateCatalogDraft,
  validateCatalogPublication,
} from '../server/catalog.js';
import { createDatabase, createUser, deleteUserById, exportUserData } from '../server/db.js';
import { createRepository } from '../server/repository.js';

function completeCatalogInput(patch = {}) {
  const input = {
    kind: 'opportunity',
    subtype: 'job',
    status: 'published',
    visibility: 'public',
    translations: {
      en: { title: 'Urban mobility lead', summary: 'Lead a safe-streets program.', body: 'Work with city partners.', cta: 'Apply now' },
      es: { title: 'Lider de movilidad urbana', summary: 'Lidere un programa de calles seguras.', body: 'Trabaje con socios de la ciudad.', cta: 'Postularse' },
      pt: { title: 'Liderança em mobilidade urbana', summary: 'Lidere um programa de ruas seguras.', body: 'Trabalhe com parceiros da cidade.', cta: 'Candidate-se' },
    },
    organization: 'Cities for People',
    location: 'São Paulo, Brazil',
    topics: ['mobility', 'safety'],
    deadlineAt: '2030-05-20T00:00:00.000Z',
    sourceLabel: 'Cities for People careers',
    sourceUrl: 'https://cities.example.org/jobs/mobility-lead',
    sourceVerifiedAt: '2030-05-01T00:00:00.000Z',
    actionMode: 'external',
    actionUrl: 'https://cities.example.org/jobs/mobility-lead/apply',
    featured: true,
  };
  return { ...input, ...patch, translations: patch.translations || input.translations };
}

test('a complete trilingual opportunity publishes as one normalized plain-text record', () => {
  const record = validateCatalogPublication(completeCatalogInput());
  assert.equal(record.kind, 'opportunity');
  assert.equal(record.subtype, 'job');
  assert.equal(record.organization, 'Cities for People');
  assert.equal(record.sourceLabel, 'Cities for People careers');
  assert.equal(record.translations.pt.cta, 'Candidate-se');
  assert.deepEqual(record.topics, ['mobility', 'safety']);
});

test('an incomplete draft persists without publication-only fields', () => {
  const draft = validateCatalogDraft({ status: 'draft', kind: 'resource', translations: { en: { title: '  Working title  ' } } });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.kind, 'resource');
  assert.equal(draft.translations.en.title, 'Working title');
  assert.equal(draft.organization, '');
});

test('publication rejects missing locale, organization, verified source metadata, opportunity deadline, type field, and action URL', () => {
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ translations: { en: completeCatalogInput().translations.en, es: completeCatalogInput().translations.es } })), /PT/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ organization: '   ' })), /organization/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ sourceLabel: '   ' })), /source label/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ sourceUrl: 'http://cities.example.org/source' })), /HTTPS/);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ sourceVerifiedAt: '' })), /verified/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ subtype: '' })), /subtype/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ deadlineAt: '' })), /deadline/i);
  assert.throws(() => validateCatalogPublication(completeCatalogInput({ actionMode: 'external', actionUrl: 'http://example.test/apply' })), /HTTPS/);
});

test('drafts and publications require public HTTPS links without embedded credentials', () => {
  for (const field of ['sourceUrl', 'actionUrl']) {
    for (const url of ['https://member@example.test/jobs', 'https://member:sample@example.test/', 'https:example.test/path']) {
      const item = completeCatalogInput({ [field]: url });
      assert.throws(() => validateCatalogDraft(item), /HTTPS/);
      assert.throws(() => validateCatalogPublication(item), /HTTPS/);
    }
  }
  assert.equal(validateCatalogPublication(completeCatalogInput({sourceUrl:'https://example.test/@nodal'})).sourceUrl, 'https://example.test/@nodal');
});

test('catalog field limits and plain text requirements are enforced', () => {
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ translations: { en: { title: 'x'.repeat(121) } } })), /120/);
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ topics: Array.from({ length: 9 }, (_, i) => `topic-${i}`) })), /8/);
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ sourceLabel: 'x'.repeat(121) })), /120/);
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ translations: { en: { title: '<b>Unsafe</b>' } } })), /plain text/i);
});

test('catalog dates accept only canonical dates or timezone-bearing RFC3339 and enforce chronology', () => {
  const normalized = validateCatalogDraft(completeCatalogInput({
    startsAt: '2030-05-21T09:00:00-03:00',
    deadlineAt: '2030-05-20',
    endDate: '2030-05-22',
    sourceVerifiedAt: '2030-05-01',
  }));
  assert.equal(normalized.startsAt, '2030-05-21T12:00:00.000Z');
  assert.equal(normalized.deadlineAt, '2030-05-20T00:00:00.000Z');
  assert.equal(normalized.endDate, '2030-05-22T23:59:59.999Z');
  assert.equal(normalized.sourceVerifiedAt, '2030-05-01T00:00:00.000Z');

  for (const value of ['next Thursday', '05/20/2030', '2030-02-30', '2030-05-20T12:00:00', '2030-05-20 12:00:00Z', '2030-05-20T12:00:00-00:00']) {
    assert.throws(() => validateCatalogDraft(completeCatalogInput({ deadlineAt: value })), /deadlineAt.*valid/i, value);
  }
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ deadlineAt: '2030-05-22', startsAt: '2030-05-21' })), /deadline.*start/i);
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ startsAt: '2030-05-23', endDate: '2030-05-22' })), /start.*end/i);
  assert.throws(() => validateCatalogDraft(completeCatalogInput({ deadlineAt: '2030-05-23', endDate: '2030-05-22' })), /deadline.*end/i);
});

test('invalid JSON catalog data and cursor values fail closed', () => {
  assert.throws(() => validateCatalogDraft({ translations: '{bad json' }), /translations/i);
  assert.throws(() => decodeCatalogCursor('not-a-cursor'), /cursor/i);
  assert.throws(() => decodeCatalogCursor(Buffer.from('{"featured":true}', 'utf8').toString('base64url')), /cursor/i);
  assert.throws(() => decodeCatalogCursor(Buffer.from(JSON.stringify([1, 'not-a-date', '2030-05-01T00:00:00.000Z', 'item-1']), 'utf8').toString('base64url')), /cursor/i);
  assert.throws(() => decodeCatalogCursor(Buffer.from(JSON.stringify([1, '2030-02-30T00:00:00.000Z', '2030-05-01T00:00:00.000Z', 'item-1']), 'utf8').toString('base64url')), /cursor/i);
  assert.throws(() => decodeCatalogCursor(Buffer.from(JSON.stringify([1, '2030-05-20T00:00:00.000Z', '2030-05-01T00:00:00.000Z', 'item/1']), 'utf8').toString('base64url')), /cursor/i);
  assert.deepEqual(decodeCatalogCursor(encodeCatalogCursor([1, '2030-05-20T00:00:00.000Z', '2030-05-01T00:00:00.000Z', 'item-1'])), [1, '2030-05-20T00:00:00.000Z', '2030-05-01T00:00:00.000Z', 'item-1']);
  assert.throws(() => decodeCatalogInterestCursor('not-a-cursor'), /cursor/i);
  assert.throws(() => decodeCatalogInterestCursor(Buffer.from(JSON.stringify(['2030-02-30T00:00:00.000Z', 'interest-1'])).toString('base64url')), /cursor/i);
  assert.deepEqual(
    decodeCatalogInterestCursor(encodeCatalogInterestCursor(['2030-05-01T00:00:00.000Z', 'interest-1'])),
    ['2030-05-01T00:00:00.000Z', 'interest-1'],
  );
});

test('localization exposes only the requested visitor fields', () => {
  const localized = localizeCatalogItem({
    id: 'item-1', kind: 'resource', subtype: null, status: 'published', visibility: 'public', organization: 'NODAL',
    translations: { en: { title: 'Guide', summary: 'English summary', body: 'English body', cta: 'Read' }, es: { title: 'Guía', summary: 'Resumen', body: 'Cuerpo', cta: 'Leer' }, pt: { title: 'Guia', summary: 'Resumo', body: 'Corpo', cta: 'Ler' } },
    createdBy: 'admin-1', editorId: 'admin-2', interestCount: 42,
  }, 'es');
  assert.deepEqual(localized, { id: 'item-1', kind: 'resource', subtype: null, title: 'Guía', summary: 'Resumen', body: 'Cuerpo', cta: 'Leer' });
});

test('closure is derived from deadline or end date rather than stored state', () => {
  const now = new Date('2030-06-01T00:00:00.000Z');
  assert.equal(isCatalogItemClosed({ deadlineAt: '2030-05-31T23:59:59.000Z' }, now), true);
  // 19:00 on 31 May in Lima: an end date of 31 May is still open (next test), one of 30 May is not.
  assert.equal(isCatalogItemClosed({ endDate: '2030-05-30' }, now), true);
  assert.equal(isCatalogItemClosed({ deadlineAt: '2030-06-02T00:00:00.000Z', endDate: '2030-05-01' }, now), false);
});

/* The desk sends an end date as a day (a date field), stored as the end of that UTC day. Lima is the business clock
   (UTC-05:00 all year), so the item stays open until the end of that day there, not until 19:00. */
const LAST_EVENING = '2026-11-30T19:30:00-05:00', NEXT_MIDNIGHT = '2026-12-01T00:00:01-05:00';

test('a date-only end date closes at the end of that day in Lima', () => {
  const { endDate } = validateCatalogDraft({ kind: 'project', endDate: '2026-11-30' });
  assert.equal(endDate, '2026-11-30T23:59:59.999Z', 'the stored form is unchanged');
  for (const form of [endDate, '2026-11-30']) {
    assert.equal(isCatalogItemClosed({ endDate: form }, new Date(LAST_EVENING)), false, form);
    assert.equal(isCatalogItemClosed({ endDate: form }, new Date('2026-11-30T23:59:59.999-05:00')), false, form);
    assert.equal(isCatalogItemClosed({ endDate: form }, new Date(NEXT_MIDNIGHT)), true, form);
  }
  // An end date sent as an exact instant still closes at that instant.
  assert.equal(isCatalogItemClosed({ endDate: '2026-11-30T20:00:00.000Z' }, new Date('2026-11-30T20:00:00.001Z')), true);
});

test('a date-only end date admits a start or deadline on the evening of that day in Lima', () => {
  const circle = { kind: 'learning_circle', endDate: '2026-11-20' }, call = { kind: 'opportunity', endDate: '2026-11-20' };
  // 20:00 and 23:59 on 20 Nov in Lima, as the desk's date-and-time fields send them
  assert.equal(validateCatalogDraft({ ...circle, startsAt: '2026-11-21T01:00:00.000Z' }).startsAt, '2026-11-21T01:00:00.000Z');
  assert.equal(validateCatalogDraft({ ...call, deadlineAt: '2026-11-21T04:59:00.000Z' }).deadlineAt, '2026-11-21T04:59:00.000Z');
  // Midnight in Lima is already the next day
  assert.throws(() => validateCatalogDraft({ ...circle, startsAt: '2026-11-21T05:00:00.000Z' }), /start must be on or before end/);
  assert.throws(() => validateCatalogDraft({ ...call, deadlineAt: '2026-11-21T05:00:00.000Z' }), /deadline must be on or before end/);
  // Days against days still compare as days
  assert.doesNotThrow(() => validateCatalogDraft({ ...circle, startsAt: '2026-11-20' }));
  assert.throws(() => validateCatalogDraft({ ...circle, startsAt: '2026-11-21' }), /start must be on or before end/);
  assert.throws(() => validateCatalogDraft({ ...call, deadlineAt: '2026-11-21' }), /deadline must be on or before end/);
});

function sqliteCatalogRepo(t) {
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const repo = createRepository({ db });
  const admin = createUser(db, { fullName: 'Catalog Admin', email: 'admin@example.test', passwordHash: 'hash', role: 'admin' });
  const member = createUser(db, { fullName: 'Catalog Member', email: 'member@example.test', passwordHash: 'hash' });
  return { db, repo, admin, member };
}

test('SQLite forward migration creates catalog tables and versioned item writes reject stale updates', async (t) => {
  const { db, repo, admin } = sqliteCatalogRepo(t);
  assert.equal(db.prepare('SELECT version FROM schema_migrations WHERE version = 6').get().version, 6);
  assert.equal(db.prepare('SELECT version FROM schema_migrations WHERE version = 7').get().version, 7);
  const input = completeCatalogInput({ actionMode: 'interest', actionUrl: '', deadlineAt: '2030-05-20T00:00:00.000Z' });
  const created = await repo.createCatalogItem({ ...input, publicByline: '  Mesa urbana  ' }, admin.id);
  assert.equal(created.version, 1);
  assert.equal(created.publicByline, 'Mesa urbana');
  const updated = await repo.updateCatalogItem(created.id, { ...input, featured: false }, 1, admin.id);
  assert.equal(updated.publicByline, 'Mesa urbana', 'older editors that omit the optional byline preserve it');
  const cleared = await repo.updateCatalogItem(created.id, { ...updated, publicByline: '' }, updated.version, admin.id);
  assert.equal(cleared.publicByline, '');
  assert.equal(updated.version, 2);
  await assert.rejects(
    repo.updateCatalogItem(created.id, { ...updated, featured: true }, 1, admin.id),
    (err) => err.code === 'CATALOG_VERSION_CONFLICT',
  );
});

test('SQLite refreshes publication audit metadata only when a record transitions into published', async (t) => {
  const { db, repo, admin } = sqliteCatalogRepo(t);
  const publisher = createUser(db, { fullName: 'Second Publisher', email: 'publisher@example.test', passwordHash: 'hash', role: 'admin' });
  const created = await repo.createCatalogItem(completeCatalogInput({ actionMode: 'none', actionUrl: '' }), admin.id);
  const originalPublishedAt = created.publishedAt;
  const edited = await repo.updateCatalogItem(created.id, { ...created, featured: false }, created.version, publisher.id);
  assert.equal(edited.publishedAt, originalPublishedAt);
  assert.equal(edited.publishedBy, admin.id);

  const archived = await repo.updateCatalogItem(edited.id, { ...edited, status: 'archived' }, edited.version, publisher.id);
  db.prepare("UPDATE catalog_items SET published_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(created.id);
  const republished = await repo.updateCatalogItem(archived.id, { ...archived, status: 'published' }, archived.version, publisher.id);
  assert.notEqual(republished.publishedAt, '2000-01-01T00:00:00.000Z');
  assert.equal(republished.publishedBy, publisher.id);
  const publishedEdit = await repo.updateCatalogItem(republished.id, { ...republished, featured: true }, republished.version, admin.id);
  assert.equal(publishedEdit.publishedAt, republished.publishedAt);
  assert.equal(publishedEdit.publishedBy, publisher.id);
});

test('SQLite catalog query searches translated and operational fields with case-insensitive topics', async (t) => {
  const { repo, admin } = sqliteCatalogRepo(t);
  const item = await repo.createCatalogItem(completeCatalogInput({
    organization: 'Andean Streets Alliance', location: 'Cusco Territory', topics: ['Safe Mobility'], actionMode: 'none', actionUrl: '',
  }), admin.id);
  for (const query of [
    { q: 'andean streets' }, { q: 'cusco territory' }, { q: 'safe mobility' }, { q: 'work with city partners' }, { topic: 'SAFE MOBILITY' },
  ]) {
    const result = await repo.listCatalogItems({ ...query, state: 'all' }, null);
    assert.deepEqual(result.items.map((row) => row.id), [item.id], JSON.stringify(query));
  }
});

test('canonical offset deadlines continue through SQLite catalog cursors without duplicates', async (t) => {
  const { repo, admin } = sqliteCatalogRepo(t);
  const firstItem = await repo.createCatalogItem(completeCatalogInput({ deadlineAt: '2030-05-20T09:00:00-03:00', actionMode: 'none', actionUrl: '' }), admin.id);
  const secondItem = await repo.createCatalogItem(completeCatalogInput({ deadlineAt: '2030-05-20T13:00:00Z', actionMode: 'none', actionUrl: '' }), admin.id);
  assert.equal(firstItem.deadlineAt, '2030-05-20T12:00:00.000Z');
  const first = await repo.listCatalogItems({ state: 'all', limit: 1 }, null);
  const second = await repo.listCatalogItems({ state: 'all', limit: 1, cursor: first.nextCursor }, null);
  assert.deepEqual([first.items[0].id, second.items[0].id], [firstItem.id, secondItem.id]);
});

test('SQLite upgrades real v6 catalog dates to canonical UTC before ordered pagination', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nodal-catalog-v6-'));
  const filename = path.join(directory, 'legacy.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const legacy = createDatabase({ filename, migrate: false });
  legacy.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE catalog_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subtype TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      visibility TEXT NOT NULL DEFAULT 'public',
      translations_json TEXT NOT NULL DEFAULT '{}',
      organization TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      topics_json TEXT NOT NULL DEFAULT '[]',
      starts_at TEXT,
      deadline_at TEXT,
      end_date TEXT,
      source_url TEXT NOT NULL DEFAULT '',
      source_verified_at TEXT,
      action_mode TEXT NOT NULL DEFAULT 'none',
      action_url TEXT NOT NULL DEFAULT '',
      featured INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      updated_by TEXT,
      published_by TEXT,
      published_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const recordMigration = legacy.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, '2030-01-01T00:00:00.000Z')");
  for (let version = 1; version <= 6; version += 1) recordMigration.run(version);
  const insert = legacy.prepare(`
    INSERT INTO catalog_items (
      id, kind, status, visibility, translations_json, organization, topics_json,
      starts_at, deadline_at, end_date, source_url, source_verified_at,
      action_mode, featured, published_at, created_at, updated_at
    ) VALUES (?, 'resource', 'published', 'public', ?, 'NODAL', '[]', ?, ?, ?,
      'https://example.test/source', ?, 'none', 0, '2030-01-01T00:00:00.000Z',
      '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')
  `);
  const translations = JSON.stringify({ en: { title: 'Legacy', summary: 'Summary', body: 'Body', cta: 'Read' } });
  insert.run('legacy-first', translations, '2030-05-21T09:00:00-03:00', '2030-05-20T09:00:00-03:00', '2030-05-22', '2030-05-01');
  insert.run('legacy-second', translations, null, '2030-05-20T12:30:00+00:00', null, '2030-05-02T08:15:30.123456+00:00');
  insert.run(
    'legacy-invalid',
    translations,
    '2030-02-30T09:00:00-03:00',
    '2030-05-20T12:00:00-00:00',
    '2030-02-30',
    '2030-02-30',
  );
  legacy.exec("CREATE TABLE nodal_news(id TEXT PRIMARY KEY, body TEXT); INSERT INTO nodal_news VALUES('old-news','Contenido anterior');");
  legacy.close();

  const upgraded = createDatabase({ filename });
  t.after(() => upgraded.close());
  assert.equal(upgraded.prepare('SELECT version FROM schema_migrations WHERE version = 8').get().version, 8);
  const firstRow = upgraded.prepare('SELECT * FROM catalog_items WHERE id = ?').get('legacy-first');
  assert.equal(firstRow.public_byline, '');
  assert.deepEqual({ ...upgraded.prepare("SELECT body,public_byline FROM nodal_news WHERE id='old-news'").get() }, { body: 'Contenido anterior', public_byline: '' });
  assert.equal(firstRow.starts_at, '2030-05-21T12:00:00.000Z');
  assert.equal(firstRow.deadline_at, '2030-05-20T12:00:00.000Z');
  assert.equal(firstRow.end_date, '2030-05-22T23:59:59.999Z');
  assert.equal(firstRow.source_verified_at, '2030-05-01T00:00:00.000Z');
  const secondRow = upgraded.prepare('SELECT source_verified_at FROM catalog_items WHERE id = ?').get('legacy-second');
  assert.equal(secondRow.source_verified_at, '2030-05-02T08:15:30.123Z');
  const invalid = upgraded.prepare('SELECT starts_at, deadline_at, end_date, source_verified_at FROM catalog_items WHERE id = ?').get('legacy-invalid');
  assert.deepEqual({ ...invalid }, { starts_at: null, deadline_at: null, end_date: null, source_verified_at: null });

  const repo = createRepository({ db: upgraded });
  const first = await repo.listCatalogItems({ state: 'all', limit: 1 }, null);
  assert.equal(first.items[0].id, 'legacy-first');
  assert.ok(first.nextCursor);
  assert.doesNotThrow(() => decodeCatalogCursor(first.nextCursor));
  const second = await repo.listCatalogItems({ state: 'all', limit: 1, cursor: first.nextCursor }, null);
  assert.equal(second.items[0].id, 'legacy-second');
});

test('SQLite rejects values outside the member/admin role invariant', (t) => {
  const { db } = sqliteCatalogRepo(t);
  assert.throws(
    () => createUser(db, { fullName: 'Invalid Role', email: 'invalid-role@example.test', passwordHash: 'hash', role: 'owner' }),
    /CHECK constraint/i,
  );
});

test('SQLite catalog listing is deterministic, paginates without duplicates, and keeps member content private from visitors', async (t) => {
  const { repo, admin, member } = sqliteCatalogRepo(t);
  const common = { actionMode: 'none', actionUrl: '', sourceVerifiedAt: '2030-05-01T00:00:00.000Z' };
  const featured = await repo.createCatalogItem(completeCatalogInput({ ...common, featured: true, deadlineAt: '2030-05-03T00:00:00.000Z' }), admin.id);
  const nearest = await repo.createCatalogItem(completeCatalogInput({ ...common, featured: false, deadlineAt: '2030-05-01T00:00:00.000Z' }), admin.id);
  const farther = await repo.createCatalogItem(completeCatalogInput({ ...common, featured: false, deadlineAt: '2030-05-02T00:00:00.000Z' }), admin.id);
  const membersOnly = await repo.createCatalogItem(completeCatalogInput({ ...common, visibility: 'members', deadlineAt: '2030-05-04T00:00:00.000Z' }), admin.id);
  const first = await repo.listCatalogItems({ limit: 2, state: 'all' }, null);
  assert.deepEqual(first.items.map((item) => item.id), [featured.id, nearest.id]);
  const second = await repo.listCatalogItems({ limit: 2, cursor: first.nextCursor, state: 'all' }, null);
  assert.deepEqual(second.items.map((item) => item.id), [farther.id]);
  assert.deepEqual(new Set([...first.items, ...second.items].map((item) => item.id)).size, 3);
  const memberList = await repo.listCatalogItems({ limit: 10, state: 'all' }, { id: member.id, permission: 'member' });
  assert.ok(memberList.items.some((item) => item.id === membersOnly.id));
  assert.equal(await repo.getCatalogItem(membersOnly.id, null), null);
});

test('SQLite administrator listing honours the requested catalog status', async (t) => {
  const { repo, admin } = sqliteCatalogRepo(t);
  const draft = await repo.createCatalogItem({ kind: 'resource', status: 'draft', translations: { en: { title: 'Draft only' } } }, admin.id);
  const nextDraft = await repo.createCatalogItem({ kind: 'resource', status: 'draft', translations: { en: { title: 'Second draft' } } }, admin.id);
  const published = await repo.createCatalogItem(completeCatalogInput({ actionMode: 'none', actionUrl: '' }), admin.id);
  const result = await repo.listCatalogItems({ status: 'draft', state: 'all', limit: 1 }, { id: admin.id, permission: 'admin' });
  assert.equal(result.items.length, 1);
  assert.ok([draft.id, nextDraft.id].includes(result.items[0].id));
  const continuation = await repo.listCatalogItems({ status: 'draft', state: 'all', limit: 1, cursor: result.nextCursor }, { id: admin.id, permission: 'admin' });
  assert.equal(continuation.items.length, 1);
  assert.notEqual(continuation.items[0].id, result.items[0].id);
  assert.notEqual(draft.id, published.id);
});

test('SQLite interests reopen idempotently, withdraw historically, and admin changes are version guarded', async (t) => {
  const { repo, admin, member } = sqliteCatalogRepo(t);
  const item = await repo.createCatalogItem(completeCatalogInput({ actionMode: 'interest', actionUrl: '' }), admin.id);
  await assert.rejects(repo.upsertCatalogInterest(item.id, member.id, '<b>Not plain text</b>'), /plain text/i);
  const first = await repo.upsertCatalogInterest(item.id, member.id, 'I can contribute maps.');
  const repeated = await repo.upsertCatalogInterest(item.id, member.id, 'I can contribute maps.');
  assert.equal(first.id, repeated.id);
  assert.equal(repeated.status, 'new');
  await repo.withdrawCatalogInterest(item.id, member.id);
  assert.equal((await repo.listCatalogInterestsForUser(member.id, {})).interests[0].status, 'withdrawn');
  const reopened = await repo.upsertCatalogInterest(item.id, member.id, 'Updated message');
  assert.equal(reopened.id, first.id);
  assert.equal(reopened.status, 'new');
  const queue = await repo.listAdminInterests({});
  assert.equal(queue.interests[0].message, 'Updated message');
  const changed = await repo.updateCatalogInterest(reopened.id, { status: 'contacted' }, reopened.version, admin.id);
  assert.equal(changed.status, 'contacted');
  await assert.rejects(
    repo.updateCatalogInterest(reopened.id, { status: 'closed' }, reopened.version, admin.id),
    (err) => err.code === 'CATALOG_VERSION_CONFLICT',
  );
});

test('SQLite interest lists paginate deterministically and attach catalog context without public visibility checks', async (t) => {
  const { db, repo, admin, member } = sqliteCatalogRepo(t);
  const records = [];
  for (let index = 0; index < 3; index += 1) {
    const item = await repo.createCatalogItem(completeCatalogInput({
      visibility: 'members', actionMode: 'interest', actionUrl: '',
      translations: {
        ...completeCatalogInput().translations,
        en: { ...completeCatalogInput().translations.en, title: `Owned ${index}` },
      },
    }), admin.id);
    const interest = await repo.upsertCatalogInterest(item.id, member.id, `Message ${index}`);
    db.prepare('UPDATE catalog_interests SET updated_at = ? WHERE id = ?').run(`2030-05-0${index + 1}T00:00:00.000Z`, interest.id);
    records.push({ item, interest });
  }
  await repo.updateCatalogItem(records[1].item.id, { ...records[1].item, status: 'archived' }, records[1].item.version, admin.id);

  const mineFirst = await repo.listCatalogInterestsForUser(member.id, { limit: 2 });
  const mineSecond = await repo.listCatalogInterestsForUser(member.id, { limit: 2, cursor: mineFirst.nextCursor });
  assert.deepEqual([...mineFirst.interests, ...mineSecond.interests].map((entry) => entry.id), records.map((entry) => entry.interest.id).reverse());
  assert.equal(mineFirst.interests[1].item.status, 'archived');
  assert.equal(mineSecond.nextCursor, null);

  const adminFirst = await repo.listAdminInterests({ status: 'new', limit: 2 });
  const adminSecond = await repo.listAdminInterests({ status: 'new', limit: 2, cursor: adminFirst.nextCursor });
  assert.deepEqual([...adminFirst.interests, ...adminSecond.interests].map((entry) => entry.id), records.map((entry) => entry.interest.id));
  assert.equal(adminFirst.interests[0].item.translations.en.title, 'Owned 0');
  await assert.rejects(repo.listAdminInterests({ cursor: 'invalid' }), /cursor/i);
});

test('SQLite export includes interests while account deletion cascades interests and preserves item audit history as null', async (t) => {
  const { db, repo, admin, member } = sqliteCatalogRepo(t);
  const item = await repo.createCatalogItem(completeCatalogInput({ actionMode: 'interest', actionUrl: '' }), member.id);
  await repo.upsertCatalogInterest(item.id, member.id, 'Please contact me.');
  const exported = exportUserData(db, member.id);
  assert.equal(exported.catalogInterests.length, 1);
  assert.equal(deleteUserById(db, member.id), true);
  assert.equal(db.prepare('SELECT count(*) AS count FROM catalog_interests WHERE item_id = ?').get(item.id).count, 0);
  const audit = db.prepare('SELECT created_by, updated_by, published_by FROM catalog_items WHERE id = ?').get(item.id);
  assert.equal(audit.created_by, null);
  assert.equal(audit.updated_by, null);
  assert.equal(audit.published_by, null);
  assert.equal(await repo.getCatalogItem(item.id, { id: admin.id, permission: 'admin' }).then((row) => row.id), item.id);
});

test('SQLite lists a date-only end date until midnight in Lima and leaves it out of the open list from then on', async (t) => {
  const { repo, admin } = sqliteCatalogRepo(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-20T12:00:00-05:00') });
  const item = await repo.createCatalogItem(completeCatalogInput({ kind: 'project', subtype: null, deadlineAt: null, endDate: '2026-11-30', actionMode: 'none', actionUrl: '' }), admin.id);
  assert.equal(item.endDate, '2026-11-30T23:59:59.999Z');
  t.mock.timers.setTime(Date.parse(LAST_EVENING));
  assert.deepEqual((await repo.listCatalogItems({}, null)).items.map((row) => row.id), [item.id]);
  t.mock.timers.setTime(Date.parse(NEXT_MIDNIGHT));
  assert.deepEqual((await repo.listCatalogItems({}, null)).items, []);
  assert.deepEqual((await repo.listCatalogItems({ state: 'all' }, null)).items.map((row) => row.id), [item.id], 'history still sees it');
});

/* A guest or free member sees a locked opportunity as its title and organisation only (catalogPublicProjection in
   server.js), so search and filters must not answer from what that card hides: summary, body, location and topics. */
const LOCKED_SEARCH_ITEMS = [
  { id: '00000000-0000-4000-8000-00000000a001', ...completeCatalogInput({ featured: false, deadlineAt: '2099-05-20T00:00:00.000Z' }) },
  { id: '00000000-0000-4000-8000-00000000a002', ...completeCatalogInput({ kind: 'resource', subtype: null, organization: 'Open Library', featured: false,
    deadlineAt: '2099-05-21T00:00:00.000Z', actionMode: 'none', actionUrl: '',
    translations: { en: { title: 'Street guide', summary: 'Lead a safe-streets program.', body: 'Work with city partners.', cta: 'Read' },
      es: { title: 'Guía de calles', summary: 'Programa de calles seguras.', body: 'Socios.', cta: 'Leer' },
      pt: { title: 'Guia de ruas', summary: 'Programa de ruas seguras.', body: 'Parceiros.', cta: 'Ler' } } }) },
];

async function assertLockedOpportunitySearch(list, member) {
  const [opportunity, resource] = LOCKED_SEARCH_ITEMS.map((item) => item.id);
  const ids = async (query, viewer) => (await list({ state: 'all', ...query }, viewer)).items.map((row) => row.id).sort();
  for (const viewer of [{ lockedOpportunities: true }, { ...member, lockedOpportunities: true }]) {
    const who = viewer.id ? 'free member' : 'guest';
    assert.deepEqual(await ids({ q: 'safe-streets' }, viewer), [resource], `${who}: a word only in the hidden summary`);
    assert.deepEqual(await ids({ q: 'city partners' }, viewer), [resource], `${who}: a word only in the hidden body`);
    assert.deepEqual(await ids({ q: 'são paulo' }, viewer), [resource], `${who}: the hidden location as text`);
    assert.deepEqual(await ids({ q: 'safety' }, viewer), [resource], `${who}: a hidden topic as text`);
    assert.deepEqual(await ids({ location: 'são' }, viewer), [resource], `${who}: the location filter`);
    assert.deepEqual(await ids({ topic: 'mobility' }, viewer), [resource], `${who}: the topic filter`);
    assert.deepEqual(await ids({ q: 'urban mobility lead' }, viewer), [opportunity], `${who}: the shown title`);
    assert.deepEqual(await ids({ q: 'cities for people' }, viewer), [opportunity], `${who}: the shown organisation`);
    assert.deepEqual(await ids({ q: 'movilidad urbana', lang: 'es' }, viewer), [opportunity], `${who}: the title in the asked language`);
    assert.deepEqual(await ids({ q: 'movilidad urbana', lang: 'en' }, viewer), [], `${who}: a title the English card does not show`);
    // The filter runs before the page is cut, so a one-item page is the resource and nothing is left to continue to.
    const page = await list({ state: 'all', q: 'safe-streets', limit: 1 }, viewer);
    assert.deepEqual([page.items.map((row) => row.id), page.nextCursor], [[resource], null], `${who}: paging`);
  }
  for (const viewer of [null, member]) {
    assert.deepEqual(await ids({ q: 'safe-streets' }, viewer), [opportunity, resource], 'a Founder searches the whole text');
    assert.deepEqual(await ids({ location: 'são' }, viewer), [opportunity, resource], 'a Founder filters by location');
    assert.deepEqual(await ids({ topic: 'mobility' }, viewer), [opportunity, resource], 'a Founder filters by topic');
  }
}

test('SQLite search and filters never match what a locked opportunity card hides', async (t) => {
  const { db, repo, admin, member } = sqliteCatalogRepo(t);
  for (const { id, ...input } of LOCKED_SEARCH_ITEMS) {
    const created = await repo.createCatalogItem(input, admin.id);
    db.prepare('UPDATE catalog_items SET id = ? WHERE id = ?').run(id, created.id);
  }
  await assertLockedOpportunitySearch((query, viewer) => repo.listCatalogItems(query, viewer), { id: member.id, permission: 'member' });
});

test('Supabase search and filters never match what a locked opportunity card hides', async () => {
  const rows = LOCKED_SEARCH_ITEMS.map((item) => ({
    id: item.id, kind: item.kind, subtype: item.subtype, status: 'published', visibility: 'public', translations: item.translations,
    organization: item.organization, location: item.location, topics: item.topics, source_label: item.sourceLabel, source_url: item.sourceUrl,
    action_mode: item.actionMode, action_url: item.actionUrl, featured: false, version: 1, deadline_at: item.deadlineAt, published_at: '2030-05-01T00:00:00.000Z',
  }));
  const { createSupabaseRepository } = await import('../server/supabase.js');
  const repo = createSupabaseRepository({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-public-key', SUPABASE_SECRET_KEY: 'test-server-key' },
    fetchImpl: async (rawUrl, options) => {
      const url = new URL(rawUrl);
      if (!url.pathname.endsWith('/catalog_items') || options.method !== 'GET') throw new Error(`unexpected request ${options.method} ${url.pathname}`);
      // PostgREST applies the location ilike itself; the stand-in does the same so only the repository's own rule is tested.
      const location = url.searchParams.get('location')?.replace(/^ilike\.\*|\*$/g, '').toLowerCase();
      const payload = Number(url.searchParams.get('offset') || 0) ? [] : rows.filter((row) => !location || row.location.toLowerCase().includes(location));
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => payload, text: async () => JSON.stringify(payload) };
    },
  });
  await assertLockedOpportunitySearch((query, viewer) => repo.listCatalogItems(query, viewer), { id: '00000000-0000-4000-8000-00000000b001', permission: 'member' });
});

test('Supabase keeps locked opportunities out of a location scan so they cannot use up its budget or surface in the cursor', async () => {
  const [opportunity, resource] = LOCKED_SEARCH_ITEMS;
  const row = (item, id, deadline) => ({
    id, kind: item.kind, subtype: item.subtype, status: 'published', visibility: 'public', translations: item.translations,
    organization: item.organization, location: 'Lima, Peru', topics: item.topics, source_label: item.sourceLabel, source_url: item.sourceUrl,
    action_mode: item.actionMode, action_url: item.actionUrl, featured: false, version: 1, deadline_at: deadline, published_at: '2030-05-01T00:00:00.000Z',
  });
  // More location-matching opportunities than the 8 x 25 scan budget, sorted ahead of the one resource that also matches.
  const rows = Array.from({ length: 210 }, (_, i) => row(opportunity, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, `2099-01-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`))
    .concat(row(resource, '00000000-0000-4000-8000-00000000c001', '2099-12-31T00:00:00.000Z'));
  const requests = [];
  const { createSupabaseRepository } = await import('../server/supabase.js');
  const repo = createSupabaseRepository({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-public-key', SUPABASE_SECRET_KEY: 'test-server-key' },
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      requests.push(url);
      const location = url.searchParams.get('location')?.replace(/^ilike\.\*|\*$/g, '').toLowerCase();
      const kind = url.searchParams.get('kind') || '';
      const kindOk = (k) => !kind || (kind.startsWith('eq.') ? k === kind.slice(3) : kind.startsWith('neq.') ? k !== kind.slice(4) : kind.slice(4, -1).split(',').includes(k));
      const offset = Number(url.searchParams.get('offset') || 0);
      const payload = rows.filter((r) => kindOk(r.kind) && (!location || r.location.toLowerCase().includes(location))).slice(offset, offset + Number(url.searchParams.get('limit')));
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => payload, text: async () => JSON.stringify(payload) };
    },
  });
  const guest = { lockedOpportunities: true };
  for (const query of [{ location: 'lima' }, { location: 'lima', kind: 'opportunity,resource' }]) {
    const result = await repo.listCatalogItems({ state: 'all', ...query }, guest);
    assert.deepEqual([result.items.map((item) => item.id), result.nextCursor], [['00000000-0000-4000-8000-00000000c001'], null], JSON.stringify(query));
  }
  requests.length = 0;
  assert.deepEqual(await repo.listCatalogItems({ state: 'all', location: 'lima', kind: 'opportunity' }, guest), { items: [], nextCursor: null });
  assert.equal(requests.length, 0, 'an opportunity-only location search by a guest has nothing to ask for');
  // A Founder still scans the opportunities.
  const founder = await repo.listCatalogItems({ state: 'all', location: 'lima', kind: 'opportunity', limit: 2 }, null);
  assert.equal(founder.items.length, 2);
});
