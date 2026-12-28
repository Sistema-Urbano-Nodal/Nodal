import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createSupabaseRepository } from '../server/supabase.js';
import { createApp } from '../server/server.js';

/* Sign-in with Google goes through Supabase Auth with PKCE, and the server holds both ends: the browser never sees a
   token. These tests stand in for the provider; nothing here reaches Google or Supabase. */

const SUPABASE = 'https://project.supabase.co';
const USER = '00000000-0000-4000-8000-000000000001';
const hosted = {
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'public-test-key',
  SUPABASE_SECRET_KEY: 'server-test-key',
  PUBLIC_BASE_URL: 'https://nodal.example',
  NODE_ENV: 'production',
};
const response = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
const sha = value => createHash('sha256').update(value).digest('base64url');
const b64 = value => Buffer.from(value).toString('base64url');

function memberRow(overrides = {}) {
  return {
    id: USER, full_name: 'Ana Quispe', preferred_name: 'Ana', email: 'ana@example.test', public_role: 'Member',
    account_status: 'active', created_at: '2026-07-01T00:00:00.000Z', updated_at: '2026-07-01T00:00:00.000Z', ...overrides,
  };
}

/* A stand-in for Supabase Auth and the two profile tables. `member` is the NODAL profile the account already has, or
   null for a first sign-in. The challenge it checks is the one the browser was sent to the provider with. */
function provider({ env = hosted, member = memberRow(), user = {}, claims = {}, tokenStatus = 0, tokenThrows = false, profileStatus = 0 } = {}) {
  const calls = [];
  const writes = [];
  const state = { profile: member, preferences: member ? { user_id: USER, visibility: {}, notification_preferences: {}, data_consent: {} } : null };
  let challenge = null;
  let used = false;
  const now = Math.floor(Date.now() / 1000);
  const authUser = {
    id: USER,
    email: 'ana@example.test',
    email_confirmed_at: '2026-12-01T00:00:00.000Z',
    app_metadata: { provider: 'google', providers: ['google'] },
    user_metadata: {
      full_name: 'Ana Quispe', name: 'Ana Quispe', email: 'ana@example.test', email_verified: true,
      avatar_url: 'https://lh3.googleusercontent.com/a/picture', picture: 'https://lh3.googleusercontent.com/a/picture',
    },
    ...user,
  };
  const token = ['header', b64(JSON.stringify({
    sub: USER, iss: SUPABASE + '/auth/v1', aud: 'authenticated', exp: now + 3600, amr: [{ method: 'oauth', timestamp: now }], ...claims,
  })), 'provider-signature'].join('.');
  const fetchImpl = async (raw, options = {}) => {
    const url = new URL(raw);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, method, body, options });
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'pkce');
      if (tokenThrows) throw new TypeError('fetch failed');
      if (tokenStatus) return response({ msg: 'private provider detail' }, tokenStatus);
      if (used || body.auth_code !== 'one-use-code' || sha(body.code_verifier) !== challenge) {
        return response({ error_code: 'bad_code_verifier', msg: 'private provider detail' }, 400);
      }
      used = true;
      return response({
        access_token: token, refresh_token: 'refresh-from-provider', expires_in: 3600, token_type: 'bearer',
        provider_token: 'google-access-token', provider_refresh_token: 'google-refresh-token', user: authUser,
      });
    }
    if (url.pathname === '/auth/v1/logout') return response(null, 204);
    const table = url.pathname.replace('/rest/v1/', '');
    if (method === 'GET' && table === 'profiles') {
      if (profileStatus) return response({ message: 'private database detail' }, profileStatus);
      return response(state.profile ? [state.profile] : []);
    }
    if (method === 'GET' && table === 'profile_preferences') return response(state.preferences ? [state.preferences] : []);
    if (method === 'GET' && table === 'onboarding_responses') return response([]);
    if (method === 'POST' && table === 'profiles') {
      writes.push({ table, row: body[0] });
      state.profile = memberRow(body[0]);
      return response([]);
    }
    if (method === 'POST' && table === 'profile_preferences') {
      writes.push({ table, row: body[0] });
      state.preferences = body[0];
      return response([]);
    }
    throw new Error(`unexpected provider call: ${method} ${url.pathname}`);
  };
  const repo = createSupabaseRepository({ env, fetchImpl });
  return {
    calls, writes, repo, token, env,
    // The browser's part: start the flow, keep the cookie, and tell the provider which challenge it was sent with.
    start(options = { next: '/dashboard.html', lang: 'es' }) {
      const started = repo.startGoogleSignIn(options);
      challenge = new URL(started.location).searchParams.get('code_challenge');
      return { ...started, cookie: started.cookies[0].split(';')[0] };
    },
    // What the provider keeps between the two halves when the flow is driven through the routes.
    remember(value) { challenge = value; },
    count: pathname => calls.filter(call => call.url.pathname === pathname).length,
  };
}
const req = cookie => ({ headers: { cookie } });
const sessionCookieNames = cookies => cookies.filter(cookie => !cookie.includes('Max-Age=0')).map(cookie => cookie.split('=')[0]);

