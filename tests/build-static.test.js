import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildStatic, checkBrowserSource } from '../scripts/build-static.js';

test('browser source preflight blocks embedded keys and configured private links without echoing them', () => {
  const env = { MERCADOPAGO_LINK_ANNUAL: 'https://mpago.la/private-fixture' };
  for (const value of ['sb_secret_' + 'x'.repeat(32), 'sk_live_' + 'z'.repeat(24), 'smtps://user:fixture@mail.invalid',
    env.MERCADOPAGO_LINK_ANNUAL, '-----BEGIN PRIVATE KEY-----']) {
    assert.throws(() => checkBrowserSource('member.js', 'const config = ' + JSON.stringify(value), env), error =>
      error.message === 'Private configuration detected in browser source: member.js');
  }
  assert.doesNotThrow(() => checkBrowserSource('member.js', 'sb_publishable_' + 'x'.repeat(32), env));
});

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'nodal-build-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('rebuild removes stale scripts and server pages, preserves .gitkeep, and copies current assets', async t => {
  const output = await workspace(t);
  await mkdir(path.join(output, 'old-assets'));
  for (const file of ['.gitkeep', 'obsolete.js', 'dashboard.html', 'profile.html', 'admin.html', 'old-assets/unused.png']) {
    await writeFile(path.join(output, file), 'old output');
  }
  await buildStatic({ output, pilotMode: true });
  for (const file of ['obsolete.js', 'dashboard.html', 'profile.html', 'admin.html', 'old-assets']) {
    await assert.rejects(access(path.join(output, file)), { code: 'ENOENT' });
  }
  assert.equal(await readFile(path.join(output, '.gitkeep'), 'utf8'), 'old output');
  for (const file of ['i18n.js', 'locale.js', 'locale.css', 'styles.css', 'membership-terms.js', 'terms.css', 'fundadores.js', 'fundadores.css', 'assets/nodal-wordmark.webp', 'assets/latam-map.webp', 'assets/nodal-community.webp', 'assets/fonts/montserrat-v31-latin-normal.woff2']) {
    await access(path.join(output, file));
  }
  assert.deepEqual((await readdir(output)).filter(file => file.endsWith('.html')).sort(), ['fundadores.html', 'opportunities.html', 'privacy.html', 'terminos-fundadores.html']);
  assert.match(await readFile(path.join(output, 'opportunities.html'), 'utf8'), /data-pilot="true"/);
  const first = (await readdir(output)).sort();
  await buildStatic({ output, pilotMode: false });
  assert.deepEqual((await readdir(output)).sort(), first);
  assert.match(await readFile(path.join(output, 'opportunities.html'), 'utf8'), /data-pilot="false"/);
});

test('missing sources fail before removing the previous build', async t => {
  const root = await workspace(t), output = path.join(root, 'public');
  await mkdir(output);
  await writeFile(path.join(output, 'previous.js'), 'previous working build');
  await assert.rejects(buildStatic({ output, webRoot: path.join(root, 'missing') }), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(output, 'previous.js'), 'utf8'), 'previous working build');
});

test('static membership and terms pages follow the enrollment pause across rebuilds', async t => {
  const output = await workspace(t);
  const page = name => readFile(path.join(output, name + '.html'), 'utf8');
  for (const enrollmentOpen of [true, false]) {
    await buildStatic({ output, enrollmentOpen });
    const [offer, terms] = await Promise.all([page('fundadores'), page('terminos-fundadores')]);
    assert.doesNotMatch(offer + terms, /<template/);
    if (enrollmentOpen) {
      assert.match(offer, /payments\.html\?apply=1/);
      assert.match(terms, /FUNDADORES-2027-v2/);
      assert.doesNotMatch(offer, /Coming soon/);
    } else {
      assert.equal(terms, offer);
      assert.match(offer, /Founders Membership · Coming soon/);
      assert.doesNotMatch(offer, /S\/ *\d|payments\.html|fundadores\.js|membership-terms\.js|data-fund-join|January 2027/);
      assert.match(await page('opportunities'), /data-enrollment="paused"/);
    }
  }
});
