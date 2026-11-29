import test from 'node:test';
// Existing billing regressions exercise the full product outside pilot mode.
process.env.PILOT_MODE = 'false';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import {
  createApp as createProductionApp, createCitySearch, graphFingerprint, staticSourcePath, validateRuntimeConfig, publicBillingConfig,
  createWindowRateLimiter,
} from '../server/server.js';
import { createStore } from '../server/store.js';
import { createDatabase, createUser } from '../server/db.js';
import { createSession } from '../server/auth.js';
import { MemoryCache } from '../server/cache.js';
import { createRepository } from '../server/repository.js';

const LIVE_STRIPE_SECRET = ['sk', 'live', 'abc123'].join('_');
const LIVE_STRIPE_WEBHOOK_SECRET = ['whsec', 'live123'].join('_');

// Ordinary API fixtures must never call the external geocoder. Provider tests
// supply their own citySearch implementation explicitly.
const createApp = (options) => createProductionApp({ citySearch: { search: async () => ({ cities: [] }) }, ...options });

async function bootApp(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}
const boot = (t) => bootApp(t, createApp({ store: createStore() }));
async function bootDbHandle(t, options = {}) {
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const serverOptions = { ...options, db };
  return { db, base: await bootApp(t, createApp(serverOptions)) };
}
const bootDb = async (t) => (await bootDbHandle(t)).base;

const postJson = (base, path, body, headers = {}) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const patchJson = (base, path, body, headers = {}) =>
  fetch(`${base}${path}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const cookiePair = (res) => res.headers.get('set-cookie').split(';')[0];

const stripeSignature = (payload, secret, timestamp = Math.floor(Date.now() / 1000)) => {
  const sig = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
};

function rawRequest(base, { path = '/', headers = {} } = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: url.hostname,
      port: Number(url.port),
      method: 'GET',
      path,
      headers,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('GET /api/recommendations/:userId — MISS then HIT, ranked payload', async (t) => {
  const base = await boot(t);
  const r1 = await fetch(`${base}/api/recommendations/you`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('x-cache'), 'MISS');
  const body = await r1.json();
  assert.equal(body.userId, 'you');
  assert.ok(Array.isArray(body.recommendations) && body.recommendations.length > 0);
  const scores = body.recommendations.map((r) => r.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'results are ranked');

  const r2 = await fetch(`${base}/api/recommendations/you`);
  assert.equal(r2.headers.get('x-cache'), 'HIT');
  assert.match(r2.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await r2.json(), body);
});

test('POST follow invalidates the cache and removes the followed user', async (t) => {
  const base = await boot(t);
  const before = await (await fetch(`${base}/api/recommendations/you`)).json();
  const target = before.recommendations[0].id;

  const follow = await fetch(`${base}/api/users/you/follow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetId: target }),
  });
  assert.equal(follow.status, 200);

  const after = await fetch(`${base}/api/recommendations/you`);
  assert.equal(after.headers.get('x-cache'), 'MISS', 'follow must invalidate the cache');
  const ids = (await after.json()).recommendations.map((r) => r.id);
  assert.ok(!ids.includes(target));
});

test('POST interactions records engagement and invalidates', async (t) => {
  const base = await boot(t);
  await fetch(`${base}/api/recommendations/you`);
  const r = await fetch(`${base}/api/users/you/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetId: 'flavia', type: 'skip' }),
  });
  assert.equal(r.status, 200);
  const next = await fetch(`${base}/api/recommendations/you`);
  assert.equal(next.headers.get('x-cache'), 'MISS');
});

test('the recommendation cache key does not depend on event insertion order', () => {
  /* a follow and a like weigh the same, so two events on one edge can tie on
     both timestamp and weight — and neither store orders its reads past
     created_at. One graph must still hash to one key. */
  const at = 1_700_000_000_000;
  const graph = (events) => ({
    users: new Map([['a', { id: 'a' }], ['b', { id: 'b' }]]),
    follows: new Map([['a', new Set(['b'])], ['b', new Set()]]),
    engagement: new Map([['a->b', events]]),
  });
  const like = { w: 3, at, type: 'like' };
  const follow = { w: 3, at, type: 'follow' };
  assert.equal(
    graphFingerprint(graph([like, follow])),
    graphFingerprint(graph([follow, like])),
  );
});

test('skipping through the API demotes the candidate in the next ranking', async (t) => {
  const base = await boot(t);
  const before = await (await fetch(`${base}/api/recommendations/you`)).json();
  const top = before.recommendations[0].id;
  for (let i = 0; i < 2; i += 1) {
    const r = await fetch(`${base}/api/users/you/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetId: top, type: 'skip' }),
    });
    assert.equal(r.status, 200);
  }
  const after = await (await fetch(`${base}/api/recommendations/you`)).json();
  /* Rank, not slice membership: the deck is capped at six, so a demoted member
     sits near its edge and asserting they are still listed would fail on any
     seed tweak, for a reason that has nothing to do with skipping. */
  const rankOf = (payload) => {
    const index = payload.recommendations.findIndex((rec) => rec.id === top);
    return index === -1 ? Number.POSITIVE_INFINITY : index;
  };
  assert.equal(rankOf(before), 0);
  assert.ok(rankOf(after) > 0, 'two skips push the old top pick down the deck');
});

test('input validation: bad ids, unknown users, bad types', async (t) => {
  const base = await boot(t);
  assert.equal((await fetch(`${base}/api/recommendations/NOPE$$`)).status, 400);
  assert.equal((await fetch(`${base}/api/recommendations/ghost`)).status, 404);
  const bad = await fetch(`${base}/api/users/you/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetId: 'flavia', type: 'message' }),
  });
  assert.equal(bad.status, 400);
});

test('cross-origin POSTs are rejected', async (t) => {
  const base = await boot(t);
  const r = await fetch(`${base}/api/users/you/follow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ targetId: 'flavia' }),
  });
  assert.equal(r.status, 403);
});

test('POST /api/checkout without configuration returns 501', async (t) => {
  const base = await bootApp(t, createApp({ store: createStore(), payments: { config: null } }));
  const res = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'monthly' });
  assert.equal(res.status, 501);
  assert.equal((await res.json()).error, 'payments not configured');
});

test('POST /api/checkout validates plan and cycle', async (t) => {
  const base = await boot(t);
  const badCycle = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'weekly' });
  assert.equal(badCycle.status, 400);
  const badPlan = await postJson(base, '/api/checkout', { plan: 'gold', cycle: 'monthly' });
  assert.equal(badPlan.status, 400);
});

test('POST /api/checkout rejects cross-origin', async (t) => {
  const base = await boot(t);
  const res = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'monthly' },
    { Origin: 'https://evil.example' });
  assert.equal(res.status, 403);
});

test('configured checkout creates a Stripe session via REST', async (t) => {
  const oldBaseUrl = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://nodal.example';
  t.after(() => {
    if (oldBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = oldBaseUrl;
  });
  let captured;
  const fakeFetch = async (url, opts) => {
    captured = { url, opts };
    return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_test_123' }) };
  };
  const payments = {
    config: { secretKey: 'sk_test_x', prices: { monthly: 'price_m', annual: 'price_a' } },
    fetchImpl: fakeFetch,
  };
  const base = await bootApp(t, createApp({ store: createStore(), payments }));
  const res = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'annual' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, 'https://checkout.stripe.com/c/pay/cs_test_123');
  assert.equal(captured.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(captured.opts.headers.Authorization, 'Bearer sk_test_x');
  const form = new URLSearchParams(captured.opts.body.toString());
  assert.equal(form.get('mode'), 'subscription');
  assert.equal(form.get('client_reference_id'), 'local');
  assert.equal(form.get('metadata[nodal_user_id]'), 'local');
  assert.equal(form.get('line_items[0][price]'), 'price_a');
  assert.equal(form.get('line_items[0][quantity]'), '1');
  assert.equal(form.get('success_url'), 'https://nodal.example/payments.html?checkout=success');
});

test('authenticated checkout sends user metadata and customer email to Stripe', async (t) => {
  const oldBaseUrl = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://nodal.example';
  t.after(() => {
    if (oldBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = oldBaseUrl;
  });
  let captured;
  const payments = {
    config: {
      secretKey: 'sk_test_x',
      webhookSecret: 'whsec_test',
      prices: { monthly: 'price_m', annual: 'price_a' },
    },
    fetchImpl: async (url, opts) => {
      captured = { url, opts };
      return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_test_user' }) };
    },
  };
  const { base } = await bootDbHandle(t, { payments });
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Paying Member',
    email: 'paying@example.com',
    password: 'correct-horse',
  });
  const user = (await signup.clone().json()).user;
  const res = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'monthly' }, { Cookie: cookiePair(signup) });
  assert.equal(res.status, 200);
  const form = new URLSearchParams(captured.opts.body.toString());
  assert.equal(form.get('client_reference_id'), user.id);
  assert.equal(form.get('metadata[nodal_user_id]'), user.id);
  assert.equal(form.get('subscription_data[metadata][nodal_user_id]'), user.id);
  assert.equal(form.get('customer_email'), 'paying@example.com');
});

