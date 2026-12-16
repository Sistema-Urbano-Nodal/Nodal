import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/server.js';
import { createDatabase } from '../server/db.js';
import { createRepository } from '../server/repository.js';
import { sessionCookie, weakNewPassword } from '../server/auth.js';
import { diagnosticMessage, scrub } from '../server/error-report.js';
import { createSupabaseClients, createSupabaseRepository, resolveSupabaseEnv } from '../server/supabase.js';

const env = {
  VERCEL: '1',
  PUBLIC_BASE_URL: 'https://nodal.example',
  NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'public-fixture',
  SUPABASE_SECRET_KEY: 'private-fixture',
};

test('legacy Supabase keys respect their configured roles and project URLs contain only an origin', () => {
  const jwt = role => ['header', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'fixture'].join('.');
  const good = { ...env, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: jwt('anon'), SUPABASE_SECRET_KEY: jwt('service_role') };
  assert.doesNotThrow(() => createSupabaseClients({ env: good }));
  for (const patch of [
    { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: jwt('service_role') },
    { SUPABASE_SECRET_KEY: jwt('anon') },
    { SUPABASE_SECRET_KEY: jwt('authenticated') },
    { SUPABASE_SECRET_KEY: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://user:fixture@project.supabase.test' },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test/?key=fixture' },
    { NEXT_PUBLIC_SUPABASE_URL: 'ftp://localhost' },
  ]) assert.throws(() => resolveSupabaseEnv({ ...env, ...patch }, { requireServer: true }), error =>
    /supabase/i.test(error.message) && !error.message.includes('fixture'));
});

test('hosted cookies require HTTPS even without NODE_ENV and Supabase requests stay at the configured destination', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([new URL(url).origin, options.redirect]);
    return Response.json([]);
  };
  const clients = createSupabaseClients({ env, fetchImpl });
  await clients.admin.rest('profiles');
  await clients.browser.auth('/user');
  const repo = createSupabaseRepository({ env, fetchImpl });
  const recovery = await repo.requestPasswordRecovery({ email: 'test@example.test', req: { headers: {} } });
  assert.equal(recovery.status, 202);
  assert.deepEqual(calls, Array(3).fill([env.NEXT_PUBLIC_SUPABASE_URL, 'error']));
  for (const cookie of [sessionCookie('test', { env }), ...recovery.cookies]) {
    assert.match(cookie, /; Secure/);
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
  }
});

test('sensitive diagnostics omit provider detail, private settings, cookies and line breaks', () => {
  const error = Object.assign(new Error('private submitted text'), { status: 400, expose: false, code: '22P02' });
  assert.equal(diagnosticMessage(error), 'Upstream 400 22P02');
  for (const text of ['{"password":"private text"}', 'Cookie: nodal_session=private', 'Authorization: Basic private',
    'apikey: private', 'tokenHash=private', 'SUPABASE_SECRET_KEY=private', 'webhook whsec_private', 'refresh_token=private']) {
    assert.doesNotMatch(scrub(text), /private/);
  }
  assert.doesNotMatch(scrub('one\r\ntwo'), /[\r\n]/);
});

test('catalog location punctuation stays literal and cannot change publication or visibility filters', async () => {
  let query;
  const repo = createSupabaseRepository({ env, fetchImpl: async url => {
    query = new URL(url).searchParams;
    return Response.json([{ id: 'item-1', location: 'Lima' }]);
  } });
  const { items } = await repo.listCatalogItems({ location: 'Lima (A)*_100% & Norte', state: 'all' });
  assert.equal(query.get('location'), 'imatch.Lima \\(A\\)\\*_100% & Norte');
  assert.equal(query.get('visibility'), 'eq.public');
  assert.equal(query.get('status'), 'eq.published');
  assert.deepEqual(items, []);
});

async function authFixture(t) {
  const db = createDatabase({ filename: ':memory:' });
  const repository = createRepository({ db });
  const calls = [];
  for (const method of ['signup', 'login', 'completeCourseInvitation', 'completePasswordRecovery']) {
    repository[method] = async () => {
      calls.push(method);
      return { status: 200, cookies: [], user: { id: 'member' } };
    };
  }
  const server = createApp({ repository });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (path, password, headers = {}) => fetch(origin + '/api/auth/' + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ password, email: 'member@example.test', fullName: 'Test Member', tokenHash: 'a'.repeat(48), code: 'one-use-code' }),
  });
  return { post, calls, origin };
}

test('new-password screening protects all three entry points before spending links, and never rejects an existing login', async t => {
  const { post, calls } = await authFixture(t);
  for (const value of ['Contraseña2027!', 'senha1234', 'Nodal2027', '12345678', '        ']) assert.ok(weakNewPassword(value));
  const paths = [['signup', 'weak_password'], ['recovery/complete', 'recovery_password_weak'], ['course-invitation/complete', 'invitation_password_weak']];
  for (const [path, code] of paths) {
    const res = await post(path, 'Password123!');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, code);
    assert.equal(res.headers.has('set-cookie'), false);
  }
  assert.deepEqual(calls, []);
  assert.equal((await post('login', 'Password123!')).status, 200);
  for (const [path] of paths) assert.equal((await post(path, 'rivers crossing four cities')).status, 200);
  assert.deepEqual(calls, ['login', 'signup', 'completePasswordRecovery', 'completeCourseInvitation']);
});

test('JSON writes validate the full origin and media type, including behind a trusted HTTPS proxy', async t => {
  const previous = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = 'true';
  t.after(() => { if (previous === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = previous; });
  const { post, calls, origin } = await authFixture(t);
  const secure = origin.replace('http:', 'https:');
  const login = headers => post('login', 'test-password', headers);
  assert.equal((await login({ Origin: secure })).status, 403);
  assert.equal((await login({ Origin: origin + '/path' })).status, 403);
  assert.equal((await login({ 'x-forwarded-proto': 'https' })).status, 403);
  assert.equal((await login({ 'Content-Type': 'application/json-extra' })).status, 415);
  assert.deepEqual(calls, []);
  assert.equal((await login({ Origin: secure, 'x-forwarded-proto': 'https', 'Content-Type': 'Application/JSON; charset=utf-8' })).status, 200);
});
