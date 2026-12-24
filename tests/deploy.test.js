import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import { run as runSupabaseDataApiSmoke } from '../scripts/smoke-supabase-data-api.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function effectiveServicePrivileges(sql, type, object) {
  const privileges = new Set();
  const escaped = object.replaceAll('.', '\\.');
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
    if (new RegExp(`^revoke\\s+all\\s+on\\s+(?:${type}\\s+)?${escaped}\\s+from\\s+service_role$`, 'i').test(statement)) {
      privileges.clear();
      continue;
    }
    const grant = statement.match(new RegExp(`^grant\\s+(.+?)\\s+on\\s+(?:${type}\\s+)?${escaped}\\s+to\\s+service_role$`, 'i'));
    if (!grant) continue;
    for (const privilege of grant[1].split(',').map((value) => value.trim().toLowerCase())) privileges.add(privilege);
  }
  return [...privileges].sort();
}

test('Vercel serves generated frontend assets before the Node serverless adapter', () => {
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const packageJson = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const staticBuild = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  assert.equal(vercel.framework, null);
  assert.equal(vercel.outputDirectory, 'public');
  assert.ok(readdirSync(path.join(ROOT, vercel.outputDirectory)).length > 0);
  assert.match(packageJson.scripts.build, /scripts\/build-static\.js/);
  assert.match(packageJson.scripts.migrate, /scripts\/migrate\.js/);
  assert.match(packageJson.scripts['seed:dev'], /scripts\/seed-dev\.js/);
  assert.match(staticBuild, /assets/);
  assert.match(staticBuild, /styles\.css/);
  assert.match(staticBuild, /dashboard\.js/);
  assert.ok(!('runtime' in vercel.functions['api/index.js']), 'Node runtime should be configured through package.json engines, not functions.runtime');
  const serverFiles = vercel.functions['api/index.js'].includeFiles;
  for (const file of ['web/pages/course.html', 'server/assets/certificates/template.pdf', 'server/assets/certificates/DejaVuSans-Bold.ttf']) {
    assert.ok(path.matchesGlob(file, serverFiles) && existsSync(path.join(ROOT, file)), file);
  }
  for (const file of ['tests/deploy.test.js', 'scripts/seed-dev.js']) assert.ok(!path.matchesGlob(file, serverFiles), file);
  assert.ok(vercel.rewrites.some((route) => route.source === '/' && route.destination === '/api/index.js'));
  // Named captures become query parameters on Vercel, breaking the catalog's
  // strict validation and leaking into sign-in destinations.
  assert.ok(vercel.rewrites.some((route) => route.source === '/(.*)' && route.destination === '/api/index.js'));
  assert.ok(vercel.headers.some((route) => route.source === '/assets/(.*)'));
  assert.ok(vercel.headers.some((route) => route.source.endsWith('.js')));
  assert.ok(vercel.headers.some((route) => route.source.endsWith('.css')));
  const catalogPageHeaders = vercel.headers.find((route) => new RegExp(`^${route.source}$`).test('/opportunities.html'));
  assert.ok(catalogPageHeaders, 'opportunities.html needs an explicit page cache policy');
  assert.ok(catalogPageHeaders.headers.some(({ key, value }) => key === 'Cache-Control' && /max-age=/.test(value)));
  assert.ok(catalogPageHeaders.headers.some(({ key, value }) =>
    key.toLowerCase() === 'content-security-policy' && /(?:^|;)\s*frame-ancestors\s+'none'\s*(?:;|$)/i.test(value)),
  'the static opportunities page must deny framing through a response header');
  assert.ok(catalogPageHeaders.headers.some(({ key, value }) =>
    key.toLowerCase() === 'x-frame-options' && value.toUpperCase() === 'DENY'),
  'legacy framing protection must match the frame-ancestors policy');
});