test('starting a Google sign-in asks the provider nothing and sends the browser there with a challenge only this browser can answer', () => {
  const p = provider();
  const started = p.repo.startGoogleSignIn({ next: '/fiiu.html?day=2', lang: 'pt' });
  assert.equal(started.status, 302);
  assert.equal(started.origin, 'https://nodal.example');
  const location = new URL(started.location);
  assert.equal(location.origin + location.pathname, SUPABASE + '/auth/v1/authorize');
  assert.deepEqual([...location.searchParams.keys()].sort(), ['code_challenge', 'code_challenge_method', 'prompt', 'provider', 'redirect_to']);
  assert.equal(location.searchParams.get('provider'), 'google');
  // A fixed address on the configured site: never the Host header, a referrer, or anything a caller sent.
  assert.equal(location.searchParams.get('redirect_to'), 'https://nodal.example/api/auth/google/callback');
  assert.equal(location.searchParams.get('code_challenge_method'), 's256');
  assert.equal(location.searchParams.get('prompt'), 'select_account');

  assert.equal(started.cookies.length, 1);
  const [pair, ...attributes] = started.cookies[0].split('; ');
  // On HTTPS the name carries __Host-, which needs Path=/ and Secure and which a sibling host cannot set.
  assert.deepEqual(attributes, ['HttpOnly', 'Path=/', 'Max-Age=360', 'SameSite=Lax', 'Secure']);
  const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
  assert.equal(name, '__Host-nodal_google');
  const [verifier, issued, lang, next, signature, extra] = value.split('.');
  assert.equal(extra, undefined);
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(location.searchParams.get('code_challenge'), sha(verifier), 'the challenge is the hash of the verifier in the cookie');
  assert.ok(Math.abs(Date.now() - Number(issued)) < 5000);
  assert.equal(lang, 'pt');
  assert.equal(Buffer.from(next, 'base64url').toString(), '/fiiu.html?day=2');
  assert.equal(signature, createHmac('sha256', hosted.SUPABASE_SECRET_KEY).update(`nodal-google-signin:${verifier}.${issued}.${lang}.${next}`).digest('base64url'));

  const again = p.repo.startGoogleSignIn({ next: '/fiiu.html?day=2', lang: 'pt' });
  assert.notEqual(again.cookies[0], started.cookies[0], 'every start has a verifier of its own');
  assert.equal(p.calls.length, 0, 'no call to the provider');

  // An unknown language and an oversized or missing destination fall back, so the cookie always parses.
  const odd = p.repo.startGoogleSignIn({ next: '/' + 'a'.repeat(1100), lang: 'xx' });
  const fields = odd.cookies[0].split(';')[0].split('=')[1].split('.');
  assert.equal(fields[2], 'es');
  assert.equal(Buffer.from(fields[3], 'base64url').toString(), '/dashboard.html');
});

test('on a local http preview the flow cookie keeps its plain name and is scoped to the two routes', () => {
  const p = provider({ env: { ...hosted, PUBLIC_BASE_URL: 'http://127.0.0.1:4251', NODE_ENV: 'test' } });
  const started = p.repo.startGoogleSignIn({ next: '/dashboard.html', lang: 'en' });
  assert.match(started.cookies[0], /^nodal_google=[^;]+; HttpOnly; Path=\/api\/auth\/google; Max-Age=360; SameSite=Lax$/);
  assert.equal(new URL(started.location).searchParams.get('redirect_to'), 'http://127.0.0.1:4251/api/auth/google/callback');
});

test('without a safe site address a Google sign-in does not start, and the provider is never asked', () => {
  for (const PUBLIC_BASE_URL of ['', 'http://nodal.example', 'https://user:password@nodal.example']) {
    const p = provider({ env: { ...hosted, PUBLIC_BASE_URL } });
    const started = p.repo.startGoogleSignIn({ next: '/dashboard.html', lang: 'es' });
    assert.equal(started.status, 503, PUBLIC_BASE_URL);
    assert.deepEqual(started.cookies, []);
    assert.equal(started.location, undefined);
    assert.equal(p.calls.length, 0);
  }
});