test('configured checkout fails closed without a public application URL', async (t) => {
  const oldBaseUrl = process.env.PUBLIC_BASE_URL;
  const oldAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const oldVercelUrl = process.env.VERCEL_URL;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.VERCEL_URL;
  t.after(() => {
    if (oldBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = oldBaseUrl;
    if (oldAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = oldAppUrl;
    if (oldVercelUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = oldVercelUrl;
  });
  let called = false;
  const payments = {
    config: { secretKey: 'sk_test_x', prices: { monthly: 'price_m', annual: 'price_a' } },
    fetchImpl: async () => { called = true; throw new Error('should not call provider'); },
  };
  const base = await bootApp(t, createApp({ store: createStore(), payments }));
  const res = await postJson(base, '/api/checkout', { plan: 'membership', cycle: 'monthly' });
  assert.equal(res.status, 500);
  assert.equal(called, false);
});

test('Stripe webhook must be signed before subscription status changes', async (t) => {
  const secret = 'whsec_test_secret';
  const payments = {
    config: {
      secretKey: 'sk_test_x',
      webhookSecret: secret,
      prices: { monthly: 'price_m', annual: 'price_a' },
    },
    fetchImpl: async () => { throw new Error('not used'); },
  };
  const { base } = await bootDbHandle(t, { payments });
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Webhook Member',
    email: 'webhook@example.com',
    password: 'correct-horse',
  });
  const user = (await signup.clone().json()).user;
  const cookie = cookiePair(signup);
  const payload = JSON.stringify({
    id: 'evt_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_verified',
        mode: 'subscription',
        client_reference_id: user.id,
        metadata: { nodal_user_id: user.id },
        customer: 'cus_verified',
        subscription: 'sub_verified',
        payment_status: 'paid',
      },
    },
  });

  const spoof = await fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Stripe-Signature': 't=1,v1=bad' },
    body: payload,
  });
  assert.equal(spoof.status, 400);
  let status = await (await fetch(`${base}/api/billing/status`, { headers: { Cookie: cookie } })).json();
  assert.equal(status.subscription.status, 'none');

  const signed = await fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Stripe-Signature': stripeSignature(payload, secret) },
    body: payload,
  });
  assert.equal(signed.status, 200);
  status = await (await fetch(`${base}/api/billing/status`, { headers: { Cookie: cookie } })).json();
  assert.equal(status.subscription.status, 'active');
  assert.equal(status.subscription.active, true);
});

test('Stripe webhook retries a mutation that failed before it was committed', async (t) => {
  const secret = 'whsec_test_secret';
  const payments = {
    config: {
      secretKey: 'sk_test_x',
      webhookSecret: secret,
      prices: { monthly: 'price_m', annual: 'price_a' },
    },
    fetchImpl: async () => { throw new Error('not used'); },
  };
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const baseRepository = createRepository({ db });
  let failOnce = true;
  const repository = {
    ...baseRepository,
    async applyStripeEvent(event) {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient subscription write failure');
      }
      return baseRepository.applyStripeEvent(event);
    },
  };
  const base = await bootApp(t, createApp({ repository, payments }));
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Retry Member',
    email: 'retry-webhook@example.com',
    password: 'correct-horse',
  });
  const user = (await signup.clone().json()).user;
  const cookie = cookiePair(signup);
  const event = {
    id: 'evt_retryable',
    created: 300,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_retryable',
        mode: 'subscription',
        client_reference_id: user.id,
        metadata: { nodal_user_id: user.id },
        customer: 'cus_retryable',
        subscription: 'sub_retryable',
        payment_status: 'paid',
      },
    },
  };
  const payload = JSON.stringify(event);
  const send = () => fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Stripe-Signature': stripeSignature(payload, secret) },
    body: payload,
  });

  assert.equal((await send()).status, 500);
  assert.equal((await send()).status, 200);
  const status = await (await fetch(`${base}/api/billing/status`, { headers: { Cookie: cookie } })).json();
  assert.equal(status.subscription.status, 'active');
});