test('repository layout separates deployable code, source assets, operations, and tests', () => {
  const packageJson = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const deployment = readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8');

  for (const directory of [
    'api',
    'docs',
    'scripts',
    'server',
    'supabase',
    'tests',
    'web/assets/optimized',
    'web/assets/source',
    'web/pages',
    'web/scripts',
    'web/styles',
  ]) {
    assert.ok(existsSync(path.join(ROOT, directory)), `expected ${directory}`);
  }

  for (const formerRootFile of [
    'index.html',
    'dashboard.html',
    'app.js',
    'dashboard.js',
    'styles.css',
  ]) {
    assert.equal(existsSync(path.join(ROOT, formerRootFile)), false, `${formerRootFile} belongs under web/`);
  }

  assert.match(packageJson.scripts.test, /tests\/\*\.test\.js/);
  // Every test file starts with the server's default limits, whatever the Vercel build's environment sets.
  assert.match(packageJson.scripts.test, /^node --import \.\/tests\/setup\/clear-limits\.js --test /);
  assert.match(readme, /## Repository Layout/);
  assert.match(readme, /`web\/pages\/`/);
  assert.match(deployment, /generated `public\/` assets/);
});

test('Supabase migration creates required tables with RLS policies and indexes', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const migrationName = readdirSync(dir).find((name) => name.endsWith('_production_core.sql'));
  assert.ok(migrationName, 'expected production Supabase migration');
  const sql = readFileSync(path.join(dir, migrationName), 'utf8');

  for (const table of [
    'profiles',
    'profile_preferences',
    'onboarding_responses',
    'organizations',
    'organization_memberships',
    'stripe_customers',
  ]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}\\b`, 'i'));
    assert.match(sql, new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'));
  }

  for (const policy of [
    'profiles_select_own',
    'profile_preferences_select_own',
    'onboarding_responses_select_own',
    'stripe_customers_select_own',
  ]) {
    assert.match(sql, new RegExp(`create policy "${policy}"`, 'i'));
  }

  for (const index of [
    'profile_preferences_user_id_idx',
    'onboarding_responses_user_id_idx',
    'organization_memberships_organization_id_idx',
    'organization_memberships_user_id_idx',
    'stripe_customers_user_id_idx',
    'stripe_customers_stripe_customer_id_idx',
  ]) {
    assert.match(sql, new RegExp(`create index if not exists ${index}`, 'i'));
  }

  for (const serverOwnedPolicy of [
    'profiles_insert_own',
    'profiles_update_own',
    'profile_preferences_insert_own',
    'profile_preferences_update_own',
    'onboarding_responses_insert_own',
    'onboarding_responses_update_own',
  ]) {
    assert.doesNotMatch(sql, new RegExp(`create policy "${serverOwnedPolicy}"`, 'i'));
  }

  assert.match(sql, /profile_preferences_directory_public_boolean/i);
  assert.match(sql, /jsonb_typeof\s*\(\s*data_consent\s*->\s*'directoryPublic'\s*\)\s*=\s*'boolean'/i);
  assert.doesNotMatch(sql, /directoryPublic'\)\s*::\s*boolean/i);
  assert.match(sql, /stripe_latest_event_rank\s+integer\s+not null\s+default\s+0/i);
  assert.match(sql, /stripe_latest_event_id\s+text\s+not null\s+default\s+''/i);
  assert.match(sql, /create or replace function public\.apply_stripe_event\b/i);
  assert.match(sql, /on conflict\s*\(user_id\)\s*do update/i);

  assert.doesNotMatch(sql, /credit_card|card_number|cvc|stripe_secret/i);
});

test('Supabase advisor hardening keeps public data invoker-scoped and server ledgers private', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const sql = readdirSync(dir)
    .sort()
    .map((name) => readFileSync(path.join(dir, name), 'utf8'))
    .join('\n');

  assert.match(sql, /create or replace view public\.public_profiles\s+with\s*\(security_invoker\s*=\s*true\)/i);
  assert.match(sql, /alter function public\.set_updated_at\(\)\s+set search_path\s*=\s*public,\s*pg_temp/i);
  assert.match(sql, /create policy "stripe_events_deny_client"/i);
  assert.match(sql, /on public\.stripe_events\s+for all\s+to anon, authenticated\s+using \(false\)\s+with check \(false\)/i);
  assert.match(sql, /create index if not exists member_follows_target_user_id_idx\s+on public\.member_follows\s*\(target_user_id\)/i);
  for (const policy of [
    'profiles_select_own',
    'profile_preferences_select_own',
    'onboarding_responses_select_own',
    'organization_memberships_select_own',
    'organizations_select_member',
    'stripe_customers_select_own',
    'member_follows_select_participant',
    'member_interactions_select_own',
  ]) {
    assert.match(sql, new RegExp(`create policy "${policy}"[\\s\\S]*?\\(select auth\\.uid\\(\\)\\)`,'i'));
  }
});

test('catalog migration keeps catalog and interest data behind the server service role', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const migrationName = readdirSync(dir).find((name) => name.endsWith('_catalog_and_admin_roles.sql'));
  assert.ok(migrationName, 'expected generated catalog migration');
  const sql = readFileSync(path.join(dir, migrationName), 'utf8');
  for (const table of ['catalog_items', 'catalog_interests']) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}\\b`, 'i'));
    assert.match(sql, new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'));
    assert.match(sql, new RegExp(`revoke all on table public\\.${table} from anon, authenticated`, 'i'));
  }
  for (const index of [
    'catalog_items_listing_idx', 'catalog_items_created_by_idx', 'catalog_items_updated_by_idx', 'catalog_items_published_by_idx',
    'catalog_interests_item_id_idx', 'catalog_interests_user_id_idx', 'catalog_interests_queue_idx', 'catalog_interests_updated_by_idx',
  ]) assert.match(sql, new RegExp(`create index if not exists ${index}`, 'i'));
  assert.match(sql, /unique\s*\(\s*user_id\s*,\s*item_id\s*\)/i);
  assert.match(sql, /references public\.profiles\(id\) on delete set null/i);
  assert.match(sql, /references public\.profiles\(id\) on delete cascade/i);
  assert.match(sql, /alter table public\.profiles\s+add column if not exists app_role text not null default 'member'/i);
  assert.match(sql, /check \(app_role in \('member', 'admin'\)\)/i);
  assert.doesNotMatch(sql, /grant\s+(select|insert|update|delete|all)\s+on\s+(table\s+)?public\.(catalog_items|catalog_interests)\s+to\s+(anon|authenticated)/i);
});

test('forward catalog source migration and operator documentation match the publication contract', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const migrationName = readdirSync(dir).find((name) => name.endsWith('_catalog_source_label.sql'));
  assert.ok(migrationName, 'expected CLI-generated catalog source migration');
  const sql = readFileSync(path.join(dir, migrationName), 'utf8');
  assert.match(sql, /add column if not exists source_label text not null default ''/i);
  assert.match(sql, /alter column end_date type timestamptz/i);
  assert.match(sql, /23:59:59\.999Z/i);

  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /source label[^\n]*verified HTTPS source/i);
  assert.match(readme, /YYYY-MM-DD[^\n]*RFC 3339[^\n]*timezone/i);
  assert.match(readme, /opportunit(?:y|ies)[^\n]*deadline/i);
  assert.match(readme, /draft or archived[^\n]*published[^\n]*publication timestamp/i);
  for (const endpoint of ['/api/catalog', '/api/me/catalog-interests', '/api/admin/catalog', '/api/admin/interests']) {
    assert.match(readme, new RegExp(endpoint.replaceAll('/', '\\/')));
  }
});

test('service-role Data API migration grants only the repository operations and removes catalog hard delete', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const migrations = readdirSync(dir).sort();
  const migrationName = migrations.find((name) => name.endsWith('_service_role_data_api_grants.sql'));
  assert.ok(migrationName, 'expected a CLI-generated least-privilege service-role migration');
  const sql = migrations.map((name) => readFileSync(path.join(dir, name), 'utf8')).join('\n');
  const expectedTables = new Map([
    ['public.profiles', ['insert', 'select', 'update']],
    ['public.profile_preferences', ['insert', 'select', 'update']],
    ['public.onboarding_responses', ['insert', 'select', 'update']],
    ['public.member_follows', ['insert', 'select']],
    ['public.member_interactions', ['insert', 'select']],
    ['public.stripe_customers', ['select']],
    ['public.catalog_items', ['insert', 'select', 'update']],
    ['public.catalog_interests', ['insert', 'select', 'update']],
  ]);
  for (const [table, privileges] of expectedTables) {
    assert.deepEqual(effectiveServicePrivileges(sql, 'table', table), privileges, table);
  }
  assert.deepEqual(effectiveServicePrivileges(sql, 'sequence', 'public.member_interactions_id_seq'), ['select', 'usage']);
  // NODAL news is the one table the desk hard-deletes; it gets exactly the four repository operations.
  assert.deepEqual(effectiveServicePrivileges(sql, 'table', 'public.nodal_news'), ['delete', 'insert', 'select', 'update']);
  // So do the final survey's responses and certificates (server/course-final-survey.js).
  for (const table of ['public.course_survey_responses', 'public.course_certificates']) {
    assert.deepEqual(effectiveServicePrivileges(sql, 'table', table), ['delete', 'insert', 'select', 'update'], table);
  }
  for (const table of ['public.organizations', 'public.organization_memberships', 'public.stripe_events']) {
    assert.deepEqual(effectiveServicePrivileges(sql, 'table', table), [], `${table} must not be exposed to service_role through PostgREST`);
  }
  const migration = readFileSync(path.join(dir, migrationName), 'utf8');
  for (const role of ['anon', 'authenticated']) {
    for (const table of expectedTables.keys()) {
      assert.match(migration, new RegExp(`revoke all on table ${table.replace('.', '\\.')} from ${role}`, 'i'));
      assert.doesNotMatch(migration, new RegExp(`grant[^;]+on table ${table.replace('.', '\\.')} to ${role}`, 'i'));
    }
  }
  for (const table of ['catalog_items', 'catalog_interests']) {
    assert.match(migration, new RegExp(`revoke all on table public\\.${table} from service_role`, 'i'));
    assert.doesNotMatch(migration, new RegExp(`grant[^;]*(?:delete|truncate|references|trigger|all)[^;]*public\\.${table}`, 'i'));
  }
  const packageJson = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(packageJson.scripts['smoke:supabase-data-api'] || '', /smoke-supabase-data-api\.js/);
  assert.ok(existsSync(path.join(ROOT, 'scripts', 'smoke-supabase-data-api.js')));
});

