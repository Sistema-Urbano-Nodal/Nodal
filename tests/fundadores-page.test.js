import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {STATIC_PAGES} from '../scripts/build-static.js';
import {FUNDADORES_2027} from '../server/membership-offer.js';
import {createApp, publicBillingConfig, staticSourcePath} from '../server/server.js';
import {createDatabase} from '../server/db.js';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const PAGE = 'web/pages/fundadores.html', SCRIPT = 'web/scripts/fundadores.js';
const LANGS = ['es', 'en', 'pt'];
const entities = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' '};
const words = text => text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, entity => entities[entity]).replace(/\s+/g, ' ').trim();
// Inline tags (<mark>, <span>) join their text to what follows, so the markup spells out every space it means.
const plain = html => words(html.replace(/<[^>]+>/g, ''));
// One language's copy of the page: an <article> that holds no other article.
const block = (html, lang) => html.match(new RegExp(`<article class="fund-copy" data-fund-lang="${lang}" lang="${lang}">([\\s\\S]*?)</article>`))?.[1];
const TITLES = {es: 'Nodal Fundadores · Membresía Fundador 2027', en: 'Nodal Fundadores · Founder Membership 2027', pt: 'Nodal Fundadores · Membresia Fundador 2027'};
const ENDED = {es: 'La oferta Membresía Fundador 2027 cerró el 11 de enero de 2027.', en: 'The Founder Membership 2027 offer closed on 11 January 2027.', pt: 'A oferta Membresia Fundador 2027 foi encerrada em 11 de janeiro de 2027.'};
const SOON = {es: 'El pago en línea no está disponible.', en: 'Online payment is unavailable.', pt: 'O pagamento online está indisponível.'};

test('the public offer describes co-design, pilot, training and renewal consistently across locales',()=>{
  const html=read(PAGE);
  const copies={
    es:['Sé parte del grupo que co-diseña NODAL 2027','Quiero ser Fundador/a','1 de los 3 cursos','Mentorías','enero y febrero','11 de enero de 2027','1 de marzo de 2028','29 de febrero de 2028'],
    en:['Join the group co-designing NODAL 2027','I want to be a Founder','one of the three courses','Mentoring','January and February','11 January 2027','1 March 2028','29 February 2028'],
    pt:['Faça parte do grupo que vai cocriar a NODAL 2027','Quero ser fundador(a)','um dos três cursos','Mentorias','janeiro e fevereiro','11 de janeiro de 2027','1º de março de 2028','29 de fevereiro de 2028'],
  };
  for(const lang of LANGS){
    const part=block(html,lang),text=plain(part);
    for(const phrase of copies[lang])assert.ok(text.includes(phrase),phrase);
    assert.ok(text.includes('Chelas Urbanas'));
    const faq=part.split('id="'+lang+'-faq"')[1].split('</section>')[0];
    assert.equal((faq.match(/<details\b/g)||[]).length,4);
    for(const area of ['fund-hero','cta-band fund-join']){
      const section=part.split('class="'+area+'"')[1].split('</section>')[0];
      assert.match(section,/href="payments\.html\?apply=1#apply" data-fund-join>/);
      assert.ok(section.includes('>'+copies[lang][1]+'</a>'));
    }
    assert.doesNotMatch(part,/31 de diciembre de 2026|31 de dezembro de 2026|31 December 2026|31 December 2027|1 January 2028|una masterclass durante 2027|one masterclass during 2027/);
  }
  assert.match(block(html,'es'),/Por invitación · cierra el 11 de enero/);
});
test('each payment option is a row of a real table, with its headers', () => {
  const html = read(PAGE);
  for (const lang of LANGS) {
    const table = block(html, lang).match(/<table\b([^>]*)>([\s\S]*?)<\/table>/);
    assert.ok(table, `${lang} table`);
    assert.match(table[1], new RegExp(`aria-labelledby="${lang}-modalidades"`), `${lang}: named by the sentence that introduces it`);
    assert.ok(block(html, lang).includes(`id="${lang}-modalidades"`));
    assert.equal((table[2].match(/<th scope="col"/g) || []).length, 3, `${lang} column headers`);
    assert.equal((table[2].match(/<th scope="row"/g) || []).length, 2, `${lang} one row per option`);
    assert.match(table[2], /<thead\b[\s\S]*<\/thead>\s*<tbody\b[\s\S]*<\/tbody>/);
    // On a phone each row stacks: every cell names its column, in its language.
    const labels = [...table[2].matchAll(/<td\b[^>]*data-label="([^"]+)"/g)].map(match => match[1]);
    const headers = [...table[2].matchAll(/<th scope="col"[^>]*>([^<]+)</g)].map(match => match[1]);
    assert.deepEqual(labels, [headers[1], headers[2], headers[1], headers[2]], lang);
  }
});