test('Stripe webhook ignores duplicate and older subscription events', async (t) => {
  const secret = 'whsec_test_secret';
  const payments = {
    config: {
      secretKey: 'sk_test_x',
      webhookSecret: secret,
      prices: { monthly: 'price_m', annual: 'price_a' },
    },
    fetchImpl: async () => { throw new Error('not used'); },
  };
  const { base } = await bootDbHandle(t, { payments });
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Ordered Webhook Member',
    email: 'ordered-webhook@example.com',
    password: 'correct-horse',
  });
  const user = (await signup.clone().json()).user;
  const cookie = cookiePair(signup);

  const sendStripe = (event) => {
    const payload = JSON.stringify(event);
    return fetch(`${base}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Stripe-Signature': stripeSignature(payload, secret) },
      body: payload,
    });
  };

  const activeEvent = {
    id: 'evt_newer_active',
    created: 200,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_ordered',
        mode: 'subscription',
        client_reference_id: user.id,
        metadata: { nodal_user_id: user.id },
        customer: 'cus_ordered',
        subscription: 'sub_ordered',
        payment_status: 'paid',
      },
    },
  };
  assert.equal((await sendStripe(activeEvent)).status, 200);
  assert.equal((await sendStripe(activeEvent)).status, 200);

  const olderDeletedEvent = {
    id: 'evt_older_deleted',
    created: 100,
    type: 'customer.subscription.deleted',
    data: {
      object: {
        id: 'sub_ordered',
        customer: 'cus_ordered',
        status: 'canceled',
        current_period_end: 100,
        metadata: { nodal_user_id: user.id },
      },
    },
  };
  assert.equal((await sendStripe(olderDeletedEvent)).status, 200);
  let status = await (await fetch(`${base}/api/billing/status`, { headers: { Cookie: cookie } })).json();
  assert.equal(status.subscription.status, 'active');
  assert.equal(status.subscription.active, true);

  const sameSecondDeletedEvent = {
    ...olderDeletedEvent,
    id: 'evt_same_second_deleted',
    created: 200,
  };
  assert.equal((await sendStripe(sameSecondDeletedEvent)).status, 200);

  const sameSecondLateCheckout = {
    ...activeEvent,
    id: 'evt_same_second_late_checkout',
    data: {
      object: {
        ...activeEvent.data.object,
        id: 'cs_ordered_late',
      },
    },
  };
  assert.equal((await sendStripe(sameSecondLateCheckout)).status, 200);
  status = await (await fetch(`${base}/api/billing/status`, { headers: { Cookie: cookie } })).json();
  assert.equal(status.subscription.status, 'canceled');
  assert.equal(status.subscription.active, false);
});

test('production runtime config fails closed when deploy-critical env is missing', () => {
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }), /DATABASE_PATH/);
  assert.doesNotThrow(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'sqlite',
    DATABASE_PATH: '/var/lib/nodal/nodal.sqlite',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }));
  assert.doesNotThrow(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'sqlite',
    DATABASE_PATH: '/var/lib/nodal/nodal.sqlite',
    VERCEL_URL: 'nodal-preview.vercel.app',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }));
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'sqlite',
    DATABASE_PATH: '/var/lib/nodal/nodal.sqlite',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }), /public base URL/);
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'supabase',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }), /NEXT_PUBLIC_SUPABASE_URL/);
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    VERCEL: '1',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'preview',
  }), /NEXT_PUBLIC_SUPABASE_URL/);
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'supabase',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_public123',
    SUPABASE_SECRET_KEY: 'sb_secret_server123',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'live',
    STRIPE_SECRET_KEY: `${LIVE_STRIPE_SECRET} extra`,
    STRIPE_PRICE_MONTHLY: 'price_monthly123',
    STRIPE_PRICE_ANNUAL: 'price_annual123',
    STRIPE_WEBHOOK_SECRET: LIVE_STRIPE_WEBHOOK_SECRET,
    SUBSCRIPTION_PRICE_MONTHLY_LABEL: 'US$10',
    SUBSCRIPTION_PRICE_ANNUAL_LABEL: 'US$100',
  }), /invalid Stripe secret key format/);
  assert.throws(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'supabase',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_public123',
    SUPABASE_SECRET_KEY: 'sb_secret_server123',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'live',
    STRIPE_SECRET_KEY: 'sk_test_abc123',
    STRIPE_PRICE_MONTHLY: 'price_monthly123',
    STRIPE_PRICE_ANNUAL: 'price_annual123',
    STRIPE_WEBHOOK_SECRET: LIVE_STRIPE_WEBHOOK_SECRET,
    SUBSCRIPTION_PRICE_MONTHLY_LABEL: 'US$10',
    SUBSCRIPTION_PRICE_ANNUAL_LABEL: 'US$100',
  }), /live Stripe secret key/);
  assert.doesNotThrow(() => validateRuntimeConfig({
    NODE_ENV: 'production',
    DATA_BACKEND: 'supabase',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_public123',
    SUPABASE_SECRET_KEY: 'sb_secret_server123',
    PUBLIC_BASE_URL: 'https://nodal.example',
    COOKIE_SECURE: 'true',
    PAYMENTS_MODE: 'live',
    STRIPE_SECRET_KEY: LIVE_STRIPE_SECRET,
    STRIPE_PRICE_MONTHLY: 'price_monthly123',
    STRIPE_PRICE_ANNUAL: 'price_annual123',
    STRIPE_WEBHOOK_SECRET: LIVE_STRIPE_WEBHOOK_SECRET,
    SUBSCRIPTION_PRICE_MONTHLY_LABEL: 'US$10',
    SUBSCRIPTION_PRICE_ANNUAL_LABEL: 'US$100',
  }));
});

/* The Founder Membership 2027 is sold through Mercado Pago links Mariana creates in her own Mercado Pago (no API, no
   credentials); tests/membership-fundadores.test.js covers the offer, its states and the acceptances. Every app here
   gets its own billing settings and clock: Vercel runs the suite with the production environment, on any date. */
const LINK_ENV = ['MERCADOPAGO_CHECKOUT_ENABLED', 'MERCADOPAGO_LINK_ANNUAL', 'MERCADOPAGO_LINK_INSTALLMENTS', 'MEMBERSHIP_CONTACT_EMAIL', 'MEMBERSHIP_COMPLAINTS_URL', 'NODE_ENV', 'PAYMENTS_MODE'];
function withEnv(t, vars) {
  const old = Object.fromEntries(LINK_ENV.map((key) => [key, process.env[key]]));
  for (const key of LINK_ENV) delete process.env[key];
  Object.assign(process.env, vars);
  t.after(() => { for (const key of LINK_ENV) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; } });
}
const ONCE = 'https://link.mercadopago.com.pe/nodal';
const TWICE = 'https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id=2c938084';
const FOUNDER_SALE_SETTINGS = { MERCADOPAGO_CHECKOUT_ENABLED: 'true', MEMBERSHIP_CONTACT_EMAIL: 'membresias@nodal.example', MEMBERSHIP_COMPLAINTS_URL: 'https://reclamos.example/nodal' };
const OFFER_OPEN_AT = Date.parse('2026-10-21T15:00:00.000Z');
const offerClock = () => OFFER_OPEN_AT;

test('billing config offers the Founder Membership options whose Mercado Pago link is set, without the links, even during the course pilot', async (t) => {
  const billingEnv = { MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE, ...FOUNDER_SALE_SETTINGS };
  for (const pilotMode of [true, false]) {
    const base = await bootApp(t, createApp({ store: createStore(), pilotMode, billingEnv, now: offerClock }));
    const res = await fetch(`${base}/api/billing/config`);
    assert.equal(res.status, 200);
    const config = await res.json();
    // Only what the pages read: no provider name and no single "annual" price beside the options' own amounts.
    assert.deepEqual({ ...config, offer: config.offer.version }, {
      checkout: true, state: 'open', offer: 'FUNDADORES-2027-v1',
      options: [{ id: 'once', amount: 'S/ 499' }, { id: 'installments', amount: 'S/ 550', each: 'S/ 275', count: 2, monthsApart: 2 }],
      contact: { email: 'membresias@nodal.example', complaintsUrl: 'https://reclamos.example/nodal' },
    }, `pilot ${pilotMode}`);
  }
  // Either option alone is offered by itself.
  assert.deepEqual(publicBillingConfig({ MERCADOPAGO_LINK_INSTALLMENTS: TWICE, ...FOUNDER_SALE_SETTINGS }, OFFER_OPEN_AT).options.map((o) => o.id), ['installments']);
  assert.deepEqual(publicBillingConfig({ MERCADOPAGO_LINK_ANNUAL: 'https://mpago.la/2Xh3k', ...FOUNDER_SALE_SETTINGS }, OFFER_OPEN_AT).options.map((o) => o.id), ['once']);
});

test('only an https Mercado Pago link is offered; anything else keeps the membership "soon"', () => {
  const soon = (config) => [config.checkout, config.state, config.options];
  const closed = [false, 'soon', []];
  assert.deepEqual(Object.keys(publicBillingConfig({}, OFFER_OPEN_AT)).sort(), ['checkout', 'contact', 'offer', 'options', 'paused', 'state'], 'no "Soon" price slot');
  assert.deepEqual(soon(publicBillingConfig({}, OFFER_OPEN_AT)), closed, 'nothing configured');
  for (const link of ['http://link.mercadopago.com.pe/nodal', 'https://evil.example/pay', 'https://mercadopago.com.pe.evil.example/pay', 'https://user:pass@link.mercadopago.com.pe/nodal',
    'javascript:alert(1)', 'not a url', 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=1', '   ']) {
    assert.deepEqual(soon(publicBillingConfig({ MERCADOPAGO_LINK_ANNUAL: link, ...FOUNDER_SALE_SETTINGS }, OFFER_OPEN_AT)), closed, link);
  }
  assert.deepEqual(soon(publicBillingConfig({ MERCADOPAGO_LINK_ANNUAL: ONCE }, OFFER_OPEN_AT)), closed, 'a link without the contact');
  // A production deployment without links is fine: the membership simply stays "soon".
  assert.deepEqual(soon(publicBillingConfig({ NODE_ENV: 'production', PAYMENTS_MODE: 'live' }, OFFER_OPEN_AT)), closed);
  assert.doesNotThrow(() => validateRuntimeConfig({ NODE_ENV: 'production', DATABASE_PATH: '/tmp/nodal-test.sqlite', PUBLIC_BASE_URL: 'https://nodal.example', COOKIE_SECURE: 'true', MERCADOPAGO_LINK_ANNUAL: 'https://evil.example/pay' }));
});

test('a Mercado Pago link reaches an acceptance trimmed and normalised', async (t) => {
  const { db, base } = await bootDbHandle(t, { billingEnv: { MERCADOPAGO_LINK_ANNUAL: ' https://MERCADOPAGO.com.pe/x ', ...FOUNDER_SALE_SETTINGS }, now: offerClock });
  const member = createUser(db, { fullName: 'Supporter To Be', email: 'supporter@example.test', passwordHash: 'unused' });
  const res = await postJson(base, '/api/membership/acceptances', { option: 'once', version: 'FUNDADORES-2027-v1', accept: { terms: true, payment: true, renewal: true } },
    { Cookie: createSession(db, member.id).cookie.split(';')[0], Origin: base });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).url, 'https://mercadopago.com.pe/x');
});

test('an app given its own billing settings ignores the deployment\'s, so a Vercel build with the links set still tests the closed pilot', async (t) => {
  // Vercel runs the suite with the production environment: a test about the closed pilot must not see Mariana's links.
  withEnv(t, { MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE, ...FOUNDER_SALE_SETTINGS });
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const base = await bootApp(t, createApp({ db, pilotMode: true, billingEnv: { MERCADOPAGO_CHECKOUT_ENABLED: 'true' }, now: offerClock }));
  const member = createUser(db, { fullName: 'Pilot Member', email: 'pilot@example.test', passwordHash: 'unused' });
  const cookie = createSession(db, member.id).cookie.split(';')[0];
  assert.equal((await fetch(`${base}/payments.html`, { redirect: 'manual', headers: { Cookie: cookie } })).headers.get('location'), '/courses.html');
  assert.equal((await (await fetch(`${base}/api/billing/config`)).json()).checkout, false);
});

test('the payments page opens during the course pilot once the membership is open, and still leads to the courses before', async (t) => {
  const billingEnv = { MERCADOPAGO_CHECKOUT_ENABLED: 'true' };
  const { db, base } = await bootDbHandle(t, { pilotMode: true, billingEnv, now: offerClock });
  const member = createUser(db, { fullName: 'Supporter To Be', email: 'supporter@example.test', passwordHash: 'unused' });
  const cookie = createSession(db, member.id).cookie.split(';')[0];
  const page = () => fetch(`${base}/payments.html`, { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal((await page()).headers.get('location'), '/courses.html');
  Object.assign(billingEnv, { MERCADOPAGO_LINK_ANNUAL: ONCE, ...FOUNDER_SALE_SETTINGS });
  assert.equal((await page()).status, 200);
});




// 20 Oct 2026: the landing card shows no price in any state; app.js reads the billing config only for its note. Since
// 21 Oct its one button leads to the public join page (/fundadores.html), in every state.
test('the landing membership card carries its billing state hook, its button to the join page and no price', async (t) => {
  const base = await boot(t);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<p class="plan-note" data-billing-state data-i18n="mem\.fund\.soon">Coming soon<\/p>/);
  assert.match(html, /<a class="btn btn-primary" href="fundadores\.html" data-billing-cta hidden data-i18n="mem\.fund\.join">Join Nodal Fundadores<\/a>/);
  assert.doesNotMatch(html, /data-billing-price/);
  assert.doesNotMatch(html, /US\$\d+|S\/\s?\d/);
});

test('city search proxies global city provider for authenticated profile autocomplete', async (t) => {
  let captured;
  const citySearch = createCitySearch({
    baseUrl: 'https://city-provider.example/search',
    minIntervalMs: 0,
    // Its own settings, not the process's: the Vercel build runs this with the deployment's CITY_SEARCH_* values.
    env: {},
    fetchImpl: async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        json: async () => ([
          {
            name: 'Mococa',
            city: 'Mococa',
            region: 'São Paulo',
            country: 'Brasil',
            countryCode: 'BR',
            latitude: -21.4647310,
            longitude: -47.0024050,
          },
        ]),
      };
    },
  });
  const { base } = await bootDbHandle(t, { citySearch });
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'City Searcher',
    email: 'city-searcher@example.com',
    password: 'correct-horse',
  });
  const res = await fetch(`${base}/api/cities?q=mococa`, {
    headers: { Cookie: cookiePair(signup), 'Accept-Language': 'pt-BR' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.cities[0].label, 'Mococa, São Paulo, Brasil');
  assert.equal(body.cities[0].countryCode, 'BR');
  assert.equal(captured.url.searchParams.get('namePrefix'), 'mococa');
  assert.equal(captured.url.searchParams.get('types'), 'CITY');
  assert.equal(captured.opts.headers['User-Agent'], 'NODAL city search/1.0');
});

test('static server does not expose deploy metadata or internal docs', async (t) => {
  const base = await boot(t);
  for (const path of [
    '/server/server.js',
    '/package.json',
    '/package-lock.json',
    '/vercel.json',
    '/DEPLOYMENT.md',
    '/api/index.js',
    '/scripts/build-static.js',
    '/tests/api.test.js',
    '/web/pages/index.html',
    '/web/assets/source/nodal-wordmark.png',
    '/supabase/migrations/20260709_production_core.sql',
    '/docs/private-plan.md',
    '/docs/nodal-member-journey/nodal-journey.html',
    '/.env.example',
  ]) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 404, `${path} should not be public`);
  }
});

test('auth: signup creates a user session and duplicate email is rejected', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Ana Pereira',
    email: 'ana@example.com',
    password: 'correct-horse',
  });
  assert.equal(signup.status, 201);
  assert.match(signup.headers.get('set-cookie'), /nodal_session=.*HttpOnly/);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.email, 'ana@example.com');

  const dupe = await postJson(base, '/api/auth/signup', {
    fullName: 'Ana Again',
    email: 'ana@example.com',
    password: 'correct-horse',
  });
  assert.equal(dupe.status, 409);
  assert.equal((await dupe.json()).error, 'signup could not be completed');
});

test('auth: signup hides provider rate-limit details behind a useful retry message', async (t) => {
  const repository = {
    async resolveSession() { return { user: null, cookies: [] }; },
    async signup() {
      throw Object.assign(new Error('email rate limit exceeded'), { status: 429 });
    },
    close() {},
  };
  const base = await bootApp(t, createApp({ repository }));
  const response = await postJson(base, '/api/auth/signup', {
    fullName: 'Rate Limited Member',
    email: 'member@example.com',
    password: 'correct-horse',
  });

  assert.equal(response.status, 429);
  const body = await response.json();
  assert.equal(body.error, 'Confirmation email is temporarily unavailable. Please try again later.');
  assert.doesNotMatch(body.error, /rate limit/i);
});

test('auth: signup never exposes provider database errors', async (t) => {
  const repository = {
    async resolveSession() { return { user: null, cookies: [] }; },
    async signup() {
      throw Object.assign(new Error(
        'insert or update on table "profile_preferences" violates foreign key constraint',
      ), { status: 409 });
    },
    close() {},
  };
  const base = await bootApp(t, createApp({ repository }));
  const response = await postJson(base, '/api/auth/signup', {
    fullName: 'Existing Member',
    email: 'member@example.com',
    password: 'correct-horse',
  });

  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(
    body.error,
    'Account creation could not be completed. If you already confirmed your email, sign in.',
  );
  assert.doesNotMatch(body.error, /profile_preferences|foreign key|constraint/i);
});

test('auth: repeated login attempts are rate limited before password work', async (t) => {
  const base = await bootDb(t);
  let last;
  for (let i = 0; i < 10; i += 1) {
    last = await postJson(base, '/api/auth/login', {
      email: 'nobody@example.com',
      password: 'wrong-password',
    });
    assert.equal(last.status, 401);
  }
  const limited = await postJson(base, '/api/auth/login', {
    email: 'nobody@example.com',
    password: 'wrong-password',
  });
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('retry-after'), /^\d+$/);
});

test('resolved session cookies are propagated to the response', async (t) => {
  const repository = {
    async resolveSession() {
      return {
        user: null,
        cookies: ['nodal_session=refreshed; HttpOnly; Path=/; SameSite=Lax'],
      };
    },
    close() {},
  };
  const base = await bootApp(t, createApp({ repository }));
  const response = await fetch(`${base}/api/auth/state`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /nodal_session=refreshed/);
});

test('auth: login, profile persistence and logout', async (t) => {
  const base = await bootDb(t);
  await postJson(base, '/api/auth/signup', {
    fullName: 'Bruno Lima',
    email: 'bruno@example.com',
    password: 'correct-horse',
  });
  const login = await postJson(base, '/api/auth/login', {
    email: 'bruno@example.com',
    password: 'correct-horse',
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const patch = await fetch(`${base}/api/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      title: 'Urban Planner',
      city: 'Lima',
      topics: [{ name: 'Mobility', level: 2, validatedAt: 0, endorsedAt: 0 }],
      partC: { bio: 'Planner', linkedin: '', portfolio: '', references: '', availability: '2 h / month', consent: true },
      assessed: true,
    }),
  });
  assert.equal(patch.status, 200);
  const saved = await patch.json();
  assert.equal(saved.user.title, 'Urban Planner');
  assert.equal(saved.user.partC.availability, '2 h / month');

  const partialResponse = await patchJson(base, '/api/me', {
    partC: { bio: 'Planner and researcher' },
  }, { Cookie: cookie });
  const partial = await partialResponse.json();
  assert.equal(partial.user.partC.bio, 'Planner and researcher');
  assert.equal(partial.user.partC.availability, '2 h / month');
  assert.equal(partial.user.partC.consent, true);

  const logout = await postJson(base, '/api/auth/logout', {}, { Cookie: cookie });
  assert.equal(logout.status, 200);
  const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(me.status, 401);
});