test('Supabase Data API smoke exercises reads, constrained inserts, updates, and denied catalog deletes', async () => {
  const calls = [];
  const fetchImpl = async (rawUrl, options) => {
    const url = new URL(rawUrl);
    calls.push({ url, options });
    if (options.method === 'GET') return { ok: true, status: 200, async text() { return '[]'; } };
    if (options.method === 'POST') {
      const table = url.pathname.split('/').at(-1);
      const row = JSON.parse(options.body)[0];
      if (['profile_preferences', 'onboarding_responses'].includes(table) && Object.keys(row).length === 0) {
        return { ok: true, status: 201, async text() { return ''; } };
      }
      return { ok: false, status: 400, async text() { return '{"code":"23503"}'; } };
    }
    if (options.method === 'PATCH') return { ok: true, status: 204, async text() { return ''; } };
    if (options.method === 'DELETE') return { ok: false, status: 403, async text() { return '{"code":"42501"}'; } };
    throw new Error(`unexpected method ${options.method}`);
  };
  let output = '';
  await runSupabaseDataApiSmoke({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'service-role-test' },
    fetchImpl,
    output: { write(value) { output += value; } },
  });
  assert.match(output, /least-privilege smoke passed/i);
  assert.equal(calls.filter(({ options }) => options.method === 'GET').length, 10);
  assert.equal(calls.filter(({ options }) => options.method === 'POST').length, 7);
  assert.equal(calls.filter(({ options }) => options.method === 'PATCH').length, 5);
  assert.equal(calls.filter(({ options }) => options.method === 'DELETE').length, 2);
  assert.ok(calls.every(({ options }) => options.headers.apikey === 'service-role-test'));
  assert.ok(calls.every(({ options }) => options.headers.Authorization === 'Bearer service-role-test'));
  const inserted = new Map(calls.filter(({ options }) => options.method === 'POST')
    .map(({ url, options }) => [url.pathname.split('/').at(-1), JSON.parse(options.body)[0]]));
  assert.match(inserted.get('profiles').id, /^[0-9a-f-]{36}$/i);
  assert.match(inserted.get('profile_preferences').user_id, /^[0-9a-f-]{36}$/i);
  assert.match(inserted.get('onboarding_responses').user_id, /^[0-9a-f-]{36}$/i);
  assert.notEqual(inserted.get('member_follows').user_id, inserted.get('member_follows').target_user_id);
  assert.notEqual(inserted.get('member_interactions').from_user_id, inserted.get('member_interactions').to_user_id);
  assert.match(inserted.get('catalog_items').created_by, /^[0-9a-f-]{36}$/i);
  assert.match(inserted.get('catalog_interests').item_id, /^[0-9a-f-]{36}$/i);

  await assert.rejects(runSupabaseDataApiSmoke({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'wrong-role' },
    fetchImpl: async () => ({ ok: false, status: 403, async text() { return '{"code":"42501"}'; } }),
    output: { write() {} },
  }), /SELECT profiles.*42501/i);
});

