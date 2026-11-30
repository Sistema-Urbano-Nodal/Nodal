import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const APP = read('web', 'scripts', 'app.js');
const I18N = read('web', 'scripts', 'i18n.js');

// The real dictionaries, loaded as the landing page loads them (data-page="home").
function loadI18n(lang) {
  const membershipLabel = read('web', 'pages', 'index.html').match(/data-i18n="res\.link">([^<]+)<\/a>/)[1];
  const textNode = { dataset: { i18n: 'res.link' }, textContent: membershipLabel };
  const context = {
    document: { body: { dataset: { page: 'home' } }, documentElement: {}, querySelectorAll: (selector) => selector === '[data-i18n]' ? [textNode] : [] },
    window: { location: { search: '' } },
    localStorage: { getItem() { return null; }, setItem() {} },
    URLSearchParams,
    console,
  };
  vm.runInNewContext(I18N, context);
  context.window.nodalI18n.apply(lang);
  return context.window.nodalI18n;
}

// app.js returns before the graph when the page has no #graph, so the membership card is all it touches here. Every
// element it asks for is handed out and kept, so a test sees everything it writes, wherever it writes it.
async function landing({ lang = 'en', fetchImpl, withI18n = true }) {
  const nodes = new Map();
  const node = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, { selector, dataset: {}, textContent: '', hidden: true, removed: false, remove() { this.removed = true; } });
    return nodes.get(selector);
  };
  const document = {
    querySelector: (selector) => (nodes.get(selector)?.removed ? null : node(selector)),
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const i18n = withI18n ? loadI18n(lang) : undefined;
  const context = { document, window: { nodalI18n: i18n }, fetch: fetchImpl, console };
  vm.runInNewContext(APP, context, { filename: 'app.js' });
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  return { note: node('[data-billing-state]'), nodes: [...nodes.values()], i18n };
}

// The /api/billing/config answers of docs/superpowers/specs/2026-10-21-nodal-fundadores-design.md.
const OFFER = { name: 'Membresía Fundador 2027', version: 'FUNDADORES-2027-v1', endsAt: '2027-01-01T05:00:00.000Z' };
const ONCE = { id: 'once', amount: 'S/ 499' };
const TWICE = { id: 'installments', amount: 'S/ 550', each: 'S/ 275', count: 2, monthsApart: 2 };
const FUNDADORES = { checkout: true, provider: 'mercadopago', state: 'open', offer: OFFER, annual: { amount: 'S/ 499', per: '' }, options: [ONCE, TWICE], contact: { email: 'membresia@sistemaurbano.org', complaintsUrl: 'https://reclamos.example.pe' } };
const CLOSED = (state) => ({ checkout: false, provider: null, state, offer: OFFER, annual: { amount: 'Soon', per: '' }, options: [], contact: null });

const json = (payload) => async () => ({ ok: true, status: 200, async json() { return payload; } });
const ENDED = { en: 'Offer closed', es: 'Oferta cerrada', pt: 'Oferta encerrada' };
// Eve audit #17: while sign-ups are not open yet, or the settings cannot be read, the card says so instead of leaving a card with no button.
const SOON = { en: 'Online sign-up is unavailable.', es: 'La inscripción en línea no está disponible.', pt: 'A inscrição online está indisponível.' };
// Every answer the card may get: open with both options, with one of them, the shape before the Founder Membership, closed, ended, refused, offline.
const ANSWERS = {
  open: json(FUNDADORES),
  installmentsOnly: json({ ...FUNDADORES, annual: { amount: 'S/ 550', per: '' }, options: [TWICE] }),
  onceOnly: json({ ...FUNDADORES, options: [ONCE] }),
  legacy: json({ checkout: true, annual: { amount: 'S/ 240', per: '/ year' } }),
  paused: json({...CLOSED('soon'), paused:true}),
  soon: json(CLOSED('soon')),
  ended: json(CLOSED('ended')),
  refused: async () => ({ ok: false, status: 500, async json() { return { checkout: true, annual: { amount: 'S/ 240' } }; } }),
  offline: async () => { throw new TypeError('Failed to fetch'); },
};

// 20 Oct 2026, the team: the amount on the landing card "es muy alto y asusta". The card names the Founder Membership and what
// it supports, and the membership and payments pages show prices beside their conditions.
test('the Founder Membership card shows no amount in any state, whatever the offer says', async () => {
  for (const [name, fetchImpl] of Object.entries(ANSWERS)) {
    for (const lang of ['en', 'es', 'pt']) {
      const page = await landing({ lang, fetchImpl });
      for (const written of page.nodes) assert.doesNotMatch(written.textContent, /S\/|US\$|\d/, `${name} ${lang}: ${written.selector}`);
      page.i18n.apply(lang === 'en' ? 'es' : 'en');
      for (const written of page.nodes) assert.doesNotMatch(written.textContent, /S\/|US\$|\d/, `${name} ${lang} after a language switch`);
    }
  }
});