test('profile PATCH rejects attempts to set the server-owned app_role', async (t) => {
  // If the profile endpoint ever accepts role metadata, a member could become an administrator.
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Role Boundary Member', email: 'role-boundary@example.com', password: 'correct-horse',
  });
  const response = await patchJson(base, '/api/me', { app_role: 'admin' }, { Cookie: cookiePair(signup) });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'app_role cannot be changed through profile updates');
});

test('privacy: member can export personal data and delete their account', async (t) => {
  const { db, base } = await bootDbHandle(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Privacy Member',
    email: 'privacy-member@example.com',
    password: 'correct-horse',
  });
  const signedUpUser = (await signup.clone().json()).user;
  const cookie = cookiePair(signup);
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(signedUpUser.id);
  await patchJson(base, '/api/me', {
    title: 'Civic ecologist',
    city: 'Mococa, São Paulo, Brazil',
    interests: ['water'],
    active: ['pm'],
    partC: { bio: 'Works with water justice.', consent: true },
  }, { Cookie: cookie });

  const repository = createRepository({ db });
  const catalogItem = await repository.createCatalogItem({
    kind: 'resource', subtype: null, status: 'published', visibility: 'public',
    translations: {
      en: { title: 'Privacy guide', summary: 'Summary', body: 'Body', cta: 'Express interest' },
      es: { title: 'Guía de privacidad', summary: 'Resumen', body: 'Cuerpo', cta: 'Expresar interés' },
      pt: { title: 'Guia de privacidade', summary: 'Resumo', body: 'Corpo', cta: 'Expressar interesse' },
    },
    organization: 'NODAL', location: '', topics: ['Privacy'], startsAt: null, deadlineAt: null, endDate: null,
    sourceLabel: 'NODAL official source', sourceUrl: 'https://example.test/privacy', sourceVerifiedAt: '2030-01-01T00:00:00.000Z',
    actionMode: 'interest', actionUrl: '', featured: false,
  }, signedUpUser.id);
  const interestWrite = await fetch(`${base}/api/catalog/${catalogItem.id}/interest`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ message: 'Include this owned interest in my export.' }),
  });
  assert.equal(interestWrite.status, 200);

  const exported = await (await fetch(`${base}/api/me/export`, { headers: { Cookie: cookie } })).json();
  assert.equal(exported.data.user.email, 'privacy-member@example.com');
  assert.equal(exported.data.user.title, 'Civic ecologist');
  assert.equal(exported.data.user.city, 'Mococa, São Paulo, Brazil');
  assert.equal(exported.data.user.passwordHash, undefined);
  assert.equal(exported.data.user.password_hash, undefined);
  assert.ok(Array.isArray(exported.data.follows));
  assert.ok(Array.isArray(exported.data.interactions));
  assert.deepEqual(exported.data.catalogInterests.map((interest) => ({ itemId: interest.itemId, message: interest.message })), [{
    itemId: catalogItem.id,
    message: 'Include this owned interest in my export.',
  }]);

  const rejected = await fetch(`${base}/api/me`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ confirmEmail: 'wrong@example.com' }),
  });
  assert.equal(rejected.status, 400);

  const deleted = await fetch(`${base}/api/me`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ confirmEmail: 'privacy-member@example.com' }),
  });
  assert.equal(deleted.status, 200);
  assert.match(deleted.headers.get('set-cookie'), /nodal_session=;/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM catalog_interests WHERE item_id = ?').get(catalogItem.id).count, 0);
  const retainedCatalog = db.prepare('SELECT created_by, updated_by, published_by FROM catalog_items WHERE id = ?').get(catalogItem.id);
  assert.deepEqual({ ...retainedCatalog }, { created_by: null, updated_by: null, published_by: null });
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } })).status, 401);
});

test('privacy: consent revocation invalidates a shared cache across app instances', async (t) => {
  const db = createDatabase({ filename: ':memory:' });
  const cache = new MemoryCache();
  t.after(() => db.close());
  const first = await bootApp(t, createApp({ db, cache }));
  const second = await bootApp(t, createApp({ db, cache }));

  const viewerSignup = await postJson(first, '/api/auth/signup', {
    fullName: 'Cache Viewer',
    email: 'cache-viewer@example.com',
    password: 'correct-horse',
  });
  const viewerCookie = cookiePair(viewerSignup);
  const peerSignup = await postJson(second, '/api/auth/signup', {
    fullName: 'Cache Peer',
    email: 'cache-peer@example.com',
    password: 'correct-horse',
  });
  const peerCookie = cookiePair(peerSignup);

  await patchJson(first, '/api/me', {
    city: 'Lima',
    interests: ['mobility'],
    active: ['pm'],
    partC: { consent: true },
  }, { Cookie: viewerCookie });
  await patchJson(second, '/api/me', {
    city: 'Lima',
    interests: ['mobility'],
    active: ['pm'],
    partC: { consent: true },
  }, { Cookie: peerCookie });

  const primed = await fetch(`${first}/api/recommendations/me`, { headers: { Cookie: viewerCookie } });
  assert.equal(primed.headers.get('x-cache'), 'MISS');
  assert.ok((await primed.json()).recommendations.some((user) => user.name === 'Cache Peer'));

  await patchJson(second, '/api/me', { partC: { consent: false } }, { Cookie: peerCookie });
  const refreshed = await fetch(`${first}/api/recommendations/me`, { headers: { Cookie: viewerCookie } });
  assert.equal(refreshed.headers.get('x-cache'), 'MISS');
  assert.ok(!(await refreshed.json()).recommendations.some((user) => user.name === 'Cache Peer'));
});

test('privacy: account deletion makes cached recommendation data unreachable', async (t) => {
  const db = createDatabase({ filename: ':memory:' });
  const cache = new MemoryCache();
  t.after(() => db.close());
  const base = await bootApp(t, createApp({ db, cache }));

  const viewerSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Delete Cache Viewer',
    email: 'delete-cache-viewer@example.com',
    password: 'correct-horse',
  });
  const viewerCookie = cookiePair(viewerSignup);
  const peerSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Delete Cache Peer',
    email: 'delete-cache-peer@example.com',
    password: 'correct-horse',
  });
  const peerCookie = cookiePair(peerSignup);

  for (const [cookie, title] of [[viewerCookie, 'Viewer'], [peerCookie, 'Peer']]) {
    await patchJson(base, '/api/me', {
      title,
      city: 'Lima',
      interests: ['housing'],
      active: ['am'],
      partC: { consent: true },
    }, { Cookie: cookie });
  }

  const primed = await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: viewerCookie } });
  assert.ok((await primed.json()).recommendations.some((user) => user.name === 'Delete Cache Peer'));

  const deleted = await fetch(`${base}/api/me`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: peerCookie },
    body: JSON.stringify({ confirmEmail: 'delete-cache-peer@example.com' }),
  });
  assert.equal(deleted.status, 200);

  const refreshed = await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: viewerCookie } });
  assert.equal(refreshed.headers.get('x-cache'), 'MISS');
  assert.ok(!(await refreshed.json()).recommendations.some((user) => user.name === 'Delete Cache Peer'));
});