test('the monthly equivalents and payment schedules correspond to the offer in all three locales',()=>{
  const options=FUNDADORES_2027.options;
  for(const lang of LANGS){
    const part=block(read(PAGE),lang);
    for(const [id,total] of [['once',options.once.amount],['installments',options.installments.total]]){
      const row=part.split('data-fund-option="'+id+'"')[1].split('</tr>')[0];
      assert.ok(row.includes(total),total);
      const monthly=(Number(total.split(' ')[1])/12).toLocaleString(lang==='en'?'en-GB':lang==='es'?'es-PE':'pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}).replace(lang==='es'?'.':'_',',');
      assert.ok(row.includes('S/ '+monthly),lang+' '+monthly);
      if(id==='once'){
        const faq=part.split('id="'+lang+'-faq"')[1].split('</section>')[0];
        const questions=[...faq.matchAll(/<details data-fund-annual>\s*<summary>([^<]+)<\/summary>\s*<p>([^<]+)<\/p>/g)];
        assert.equal(questions.length,1,lang);
        const [,question,answer]=questions[0];
        assert.ok(question.includes('S/ '+monthly));
        assert.match(question,({es:/mensual\?/,en:/monthly charge\?/,pt:/mensal\?/})[lang]);
        assert.ok(answer.includes(total));
        assert.match(answer,lang==='pt'?/^Não\./:/^No\./);
      }
      if(id==='installments')assert.equal(row.split(options.installments.each).length-1,options.installments.count);
    }
    assert.ok(part.includes(FUNDADORES_2027.additionalTrainingDiscountPercent+'%'));
    assert.ok(part.includes(FUNDADORES_2027.renewalDiscountPercent+'%'));
  }
});

// fundadores.js against a page that has a button and two status lines (under the title, in the closing band) in each language. Every node it touches is kept.
async function run({lang = 'es', answer, i18n = true} = {}) {
  const node = extra => ({hidden: true, removed: false, textContent: '', dataset: {}, ...extra, remove() { this.removed = true; }, removeAttribute(key) { delete this[key]; }});
  const joins = LANGS.flatMap(() => [node({hidden:false}), node({hidden:false})]);
  // Per language: the line under the title (only for a closed offer) and the one in the closing band.
  const states = LANGS.flatMap(language => [0, 1].map(() => node({hidden:true, textContent:'', dataset:{fundState:language}})));
  const others = Object.fromEntries(['retry','contact','prices','full','partial','annual','split','complaints'].map(key => ['[data-fund-'+key+']',LANGS.map(()=>node({addEventListener(event,fn){this[event]=fn;}}))]));
  const rows = LANGS.flatMap(()=>['once','installments'].map(method=>node({dataset:{fundOption:method}})));
  others['[data-fund-option]'] = rows;
  const listeners = [], requests = [];
  const document = {
    documentElement: {lang, dataset: {}},
    title: '',
    querySelectorAll: selector => (selector === '[data-fund-join]' ? joins.filter(link => !link.removed) : selector === '[data-fund-state]' ? states : others[selector] || []),
  };
  const context = {
    document, URL,
    console,
    fetch: async (path, options = {}) => { requests.push({path, method: options.method || 'GET', accept: options.headers?.Accept}); return answer(); },
    window: {nodalI18n: i18n ? {onChange: fn => listeners.push(fn)} : undefined},
  };
  vm.runInNewContext(read(SCRIPT), context, {filename: 'fundadores.js'});
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
  return {joins, states, document, listeners, requests,rows, others};
}
const json = payload => async () => ({ok: true, status: 200, async json() { return payload; }});
const NOW = Date.parse('2026-12-02T15:00:00.000Z'), AFTER = Date.parse('2027-01-12T05:00:00.000Z');
const OPEN_ENV = {MERCADOPAGO_CHECKOUT_ENABLED:'true', MERCADOPAGO_LINK_ANNUAL: 'https://link.mercadopago.com.pe/nodal', MERCADOPAGO_LINK_INSTALLMENTS: 'https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id=2c93', MEMBERSHIP_CONTACT_EMAIL: 'membresias@nodal.example', MEMBERSHIP_COMPLAINTS_URL: 'https://reclamos.example/nodal'};
// The server's own answers, so a change to their shape shows up here.
const SERVER = {open: publicBillingConfig(OPEN_ENV, NOW), soon: publicBillingConfig({}, NOW), ended: publicBillingConfig(OPEN_ENV, AFTER)};

test('the server’s three states are the ones the page reads', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(SERVER).map(([name, config]) => [name, config.state])), {open: 'open', soon: 'soon', ended: 'ended'});
});