test('a member returning from Google gets the same session cookies as a password sign-in, and the flow cookie ends', async () => {
  const p = provider();
  const started = p.start({ next: '/fiiu.html?day=2#programme', lang: 'pt' });
  const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
  assert.equal(result.status, 302);
  assert.equal(result.outcome, 'signed-in');
  assert.equal(result.next, '/fiiu.html?day=2#programme');
  assert.equal(result.lang, 'pt');
  assert.equal(result.user.id, USER);
  assert.deepEqual(sessionCookieNames(result.cookies), ['nodal_session', 'nodal_refresh']);
  assert.ok(result.cookies.some(cookie => cookie.startsWith('__Host-nodal_google=;') && cookie.includes('Max-Age=0') && cookie.includes('Path=/;')), 'the flow cookie is cleared');
  for (const cookie of result.cookies.filter(c => !c.includes('Max-Age=0'))) {
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; SameSite=Lax/);
    assert.match(cookie, /; Secure/);
  }
  // Google's own tokens come back with the session; they go nowhere.
  assert.doesNotMatch(JSON.stringify(result), /google-access-token|google-refresh-token/);

  const exchange = p.calls.find(call => call.url.pathname === '/auth/v1/token');
  assert.deepEqual(Object.keys(exchange.body).sort(), ['auth_code', 'code_verifier']);
  assert.equal(exchange.body.auth_code, 'one-use-code');
  assert.equal(exchange.options.headers.apikey, 'public-test-key', 'the exchange uses the public key, never the server one');
  assert.equal(exchange.options.redirect, 'error');
  assert.equal(p.count('/auth/v1/token'), 1);
  assert.equal(p.count('/auth/v1/logout'), 0);
  assert.deepEqual(p.writes, [], 'an existing member is not written to: their name and details stay their own');
});

test('a first sign-in with Google creates the profile from the Google name, and never keeps the Google picture', async () => {
  const p = provider({ member: null });
  const started = p.start();
  const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
  assert.equal(result.outcome, 'signed-in');
  const profile = p.writes.find(write => write.table === 'profiles').row;
  assert.equal(profile.id, USER);
  assert.equal(profile.full_name, 'Ana Quispe');
  assert.equal(profile.preferred_name, 'Ana');
  assert.equal(profile.email, 'ana@example.test');
  assert.equal(profile.avatar_url, '', 'the picture address Google sends is not stored');
  assert.doesNotMatch(JSON.stringify(p.writes), /googleusercontent/);
  assert.equal(Object.hasOwn(profile, 'account_status'), false, 'the status is the table default, never set from a request');
  assert.ok(p.writes.some(write => write.table === 'profile_preferences'));
});

test('a name from Google that the sign-up form would refuse gives way to the name in the address', async () => {
  const cases = [
    ['X', 'one letter'],
    ['', 'empty'],
    ['Ana\u202eixat', 'a direction override'],
    ['Ana\u2067Quispe', 'a direction isolate'],
    ['Ana\u0007 Quispe', 'a control character'],
    ['A\u0085na Quispe', 'a control character of the second set'],
    ['Ana\u200f Quispe\u200e', 'direction marks'],
    ['Ana\u061c', 'an Arabic letter mark'],
    ['Ana\u2028Quispe', 'a line separator'],
    ['\u200b\u200b\u200b', 'nothing a person can see'],
    ['A\u200b', 'one visible letter'],
  ];
  for (const [name, why] of cases) {
    const p = provider({ member: null, user: { user_metadata: { full_name: name, name } } });
    const started = p.start();
    const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
    assert.equal(result.outcome, 'signed-in', why);
    assert.equal(p.writes.find(write => write.table === 'profiles').row.full_name, 'ana', why);
  }
  // Joiners that scripts and compound emoji need are not refused, only left out of the count.
  const joined = provider({ member: null, user: { user_metadata: { full_name: 'Zo\u200dë Li' } } });
  await joined.repo.completeGoogleSignIn({ req: req(joined.start().cookie), code: 'one-use-code' });
  assert.equal(joined.writes.find(write => write.table === 'profiles').row.full_name, 'Zo\u200dë Li');
});