test('profile updates cannot forge validation markers or gated mentor state', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Carla Trust',
    email: 'carla@example.com',
    password: 'correct-horse',
  });
  const cookie = cookiePair(signup);

  const patch = await patchJson(base, '/api/me', {
    topics: [{ name: 'Mobility', level: 4, validatedAt: 4, endorsedAt: 4 }],
    indicators: { leadership: 'Regularly', transmission: 'No' },
    requests: { project: true, unknown: true },
    mentorApplied: true,
    assessed: true,
  }, { Cookie: cookie });
  assert.equal(patch.status, 200);
  const user = (await patch.json()).user;
  assert.deepEqual(user.topics, [{ name: 'Mobility', level: 3, validatedAt: 0, endorsedAt: 0 }]);
  assert.equal(user.mentorApplied, false);
  assert.equal(user.requests.project, false);
  assert.equal(user.requests.unknown, undefined);
});

test('directory consent filters member listing and recommendations', async (t) => {
  const base = await bootDb(t);
  const aliceSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Alice Visible',
    email: 'alice-visible@example.com',
    password: 'correct-horse',
  });
  const aliceCookie = cookiePair(aliceSignup);
  const bobSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Bob Hidden',
    email: 'bob-hidden@example.com',
    password: 'correct-horse',
  });
  const bobCookie = cookiePair(bobSignup);

  await patchJson(base, '/api/me', {
    city: 'Lima',
    interests: ['climate'],
    partC: { linkedin: 'https://www.linkedin.com/in/alice-visible', consent: true },
  }, { Cookie: aliceCookie });
  await patchJson(base, '/api/me', {
    city: 'Lima',
    interests: ['climate'],
    partC: { linkedin: 'https://www.linkedin.com/in/bob-hidden', consent: false },
  }, { Cookie: bobCookie });

  const users = await (await fetch(`${base}/api/users`, { headers: { Cookie: aliceCookie } })).json();
  assert.ok(users.users.some((u) => u.name === 'Alice Visible'));
  assert.ok(!users.users.some((u) => u.name === 'Bob Hidden'));

  const recs = await (await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: aliceCookie } })).json();
  assert.ok(!recs.recommendations.some((u) => u.name === 'Bob Hidden'));
});

test('recommendations use arbitrary roles and global city labels from real profiles', async (t) => {
  const base = await bootDb(t);
  const viewerSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Global Viewer',
    email: 'global-viewer@example.com',
    password: 'correct-horse',
  });
  const viewerCookie = cookiePair(viewerSignup);
  const peerSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Global Peer',
    email: 'global-peer@example.com',
    password: 'correct-horse',
  });
  const peerCookie = cookiePair(peerSignup);

  await patchJson(base, '/api/me', {
    title: 'Water justice organizer',
    city: 'Mococa, São Paulo, Brazil',
    interests: ['water', 'public space'],
    active: ['pm'],
    partC: { consent: true },
  }, { Cookie: viewerCookie });
  await patchJson(base, '/api/me', {
    title: 'Participatory hydrologist',
    city: 'mococa, sao paulo, brazil',
    interests: ['water', 'climate'],
    active: ['pm'],
    partC: { consent: true },
  }, { Cookie: peerCookie });

  const recs = await (await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: viewerCookie } })).json();
  const peer = recs.recommendations.find((u) => u.name === 'Global Peer');
  assert.ok(peer, 'peer with arbitrary role and global city should be recommended');
  assert.equal(peer.role, 'Participatory hydrologist');
  assert.equal(peer.reasons.sameCity, true);
  assert.ok(peer.reasons.sharedInterests.includes('water'));
});

test('interactions are bounded, rate limited, and cannot poison the target deck', async (t) => {
  const { db, base } = await bootDbHandle(t);
  const victimSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Victim Member',
    email: 'victim@example.com',
    password: 'correct-horse',
  });
  const victim = (await victimSignup.clone().json()).user;
  const victimCookie = cookiePair(victimSignup);
  const attackerSignup = await postJson(base, '/api/auth/signup', {
    fullName: 'Attacker Member',
    email: 'attacker@example.com',
    password: 'correct-horse',
  });
  const attackerCookie = cookiePair(attackerSignup);

  await patchJson(base, '/api/me', {
    city: 'Lima',
    interests: ['housing'],
    active: ['am'],
    partC: { consent: true },
  }, { Cookie: victimCookie });
  await patchJson(base, '/api/me', {
    city: 'Quito',
    interests: ['marine biology'],
    active: ['eve'],
    partC: { consent: true },
  }, { Cookie: attackerCookie });

  const before = await (await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: victimCookie } })).json();
  assert.deepEqual(before.recommendations, []);

  assert.equal((await postJson(base, '/api/users/me/interactions', { targetId: victim.id, type: 'message' }, { Cookie: attackerCookie })).status, 400);
  // The rejected forged event above also consumes the request budget.
  for (let i = 0; i < 59; i += 1) {
    const res = await postJson(base, '/api/users/me/interactions', { targetId: victim.id, type: 'skip' }, { Cookie: attackerCookie });
    assert.equal(res.status, 200);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM interactions').get().n, 50);

  const limited = await postJson(base, '/api/users/me/interactions', { targetId: victim.id, type: 'skip' }, { Cookie: attackerCookie });
  assert.equal(limited.status, 429);

  const after = await (await fetch(`${base}/api/recommendations/me`, { headers: { Cookie: victimCookie } })).json();
  assert.deepEqual(after.recommendations, []);
});

test('auth: private pages and user APIs require a session', async (t) => {
  const base = await bootDb(t);
  const page = await fetch(`${base}/dashboard.html`, { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/login\.html/);
  const encoded = await fetch(`${base}/%64ashboard.html`, { redirect: 'manual' });
  assert.equal(encoded.status, 302);
  assert.match(encoded.headers.get('location'), /^\/login\.html\?next=%2Fdashboard\.html/);
  assert.equal((await fetch(`${base}/api/users`)).status, 401);
  assert.equal((await fetch(`${base}/api/recommendations/me`)).status, 401);
});

test('malformed metadata and backslash next values fail safely', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Dana Redirect',
    email: 'dana@example.com',
    password: 'correct-horse',
  });
  const cookie = cookiePair(signup);

  const redirect = await fetch(`${base}/login.html?next=/%5Cevil.example/phish`, {
    headers: { Cookie: cookie },
    redirect: 'manual',
  });
  assert.equal(redirect.status, 302);
  // The empty fragment keeps a confirmation link's tokens out of the next page's address.
  assert.equal(redirect.headers.get('location'), '/dashboard.html#');

  const malformedCookie = await fetch(`${base}/api/health`, { headers: { Cookie: 'nodal_session=%E0%A4%A' } });
  assert.equal(malformedCookie.status, 200);

  const malformedHost = await rawRequest(base, { path: '/api/health', headers: { Host: '[' } });
  assert.equal(malformedHost.status, 200);
});

test('signing in from a course link preserves the selected course, session and discussion', async (t) => {
  const base = await bootDb(t);
  const destination = '/course.html?id=72e3cc56-a506-4a1b-97b5-9333e8d283ca&module=9a3e58ed-44b1-4706-8791-f375135d0661&view=discussion';
  const page = await fetch(base + destination, { redirect: 'manual' });
  assert.equal(page.status, 302);
  const login = page.headers.get('location');
  assert.equal(new URL(login, base).searchParams.get('next'), destination);
  const signup = await postJson(base, '/api/auth/signup', { fullName: 'Course Visitor', email: 'course-visitor@example.test', password: 'course-visitor-test' });
  const signedIn = await fetch(base + login, { redirect: 'manual', headers: { Cookie: cookiePair(signup) } });
  assert.equal(signedIn.headers.get('location'), `${destination}#`);
});

test('a signed-out private link that names a supported language opens sign-in in that language', async (t) => {
  const base = await bootDb(t);
  const location = async path => (await fetch(base + path, { redirect: 'manual' })).headers.get('location');
  assert.equal(await location('/course.html?id=c1&encuesta=1&lang=es'), `/login.html?next=${encodeURIComponent('/course.html?id=c1&encuesta=1&lang=es')}&lang=es`);
  assert.equal(new URL(await location('/dashboard.html?lang=pt'), base).searchParams.get('lang'), 'pt');
  // No language, or one the site does not have, leaves the sign-in link as it was.
  assert.equal(await location('/course.html?id=c1'), `/login.html?next=${encodeURIComponent('/course.html?id=c1')}`);
  for (const lang of ['fr', 'ES', '']) assert.equal(await location(`/course.html?id=c1&lang=${lang}`), `/login.html?next=${encodeURIComponent(`/course.html?id=c1&lang=${lang}`)}`, lang);
});

test('public authentication and health do not wait for a stale existing session', async (t) => {
  const repository = {
    resolveSession() { throw new Error('Existing session provider is stalled'); },
    login: async () => ({ status: 200, user: { id: 'signed-in' }, cookies: [] }),
  };
  const base = await bootApp(t, createApp({ repository }));
  const health = await fetch(base + '/api/health', { headers: { Cookie: 'nodal_session=stale' } });
  assert.equal(health.status, 200);
  const login = await postJson(base, '/api/auth/login', { email: 'member@example.test', password: 'test-password' }, { Cookie: 'nodal_session=stale', Origin: base });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.id, 'signed-in');
});