test('changed one-hour-cached clients use new URLs on every consuming page', () => {
  const pages = Object.fromEntries(['index.html', 'privacy.html', 'terminos-fundadores.html', 'fundadores.html', 'opportunities.html', 'dashboard.html', 'messages.html', 'login.html', 'reset-password.html', 'payments.html', 'profile.html', 'admin.html', 'admin-home.html', 'course.html', 'courses.html', 'teaching.html', 'accept-invitation.html', 'fiiu.html', 'fiiu-admin.html', 'fiiu-qr.html', 'fiiu-checkin.html', 'fiiu-talk.html', 'fiiu-session.html', 'organisers-only.html', 'community.html', 'knowledge.html', 'resources.html']
    .map((name) => [name, readFileSync(path.join(ROOT, 'web', 'pages', name), 'utf8')]));
  const pilot = { 'pilot-i18n.js': '20261201b', 'pilot.js': '20261130a', 'courses.css': '20261202a' };
  const visit = { 'visit.js': '20261114b' };
  const festival = { 'fiiu.css': '20261202b', 'fiiu-ui.js': '20261216a' };
  const memberPages = ['dashboard', 'messages', 'profile', 'payments', 'courses', 'course', 'teaching', 'admin', 'admin-home', 'fiiu-admin', 'fiiu-qr'];
  for (const name of memberPages) {
    const html = pages[name + '.html'];
    assert.equal(html.match(/data-workspace-notifications\b/g)?.length, 1, name);
    assert.ok(html.includes('workspace-notifications.js?v=20261124a') && html.includes('workspace-notifications.css?v=20261119d'), name);
  }
  const required = {
    'privacy.html': { 'public-pages.css': '20261202a' },
    'terminos-fundadores.html': { 'public-pages.css': '20261202a' },
    'index.html': { 'styles.css': '20261224d', 'i18n.js': '20261224c', 'app.js': '20261201a', 'recs.js': '20261201a', 'script.js': '18', 'hero-network.js': '2', 'node-request.js': '20261116a', 'node-request.css': '20261202a' , ...visit },
    'fundadores.html': { 'public-pages.css': '20261202a', 'styles.css': '20261215a', 'i18n.js': '20261224c', 'nav.js': '20261116a', 'locale.js': '20261009a', 'fundadores.js': '20261201a', 'fundadores.css': '20261201a' , ...visit },
    'opportunities.html': { 'catalog.css': '20261202a', 'i18n.js': '20261224a', 'catalog.js': '20261224a', ...pilot , ...visit },
    'messages.html': { 'member-workspace.css': '20261202a', 'messages.js': '20261128leave', 'messages-i18n.js': '20261130a', 'messages.css': '20261128dm' },
    'dashboard.html': { 'member-workspace.css': '20261202a', 'buc.js': '20261201a', 'i18n-dashboard.js': '20261224c', 'i18n.js': '20261202a', ...festival, 'fiiu-live.js': '20261123h', 'fiiu-hubs.js': '20261224d', 'news-feed.js': '20261216a', 'dashboard.js': '20261130a', 'dashboard.css': '20261130a', 'location-check.js': '20261116a', ...pilot , ...visit },
    'login.html': { 'i18n.js': '20261202a', 'auth.js': '20261216a', 'auth.css': '20261130a', 'recovery-i18n.js': '20261216a', ...visit },
    'reset-password.html': { 'i18n.js': '20261202a', 'recovery.css': '20261129a', 'recovery-i18n.js': '20261216a', 'password-recovery.js': '20261216a' },
    'payments.html': { 'public-pages.css': '20261202a', 'i18n-dashboard.js': '20261201a', 'i18n.js': '20261202a', 'founder-admission.js': '20261216a', 'payments.js': '20261216a', 'styles.css': '20261202b', ...pilot , ...visit },
    'profile.html': { 'member-workspace.css': '20261202a', 'i18n-dashboard.js': '20261201a', 'i18n.js': '20261202a', 'profile.js': '20261130a', 'styles.css': '20261202b', ...pilot , ...visit },
    'admin.html': { 'staff-workspace.css': '20261129a', 'admin-nav.js': '20261116a', 'admin-nav.css': '20261114a', 'i18n-dashboard.js': '20261224c', 'styles.css': '20261202b', 'admin.css': '20261202a', 'admin.js': '20261216a', 'founder-admission.js': '20261216a', 'training-admin.js': '20261201a', 'i18n.js': '20261202a', 'locale.css': '20261123h', 'locale.js': '20261009a', 'nav.js': '20261116a', 'script.js': '18' , ...visit },
    'admin-home.html': { 'staff-workspace.css': '20261129a', 'admin-home.css': '20261201b', 'admin-home.js': '20261117c', 'styles.css': '20261202b', 'admin.css': '20261202a', 'admin-nav.js': '20261116a', 'admin-nav.css': '20261114a', 'i18n.js': '20261202a', 'locale.css': '20261123h', 'locale.js': '20261009a', 'nav.js': '20261116a', 'script.js': '18', ...visit },
    'course.html': { 'public-pages.css': '20261202a', 'training-detail.css': '20261128u', 'buc.js': '20261201a', 'i18n.js': '20261202a', ...pilot, 'pilot.js': '20261224d', 'courses.js': '20261224a', 'training.js': '20261224a', 'courses.css': '20261202a', ...visit },
    'courses.html': { 'public-pages.css': '20261202a', 'buc.js': '20261201a', 'i18n.js': '20261202a', ...pilot, 'courses.js': '20261224a', 'training.js': '20261224a', 'courses.css': '20261202a', ...visit },
    'teaching.html': { 'staff-workspace.css': '20261129a', 'admin-nav.js': '20261116a', 'admin-nav.css': '20261114a', 'i18n.js': '20261202a', 'teaching.js': '20261130a', 'training-admin.js': '20261201a', ...pilot , ...visit },
    'accept-invitation.html': { 'accept-invitation.js': '20261216a', 'recovery.css': '20261129a', 'invitation-i18n.js': '20261216a' },
    'fiiu.html': { 'public-pages.css': '20261202a', 'styles.css': '20261202b', 'i18n.js': '20261202a', ...festival, 'fiiu-live.js': '20261123h', 'fiiu.js': '20261116a' , ...visit },
    'fiiu-admin.html': { 'staff-workspace.css': '20261129a', 'admin-nav.js': '20261116a', 'admin-nav.css': '20261114a', 'styles.css': '20261202b', 'i18n.js': '20261202a', ...festival, 'fiiu-admin.js': '20261117a' , ...visit },
    'fiiu-qr.html': { 'staff-workspace.css': '20261129a', 'i18n.js': '20261202a', ...festival, 'fiiu-qr.js': '20261116a' , ...visit },
    'fiiu-checkin.html': { 'staff-workspace.css': '20261129a', 'i18n.js': '20261202a', ...festival, 'fiiu-checkin.js': '20261116a' },
    'fiiu-talk.html': { 'public-pages.css': '20261202a', 'buc.js': '20261201a', 'i18n.js': '20261202a', ...festival, 'fiiu-talk.js': '20261224d', 'fiiu-talk.css': '20261020a' , ...visit },
    'fiiu-session.html': { 'public-pages.css': '20261202a', 'buc.js': '20261201a', 'i18n.js': '20261202a', ...festival, 'fiiu-talk.js': '20261224d', 'fiiu-talk.css': '20261020a' , ...visit },
    'organisers-only.html': { 'staff-workspace.css': '20261129a', 'i18n.js': '20261202a', ...festival },
    'community.html': { 'public-pages.css': '20261202a', 'styles.css': '20261202b', 'script.js': '18', 'i18n.js': '20261224a', ...festival, 'fiiu.css': '20261202b', 'fiiu-hubs.js': '20261224a', 'news-feed.js': '20261216a' , ...visit },
    'knowledge.html': { 'programme-hubs.js': '20261224c', 'styles.css': '20261202b', 'script.js': '18', 'i18n.js': '20261202a', 'fiiu.css': '20261224c', 'fiiu-ui.js': '20261216a', 'fiiu-hubs.js': '20261201b' , ...visit },
    'resources.html': { 'programme-hubs.js': '20261224c', 'buc.js': '20261201a', 'styles.css': '20261202b', 'script.js': '18', 'i18n.js': '20261224a', 'fiiu.css': '20261224c', 'fiiu-ui.js': '20261216a', 'fiiu-hubs.js': '20261201b' , ...visit },
  };
  for (const [page, assets] of Object.entries(required)) {
    for (const [asset, version] of Object.entries(assets)) {
      assert.match(pages[page], new RegExp(`(?:src|href)="${asset.replace('.', '\\.')}\\?v=${version}"`), `${page} must load the new ${asset} cache key`);
    }
  }
  // The console inserts the globe scripts itself, as the network band nears; their cache keys live in dashboard.js.
  assert.match(readFileSync(path.join(ROOT, 'web', 'scripts', 'dashboard.js'), 'utf8'), /'globe\.js\?v=20261123h'/, 'dashboard.js must load the new globe.js cache key');
  assert.match(readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^supabase\/\.branches\/$/m);
});