test('while sign-ups are open the button to the payments page appears, and nothing else is said', async () => {
  const page = await run({answer: json(SERVER.open)});
  assert.deepEqual(page.requests, [{path: '/api/billing/config', method: 'GET', accept: 'application/json'}]);
  for (const link of page.joins) { assert.equal(link.removed, false); assert.equal(link.hidden, false); }
  for (const slot of page.states) { assert.equal(slot.hidden, true); }
  assert.equal('fundEnded' in page.document.documentElement.dataset, false, 'the 2026 sections stay');
});

test('once the offer has ended there is no button, each language says when it closed, and the page is marked ended', async () => {
  const page = await run({answer: json(SERVER.ended)});
  for (const link of page.joins) assert.equal(link.hidden, true);
  assert.equal(page.states.length, LANGS.length * 2);
  for (const slot of page.states) { assert.equal(slot.textContent, ENDED[slot.dataset.fundState]); assert.equal(slot.hidden, false); }
  // <html data-fund-ended>: fundadores.css then hides the sections that still sell the 2026 offer.
  assert.equal(page.document.documentElement.dataset.fundEnded, '');
});

test('both single-option configurations show their own price only and lead to payment', async () => {
  for (const id of ['once','installments']){
    const page=await run({answer:json({...SERVER.open,options:SERVER.open.options.filter(option=>option.id===id)})});
    assert.ok(page.joins.every(link=>!link.hidden));
    assert.ok(page.others['[data-fund-prices]'].every(section=>!section.hidden));
    assert.ok(page.others['[data-fund-full]'].every(line=>line.hidden));
    assert.ok(page.others['[data-fund-partial]'].every(line=>!line.hidden));
    assert.ok(page.rows.every(row=>row.hidden===(row.dataset.fundOption!==id)));
    assert.ok(page.others['[data-fund-split]'].every(line=>line.hidden===(id==='once')));
    assert.ok(page.others['[data-fund-annual]'].every(line=>line.hidden===(id==='installments')));
    assert.ok(page.states.every(line=>line.hidden));
  }
});

test('unavailable offers show contacts, and an unreadable offer can be retried', async () => {
  const offline = {es:'No se pudieron cargar las opciones de pago.',en:'Could not load payment options.',pt:'Não foi possível carregar as opções de pagamento.'};
  const paused = {...SERVER.open,paused:true};
  for(const [config,expected,retry] of [[SERVER.soon,SOON,false],[paused,SOON,false],[null,offline,true]]){
    const page=await run({answer: json(config)});
    assert.ok(page.joins.every(link=>!link.hidden));
    assert.ok(page.rows.every(row=>row.hidden));
    for(const slot of page.states)assert.equal(slot.textContent,expected[slot.dataset.fundState]);
    assert.ok(page.others['[data-fund-retry]'].every(button=>button.hidden===!retry));
    assert.ok(page.others['[data-fund-contact]'].every(link=>!link.hidden&&link.href===(config?.contact?.email?'mailto:'+config.contact.email:'#contact')));
  }
  let available=false;
  const page=await run({answer:()=>available?json(SERVER.open)():Promise.reject(new Error('offline'))});
  available=true;
  await page.others['[data-fund-retry]'][0].click();
  assert.equal(page.requests.length,2);
  assert.ok(page.joins.every(link=>!link.hidden));
  assert.ok(page.others['[data-fund-retry]'].every(button=>button.hidden));
});