test('static serving: pages resolve, traversal does not', async (t) => {
  const base = await boot(t);
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  const image = await fetch(`${base}/assets/nodal-wordmark.webp`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.equal((await fetch(`${base}/..%2f..%2fetc%2fpasswd`)).status, 404);
  assert.equal((await fetch(`${base}/package.json/../server/server.js`)).status, 404);
  // A private page sends a signed-out visitor to sign-in. The store mode above is a test-only fixture with no page
  // gates, so this is asked of the database mode the deployed app runs.
  const payments = await fetch(`${await bootDb(t)}/payments.html`, { redirect: 'manual' });
  assert.equal(payments.status, 302);
  assert.equal(payments.headers.get('location'), `/login.html?next=${encodeURIComponent('/payments.html')}`);
});

test('static source map preserves public URLs without exposing source directories', () => {
  assert.equal(path.basename(staticSourcePath('/')), 'index.html');
  assert.equal(path.basename(staticSourcePath('/dashboard.html')), 'dashboard.html');
  assert.equal(path.basename(staticSourcePath('/styles.css')), 'styles.css');
  assert.equal(path.basename(staticSourcePath('/dashboard.js')), 'dashboard.js');
  assert.equal(path.basename(staticSourcePath('/assets/nodal-wordmark.webp')), 'nodal-wordmark.webp');
  assert.equal(staticSourcePath('/web/pages/index.html'), null);
  assert.equal(staticSourcePath('/server/server.js'), null);
  assert.equal(staticSourcePath('/tests/api.test.js'), null);
  assert.equal(staticSourcePath('/scripts/build-static.js'), null);
});

test('static assets bypass session resolution and carry reusable cache headers', async (t) => {
  let sessionResolutions = 0;
  const repository = {
    async resolveSession() {
      sessionResolutions += 1;
      return { user: null, cookies: [] };
    },
    close() {},
  };
  const base = await bootApp(t, createApp({ repository }));

  const asset = await fetch(`${base}/styles.css`, {
    headers: { Cookie: 'nodal_session=existing-session' },
  });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control'), /max-age=3600/);
  assert.equal(sessionResolutions, 0);

  const privatePage = await fetch(`${base}/dashboard.html`, {
    headers: { Cookie: 'nodal_session=existing-session' },
    redirect: 'manual',
  });
  assert.equal(privatePage.status, 302);
  assert.equal(sessionResolutions, 1);
});

const consentingMember = async (base, { name, email, city = 'Lima', title = 'Transport planner', consent = true }) => {
  const signup = await postJson(base, '/api/auth/signup', { fullName: name, email, password: 'corridor-2026' });
  assert.equal(signup.status, 201);
  const cookie = cookiePair(signup);
  const user = (await signup.clone().json()).user;
  await patchJson(base, '/api/me', {
    fullName: name,
    title,
    city,
    directoryConsent: consent,
    partC: { bio: `${name} works on bus corridors.`, linkedin: '', portfolio: 'https://example.test/folio', references: 'Ref One · ref@example.test', availability: '4 h / month' },
  }, { Cookie: cookie });
  return { cookie, id: user.id };
};
test('an old dashboard cannot restore directory consent by saving its cached profile', async t => {
  const base = await bootDb(t);
  const member = await consentingMember(base, { name: 'Ana Santos', email: 'old-tab@example.test' });
  const viewer = await consentingMember(base, { name: 'Lina Silva', email: 'directory-viewer@example.test' });
  const patch = async fields => {
    const response = await patchJson(base, '/api/me', fields, { Cookie: member.cookie });
    assert.equal(response.status, 200);
    return (await response.json()).user;
  };
  const listed = async () => (await getJson(base, '/api/users', viewer.cookie)).body.users.some(user => user.id === member.id);
  const { body: { user: cached } } = await getJson(base, '/api/auth/me', member.cookie);
  assert.equal(cached.partC.consent, true);
  assert.equal(await listed(), true);
  await patch({ directoryConsent: false });
  const legacy = Object.fromEntries(['fullName', 'title', 'interests', 'active', 'topics', 'skills',
    'indicators', 'partC', 'requests', 'mentorApplied', 'assessed', 'notifRead'].map(key => [key, cached[key]]));
  const saved = await patch({ ...legacy, fullName: 'Ana Silva' });
  assert.equal(saved.fullName, 'Ana Silva');
  assert.equal(saved.partC.consent, false);
  assert.equal(await listed(), false);
  await patch({ directoryConsent: true });
  assert.equal(await listed(), true);
  await patch({ ...legacy, partC: { ...legacy.partC, consent: false } });
  assert.equal(await listed(), false);
});
const getJson = async (base, path, cookie) => {
  const res = await fetch(`${base}${path}`, cookie ? { headers: { Cookie: cookie } } : undefined);
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
// The People search sends what was typed in a POST body, so an address never sits in a URL (or a request log).
const searchPeople = async (base, q, cookie, headers = {}) => {
  const res = await postJson(base, '/api/users/search', { q }, { ...(cookie ? { Cookie: cookie } : {}), ...headers });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

test('member search needs a session, skips you and anyone who never consented, and never returns an email', async (t) => {
  const base = await bootDb(t);
  const ana = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });
  const bruno = await consentingMember(base, { name: 'Bruno Dias', email: 'bruno@example.test', city: 'Recife', consent: false });

  assert.equal((await searchPeople(base, 'ana')).status, 401);

  const byName = await searchPeople(base, 'ana', bruno.cookie);
  assert.equal(byName.status, 200);
  assert.deepEqual(byName.body.users.map((u) => u.name), ['Ana Pereira']);
  assert.deepEqual(Object.keys(byName.body.users[0]).sort(), ['city', 'id', 'name', 'role']);

  // a full registration address resolves; a fragment of one must not
  const exact = await searchPeople(base, 'ana@example.test', bruno.cookie);
  assert.deepEqual(exact.body.users.map((u) => u.id), [ana.id]);
  const fragment = await searchPeople(base, '@example.test', bruno.cookie);
  assert.deepEqual(fragment.body.users, []);

  // you never find yourself, and an unlisted member is never found
  assert.deepEqual((await searchPeople(base, 'ana', ana.cookie)).body.users, []);
  assert.deepEqual((await searchPeople(base, 'bruno', ana.cookie)).body.users, []);

  // below the minimum query length nothing is scanned
  assert.deepEqual((await searchPeople(base, 'a', bruno.cookie)).body.users, []);
});

test('member search reads its query from a POST body sent by this site, and a GET never looks up an address', async (t) => {
  const base = await bootDb(t);
  const ana = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });
  const bruno = await consentingMember(base, { name: 'Bruno Dias', email: 'bruno@example.test', consent: false });

  assert.equal((await searchPeople(base, 'ana', bruno.cookie, { Origin: 'https://attacker.test' })).status, 403);
  // A query that is not text, or no query at all, is an empty search.
  for (const q of [['ana'], { q: 'ana' }, 42, undefined]) assert.deepEqual((await searchPeople(base, q, bruno.cookie)).body.users, [], JSON.stringify(q));
  const invalid = await fetch(`${base}/api/users/search`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: bruno.cookie }, body: '{"q":' });
  assert.equal(invalid.status, 400);

  // A dashboard loaded before the search moved to POST still finds a name by GET; an address there is refused.
  assert.deepEqual((await getJson(base, '/api/users/search?q=ana', bruno.cookie)).body.users.map((u) => u.id), [ana.id]);
  for (const q of ['ana@example.test', 'ana@']) {
    const byAddress = await getJson(base, `/api/users/search?q=${encodeURIComponent(q)}`, bruno.cookie);
    assert.equal(byAddress.status, 400, q);
    assert.equal(byAddress.body.users, undefined, q);
  }
});

test('a member card shows directory fields only, and hides members who never consented', async (t) => {
  const base = await bootDb(t);
  const ana = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });
  const bruno = await consentingMember(base, { name: 'Bruno Dias', email: 'bruno@example.test', consent: false });

  assert.equal((await getJson(base, `/api/users/${ana.id}`)).status, 401);
  assert.equal((await getJson(base, '/api/users/not a valid id', ana.cookie)).status, 400);
  assert.equal((await getJson(base, '/api/users/11111111-1111-1111-1111-111111111111', ana.cookie)).status, 404);

  const card = await getJson(base, `/api/users/${ana.id}`, bruno.cookie);
  assert.equal(card.status, 200);
  assert.equal(card.body.self, false);
  assert.equal(card.body.user.fullName, 'Ana Pereira');
  assert.equal(card.body.user.email, undefined, 'a member card must never carry an email');
  assert.equal(card.body.user.partC.portfolio, '', 'portfolio stays private');
  assert.equal(card.body.user.partC.references, '', 'reference contacts stay private');
  assert.ok(card.body.user.partC.bio.includes('bus corridors'));

  // your own record still comes back whole
  const own = await getJson(base, `/api/users/${ana.id}`, ana.cookie);
  assert.equal(own.body.self, true);
  assert.equal(own.body.user.email, 'ana@example.test');
  assert.equal(own.body.user.partC.references, 'Ref One · ref@example.test');

  // an unlisted member is indistinguishable from one that does not exist
  assert.equal((await getJson(base, `/api/users/${bruno.id}`, ana.cookie)).status, 404);
});

test('member search is rate limited per session', async (t) => {
  const base = await bootDb(t);
  const ana = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });
  let limited = null;
  for (let i = 0; i < 60 && !limited; i += 1) {
    const res = await postJson(base, '/api/users/search', { q: 'ana' }, { Cookie: ana.cookie });
    if (res.status === 429) limited = res;
    else await res.arrayBuffer();
  }
  assert.ok(limited, 'expected the search endpoint to start refusing');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  await limited.arrayBuffer();
});

test('a request target starting with // is a path, not another origin', async (t) => {
  const base = await bootDb(t);
  // "//" used to throw inside URL parsing and surface as a 500
  const root = await fetch(`${base}//`);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /<title/);

  // the host in "//host/path" must not win over the server's own base
  const spoof = await fetch(`${base}//evil.example/dashboard.html`, { redirect: 'manual' });
  assert.equal(spoof.status, 404, 'should resolve to /evil.example/dashboard.html and miss');

  const deep = await fetch(`${base}///`);
  assert.ok(deep.status < 500, `expected no server error, got ${deep.status}`);

  // the routing decision and the file lookup must read the same path
  const encoded = await fetch(`${base}/%2f%2fdashboard.html`, { redirect: 'manual' });
  assert.ok([302, 400, 404].includes(encoded.status), `unexpected ${encoded.status}`);
  const traversal = await fetch(`${base}/assets/%252e%252e/%252e%252e/server/db.js`);
  assert.equal(traversal.status, 404, 'a double-encoded traversal must not resolve');
});