test('CI uses immutable action revisions and supports pre-main validation refs', () => {
  const workflow = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(workflow, /actions\/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5/);
  assert.match(workflow, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.doesNotMatch(workflow, /uses:\s+actions\/(checkout|setup-node)@v\d+/);
  assert.match(workflow, /release-validation-\*/);
  assert.match(workflow, /npm audit --audit-level=low/);
});

test('release tree excludes internal process artifacts and unused integration placeholders', () => {
  const publicDocs = [
    readFileSync(path.join(ROOT, '.env.example'), 'utf8'),
    readFileSync(path.join(ROOT, 'README.md'), 'utf8'),
    readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(publicDocs, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
  assert.doesNotMatch(publicDocs, /LINKEDIN_CLIENT_(ID|SECRET)/);
});

/* A page and the script that drives it are edited independently, and a removed
   element leaves no trace in the JS. Deleting one <p> in 15916ec took the whole
   globe detail panel down, because its guard demanded an element that no longer
   existed and showPlace() became a silent no-op. */
test('every element a script looks up exists on a page that loads the script', () => {
  const pagesDir = path.join(ROOT, 'web', 'pages');
  const idsOnPage = new Map();
  const pagesForScript = new Map();
  for (const page of readdirSync(pagesDir).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(path.join(pagesDir, page), 'utf8');
    idsOnPage.set(page, new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])));
    for (const m of html.matchAll(/<script[^>]+src="([^"?]+)/g)) {
      const script = m[1].replace(/^\.?\//, '');
      if (!pagesForScript.has(script)) pagesForScript.set(script, []);
      pagesForScript.get(script).push(page);
    }
  }
  assert.ok(pagesForScript.size >= 10, 'expected every page to declare its scripts');

  const dangling = [];
  for (const [script, pages] of pagesForScript) {
    const js = readFileSync(path.join(ROOT, 'web', 'scripts', script), 'utf8');
    const referenced = new Set([
      ...[...js.matchAll(/getElementById\(\s*'([^']+)'/g)].map((m) => m[1]),
      ...[...js.matchAll(/\bbyId\(\s*'([^']+)'/g)].map((m) => m[1]),
      ...[...js.matchAll(/querySelector\(\s*'#([A-Za-z0-9_-]+)'/g)].map((m) => m[1]),
    ]);
    const createdIds = new Set([...js.matchAll(/\.id\s*=\s*['"]([^'"]+)['"]/g)].map(m=>m[1]));
    for (const id of referenced) {
      if (!createdIds.has(id) && !pages.some((page) => idsOnPage.get(page).has(id))) dangling.push(`${script} -> #${id}`);
    }
  }
  assert.deepEqual(dangling, [], `scripts reference ids no page they load on defines:\n${dangling.join('\n')}`);
});

test('every translation key a script asks for resolves in all three languages', () => {
  const src = readFileSync(path.join(ROOT, 'web', 'scripts', 'i18n.js'), 'utf8');
  const dictionary = (name) => {
    const start = src.indexOf(`const ${name} = {`);
    assert.notEqual(start, -1, `${name} dictionary is missing`);
    let depth = 0;
    let end = start;
    for (let i = src.indexOf('{', start); i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') { depth -= 1; if (!depth) { end = i; break; } }
    }
    const body = src.slice(start, end + 1);
    return new Set([
      ...[...body.matchAll(/(?:^|[,\n])\s*'([^']+)':/gm)].map((m) => m[1]),
      ...[...body.matchAll(/(?:^|[,\n])\s*([A-Za-z_$][\w$]*):/gm)].map((m) => m[1]),
    ]);
  };
  // The console's own strings are in i18n-dashboard.js (tests/i18n-split.test.js checks each page loads what it uses).
  const consoleContext = { window: {} };
  runInNewContext(readFileSync(path.join(ROOT, 'web', 'scripts', 'i18n-dashboard.js'), 'utf8'), consoleContext);
  const consoleStrings = consoleContext.window.NODAL_I18N_DASH;
  // English is DASH_EN and the console's English, plus whatever the pages carry in data-i18n
  const english = new Set([...dictionary('DASH_EN'), ...Object.keys(consoleStrings.en)]);
  const fromMarkup = [];
  const homePages = new Set();
  const pagesForScript = new Map();
  for (const page of readdirSync(path.join(ROOT, 'web', 'pages')).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(path.join(ROOT, 'web', 'pages', page), 'utf8');
    if (/<body[^>]+data-page="home"/.test(html)) homePages.add(page);
    for (const m of html.matchAll(/<script[^>]+src="([^"?]+)/g)) {
      const script = m[1].replace(/^\.?\//, '');
      if (!pagesForScript.has(script)) pagesForScript.set(script, []);
      pagesForScript.get(script).push(page);
    }
    for (const m of html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)) {
      english.add(m[1]);
      fromMarkup.push([m[1], page]);
    }
  }
  const spanish = new Set([...dictionary('ES'), ...dictionary('DASH_ES'), ...Object.keys(consoleStrings.es)]);
  const portuguese = new Set([...dictionary('PT'), ...dictionary('DASH_PT'), ...Object.keys(consoleStrings.pt)]);

  const homeSpanish = dictionary('HOME_ES');
  const homePortuguese = dictionary('HOME_PT');
  const translated = (key, page, base, home) => base.has(key) || (homePages.has(page) && home.has(key));
  const missing = [];
  const fiiuContext={window:{},document:{documentElement:{},querySelectorAll:()=>[]}};
  runInNewContext(readFileSync(path.join(ROOT,'web/scripts/fiiu-ui.js'),'utf8'),fiiuContext);
  const fiiuRows=fiiuContext.window.Fiiu.rows;
  for(const [key,values]of Object.entries(fiiuRows))assert.ok(values.length===3&&values.every(v=>typeof v==='string'&&v.trim()),`festival key ${key} must have all three languages`);
  /* A festival page may keep its own strings, merged into the shared rows at the top of its script (Object.assign(rows,{…}) or
     Object.assign(Fiiu.rows,{…})). Its script resolves against the shared rows plus those, and each of them needs all three languages too.
     Only the literals are evaluated, cut out by a brace scan that skips strings and comments, since running the page would need a whole DOM. */
  const festivalRows=(file,js)=>{
    const local={};
    for(const m of js.matchAll(/Object\.assign\(\s*(?:strings|rows|Fiiu\.rows)\s*,\s*\{/g)){
      const from=m.index+m[0].length-1;let depth=0,quote='',i=from;
      for(;i<js.length;i++){
        const c=js[i];
        if(quote){if(c==='\\')i++;else if(c===quote)quote='';}
        else if(c==='/'&&js[i+1]==='/')i=js.indexOf('\n',i);else if(c==='/'&&js[i+1]==='*')i=js.indexOf('*/',i)+1;
        else if(`'"\``.includes(c))quote=c;else if(c==='{')depth++;else if(c==='}'&&--depth===0)break;
      }
      Object.assign(local,runInNewContext('('+js.slice(from,i+1)+')'));
    }
    for(const [key,values]of Object.entries(local))assert.ok(Array.isArray(values)&&values.length===3&&values.every(v=>typeof v==='string'&&v.trim()),`${file}: festival key ${key} must have all three languages`);
    return {...fiiuRows,...local};
  };
  const pilotContext={window:{}};
  runInNewContext(readFileSync(path.join(ROOT,'web/scripts/pilot-i18n.js'),'utf8'),pilotContext);
  const pilotRows=pilotContext.window.pilotI18n.rows;
  for(const [key,values]of Object.entries(pilotRows))assert.ok(values.length===3&&values.every(v=>typeof v==='string'&&v.trim()),`pilot key ${key} must have all three languages`);
  const messagesContext = { window: {} };
  runInNewContext(readFileSync(path.join(ROOT, 'web/scripts/messages-i18n.js'), 'utf8'), messagesContext);
  const messageRows = messagesContext.window.nodalMessagesText;
  for (const [key, values] of Object.entries(messageRows)) {
    assert.ok(values.length === 3 && values.every(value => typeof value === 'string' && value.trim()), `workspace key ${key}`);
  }
  const notificationSource = readFileSync(path.join(ROOT, 'web/scripts/workspace-notifications.js'), 'utf8');
  const notificationDictionary = notificationSource.match(/const words = (\{[\s\S]*?\n  \});/);
  assert.ok(notificationDictionary, 'notification translations are present');
  const notificationRows = runInNewContext('(' + notificationDictionary[1] + ')');
  for (const [key, values] of Object.entries(notificationRows)) {
    assert.ok(values.length === 3 && values.every(value => typeof value === 'string' && value.trim()), `notification key ${key}`);
  }
  const messagesPage = readFileSync(path.join(ROOT, 'web/pages/messages.html'), 'utf8');
  for (const match of messagesPage.matchAll(/data-msg="([^"]+)"/g)) assert.ok(messageRows[match[1]], match[1]);
  const invitationContext={window:{},document:{documentElement:{},querySelectorAll:()=>[],querySelector:()=>null},localStorage:{getItem:()=>null}};
  runInNewContext(readFileSync(path.join(ROOT,'web/scripts/invitation-i18n.js'),'utf8'),invitationContext);
  const invitationRows=invitationContext.window.nodalInvitationI18n.rows;
  for(const [key,values]of Object.entries(invitationRows))assert.ok(values.length===3&&values.every(v=>typeof v==='string'&&v.trim()),`invitation key ${key} must have all three languages`);
  const invitationMarkup=readFileSync(path.join(ROOT,'web/pages/accept-invitation.html'),'utf8');
  for(const match of invitationMarkup.matchAll(/data-invitation-text="([^"]+)"/g))assert.ok(invitationRows[match[1]],`invitation markup key ${match[1]} must resolve`);
  /* A key that only ever appears as data-i18n takes its English from the page
     itself, so it needs no DASH_EN entry — and that is exactly what used to
     hide it from this check. Absent from ES or PT it does not fail loudly:
     apply() falls back to English, and the Spanish and Portuguese pages
     silently render English text. */
  for (const [key, page] of fromMarkup) {
    if (!translated(key, page, spanish, homeSpanish)) missing.push(`${page}: '${key}' is missing from Spanish`);
    if (!translated(key, page, portuguese, homePortuguese)) missing.push(`${page}: '${key}' is missing from Portuguese`);
  }
  for (const file of readdirSync(path.join(ROOT, 'web', 'scripts')).filter((f) => f.endsWith('.js'))) {
    const js = readFileSync(path.join(ROOT, 'web', 'scripts', file), 'utf8');
    const festival=file.startsWith('fiiu')?festivalRows(file,js):null;
    for (const m of js.matchAll(/\bt\(\s*'([^']+)'/g)) {
      const key = m[1];
      if (file === 'messages.js') {
        if (!messageRows[key]) missing.push(`${file}: '${key}' is missing from workspace translations`);
        continue;
      }
      if (file === 'workspace-notifications.js') {
        if (!notificationRows[key]) missing.push(`${file}: '${key}' is missing from notification translations`);
        continue;
      }
      if(festival){
        if(!festival[key])missing.push(`${file}: '${key}' is missing from festival translations`);
        continue;
      }
      if(['invitation-i18n.js','accept-invitation.js'].includes(file)){
        if(!invitationRows[key])missing.push(`${file}: '${key}' is missing from invitation translations`);
        continue;
      }
      if(['courses.js','teaching.js','pilot.js'].includes(file)){
        if(!pilotRows[key])missing.push(`${file}: '${key}' is missing from pilot translations`);
        continue;
      }
      // a key absent from English renders as the raw key; the others fall back
      if (!english.has(key)) missing.push(`${file}: '${key}' has no English text`);
      // A homepage override must never hide a missing translation on another consumer.
      for (const page of pagesForScript.get(file) || [null]) {
        if (!translated(key, page, spanish, homeSpanish)) missing.push(`${file} (${page || 'shared'}): '${key}' is missing from Spanish`);
        if (!translated(key, page, portuguese, homePortuguese)) missing.push(`${file} (${page || 'shared'}): '${key}' is missing from Portuguese`);
      }
    }
  }
  assert.deepEqual(missing, [], `untranslated keys:\n${missing.join('\n')}`);
});

test('the committed coastline carries islands, lakes and usable precision', () => {
  const source = readFileSync(path.join(ROOT, 'web', 'scripts', 'coastline.js'), 'utf8');
  const match = source.match(/window\.NODAL_COASTLINE = '([^']*)'/);
  assert.ok(match, 'coastline.js must assign a single quoted string');
  const polygons = match[1].split(';').filter(Boolean);

  assert.ok(polygons.length > 600, `expected the finer set to keep far more land, got ${polygons.length}`);
  assert.ok(polygons.some((p) => p.includes('|')), 'at least one polygon must carry a lake as an interior ring');

  const coords = match[1].split(/[;| ]/).filter(Boolean);
  assert.ok(coords.every((pair) => /^-?\d+(\.\d{1,2})?,-?\d+(\.\d{1,2})?$/.test(pair)),
    'every point is lon,lat with at most 2 decimals');
  // 1 decimal is an 11km grid — coarser than the 0.08 tolerance, which would
  // round the finer simplification straight back off
  assert.ok(coords.some((pair) => /\.\d{2},|,-?\d+\.\d{2}/.test(pair)),
    'coordinates must actually use the second decimal');

  for (const polygon of polygons) {
    for (const ring of polygon.split('|')) {
      assert.ok(ring.split(' ').length >= 4, 'every ring keeps at least 4 points');
    }
  }
});

/* A new client script has to be listed in four places or it 404s in
   production while working perfectly in dev. Nothing caught that before. */
test('every script a page loads is registered everywhere it must be', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const scriptHeader = vercel.headers.find((h) => h.source.endsWith('.js'));
  assert.ok(scriptHeader, 'vercel.json must set caching headers for scripts');

  const allowList = serverSource.slice(
    serverSource.indexOf('const STATIC_SCRIPTS'),
    serverSource.indexOf('const STATIC_STYLES'),
  );

  const loaded = new Set();
  for (const page of readdirSync(path.join(ROOT, 'web', 'pages')).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(path.join(ROOT, 'web', 'pages', page), 'utf8');
    for (const m of html.matchAll(/<script[^>]+src="([^"?]+)/g)) loaded.add(m[1].replace(/^\.?\//, ''));
  }
  assert.ok(loaded.size >= 11);

  const missing = [];
  for (const script of loaded) {
    if (!allowList.includes(`'${script}'`)) missing.push(`${script}: server.js STATIC_SCRIPTS`);
    if (!buildSource.includes(`'${script}'`)) missing.push(`${script}: build-static.js`);
    if (!new RegExp(scriptHeader.source).test(`/${script}`)) missing.push(`${script}: vercel.json headers`);
  }
  assert.deepEqual(missing, [], `scripts missing from a registration list:\n${missing.join('\n')}`);
});