test('a return from Google without this browser\'s own flow cookie is refused before the provider is asked', async () => {
  const p = provider();
  const started = p.start({ next: '/dashboard.html', lang: 'es' });
  const [name, value] = [started.cookie.slice(0, started.cookie.indexOf('=')), started.cookie.slice(started.cookie.indexOf('=') + 1)];
  const [verifier, issued, lang, next, signature] = value.split('.');
  const sign = (text, prefix = 'nodal-google-signin:') => createHmac('sha256', hosted.SUPABASE_SECRET_KEY).update(prefix + text).digest('base64url');
  const old = String(Date.now() - 360_001);
  const ahead = String(Date.now() + 60_000);
  const elsewhere = b64('/admin-home.html');
  const cookies = {
    'no cookie': undefined,
    'an empty cookie': `${name}=`,
    'a changed signature': `${name}=${verifier}.${issued}.${lang}.${next}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`,
    'a changed destination': `${name}=${verifier}.${issued}.${lang}.${elsewhere}.${signature}`,
    'a changed language': `${name}=${verifier}.${issued}.en.${next}.${signature}`,
    'a changed verifier': `${name}=${'A'.repeat(43)}.${issued}.${lang}.${next}.${signature}`,
    'an extra field': `${name}=${value}.`,
    'a cookie older than the flow': `${name}=${verifier}.${old}.${lang}.${next}.${sign(`${verifier}.${old}.${lang}.${next}`)}`,
    'a cookie from the future': `${name}=${verifier}.${ahead}.${lang}.${next}.${sign(`${verifier}.${ahead}.${lang}.${next}`)}`,
    // The password-recovery cookie is signed with the same key for another purpose: it must not pass for this one.
    'a recovery cookie under this name': `${name}=${verifier}.${issued}.${sign(`${verifier}.${issued}`, 'nodal-password-recovery:')}`,
    'a recovery signature on these fields': `${name}=${verifier}.${issued}.${lang}.${next}.${sign(`${verifier}.${issued}.${lang}.${next}`, 'nodal-password-recovery:')}`,
    'the plain local name on HTTPS': `nodal_google=${value}`,
  };
  for (const [why, cookie] of Object.entries(cookies)) {
    const result = await p.repo.completeGoogleSignIn({ req: req(cookie), code: 'one-use-code' });
    assert.equal(result.outcome, 'failed', why);
    assert.equal(result.status, 400, why);
    assert.deepEqual(result.cookies, ['__Host-nodal_google=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure'], why);
    assert.equal(p.repo.googleSignInReturn(req(cookie)), null, why);
  }
  assert.equal(p.calls.length, 0, 'none of them reached the provider');
  // The untouched cookie still works: the refusals above were about the cookie, not the code.
  assert.deepEqual(p.repo.googleSignInReturn(req(started.cookie)), { next: '/dashboard.html', lang: 'es' });
  assert.equal((await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' })).outcome, 'signed-in');
});

test('only a person who declined at Google is told they cancelled; the provider\'s refusals and its words are not passed on', async () => {
  const p = provider();
  const started = p.start();
  const declined = await p.repo.completeGoogleSignIn({ req: req(started.cookie), error: 'access_denied' });
  assert.equal(declined.outcome, 'cancelled');
  assert.equal(declined.status, 400);
  assert.deepEqual(declined.cookies, ['__Host-nodal_google=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure']);
  assert.equal(p.repo.clearGoogleSignIn(), '__Host-nodal_google=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure');
  for (const errorCode of ['signup_disabled', 'user_banned', 'provider_email_needs_verification', 'email_exists']) {
    const refused = await p.repo.completeGoogleSignIn({ req: req(started.cookie), error: 'access_denied', errorCode });
    assert.equal(refused.outcome, 'failed', errorCode);
    assert.doesNotMatch(JSON.stringify(refused), new RegExp(errorCode));
  }
  for (const [code, error] of [[undefined, 'server_error'], [undefined, undefined], ['', undefined], ['not a code!', undefined], ['x'.repeat(513), undefined], [['one-use-code'], undefined]]) {
    const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code, error });
    assert.equal(result.outcome, 'failed');
    assert.deepEqual(result.cookies, ['__Host-nodal_google=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure']);
  }
  assert.equal(p.calls.length, 0, 'no code, no exchange');
});

test('a code works once, and an outage at the provider is an outage, not a refusal', async () => {
  const p = provider();
  const started = p.start();
  assert.equal((await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' })).outcome, 'signed-in');
  const replay = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
  assert.equal(replay.outcome, 'failed');
  assert.deepEqual(sessionCookieNames(replay.cookies), []);
  const foreign = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'someone-elses-code' });
  assert.equal(foreign.outcome, 'failed', 'a code from another flow does not match this browser\'s verifier');

  for (const options of [{ tokenStatus: 500 }, { tokenStatus: 503 }, { tokenStatus: 429 }, { tokenThrows: true }]) {
    const down = provider(options);
    const begun = down.start();
    const result = await down.repo.completeGoogleSignIn({ req: req(begun.cookie), code: 'one-use-code' });
    assert.equal(result.outcome, 'unavailable', JSON.stringify(options));
    assert.equal(result.status, 503);
    assert.deepEqual(result.cookies, ['__Host-nodal_google=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure']);
    assert.doesNotMatch(JSON.stringify({ ...result, error: undefined }), /private provider detail/);
  }
});

test('a session the provider returns is checked before any cookie is set, and one that is refused is ended at the provider', async () => {
  const now = Math.floor(Date.now() / 1000);
  const refused = {
    'another user\'s token': { claims: { sub: 'someone-else' } },
    'a token from another issuer': { claims: { iss: 'https://attacker.example/auth/v1' } },
    'a token for another audience': { claims: { aud: 'anon' } },
    'an expired token': { claims: { exp: now - 1 } },
    'a session that did not begin with Google': { claims: { amr: [{ method: 'password', timestamp: now }] } },
    'a session that began long ago': { claims: { amr: [{ method: 'oauth', timestamp: now - 901 }] } },
    'a session dated ahead of the clock': { claims: { amr: [{ method: 'oauth', timestamp: now + 120 }] } },
    'a token without amr': { claims: { amr: undefined } },
    'an address the provider has not confirmed': { user: { email_confirmed_at: null } },
    'an account without an address': { user: { email: '' } },
    'an anonymous account': { user: { is_anonymous: true } },
    'a suspended member': { member: memberRow({ account_status: 'disabled' }) },
    'a member awaiting approval': { member: memberRow({ account_status: 'pending' }) },
    'a status this server does not know': { member: memberRow({ account_status: 'under-review' }) },
  };
  for (const [why, options] of Object.entries(refused)) {
    const p = provider(options);
    const started = p.start();
    const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
    assert.equal(result.outcome, 'failed', why);
    assert.equal(result.status, 400, why);
    assert.equal(result.user, undefined, why);
    assert.deepEqual(sessionCookieNames(result.cookies), [], why);
    assert.doesNotMatch(result.cookies.join(';'), /refresh-from-provider|provider-signature/, why);
    const logout = p.calls.filter(call => call.url.pathname === '/auth/v1/logout');
    assert.equal(logout.length, 1, `${why}: the unused session is ended`);
    assert.equal(logout[0].url.searchParams.get('scope'), 'local');
    assert.equal(logout[0].options.headers.Authorization, 'Bearer ' + p.token);
    assert.deepEqual(p.writes, [], `${why}: nothing is written for a sign-in that is refused`);
  }
});