/* 21 Oct 2026, the team's landing text: the card leads to the join page (/fundadores.html), which explains the benefits and the
   payment options and has the only button to the payments page. So the card has one way in, in every state, and app.js
   updates the label to match the offer. */
test('the paid button is visible only while checkout is open', async () => {
  for (const name of Object.keys(ANSWERS)) {
    const page = await landing({ fetchImpl: ANSWERS[name] });
    const button = page.nodes.find((written) => written.selector === '[data-billing-cta]');
    // The Founder page has no public sign-up action until both offered payment methods are available.
    if (name === 'ended') assert.equal(button?.removed, true, 'an ended offer invites nobody to join');
    else assert.equal(button.hidden, !['open', 'installmentsOnly', 'onceOnly', 'legacy'].includes(name), name);
    for (const written of page.nodes) if (!['[data-billing-cta]', '[data-billing-state]'].includes(written.selector)) assert.equal(written.textContent, '', `${name}: ${written.selector} is never written`);
  }
  const code = APP.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(code, /fundadores\.html|payments\.html/, 'app.js never changes where the button goes');
});

test('the public card links to membership details without inviting sign-up when only one payment method is available', async () => {
  const labels = { en: 'Explore membership', es: 'Explora la membresía', pt: 'Conheça a membresia' };
  for (const name of ['onceOnly', 'installmentsOnly', 'legacy']) {
    const page = await landing({ fetchImpl: ANSWERS[name] });
    const button = page.nodes.find(node => node.selector === '[data-billing-cta]');
    for (const lang of Object.keys(labels)) {
      page.i18n.apply(lang);
      assert.equal(button.hidden, false, name);
      assert.equal(button.dataset.i18n, 'res.link', name);
      assert.equal(button.textContent, labels[lang], `${name} ${lang}`);
    }
  }
  const open = await landing({ fetchImpl: ANSWERS.open });
  assert.equal(open.nodes.find(node => node.selector === '[data-billing-cta]').textContent, '', 'the fully open offer keeps the original Join button');
});

test('the availability message and details link stay readable if the translation script fails', async () => {
  for (const [name, text] of [['ended', ENDED.en], ['offline', SOON.en]]) {
    const page = await landing({ fetchImpl: ANSWERS[name], withI18n: false });
    assert.equal(page.note.textContent, text);
  }
  const partial = await landing({ fetchImpl: ANSWERS.onceOnly, withI18n: false });
  assert.equal(partial.nodes.find(node => node.selector === '[data-billing-cta]').textContent, 'Explore membership');
});

test('once the offer has ended the card says so in the reader’s language, and while sign-ups are open it has no note', async () => {
  for (const lang of ['en', 'es', 'pt']) {
    const ended = await landing({ lang, fetchImpl: ANSWERS.ended });
    assert.equal(ended.note.textContent, ENDED[lang], lang);
    assert.equal(ended.note.hidden, false, lang);
  }
  const page = await landing({ fetchImpl: ANSWERS.ended });
  page.i18n.apply('pt');
  assert.equal(page.note.textContent, ENDED.pt, 'the note follows a language switch');
  for (const name of ['open', 'installmentsOnly', 'onceOnly', 'legacy']) {
    const other = await landing({ fetchImpl: ANSWERS[name] });
    assert.equal(other.note.hidden, true, name);
    assert.equal(other.note.textContent, '', name);
  }
});

test('the card reports unavailable sign-up without forecasting an opening date', async () => {
  for (const name of ['soon', 'refused', 'offline']) {
    for (const lang of ['en', 'es', 'pt']) {
      const page = await landing({ lang, fetchImpl: ANSWERS[name] });
      assert.equal(page.note.textContent, SOON[lang], `${name} ${lang}`);
      assert.equal(page.note.hidden, false, `${name} ${lang}`);
    }
  }
  // A server without the flag (older deploy) is treated as closed, as its button is.
  const unflagged = await landing({ fetchImpl: json({ annual: { amount: 'S/ 240', per: '/ year' } }) });
  assert.equal(unflagged.note.textContent, SOON.en);
  const page = await landing({ lang: 'es', fetchImpl: ANSWERS.soon });
  page.i18n.apply('pt');
  assert.equal(page.note.textContent, SOON.pt, 'the note follows a language switch');
  // A language switch while the settings are still on their way says nothing yet.
  let answer;
  const waiting = await landing({ fetchImpl: () => new Promise((resolve) => { answer = resolve; }) });
  waiting.i18n.apply('es');
  assert.equal(waiting.note.hidden, true);
  assert.equal(waiting.note.textContent, '');
  answer({ ok: true, status: 200, async json() { return CLOSED('ended'); } });
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(waiting.note.textContent, ENDED.es);
});