test('while payment availability loads, the application links are already usable', async () => {
  let respond;
  const page = await run({answer: () => new Promise(resolve => { respond = resolve; })});
  for (const link of page.joins) { assert.equal(link.removed, false); assert.equal(link.hidden, false); }
  for (const slot of page.states) assert.equal(slot.hidden, true);
  respond({ok: true, status: 200, async json() { return SERVER.open; }});
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
  for (const link of page.joins) assert.equal(link.hidden, false);
});

test('the public complaints book remains accessible independently of invitation and payment status', async () => {
  const valid = 'https://reclamos.example/nodal';
  for(const address of [valid, 'http://reclamos.example/nodal', 'https://user@reclamos.example/nodal', 'javascript:alert(1)', null]){
    const page=await run({answer:json({...SERVER.ended, contact:{email:null,complaintsUrl:address}})});
    const links=page.others['[data-fund-complaints]'];
    assert.ok(links.every(link=>link.hidden === (address!==valid) && link.href === (address===valid ? valid : undefined)));
  }
});

test('the tab is named in the language shown, and follows a language switch', async () => {
  for (const lang of LANGS) assert.equal((await run({lang, answer: json(SERVER.soon)})).document.title, TITLES[lang], lang);
  const page = await run({lang: 'es', answer: json(SERVER.soon)});
  page.document.documentElement.lang = 'pt';
  page.listeners.forEach(fn => fn('pt'));
  assert.equal(page.document.title, TITLES.pt);
  // Without the dictionaries (they failed to load) the page still names itself, in the language locale.js chose.
  assert.equal((await run({lang: 'en', i18n: false, answer: json(SERVER.soon)})).document.title, TITLES.en);
  assert.equal((await run({lang: 'fr', answer: json(SERVER.soon)})).document.title, TITLES.es, 'anything else reads as the Spanish text');
  assert.match(read(PAGE), new RegExp(`<title>${TITLES.es}</title>`));
});

test('the script writes text, never markup', () => {
  const js = read(SCRIPT);
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.match(js, /textContent/);
});

test('each language ships its terms and application links, with room for a translated payment status', () => {
  const html = read(PAGE);
  for (const lang of LANGS) {
    const part = block(html, lang), line = `<p class="fund-state" data-fund-state="${lang}" hidden></p>`, top = line;
    assert.match(part, /<a class="btn btn-primary btn-lg" href="payments\.html\?apply=1#apply" data-fund-join>[^<]+<\/a>/, `${lang} button`);
    // One line under the title, so a closed offer says so first, and one where the button would be.
    assert.equal(part.split('data-fund-state=').length - 1, 2, `${lang} two lines`);
    assert.ok(part.match(/<section class="fund-hero"[\s\S]*?<\/section>/)[0].includes(top), `${lang} line under the title, for a closed offer only`);
    assert.ok(part.match(/<section class="cta-band fund-join"[\s\S]*?<\/section>/)[0].includes(line), `${lang} line in the closing band`);
    assert.match(part, /<a class="link-arrow fund-terms" href="terminos-fundadores\.html" hreflang="es">[^<]+<\/a>/, `${lang} terms`);
  }
  // .btn sets display, so the stylesheet must let the hidden attribute win (styles.css does).
  assert.match(read('web/styles/styles.css'), /\.btn\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
});

test('the page works under the strict CSP: no inline script, style or handler, and its scripts load from the head', () => {
  const html = read(PAGE);
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
  assert.equal(meta, read('web/pages/privacy.html').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1], 'the privacy page’s policy');
  assert.doesNotMatch(html, /<style\b|\sstyle="|\son[a-z]+=|javascript:/i);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const i18n = read('web/pages/index.html').match(/src="i18n\.js\?v=([^"]+)"/)[1];
  assert.deepEqual(scripts.map(([, attributes]) => attributes.trim()), ['src="locale.js?v=20261009a"', 'defer src="nav.js?v=20261116a"', `defer src="i18n.js?v=${i18n}"`, 'defer src="fundadores.js?v=20261201a"', 'defer src="overview-return.js?v=20261123h"', 'defer src="visit.js?v=20261114b"']);
  assert.ok(scripts.every(([, , body]) => body === ''), 'no inline script');
  assert.ok(html.lastIndexOf('<script') < html.indexOf('</head>'));
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]);
  assert.deepEqual(sheets, ['locale.css?v=20261123h', 'fonts.css?v=20260911b', 'styles.css?v=20261215a', 'fundadores.css?v=20261201a', 'public-pages.css?v=20261227b']);
});