test('public catalog assets are served, built, cached, and deployment-covered', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

  assert.ok(existsSync(path.join(ROOT, 'web', 'pages', 'opportunities.html')));
  assert.match(serverSource, /STATIC_PAGES[^\n]*'opportunities\.html'/);
  assert.match(serverSource, /STATIC_SCRIPTS[^\n]*'catalog\.js'/);
  assert.match(serverSource, /STATIC_STYLES[^\n]*'catalog\.css'/);
  assert.match(buildSource, /'opportunities\.html'/);
  assert.match(buildSource, /'catalog\.js'/);
  assert.match(buildSource, /'catalog\.css'/);
  assert.ok(vercel.headers.some((route) => new RegExp(route.source).test('/catalog.js')));
  assert.ok(vercel.headers.some((route) => new RegExp(route.source).test('/catalog.css')));
});

// The landing page's organisations window: its script and stylesheet are served, built and cached like the page's others.
test('the organisations request window ships its script and stylesheet everywhere the landing page does', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const list = (source, name) => source.match(new RegExp(`const ${name} = (?:new Set\\()?\\[([^\\]]*)\\]`))?.[1] || '';
  const merged = (url) => Object.fromEntries(vercel.headers.filter((r) => new RegExp(`^${r.source}$`).test(url)).flatMap((r) => r.headers.map(({ key, value }) => [key, value])));
  for (const [file, lists, like] of [['node-request.js', 'STATIC_SCRIPTS', '/app.js'], ['node-request.css', 'STATIC_STYLES', '/styles.css']]) {
    assert.ok(existsSync(path.join(ROOT, 'web', file.endsWith('.js') ? 'scripts' : 'styles', file)), `${file} is missing`);
    assert.ok(list(serverSource, lists).includes(`'${file}'`), `${file}: server.js ${lists}`);
    assert.ok(list(buildSource, lists).includes(`'${file}'`), `${file}: build-static.js ${lists}`);
    assert.deepEqual(merged(`/${file}`), merged(like), `${file}: vercel.json headers as ${like}`);
  }
});