test('when the member\'s profile cannot be read the sign-in is an outage: no cookies, and the session is ended', async () => {
  const p = provider({ profileStatus: 500 });
  const started = p.start();
  const result = await p.repo.completeGoogleSignIn({ req: req(started.cookie), code: 'one-use-code' });
  assert.equal(result.outcome, 'unavailable');
  assert.equal(result.status, 503);
  assert.deepEqual(sessionCookieNames(result.cookies), []);
  assert.equal(p.count('/auth/v1/logout'), 1);
});

/* The routes. A stub repository shows what the server itself adds: the switch, the origin checks, the redirects. */
function stub(overrides = {}) {
  const seen = [];
  const repository = {
    seen,
    resolveSession: async () => { seen.push('resolveSession'); return { user: null, cookies: [] }; },
    startGoogleSignIn: args => { seen.push(['start', args]); return { status: 302, outcome: 'started', origin: repository.origin, location: SUPABASE + '/auth/v1/authorize?provider=google', cookies: ['nodal_google=flow; HttpOnly; Path=/api/auth/google'] }; },
    completeGoogleSignIn: async args => { seen.push(['complete', { code: args.code, error: args.error, errorCode: args.errorCode }]); return { status: 302, outcome: 'signed-in', next: '/fiiu.html?day=2', lang: 'pt', cookies: ['nodal_session=access; HttpOnly', 'nodal_refresh=refresh; HttpOnly', 'nodal_google=; Max-Age=0'] }; },
    googleSignInReturn: () => ({ next: '/courses.html', lang: 'en' }),
    clearGoogleSignIn: () => 'nodal_google=; Max-Age=0',
    ...overrides,
  };
  return repository;
}
// Every other store is left out: these routes use none of them, and none must reach for the deployment's own settings.
const alone = { courseStore: null, fiiuStore: null, talkStore: null, newsStore: null, nodeRequestStore: null, visitStore: null, metricsStore: null };
async function boot(t, repository, options = { googleSignIn: true }) {
  const server = createApp({ repository, ...alone, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  if (repository) repository.origin = base;
  return base;
}
const visit = (base, path, headers = {}) => fetch(base + path, { redirect: 'manual', headers });

test('with the switch off, or on a backend that cannot finish it, Google sign-in does not exist: no routes and no button', async t => {
  const off = await boot(t, stub(), { googleSignIn: false });
  const local = stub();
  delete local.startGoogleSignIn;
  delete local.completeGoogleSignIn;
  const unable = await boot(t, local, { googleSignIn: true });
  // A repository with only part of the flow cannot finish it either.
  const partial = [];
  for (const missing of ['startGoogleSignIn', 'completeGoogleSignIn', 'googleSignInReturn', 'clearGoogleSignIn']) {
    const repository = stub();
    delete repository[missing];
    partial.push(await boot(t, repository, { googleSignIn: true }));
  }
  for (const base of [off, unable, ...partial]) {
    for (const path of ['/api/auth/google', '/api/auth/google?next=/dashboard.html', '/api/auth/google/callback?code=one-use-code']) {
      const res = await visit(base, path);
      assert.equal(res.status, 404, path);
      assert.equal(res.headers.get('location'), null);
      assert.equal(res.headers.get('set-cookie'), null);
    }
    const page = await (await visit(base, '/login.html')).text();
    assert.doesNotMatch(page, /google/i, 'the page does not mention it');
    const home = await visit(base, '/?error=invalid_request&error_code=bad_oauth_state');
    assert.equal(home.status, 200, 'the home page is served as it always was');
  }
  const on = await boot(t, stub());
  const page = await (await visit(on, '/login.html')).text();
  assert.equal((page.match(/class="auth-google"/g) || []).length, 2, 'one button in each form');
  assert.match(page, /<a class="auth-google" id="loginGoogle" href="\/api\/auth\/google">/);
  assert.match(page, /<a class="auth-google" id="signupGoogle" href="\/api\/auth\/google">/);
  assert.doesNotMatch(page, /<template data-google/);
});

test('the start route takes only a safe destination and a known language, and never reads the session', async t => {
  const repository = stub();
  const base = await boot(t, repository);
  const res = await visit(base, '/api/auth/google?next=' + encodeURIComponent('/fiiu.html?day=2&code=stolen#programme') + '&lang=pt', { Cookie: 'nodal_session=stale; nodal_refresh=stale' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), SUPABASE + '/auth/v1/authorize?provider=google');
  assert.deepEqual(res.headers.getSetCookie(), ['nodal_google=flow; HttpOnly; Path=/api/auth/google']);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(repository.seen, [['start', { next: '/fiiu.html?day=2#programme', lang: 'pt' }]], 'callback fields are stripped, and the session is not resolved');

  for (const [query, next] of [['next=//attacker.example', '/dashboard.html'], ['next=https://attacker.example/', '/dashboard.html'], ['next=/%5Cattacker.example', '/dashboard.html'], ['', '/dashboard.html']]) {
    repository.seen.length = 0;
    await visit(base, '/api/auth/google?' + query + '&lang=xx', { 'Accept-Language': 'pt-BR,pt;q=0.9' });
    assert.deepEqual(repository.seen, [['start', { next, lang: 'pt' }]], query);
  }
});

test('another site cannot start a Google sign-in here, and a start on the wrong host goes to the site\'s own address', async t => {
  const repository = stub();
  const base = await boot(t, repository);
  for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://attacker.example' }]) {
    const res = await visit(base, '/api/auth/google?next=/dashboard.html', headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.deepEqual(repository.seen, []);
  assert.equal((await visit(base, '/api/auth/google', { 'Sec-Fetch-Site': 'same-origin' })).status, 302);
  assert.equal((await visit(base, '/api/auth/google', { 'Sec-Fetch-Site': 'none' })).status, 302, 'a typed address');

  // The provider returns to the configured address; a cookie set on any other host would never be seen there.
  repository.origin = 'https://nodal.example';
  const elsewhere = await visit(base, '/api/auth/google?next=/fiiu.html&lang=en');
  assert.equal(elsewhere.status, 302);
  assert.equal(elsewhere.headers.get('location'), 'https://nodal.example/login.html?next=%2Ffiiu.html&lang=en#');
  assert.equal(elsewhere.headers.get('set-cookie'), null, 'no flow cookie on a host the return will not reach');
});

test('a site address that is not configured sends the start back to sign-in as unavailable', async t => {
  const repository = stub({ startGoogleSignIn: () => ({ status: 503, outcome: 'unavailable', cookies: [] }) });
  const base = await boot(t, repository);
  const res = await visit(base, '/api/auth/google?next=/fiiu.html&lang=en');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login.html?google=unavailable&next=%2Ffiiu.html&lang=en#');
  assert.equal(res.headers.get('set-cookie'), null);
});

test('the return from Google signs the member in and goes only where the flow cookie says, leaving nothing behind', async t => {
  const repository = stub();
  const base = await boot(t, repository);
  // It arrives cross-site by design, and anything else in its address is ignored.
  const res = await visit(base, '/api/auth/google/callback?code=one-use-code&next=//attacker.example&lang=xx', { 'Sec-Fetch-Site': 'cross-site', Cookie: 'nodal_session=stale; nodal_refresh=stale' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/fiiu.html?day=2#', 'an empty fragment: nothing left on this address travels on');
  assert.deepEqual(res.headers.getSetCookie(), ['nodal_session=access; HttpOnly', 'nodal_refresh=refresh; HttpOnly', 'nodal_google=; Max-Age=0']);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(repository.seen, [['complete', { code: 'one-use-code', error: null, errorCode: null }]], 'the session is not resolved first');

  const kept = await boot(t, stub({ completeGoogleSignIn: async () => ({ status: 302, outcome: 'signed-in', next: '/fiiu.html#programme', lang: 'es', cookies: ['nodal_session=access'] }) }));
  assert.equal((await visit(kept, '/api/auth/google/callback?code=one-use-code')).headers.get('location'), '/fiiu.html#programme');
  for (const next of ['//attacker.example', 'https://attacker.example', '/\\attacker.example', null, undefined, 42]) {
    const hostile = await boot(t, stub({ completeGoogleSignIn: async () => ({ status: 302, outcome: 'signed-in', next, lang: 'es', cookies: ['nodal_session=access'] }) }));
    assert.equal((await visit(hostile, '/api/auth/google/callback?code=one-use-code')).headers.get('location'), '/dashboard.html#', String(next));
  }
});

test('a Google sign-in that fails returns to sign-in with the server\'s own marker and nothing of the provider\'s', async t => {
  for (const [outcome, marker] of [['failed', 'failed'], ['cancelled', 'cancelled'], ['unavailable', 'unavailable'], ['something-new', 'failed'], [undefined, 'failed']]) {
    // In the real repository both answers read the same signed cookie.
    const repository = stub({
      googleSignInReturn: () => ({ next: '/fiiu.html?day=2', lang: 'pt' }),
      completeGoogleSignIn: async () => ({ status: outcome === 'unavailable' ? 503 : 400, outcome, next: '/fiiu.html?day=2', lang: 'pt', cookies: ['nodal_google=; Max-Age=0'] }),
    });
    const base = await boot(t, repository);
    const res = await visit(base, '/api/auth/google/callback?error=access_denied&error_code=user_banned&error_description=private+provider+words');
    assert.equal(res.status, 302);
    const location = res.headers.get('location');
    assert.equal(location, `/login.html?google=${marker}&next=%2Ffiiu.html%3Fday%3D2&lang=pt#`, String(outcome));
    assert.doesNotMatch(location, /error|banned|private|code=/);
    assert.deepEqual(res.headers.getSetCookie(), ['nodal_google=; Max-Age=0']);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }
  // A return with no flow cookie of this site's is refused by the route itself: the repository is not asked.
  const stranger = stub({ googleSignInReturn: () => null });
  const strangerBase = await boot(t, stranger);
  const refused = await visit(strangerBase, '/api/auth/google/callback?code=one-use-code');
  assert.equal(refused.headers.get('location'), '/login.html?google=failed&next=%2Fdashboard.html&lang=es#');
  assert.deepEqual(refused.headers.getSetCookie(), ['nodal_google=; Max-Age=0']);
  assert.deepEqual(stranger.seen, []);
  // Something unexpected inside the exchange is still an answer for a person, and still ends the flow.
  const thrown = await boot(t, stub({ completeGoogleSignIn: async () => { throw new Error('private failure'); } }));
  const res = await visit(thrown, '/api/auth/google/callback?code=one-use-code');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login.html?google=unavailable&next=%2Fcourses.html&lang=en#');
  assert.deepEqual(res.headers.getSetCookie(), ['nodal_google=; Max-Age=0']);
});

test('one address may return from Google a classroom\'s worth of times in the window, and returns without a flow cookie do not count', async t => {
  const repository = stub();
  const base = await boot(t, repository);
  // Anyone can send these, and they cost nothing: counted, they would shut a whole address out of Google sign-in.
  repository.googleSignInReturn = () => null;
  for (let i = 0; i < 130; i += 1) assert.equal((await visit(base, '/api/auth/google/callback?code=junk')).headers.get('location'), '/login.html?google=failed&next=%2Fdashboard.html&lang=es#');
  repository.googleSignInReturn = () => ({ next: '/courses.html', lang: 'en' });
  for (let i = 0; i < 120; i += 1) assert.equal((await visit(base, '/api/auth/google/callback?code=one-use-code')).headers.get('location'), '/fiiu.html?day=2#', `return ${i + 1}`);
  const limited = await visit(base, '/api/auth/google/callback?code=one-use-code');
  assert.equal(limited.status, 302);
  assert.equal(limited.headers.get('location'), '/login.html?google=rate&next=%2Fcourses.html&lang=en#');
  assert.deepEqual(limited.headers.getSetCookie(), ['nodal_google=; Max-Age=0']);
  assert.equal(repository.seen.filter(entry => entry[0] === 'complete').length, 120, 'the provider is not asked once the allowance is spent');
  // Starting a flow asks the provider nothing, and password sign-in keeps its own allowance.
  assert.equal((await visit(base, '/api/auth/google')).status, 302);
});

test('a return the provider could not match to a flow lands on the home page and is sent to sign-in, still knowing where it was going', async t => {
  const repository = stub();
  const base = await boot(t, repository);
  for (const code of ['bad_oauth_state', 'bad_oauth_callback', 'flow_state_already_used']) {
    for (const path of ['/', '/index.html']) {
      const res = await visit(base, `${path}?error=invalid_request&error_code=${code}&error_description=OAuth+state+not+found&next=//attacker.example`);
      assert.equal(res.status, 302, code);
      // The destination and the language come from the flow's own cookie; nothing is copied from the request.
      assert.equal(res.headers.get('location'), '/login.html?google=failed&next=%2Fcourses.html&lang=en#');
      assert.deepEqual(res.headers.getSetCookie(), ['nodal_google=; Max-Age=0'], 'the flow is over');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    }
  }
  repository.googleSignInReturn = () => null;
  assert.equal((await visit(base, '/?error_code=bad_oauth_state')).headers.get('location'), '/login.html?google=failed&next=%2Fdashboard.html&lang=es#', 'no flow cookie: the defaults');
  assert.equal((await visit(base, '/?error_code=something_else')).status, 200);
  assert.equal((await visit(base, '/community.html?error_code=bad_oauth_state')).status, 200, 'only the address the provider falls back to');
});

/* The switch's own default is the deployment's setting, and only the exact word turns it on. The test sets and restores
   the variable itself, so it says the same under the environment Vercel builds with. */
test('only GOOGLE_SIGNIN_ENABLED=true turns Google sign-in on when the app is not told otherwise', async t => {
  const before = process.env.GOOGLE_SIGNIN_ENABLED;
  t.after(() => { if (before === undefined) delete process.env.GOOGLE_SIGNIN_ENABLED; else process.env.GOOGLE_SIGNIN_ENABLED = before; });
  for (const [value, status] of [[undefined, 404], ['', 404], ['false', 404], ['1', 404], ['TRUE', 404], ['true ', 404], ['true', 302]]) {
    if (value === undefined) delete process.env.GOOGLE_SIGNIN_ENABLED; else process.env.GOOGLE_SIGNIN_ENABLED = value;
    const base = await boot(t, stub(), {});
    assert.equal((await visit(base, '/api/auth/google')).status, status, JSON.stringify(value));
  }
});

test('an outage during a Google sign-in is reported like any other sign-in outage, without the address that carried the code', async t => {
  const reports = [];
  const errorReport = { enabled: true, report: async (error, context) => { reports.push({ message: error.message, context }); return true; } };
  const outage = Object.assign(new Error('provider answered 503'), { status: 503 });
  for (const [why, overrides, path] of [
    ['an outage the repository names', { completeGoogleSignIn: async () => ({ status: 503, outcome: 'unavailable', error: outage, cookies: [] }) }, '/api/auth/google/callback?code=one-use-code'],
    ['something thrown', { completeGoogleSignIn: async () => { throw new Error('unexpected'); } }, '/api/auth/google/callback?code=one-use-code'],
    ['a site address that is not configured', { startGoogleSignIn: () => ({ status: 503, outcome: 'unavailable', cookies: [] }) }, '/api/auth/google?next=/fiiu.html'],
  ]) {
    reports.length = 0;
    const base = await boot(t, stub(overrides), { googleSignIn: true, errorReport });
    assert.match((await visit(base, path)).headers.get('location'), /^\/login\.html\?google=unavailable&/, why);
    assert.equal(reports.length, 1, why);
    assert.equal(reports[0].context.status, 503, why);
    assert.doesNotMatch(JSON.stringify(reports[0]), /one-use-code|code=/, why);
  }
  // A refusal is an answer, not an error to report.
  reports.length = 0;
  const base = await boot(t, stub({ completeGoogleSignIn: async () => ({ status: 400, outcome: 'failed', cookies: [] }) }), { googleSignIn: true, errorReport });
  await visit(base, '/api/auth/google/callback?code=one-use-code');
  assert.deepEqual(reports, []);
});

/* The whole trip through the real repository and the real routes, on a local address as a preview would run it. */
test('start, provider and return fit together end to end', async t => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  const origin = `http://127.0.0.1:${port}`;
  const p = provider({ env: { ...hosted, PUBLIC_BASE_URL: origin, NODE_ENV: 'test' }, member: null });
  const server = createApp({ repository: p.repo, ...alone, googleSignIn: true });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const start = await visit(origin, '/api/auth/google?next=' + encodeURIComponent('/fiiu.html?day=2') + '&lang=pt');
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get('location'));
  assert.equal(authorize.origin + authorize.pathname, SUPABASE + '/auth/v1/authorize');
  assert.equal(authorize.searchParams.get('redirect_to'), origin + '/api/auth/google/callback');
  const flow = start.headers.getSetCookie()[0].split(';')[0];
  assert.match(start.headers.getSetCookie()[0], /^nodal_google=[^;]+; HttpOnly; Path=\/api\/auth\/google; Max-Age=360; SameSite=Lax$/);
  p.remember(authorize.searchParams.get('code_challenge'));

  // Someone else's browser, sent to the return address with the code: it has no flow cookie, so the code is not tried,
  // however often, and none of it is counted against the address.
  for (let i = 0; i < 130; i += 1) {
    const stranger = await visit(origin, '/api/auth/google/callback?code=one-use-code');
    assert.equal(stranger.headers.get('location'), '/login.html?google=failed&next=%2Fdashboard.html&lang=es#');
  }
  assert.equal(p.count('/auth/v1/token'), 0);

  const back = await visit(origin, '/api/auth/google/callback?code=one-use-code', { Cookie: flow });
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), '/fiiu.html?day=2#');
  const cookies = back.headers.getSetCookie();
  assert.deepEqual(sessionCookieNames(cookies), ['nodal_session', 'nodal_refresh']);
  assert.ok(cookies.some(cookie => cookie.startsWith('nodal_google=;') && cookie.includes('Max-Age=0') && cookie.includes('Path=/api/auth/google')));
  assert.equal(p.writes.find(write => write.table === 'profiles').row.full_name, 'Ana Quispe', 'the first sign-in made the profile');
  assert.equal(p.count('/auth/v1/token'), 1);

  // The same return again (the Back button): the code is spent, and the person is told to try again.
  const again = await visit(origin, '/api/auth/google/callback?code=one-use-code', { Cookie: flow });
  assert.equal(again.headers.get('location'), '/login.html?google=failed&next=%2Ffiiu.html%3Fday%3D2&lang=pt#');
});