test('the globe reads the directory and says why you are not on it', async (t) => {
  const geocoded = [];
  const citySearch = {
    async search(query) {
      geocoded.push(query);
      if (String(query).toLowerCase() === 'mococa') {
        return { cities: [{ label: 'Mococa, São Paulo, Brazil', lat: -21.47, lon: -47.0 }] };
      }
      return { cities: [] };            // a city the provider cannot place
    },
  };
  const { base } = await bootDbHandle(t, { citySearch });

  const listed = await consentingMember(base, { name: 'João Lucas', email: 'joao@example.test', city: 'Mococa', title: 'Urbanista' });
  const quiet = await consentingMember(base, { name: 'Sem Consentimento', email: 'quiet@example.test', city: 'Recife', consent: false });

  assert.equal((await getJson(base, '/api/network/places')).status, 401);

  const seen = await getJson(base, '/api/network/places', listed.cookie);
  assert.equal(seen.status, 200);
  const mococa = seen.body.places.find((p) => p.city === 'Mococa');
  assert.ok(mococa, 'a city nobody hardcoded still reaches the map');
  assert.equal(mococa.lat, -21.47);
  /* The map has to name a person and give a way to reach them, so the card
     carries the member id (which links to their profile) and LinkedIn if they
     added one. Email stays out: knowing an address is how you find someone,
     not something a map should hand over. */
  assert.equal(mococa.people.length, 1);
  assert.equal(mococa.people[0].name, 'João Lucas');
  assert.equal(mococa.people[0].role, 'Urbanista');
  assert.ok(mococa.people[0].id, 'a member card must be reachable');
  assert.equal('email' in mococa.people[0], false, 'and must never carry an email');
  assert.equal(JSON.stringify(seen.body).includes('joao@example.test'), false);
  assert.equal(typeof seen.body.members, 'number');
  assert.deepEqual(seen.body.you, { listed: true, hasCity: true, onMap: true, city: 'Mococa' });
  // nobody who withheld consent leaks onto the map
  assert.equal(seen.body.places.some((p) => p.city === 'Recife'), false);

  const hidden = await getJson(base, '/api/network/places', quiet.cookie);
  assert.equal(hidden.body.you.listed, false, 'and they are told they are not listed');

  /* Coordinates are cached per city, independently of the per-viewer roll-up:
     read it as a DIFFERENT member so the roll-up cache misses and only the
     city cache can keep the geocoder from being called again. */
  const before = geocoded.length;
  await getJson(base, '/api/network/places', quiet.cookie);
  assert.equal(geocoded.length, before, 'city coordinates are cached across viewers');
});

test('the endpoints that cost money, quota or IO are all rate limited', async (t) => {
  const base = await bootDb(t);
  const member = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });
  const hammer = async (path, tries) => {
    for (let i = 0; i < tries; i += 1) {
      const res = await fetch(`${base}${path}`, { headers: { Cookie: member.cookie } });
      const body = await res.arrayBuffer();
      if (res.status === 429) return { limited: true, after: Number(res.headers.get('retry-after')), body };
    }
    return { limited: false };
  };
  for (const [path, tries] of [['/api/users', 80], ['/api/network/places', 80], ['/api/cities?q=lima', 80], ['/api/me/export', 20]]) {
    const out = await hammer(path, tries);
    assert.ok(out.limited, `${path} must refuse eventually`);
    assert.ok(out.after > 0, `${path} must say when to come back`);
  }
});