test('protected catalog administration crosses every serving and build boundary', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

  for (const relative of [
    ['pages', 'admin.html'],
    ['scripts', 'admin.js'],
    ['styles', 'admin.css'],
  ]) assert.ok(existsSync(path.join(ROOT, 'web', ...relative)), `${relative.at(-1)} is missing`);

  assert.match(serverSource, /STATIC_PAGES[^\n]*'admin\.html'/);
  assert.match(serverSource, /STATIC_SCRIPTS[^\n]*'admin\.js'/);
  assert.match(serverSource, /STATIC_STYLES[^\n]*'admin\.css'/);
  assert.match(buildSource, /SERVER_PAGES[^\n]*'admin\.html'/);
  assert.doesNotMatch(buildSource, /STATIC_PAGES[^\n]*'admin\.html'/,
    'copying protected HTML to public would let Vercel filesystem routing bypass server authorization');
  assert.match(buildSource, /STATIC_SCRIPTS[\s\S]*'admin\.js'/);
  assert.match(buildSource, /STATIC_STYLES[^\n]*'admin\.css'/);
  assert.ok(vercel.headers.some((route) => new RegExp(route.source).test('/admin.js')));
  assert.ok(vercel.headers.some((route) => new RegExp(route.source).test('/admin.css')));
  const page = vercel.headers.find((route) => new RegExp(`^${route.source}$`).test('/admin.html'));
  assert.ok(page, 'admin page needs an explicit cache and security policy');
  assert.ok(page.headers.some((header) => header.key === 'Cache-Control' && header.value === 'no-store'));
  assert.match(serverSource, /\['\/admin\.html','\/teaching\.html','\/fiiu-admin\.html','\/fiiu-qr\.html','\/admin-home\.html'\]\.includes\(canonical\)[\s\S]*administrator access required/);
});

