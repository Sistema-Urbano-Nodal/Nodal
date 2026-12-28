import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/server.js';
import { createDatabase, createUser } from '../server/db.js';
import { createSession } from '../server/auth.js';
import { preparePageHtml } from '../server/page-shell.js';

async function boot(t, pilotMode, enrollmentOpen = false) {
  const db = createDatabase({ filename: ':memory:' });
  const user = createUser(db, { fullName: 'Loading QA', email: 'loading@example.test', passwordHash: 'unusable' });
  const cookie = createSession(db, user.id).cookie.split(';')[0];
  const server = createApp({ db, pilotMode, enrollmentOpen });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  return { base: `http://127.0.0.1:${server.address().port}`, cookie };
}

for (const mode of [true, false]) test(`initial HTML includes the actual pilot mode (${mode}) without a prototype notice`, async t => {
  const { base, cookie } = await boot(t, mode);
  for (const page of ['dashboard', 'courses', 'course', 'profile', 'opportunities']) {
    const response = await fetch(`${base}/${page}.html`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200, page);
    const html = await response.text();
    assert.match(html, new RegExp(`<html[^>]* data-pilot="${mode}"`), page);
    assert.doesNotMatch(html, /data-pilot-banner/);
    assert.equal(response.headers.get('cache-control'), ['dashboard', 'profile'].includes(page) ? 'private, no-cache' : 'no-store');
    assert.match(response.headers.get('content-security-policy'), /font-src 'self'/);
  }
  const home = await (await fetch(base + '/')).text();
  assert.equal(home, preparePageHtml(readFileSync(new URL('../web/pages/index.html', import.meta.url), 'utf8'), { enrollmentOpen: false }));
  // Sign-in carries no course-pilot notice in either mode: it is served as written, less the Google sign-in block, which
  // this server (a local database) does not offer.
  const signIn = readFileSync(new URL('../web/pages/login.html', import.meta.url), 'utf8');
  assert.equal(await (await fetch(base + '/login.html')).text(), signIn.replace(/<template data-google="on">[\s\S]*?<\/template>/g, ''));
  const head = await fetch(base + '/login.html', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(await head.text(), '');
});

test('pilot shell preparation is idempotent and reversible for static builds', () => {
  const raw = readFileSync(new URL('../web/pages/opportunities.html', import.meta.url), 'utf8');
  const enabled = preparePageHtml(raw, { pilotMode: true });
  assert.equal(preparePageHtml(enabled, { pilotMode: true }), enabled);
  const disabled = preparePageHtml(enabled, { pilotMode: false });
  assert.match(disabled, /data-pilot="false"/);
  assert.doesNotMatch(disabled, /data-pilot-banner/);
  assert.equal(preparePageHtml(disabled, { pilotMode: true }), enabled);
});

test('the Google sign-in block is kept only when the caller says the server can finish it', () => {
  const html = '<html data-enrollment data-pilot><template data-google="on"><a id="g">Continue with Google</a></template><template data-enrollment="open">open</template></html>';
  assert.match(preparePageHtml(html, { googleSignIn: true }), /<html[^>]*><a id="g">Continue with Google<\/a><\/html>/);
  // Left out by default: the static build and every caller that does not know pass nothing.
  for (const options of [undefined, {}, { googleSignIn: false }, { pilotMode: false }]) assert.doesNotMatch(preparePageHtml(html, options), /google/i);
  assert.match(preparePageHtml(html, { enrollmentOpen: true }), /<html[^>]*>open<\/html>/, 'the two switches do not touch each other');
  const login = readFileSync(new URL('../web/pages/login.html', import.meta.url), 'utf8');
  assert.equal((preparePageHtml(login, { googleSignIn: true }).match(/class="auth-google"/g) || []).length, 2);
  assert.doesNotMatch(preparePageHtml(login, { googleSignIn: true }), /<template/);
  assert.doesNotMatch(preparePageHtml(login), /google|<template/i);
});

test('local fonts are cacheable public resources and cannot expose arbitrary source files', async t => {
  const { base } = await boot(t, true);
  const font = await fetch(base + '/assets/fonts/montserrat-v31-latin-normal.woff2');
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.match(font.headers.get('cache-control'), /public, max-age=3600/);
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString(), 'wOF2');
  for (const resource of ['fonts.css', 'assets/fonts/OFL.txt']) {
    const response = await fetch(base + '/' + resource); assert.equal(response.status, 200); await response.text();
  }
  for (const resource of ['assets/fonts/SOURCES.json', 'assets/fonts/not-a-font.woff2', 'assets/fonts/../../server/server.js']) {
    const response = await fetch(base + '/' + resource); assert.equal(response.status, 404); await response.text();
  }
});

test('the pause applies to direct public links and to member navigation, independently of pilot mode', async t => {
  const { base, cookie } = await boot(t, false, false);
  for (const page of ['fundadores','terminos-fundadores','community','dashboard','profile','course','courses','knowledge','resources']) {
    const response = await fetch(base + '/' + page + '.html', { headers: { Cookie: cookie }, redirect: 'manual' });
    assert.equal(response.status, 200, page);
    const html = await response.text();
    assert.doesNotMatch(html, /<template|payments\.html|data-supporter-link|Membership applications|S\/ *\d|data-fund-join/, page);
    if (['fundadores','terminos-fundadores','community'].includes(page)) assert.match(html, /Coming soon/, page);
    if (['course','courses','knowledge','resources'].includes(page)) assert.match(html, /data-enrollment="paused"/, page);
  }
});