test('the landing card is the Founder Membership: its name, what it supports, its benefits and a button to the join page', () => {
  const html = read('web', 'pages', 'index.html');
  const card = html.slice(html.indexOf('<article class="plan plan-pro">'), html.indexOf('</article>', html.indexOf('<article class="plan plan-pro">')));
  // Where the price used to be, the line on what the membership supports.
  assert.match(card, /<header><h3 data-i18n="mem\.fund\.name">Founder Membership<\/h3><p class="price" data-i18n="mem\.fund\.tagline">Supporting the community's growth<\/p><p class="plan-note" data-billing-state hidden><\/p><\/header>/);
  const keys = [...card.matchAll(/data-i18n="(mem\.fund\.[^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(keys, ['mem.fund.flag', 'mem.fund.name', 'mem.fund.tagline', 'mem.fund.connect', 'mem.fund.connectText', 'mem.fund.find', 'mem.fund.findText', 'mem.fund.learn', 'mem.fund.learnText', 'mem.fund.visible', 'mem.fund.visibleText', 'mem.fund.early', 'mem.fund.discount', 'mem.fund.join']);
  assert.doesNotMatch(card, /Supporter|Supporting membership|mem\.p\d|mem\.proName|mem\.proCta|data-billing-price|data-billing-split/);
  const es = loadI18n('es'), pt = loadI18n('pt');
  for (const [key, en, esText, ptText] of [
    ['mem.fund.name', 'Founder Membership', 'Membresía Fundador', 'Membresia Fundador'],
    ['mem.fund.tagline', 'Supporting the community\'s growth', 'Apoyo al crecimiento de la comunidad', 'Apoio ao crescimento da comunidade'],
    // The join page is "Nodal Fundadores", the name of the team's landing text; the membership it sells keeps its name.
    ['mem.fund.join', 'Join Nodal Fundadores', 'Únete a Nodal Fundadores', 'Junte-se ao Nodal Fundadores'],
    // Early access starts when the first payment is approved (terms, section 8), not when it is made.
    ['mem.fund.early', 'Early access from the approval of your first payment until 31 December 2026', 'Acceso anticipado desde la aprobación de tu primer pago hasta el 31 de diciembre de 2026', 'Acesso antecipado desde a aprovação do primeiro pagamento até 31 de dezembro de 2026'],
  ]) {
    assert.ok(card.includes(`data-i18n="${key}">${en}<`), `${key} in English`);
    assert.equal(es.t(key), esText, `${key} in Spanish`);
    assert.equal(pt.t(key), ptText, `${key} in Portuguese`);
  }
  for (const [key, text] of [['mem.fund.connect', 'Conecta:'], ['mem.fund.find', 'Encuentra oportunidades:'], ['mem.fund.learn', 'Aprende:'], ['mem.fund.visible', 'Haz visible tu trabajo:']]) assert.equal(es.t(key), text, key);
  for (const key of keys) for (const [lang, api] of [['es', es], ['pt', pt]]) assert.notEqual(api.t(key), key, `${key} in ${lang}`);
});

test('the card has one initially hidden button for the public join page', () => {
  const html = read('web', 'pages', 'index.html');
  const card = html.slice(html.indexOf('<article class="plan plan-pro">'), html.indexOf('</article>', html.indexOf('<article class="plan plan-pro">')));
  // The browser reveals it only when the offer permits signups; pending or unavailable settings keep it hidden.
  assert.match(card, /<\/ul>\s*<a class="btn btn-primary" href="fundadores\.html" data-billing-cta hidden data-i18n="mem\.fund\.join">Join Nodal Fundadores<\/a>\s*$/);
  assert.equal((card.match(/<a\b/g) || []).length, 1, 'one way in');
  assert.doesNotMatch(card, /plan-terms|payments\.html|terminos-fundadores/);
  assert.match(read('web', 'pages', 'fundadores.html'), /href="terminos-fundadores\.html"/);
});

test('the landing markup carries no price', () => {
  const html = read('web', 'pages', 'index.html');
  assert.doesNotMatch(html, /US\$\s?\d+|\$\s?\d+\s?(?:USD|\/)/);
  // The prices of the Founder Membership come from the server's terms version, never from the markup or the dictionaries,
  // and the landing card prints none of them.
  for (const page of ['index.html', 'payments.html', 'dashboard.html', 'profile.html']) {
    assert.doesNotMatch(read('web', 'pages', page), /US\$\s?\d|S\/\s?\d/, `${page} must not hardcode a price`);
  }
  for (const file of ['i18n.js', 'i18n-dashboard.js', 'app.js', 'payments.js']) assert.doesNotMatch(read('web', 'scripts', file), /US\$\s?\d|S\/\s?\d/, `${file} must not hardcode a price`);
  assert.doesNotMatch(APP, /annual|amount|mem\.fund\.split|mem\.priceSoon/, 'app.js reads no price from the offer');
});

/* 3 Nov 2026, the team (docs/superpowers/specs/2026-11-03-organisation-node-requests-design.md): a third way in, for
   organisations, beside the two cards and the same size. The two cards stay as they were; the third has no price and no
   list, and its one button opens the request window (tests/node-request-ui.test.js), a plain #nodos link without it. */
test('the membership section offers free, Founder and institutional routes, with the organisation link anchored', () => {
  const html = read('web', 'pages', 'index.html');
  const plans = html.slice(html.indexOf('<div class="plans">'), html.indexOf('</section>', html.indexOf('<div class="plans">')));
  assert.deepEqual([...plans.matchAll(/<article class="([^"]+)">/g)].map((match) => match[1]), ['plan', 'plan plan-pro', 'plan plan-org']);
  const card = (mark) => plans.slice(plans.indexOf(mark), plans.indexOf('</article>', plans.indexOf(mark)) + '</article>'.length);
  const free = card('<article class="plan">');
  assert.deepEqual([...free.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]), ['mem.freeName', 'mem.freePrice', 'mem.f1', 'mem.f2', 'mem.f3', 'mem.f4', 'mem.freeCta']);
  assert.match(free, /<a class="btn btn-ghost-dark" href="login\.html\?next=\/dashboard\.html#signupForm" data-i18n="mem\.freeCta">Join free<\/a>\s*<\/article>$/);
  assert.match(card('<article class="plan plan-pro">'), /<a class="btn btn-primary" href="fundadores\.html" data-billing-cta hidden data-i18n="mem\.fund\.join">Join Nodal Fundadores<\/a>\s*<\/article>$/);
  const org = card('<article class="plan plan-org">');
  assert.match(org, /^<article class="plan plan-org">\s*<header><h3 data-i18n="mem\.org\.name">NODAL for organizations<\/h3><p class="price" data-i18n="mem\.org\.tagline">Activate a territorial and\/or thematic Node<\/p><\/header>\s*<p class="plan-text" id="partners" data-i18n="mem\.org\.p">[^<]+<\/p>\s*<a class="btn btn-ghost-dark" id="nodeRequestOpen" href="#nodos" data-i18n="mem\.org\.cta">Contact us<\/a>\s*<\/article>$/);
  assert.doesNotMatch(org, /<ul|data-billing|S\/|US\$|>[^<]*\d/, 'no checklist and no price');
  assert.equal((org.match(/<a\b/g) || []).length, 1, 'one way in');
  const css = read('web', 'styles', 'styles.css');
  assert.match(css, /\.plan-pro \{[^}]*border: 2px solid var\(--green-pastel\)/);
  assert.match(css, /\.membership \.plans \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 820px\) \{\s*\.membership \.plans \{ grid-template-columns: 1fr;/);
  assert.match(html, /aria-labelledby="membership-title"/);
  assert.match(html, /id="membership-title" data-i18n="mem.heading">NODAL memberships</);
  assert.equal(loadI18n('es').t('mem.heading'), 'Membresías NODAL');
  assert.equal(loadI18n('pt').t('mem.heading'), 'Membresias NODAL');
});


test('the hero leads straight to free registration or the three membership choices', () => {
  const html = read('web', 'pages', 'index.html');
  const hero = html.slice(html.indexOf('class="hero-cta"'), html.indexOf('</section>', html.indexOf('class="hero-cta"')));
  assert.match(hero, /href="login\.html\?next=\/dashboard\.html#signupForm" data-i18n="mem\.freeCta"/);
  assert.match(hero, /href="#membership" data-i18n="res\.link"/);
  assert.ok(html.indexOf('id="membership"') < html.indexOf('id="about"'));
  const footer = html.slice(html.indexOf('<footer'));
  assert.match(footer, /href="login\.html\?next=\/dashboard\.html#signupForm" data-i18n="mem\.freeCta"/);
  for (const lang of ['es', 'pt']) {
    const i18n = loadI18n(lang);
    assert.match(i18n.t('mem.freeCta'), /gr[aá]tis/);
    assert.match(i18n.t('res.link'), /membre/);
  }
});