test('the admin home is served, built, cached and gated like the desk', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const list = (source, name) => source.match(new RegExp(`const ${name} = (?:new Set\\()?\\[([^\\]]*)\\]`))?.[1] || '';
  const merged = (url) => Object.fromEntries(vercel.headers.filter((r) => new RegExp(`^${r.source}$`).test(url)).flatMap((r) => r.headers.map(({ key, value }) => [key, value])));
  for (const [file, lists, like] of [['admin-home.js', 'STATIC_SCRIPTS', '/admin.js'], ['admin-home.css', 'STATIC_STYLES', '/admin.css']]) {
    assert.ok(existsSync(path.join(ROOT, 'web', file.endsWith('.js') ? 'scripts' : 'styles', file)), `${file} is missing`);
    assert.ok(list(serverSource, lists).includes(`'${file}'`), `${file}: server.js ${lists}`);
    assert.ok(list(buildSource, lists).includes(`'${file}'`), `${file}: build-static.js ${lists}`);
    assert.deepEqual(merged(`/${file}`), merged(like), `${file}: vercel.json headers as ${like}`);
  }
  assert.ok(list(serverSource, 'STATIC_PAGES').includes("'admin-home.html'"));
  assert.ok(list(buildSource, 'SERVER_PAGES').includes("'admin-home.html'"));
  assert.ok(!list(buildSource, 'STATIC_PAGES').includes("'admin-home.html'"), 'protected HTML is never copied to public');
  assert.match(serverSource, /PRIVATE_PAGES = new Set\([^\n]*'\/admin-home\.html'/);
  const headers = merged('/admin-home.html');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.match(headers['X-Robots-Tag'] || '', /noindex/);
});

test('festival organiser and check-in pages cross every serving and build boundary', () => {
  const serverSource = readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const buildSource = readFileSync(path.join(ROOT, 'scripts', 'build-static.js'), 'utf8');
  const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const list = (source, name) => source.match(new RegExp(`const ${name} = (?:new Set\\()?\\[([^\\]]*)\\]`))?.[1] || '';

  for (const page of ['fiiu-admin.html', 'fiiu-qr.html', 'fiiu-checkin.html', 'fiiu-talk.html', 'fiiu-session.html', 'organisers-only.html']) {
    assert.ok(existsSync(path.join(ROOT, 'web', 'pages', page)), `${page} is missing`);
    assert.ok(list(serverSource, 'STATIC_PAGES').includes(`'${page}'`), `${page}: server.js STATIC_PAGES`);
    assert.ok(list(buildSource, 'SERVER_PAGES').includes(`'${page}'`), `${page}: build-static.js SERVER_PAGES`);
    assert.ok(!list(buildSource, 'STATIC_PAGES').includes(`'${page}'`),
      `${page} must never be copied to public, where Vercel filesystem routing would bypass server authorization`);
    // Every matching rule applies, a later one overriding an earlier one's key.
    const headers = Object.fromEntries(vercel.headers.filter((r) => new RegExp(`^${r.source}$`).test(`/${page}`)).flatMap((r) => r.headers.map(({ key, value }) => [key, value])));
    // Never stored, so Back after signing out cannot restore a copy (tests/page-csp.test.js).
    assert.equal(headers['Cache-Control'], 'no-store', page);
    assert.match(headers['X-Robots-Tag'] || '', /noindex/, `${page}: noindex`);
    assert.equal(headers['Cross-Origin-Resource-Policy'], 'same-origin', page);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff', page);
  }
  // Signed-out visitors of organiser pages are sent to sign-in; members never reach organiser HTML.
  for (const page of ['/fiiu-admin.html', '/fiiu-qr.html']) {
    assert.ok(list(serverSource, 'PRIVATE_PAGES').includes(`'${page}'`), `${page}: PRIVATE_PAGES`);
  }
  // The check-in page loads signed out, so a scan explains itself before asking for sign-in (its API needs a session).
  for (const page of ['/organisers-only.html', '/fiiu-checkin.html', '/fiiu-talk.html']) assert.ok(!list(serverSource, 'PRIVATE_PAGES').includes(`'${page}'`), page);
  // Members get the organisers-only page, with 403, in place of every staff page (tests/fiiu.test.js checks which pages).
  assert.match(serverSource, /\['GET','HEAD'\]\.includes\(req\.method\)\) \{ await serveStatic\(req, res, '\/organisers-only\.html', pilotMode, \{ status: 403 \}\)/);
  assert.match(serverSource, /safeNext\(canonical \+ url\.search\)/);
  for (const script of ['fiiu-checkin.js', 'fiiu-qr.js', 'fiiu-talk.js', 'news-feed.js']) {
    assert.ok(existsSync(path.join(ROOT, 'web', 'scripts', script)), `${script} is missing`);
    assert.ok(list(serverSource, 'STATIC_SCRIPTS').includes(`'${script}'`), `${script}: server.js STATIC_SCRIPTS`);
    assert.ok(buildSource.includes(`'${script}'`), `${script}: build-static.js`);
    assert.ok(vercel.headers.some((r) => new RegExp(`^${r.source}$`).test(`/${script}`)), `${script}: vercel.json headers`);
  }
  // The organisers-only page is served in place of organiser pages, so it must carry no organiser script or data.
  const blocked = readFileSync(path.join(ROOT, 'web', 'pages', 'organisers-only.html'), 'utf8');
  assert.match(blocked, /data-fiiu-text="organisersOnly"/);
  assert.doesNotMatch(blocked, /fiiu-admin\.js|fiiu-qr\.js|\/api\/admin/);
});

test('pilot pages stay behind authentication while course assets are delivered statically',()=>{
  const build=readFileSync(path.join(ROOT,'scripts/build-static.js'),'utf8');
  const config=JSON.parse(readFileSync(path.join(ROOT,'vercel.json'),'utf8'));
  for(const name of ['courses','course','teaching']){
    assert.match(build,new RegExp(`SERVER_PAGES[^\\n]*'${name}\\.html'`));
    assert.doesNotMatch(build,new RegExp(`const STATIC_PAGES[^\\n]*'${name}\\.html'`));
    const route=config.headers.find(r=>new RegExp(`^${r.source}$`).test(`/${name}.html`));
    assert.ok(route?.headers.some(h=>h.key==='Cache-Control'&&h.value==='no-store'));
  }
  for(const file of ['courses.js','teaching.js','pilot.js','pilot-i18n.js','courses.css']){
    assert.ok(build.includes(`'${file}'`));
    assert.ok(config.headers.some(r=>new RegExp(`^${r.source}$`).test('/'+file)));
  }
});

test("DEPLOYMENT.md's release checklist names the newest migration", () => {
  const newest = readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).sort().at(-1);
  const deployment = readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8');
  const steps = deployment.slice(deployment.indexOf('## Production Deployment Steps'));
  const apply = steps.slice(steps.indexOf('\n2. '), steps.indexOf('\n3. ')).replace(/\s+/g, ' ');
  assert.ok(apply.includes(`most recently \`${newest}\``), apply);
  assert.ok(deployment.includes(`supabase/migrations/${newest}`), 'a release section applies it');
});