test('the page has a description, the NODAL icon, and the site’s header and footer', () => {
  const html = read(PAGE), landing = read('web/pages/index.html'), privacy = read('web/pages/privacy.html');
  assert.match(html, /<meta name="description" content="Sé parte del grupo que co-diseña NODAL 2027[^"]+">/);
  const icon = page => page.match(/<link rel="icon" href="([^"]+)"/)[1];
  assert.equal(icon(html), icon(privacy));
  // The landing's navigation (with the programme link pointing at its section) and language switch.
  const nav = page => page.match(/<nav class="nav-main"[\s\S]*?<\/nav>/)[0];
  assert.equal(nav(html), nav(landing).replace('href="#membership"', 'href="index.html#membership"'));
  const account = page => page.match(/<nav class="nav-account"[\s\S]*?<\/nav>/)[0];
  assert.equal(account(html), account(landing));
  assert.match(html, /<button type="button" class="nav-toggle" id="navToggle" aria-label="Menu" data-i18n-aria-label="nav\.menuLabel">/);
  // The landing's footer: its contact, its links and its social profiles.
  const socials = page => page.match(/<nav class="socials"[\s\S]*?<\/nav>/)[0];
  assert.equal(socials(html), socials(landing));
  for (const key of ['foot.touch', 'foot.rights', 'foot.old', 'nav.privacy']) assert.ok(html.includes(`data-i18n="${key}"`), key);
  for (const address of ['mailto:fmuro@sistemaurbano.org', 'mailto:malegre@sistemaurbano.org']) assert.ok(html.includes(address), address);
  // A skip link in each language, to the content.
  assert.match(html, /<a class="fund-skip" href="#contenido">(?:<span data-fund-lang="(?:es|en|pt)" lang="(?:es|en|pt)">[^<]+<\/span>){3}<\/a>/);
  assert.match(html, /<main id="contenido"/);
});

test('the page ships to the CDN like the terms page, with the same headers for it, its script and its style', () => {
  assert.ok(STATIC_PAGES.includes('fundadores.html'));
  const build = read('scripts/build-static.js');
  assert.ok(build.includes(`'fundadores.js'`) && build.includes(`'fundadores.css'`));
  const {headers} = JSON.parse(read('vercel.json'));
  const rules = path => headers.filter(rule => new RegExp(`^${rule.source}$`).test(path)).map(rule => rule.source);
  const merged = path => Object.fromEntries(headers.filter(rule => new RegExp(`^${rule.source}$`).test(path)).flatMap(rule => rule.headers.map(({key, value}) => [key, value])));
  for (const [file, like] of [['/fundadores.html', '/terminos-fundadores.html'], ['/fundadores.js', '/membership-terms.js'], ['/fundadores.css', '/terms.css']]) {
    assert.deepEqual(rules(file), rules(like), file);
    assert.deepEqual(merged(file), merged(like), file);
  }
  assert.equal(staticSourcePath('/fundadores.html'), fileURLToPath(new URL('../' + PAGE, import.meta.url)));
  assert.equal(staticSourcePath('/fundadores.js'), fileURLToPath(new URL('../' + SCRIPT, import.meta.url)));
  assert.equal(staticSourcePath('/fundadores.css'), fileURLToPath(new URL('../web/styles/fundadores.css', import.meta.url)));
});

test('a signed-out visitor reads the page, and its button takes them to sign in and back to the payments page', async (t) => {
  const db = createDatabase({filename: ':memory:'});
  t.after(() => db.close());
  const server = createApp({db, billingEnv: {}, enrollmentOpen: true, pilotMode: false, citySearch: {search: async () => ({cities: []})}});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(`${base}/fundadores.html`, {redirect: 'manual'});
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.ok((await page.text()).includes('Sé parte del grupo que co-diseña'));
  for (const [file, type] of [['/fundadores.js', /javascript/], ['/fundadores.css', /^text\/css/]]) {
    const res = await fetch(`${base}${file}`);
    assert.equal(res.status, 200, file);
    assert.match(res.headers.get('content-type'), type, file);
    await res.arrayBuffer();
  }
  const payments = await fetch(`${base}/payments.html?apply=1`, {redirect: 'manual'});
  assert.equal(payments.status, 302);
  assert.equal(payments.headers.get('location'), `/login.html?next=${encodeURIComponent('/payments.html?apply=1')}`);
});