test('a rate limit follows the account, not a header the caller controls', async (t) => {
  const base = await bootDb(t);
  const old = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = 'true';
  t.after(() => { if (old === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = old; });

  let refused = 0;
  for (let i = 0; i < 16; i += 1) {
    // a fresh forged chain on every attempt: the leftmost entry must not be the key
    // no Origin header: a same-origin request, so CSRF passes and the limiter
    // is actually reached. The forged chain changes on every attempt.
    const res = await postJson(base, '/api/auth/login',
      { email: 'nobody@example.test', password: 'wrong-password-here' },
      { 'X-Forwarded-For': `10.0.0.${i}, 203.0.113.9` });
    await res.arrayBuffer();
    if (res.status === 429) refused += 1;
  }
  assert.ok(refused > 0, 'rotating X-Forwarded-For must not reset the login limit');
});

test('rate limiter buckets do not grow without bound', () => {
  const limiter = createWindowRateLimiter({ windowMs: 1000, limit: 1 });
  // Rotated addresses or emails each open a bucket: far more keys than any real client count.
  for (let i = 0; i < 1000; i += 1) limiter.take(`198.51.100.${i}`, 0);
  assert.equal(limiter.size, 1000);
  // A take made after their window has passed drops every expired bucket, so memory settles.
  assert.equal(limiter.take('203.0.113.7', 1001).ok, true);
  assert.equal(limiter.size, 1);
});

test('a cross-origin write is refused even with a valid session', async (t) => {
  const base = await bootDb(t);
  const member = await consentingMember(base, { name: 'Ana Pereira', email: 'ana@example.test' });

  /* The scenario that matters: CSRF needs the victim's cookie, so the forged
     request arrives authenticated. Origin is what has to stop it. */
  for (const [path, body] of [
    ['/api/me', { city: 'Somewhere Else' }],
    ['/api/checkout', { plan: 'membership', cycle: 'monthly' }],
    ['/api/auth/logout', {}],
  ]) {
    const res = await fetch(`${base}${path}`, {
      method: path === '/api/me' ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: member.cookie },
      body: JSON.stringify(body),
    });
    await res.arrayBuffer();
    assert.equal(res.status, 403, `${path} must refuse a foreign origin even when signed in`);
  }

  // the city must not have moved
  const me = await getJson(base, '/api/auth/me', member.cookie);
  assert.equal(me.body.user.city, 'Lima');

  // Sec-Fetch-Site is honoured even when no Origin is sent
  const sneaky = await fetch(`${base}/api/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site', Cookie: member.cookie },
    body: JSON.stringify({ city: 'Nope' }),
  });
  await sneaky.arrayBuffer();
  assert.equal(sneaky.status, 403);
});

test('a member pin is resolved by the server when the city changes, never sent by the client', async (t) => {
  let asked = 0;
  const citySearch = {
    async search(query) {
      asked += 1;
      if (String(query).toLowerCase() === 'mococa') return { cities: [{ label: 'Mococa, São Paulo, Brazil', lat: -21.47, lon: -47.0 }] };
      if (String(query).toLowerCase() === 'lima') return { cities: [{ label: 'Lima, Peru', lat: -12.04, lon: -77.03 }] };
      return { cities: [] };
    },
  };
  const { base } = await bootDbHandle(t, { citySearch });
  const me = await consentingMember(base, { name: 'João Lucas', email: 'joao@example.test', city: 'Mococa' });

  const saved = await getJson(base, '/api/auth/me', me.cookie);
  assert.deepEqual(saved.body.user.location, { lat: -21.47, lon: -47.0, label: 'Mococa, São Paulo, Brazil' });

  // a body that tries to place its own pin is ignored
  const forged = await patchJson(base, '/api/me', {
    city: 'Mococa', location: { lat: 0, lon: 0, label: 'Null Island' }, city_lat: 0, city_lon: 0,
  }, { Cookie: me.cookie });
  const after = (await forged.json()).user;
  assert.deepEqual(after.location, { lat: -21.47, lon: -47.0, label: 'Mococa, São Paulo, Brazil' });

  // drawing the map does not call the geocoder again: the pin is stored
  const before = asked;
  await getJson(base, '/api/network/places', me.cookie);
  assert.equal(asked, before, 'the globe must read stored coordinates');

  // and moving city moves the pin
  await patchJson(base, '/api/me', { city: 'Lima' }, { Cookie: me.cookie });
  const moved = await getJson(base, '/api/auth/me', me.cookie);
  assert.equal(moved.body.user.location.lat, -12.04);
});

test('the globe draws real relationships, filters by topic, and honours a member who declines to be named', async (t) => {
  const citySearch = {
    async search(query) {
      const known = { mococa: [-21.47, -47.0], lima: [-12.04, -77.03], osaka: [34.69, 135.5] };
      const hit = known[String(query).toLowerCase()];
      return { cities: hit ? [{ label: String(query), lat: hit[0], lon: hit[1] }] : [] };
    },
  };
  const { base } = await bootDbHandle(t, { citySearch });
  const withTopic = async (who, city, topic, listName) => {
    const m = await consentingMember(base, { name: who, email: `${who.replace(/\W/g, '')}@example.test`, city });
    await patchJson(base, '/api/me', {
      topics: [{ name: topic, level: 3 }], assessed: true,
      partC: { bio: '', linkedin: '', portfolio: '', references: '', availability: '', consent: true, listName },
    }, { Cookie: m.cookie });
    const me = await getJson(base, '/api/auth/me', m.cookie);
    return { ...m, id: me.body.user.id };
  };
  const joao = await withTopic('Joao', 'Mococa', 'Mobility', true);
  const ana = await withTopic('Ana', 'Lima', 'Mobility', true);
  await withTopic('Kenji', 'Osaka', 'Housing', false);

  await postJson(base, `/api/users/${joao.id}/follow`, { targetId: ana.id }, { Cookie: joao.cookie });

  const all = await getJson(base, '/api/network/places', joao.cookie);
  const cityAt = (i) => all.body.places[i].city;
  assert.deepEqual(all.body.links.map((l) => [cityAt(l.a), cityAt(l.b), l.weight].sort()), [['Lima', 'Mococa', 1].sort()]);
  assert.equal(JSON.stringify(all.body.links).includes(joao.id), false, 'a link names two places, never two people');

  // Kenji is counted in Osaka but not named there
  const osaka = all.body.places.find((p) => p.city === 'Osaka');
  assert.equal(osaka.members, 1);
  assert.equal(osaka.named, 0);
  assert.deepEqual(osaka.people, []);
  assert.equal(JSON.stringify(all.body).includes('Kenji'), false, 'a member who declined naming is never named');

  // the topic filter narrows who is counted
  const mobility = await getJson(base, '/api/network/places?topic=Mobility', joao.cookie);
  assert.deepEqual(mobility.body.places.map((p) => p.city).sort(), ['Lima', 'Mococa']);
  const housing = await getJson(base, '/api/network/places?topic=Housing', joao.cookie);
  assert.deepEqual(housing.body.places.map((p) => p.city), ['Osaka']);

  // and every place carries when its first member joined, for the timeline
  assert.ok(all.body.places.every((p) => typeof p.since === 'string'));
  assert.ok(all.body.topics.some((x) => x.name === 'Mobility' && x.members === 2));
});

/* you.onMap drives the console's "We could not place <city> on the map" note, which asks the member to retype the city.
   A topic filter leaves out every city where nobody holds the topic; that must not read as a city the map cannot place. */
test('a topic nobody in your city holds does not say your city is off the map', async (t) => {
  const citySearch = {
    async search(query) {
      // The provider places neither Trujillo nor Atlantis: their profile saves remember a miss and keep no pin.
      const known = { lima: [-12.04, -77.03], arequipa: [-16.4, -71.54] };
      const hit = known[String(query).toLowerCase()];
      return { cities: hit ? [{ label: String(query), lat: hit[0], lon: hit[1] }] : [] };
    },
  };
  const { db, base } = await bootDbHandle(t, { citySearch });
  const member = async (who, city, topic) => {
    const m = await consentingMember(base, { name: who, email: `${who.toLowerCase()}@example.test`, city });
    await patchJson(base, '/api/me', {
      topics: [{ name: topic, level: 3 }], assessed: true,
      partC: { bio: '', linkedin: '', portfolio: '', references: '', availability: '', consent: true },
    }, { Cookie: m.cookie });
    return m;
  };
  const rosa = await member('Rosa', 'Trujillo', 'Housing');
  const pedro = await member('Pedro', 'Trujillo', 'Housing');
  await member('Ana', 'Lima', 'Mobility');
  const nadia = await member('Nadia', 'Atlantis', 'Housing');
  const lucia = await member('Lucia', 'Arequipa', 'Housing');
  /* Rosa's pin was saved earlier, on another instance or over a month ago, so this instance's cache only remembers the
     provider's miss. Pedro has no pin. Under a topic, only Rosa's saved pin places Trujillo. */
  db.prepare('UPDATE users SET city_lat = -8.11, city_lon = -79.03 WHERE id = ?').run(rosa.id);
  // Nobody in Arequipa kept a pin: the whole map places it through the provider's remembered point.
  db.prepare('UPDATE users SET city_lat = NULL, city_lon = NULL WHERE id = ?').run(lucia.id);
  const you = async (who, query = '') => (await getJson(base, `/api/network/places${query}`, who.cookie)).body.you;

  for (const who of [rosa, pedro]) {
    assert.equal((await you(who)).onMap, true);
    const filtered = await getJson(base, '/api/network/places?topic=Mobility', who.cookie);
    assert.deepEqual(filtered.body.places.map((p) => p.city), ['Lima'], 'the filter still narrows the map');
    assert.deepEqual(filtered.body.you, { listed: true, hasCity: true, onMap: true, city: 'Trujillo' });
    assert.deepEqual(Object.keys(filtered.body).sort(), ['links', 'members', 'places', 'topics', 'you'], 'nothing else is sent');
  }
  assert.equal((await you(lucia)).onMap, true);
  assert.equal((await you(lucia, '?topic=Mobility')).onMap, true, 'a city the provider places, left out by the topic');
  // A city nobody can place is still reported, with or without a topic.
  assert.equal((await you(nadia)).onMap, false);
  assert.equal((await you(nadia, '?topic=Mobility')).onMap, false);
  assert.equal((await you(nadia, '?topic=Housing')).onMap, false);
});



test('a LinkedIn link is validated wherever it arrives, not only inside partC', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Nina Costa',
    email: 'nina@example.com',
    password: 'correct-horse',
  });
  const cookie = cookiePair(signup);

  /* An empty partC.linkedin is not null, so `??` never fell through to the
     top-level field — a javascript: URL went straight into the directory. */
  const sneaky = await patchJson(base, '/api/me', {
    linkedin: 'javascript:alert(document.domain)',
    partC: { linkedin: '', consent: true },
  }, { Cookie: cookie });
  assert.equal(sneaky.status, 400);

  const direct = await patchJson(base, '/api/me', {
    partC: { linkedin: 'javascript:alert(1)' },
  }, { Cookie: cookie });
  assert.equal(direct.status, 400);

  const good = await patchJson(base, '/api/me', {
    linkedin: 'https://www.linkedin.com/in/nina-costa',
    partC: { linkedin: '', consent: true },
  }, { Cookie: cookie });
  assert.equal(good.status, 200);

  const list = await fetch(`${base}/api/users`, { headers: { Cookie: cookie } });
  const { users } = await list.json();
  assert.ok(users.every((u) => !String(u.linkedin).startsWith('javascript:')));
});

test('part C keeps only the fields the form has, at the lengths it allows', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Otto Reis',
    email: 'otto@example.com',
    password: 'correct-horse',
  });
  const cookie = cookiePair(signup);
  const res = await patchJson(base, '/api/me', {
    partC: {
      bio: 'x'.repeat(5000),
      availability: '2 h / month',
      consent: true,
      listName: false,
      smuggled: '<img src=x onerror=alert(1)>',
      __proto__: { polluted: true },
    },
  }, { Cookie: cookie });
  assert.equal(res.status, 200);
  const { partC } = (await res.json()).user;
  assert.equal(partC.smuggled, undefined, 'unknown keys are dropped');
  assert.equal(partC.bio.length, 2000, 'text is capped');
  assert.equal(partC.availability, '2 h / month');
  assert.equal(partC.consent, true);
  assert.equal(partC.listName, false, 'the map opt-out survives');
  assert.equal({}.polluted, undefined);
});

test('GET and HEAD both report health', async (t) => {
  const base = await boot(t);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await fetch(`${base}/api/health`, { method: 'HEAD' })).status, 200);
});

test('a backend error never reaches the caller, on any route', async (t) => {
  /* Signup and login wrap their own provider errors. Every other route lets a
     4xx fall through to the request handler, which used to echo err.message —
     and a PostgREST message names columns, constraints and hints. The provider's
     status belongs to the request NODAL made, so it answers 502 (audit 22 Oct). */
  const backendError = Object.assign(
    new Error('column profiles.city_lat does not exist'),
    { status: 400, expose: false },
  );
  const repository = {
    async resolveSession() { return { user: { id: 'u1', email: 'm@example.com' }, cookies: [] }; },
    toApiUser(user) { return user; },
    async getNetworkRevision() { return 'test-revision'; },
    async listDirectoryUsers() { throw backendError; },
    close() {},
  };
  const base = await bootApp(t, createApp({ repository }));
  const res = await fetch(`${base}/api/users`, { headers: { Cookie: 'nodal_session=x' } });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, 'internal error');
  assert.doesNotMatch(body.error, /profiles|city_lat|column/i);
});

test('our own 4xx messages still say what went wrong', async (t) => {
  const base = await bootDb(t);
  const signup = await postJson(base, '/api/auth/signup', {
    fullName: 'Vera Pinto',
    email: 'vera@example.com',
    password: 'correct-horse',
  });
  const cookie = cookiePair(signup);
  const res = await fetch(`${base}/api/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'text/plain', Cookie: cookie },
    body: 'not json',
  });
  assert.equal(res.status, 415);
  assert.equal((await res.json()).error, 'expected application/json');
});

const stubCities = () => ({
  async search(query) {
    const known = { lima: [-12.04, -77.03], bogota: [4.71, -74.07] };
    const hit = known[String(query).toLowerCase()];
    return { cities: hit ? [{ label: String(query), lat: hit[0], lon: hit[1] }] : [] };
  },
});

test('the globe payload carries an ETag and answers 304 when it has not changed', async (t) => {
  const { base } = await bootDbHandle(t, { citySearch: stubCities() });
  const member = await consentingMember(base, { name: 'Etag Member', email: 'etag@example.test', city: 'Lima' });

  const first = await fetch(`${base}/api/network/places`, { headers: { Cookie: member.cookie } });
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag, /^"[A-Za-z0-9_-]{24}"$/, 'a strong validator, not a weak one');

  const second = await fetch(`${base}/api/network/places`, {
    headers: { Cookie: member.cookie, 'If-None-Match': etag },
  });
  assert.equal(second.status, 304);
  assert.equal(second.headers.get('etag'), etag, '304 repeats the validator');
  assert.equal(await second.text(), '', '304 carries no body');

  // a conditional request must still be an authenticated one
  const anon = await fetch(`${base}/api/network/places`, { headers: { 'If-None-Match': etag } });
  assert.equal(anon.status, 401);
});

test('the globe ETag changes when the network does', async (t) => {
  const { base } = await bootDbHandle(t, { citySearch: stubCities() });
  const first = await consentingMember(base, { name: 'First Member', email: 'first@example.test', city: 'Lima' });
  const before = (await fetch(`${base}/api/network/places`, { headers: { Cookie: first.cookie } })).headers.get('etag');

  await consentingMember(base, { name: 'Second Member', email: 'second@example.test', city: 'Bogota' });

  // At once: the snapshots are keyed by the database revision, which the sign-up moved.
  const after = (await fetch(`${base}/api/network/places`, { headers: { Cookie: first.cookie } })).headers.get('etag');
  assert.notEqual(after, before, 'a new city must invalidate the validator');
});

test('the globe has its own rate limit, separate from the directory', async (t) => {
  const old = process.env.NETWORK_RATE_LIMIT;
  process.env.NETWORK_RATE_LIMIT = '3';
  t.after(() => { if (old === undefined) delete process.env.NETWORK_RATE_LIMIT; else process.env.NETWORK_RATE_LIMIT = old; });
  const { base } = await bootDbHandle(t, { citySearch: stubCities() });
  const member = await consentingMember(base, { name: 'Busy Member', email: 'busy@example.test', city: 'Lima' });

  let last;
  for (let i = 0; i < 4; i += 1) {
    last = await fetch(`${base}/api/network/places`, { headers: { Cookie: member.cookie } });
  }
  assert.equal(last.status, 429, 'the globe exhausts its own budget');
  // the directory draws on readLimiter and must be untouched
  const directory = await fetch(`${base}/api/users`, { headers: { Cookie: member.cookie } });
  assert.equal(directory.status, 200, 'a busy globe must not starve the directory');
});
