import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const FEED = read('web', 'scripts', 'news-feed.js');

class Node {
  constructor(tag) {
    this.tagName = tag;
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.dataset = {};
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
  }
  // As in the DOM, appending a node that is already a child moves it to the end.
  append(...nodes) { this.children = this.children.filter((child) => !nodes.includes(child)); this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, handler) { this.listeners.set(name, handler); }
  scrollIntoView(options) { (this.scrolls ||= []).push(options); }
}
const all = (node) => (node.children || []).flatMap((child) => [child, ...all(child)]);
const textOf = (node) => [node.textContent, ...(node.children || []).map(textOf)].filter(Boolean).join(' ');
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function loadI18n(lang) {
  const context = {
    document: { body: { dataset: { page: 'community' } }, documentElement: {}, querySelectorAll: () => [] },
    window: { location: { search: '' } },
    localStorage: { getItem() { return null; }, setItem() {} },
    URLSearchParams,
    console,
  };
  vm.runInNewContext(read('web', 'scripts', 'i18n.js'), context);
  context.window.nodalI18n.apply(lang);
  return context.window.nodalI18n;
}

function host(dataset = {}) {
  const node = new Node('section');
  node.hidden = true;
  Object.assign(node.dataset, { nodalNews: '' }, dataset);
  return node;
}

async function mount(hosts, fetchImpl, lang = 'en', { hash = '', search = '', preferences = [] } = {}) {
  const requests = [];
  const i18n = loadI18n(lang);
  const context = {
    URL,
    URLSearchParams,
    Intl,
    document: {
      querySelectorAll: (selector) => (selector === '[data-nodal-news]' ? hosts : selector === '[data-news-email]' ? preferences : []),
      createElement: (tag) => new Node(tag),
    },
    window: { nodalI18n: i18n, location: { hash, search } },
    fetch: async (url, options) => { requests.push({ url, options }); return fetchImpl(url, options); },
  };
  vm.runInNewContext(FEED, context, { filename: 'news-feed.js' });
  await settle();
  return { requests, i18n };
}

const ok = (payload) => ({ ok: true, status: 200, async json() { return payload; } });
const post = (id, overrides = {}) => ({ id, title: `Post ${id}`, body: `Body ${id}`, url: '', pinned: false, publishedAt: '2026-09-20T12:00:00.000Z', ...overrides });
const articles = (node) => all(node).filter((child) => child.tagName === 'article');
const day = (lang, iso) => new Intl.DateTimeFormat({ en: 'en-GB', es: 'es-ES', pt: 'pt-BR' }[lang], { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
const titles = (node) => articles(node).map((article) => article.children.find((child) => /^h\d$/.test(child.tagName)).textContent);

test('news renders pinned first, then newest, as plain text', async () => {
  const feed = host({ nodalNewsLimit: '3' });
  const { requests } = await mount([feed], async () => ok({
    items: [
      post('old', { publishedAt: '2026-09-01T12:00:00.000Z' }),
      post('new', { publishedAt: '2026-09-29T12:00:00.000Z', title: '<img src=x onerror=alert(1)>' }),
      post('pin', { pinned: true, publishedAt: '2026-08-01T12:00:00.000Z' }),
    ],
    nextCursor: null,
  }));
  assert.equal(requests[0].url, '/api/news?limit=3');
  assert.equal(feed.hidden, false);
  assert.deepEqual(titles(feed), ['Post pin', '<img src=x onerror=alert(1)>', 'Post old']);
  const [pinned] = articles(feed);
  assert.equal(textOf(pinned), `Pinned ${day('en', '2026-08-01T12:00:00.000Z')} Post pin Body pin`);
  assert.equal(all(pinned).find((child) => child.tagName === 'time').dateTime, '2026-08-01T12:00:00.000Z');
  assert.doesNotMatch(FEED, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('only https links are linked, in a new tab with noopener', async () => {
  const feed = host();
  await mount([feed], async () => ok({ items: [
    post('a', { url: 'https://nodal.example/course' }),
    post('b', { url: 'http://insecure.example' }),
    post('c', { url: 'javascript:alert(1)' }),
    post('d', { url: 'data:text/html,hi' }),
    post('e', { url: '//cdn.example/x' }),
    post('f', { url: 'https://member:sample@cdn.example/x' }),
    post('g', { url: 'https:cdn.example/x' }),
  ], nextCursor: null }));
  const links = all(feed).filter((child) => child.tagName === 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].href, 'https://nodal.example/course');
  assert.equal(links[0].target, '_blank');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(links[0].textContent, 'Read more');
  assert.equal(links[0].getAttribute('aria-label'), 'Read more: Post a (opens in a new tab)');
});

test('the block stays hidden with no news, a failed request or no API', async () => {
  for (const reply of [
    async () => ok({ items: [], nextCursor: null }),
    async () => ({ ok: false, status: 500, async json() { return { items: [post('x')] }; } }),
    async () => { throw new TypeError('Failed to fetch'); },
    async () => ok({ items: [{ id: 'no-title', title: '   ' }, null, 'junk'] }),
  ]) {
    const feed = host();
    await mount([feed], reply);
    assert.equal(feed.hidden, true);
    assert.equal(articles(feed).length, 0);
  }
});

test('news is localised and follows the language switch', async () => {
  const feed = host({ nodalNewsAll: 'community.html#nodal-news' });
  const { i18n } = await mount([feed], async () => ok({ items: [post('p', { pinned: true, url: 'https://nodal.example' })], nextCursor: null }), 'es');
  const strings = () => textOf(feed);
  const when = (lang) => day(lang, '2026-09-20T12:00:00.000Z');
  assert.equal(strings(), `Fijada ${when('es')} Post p Body p Leer más Todas las noticias NODAL`);
  const allLink = all(feed).find((child) => child.className.includes('nodal-news-all'));
  assert.equal(allLink.href, 'community.html#nodal-news');
  i18n.apply('pt');
  assert.equal(strings(), `Fixada ${when('pt')} Post p Body p Ler mais Todas as notícias NODAL`);
  assert.equal(all(feed).find((child) => child.tagName === 'a').getAttribute('aria-label'), 'Ler mais: Post p (abre em uma nova aba)');
  i18n.apply('en');
  assert.equal(strings(), `Pinned ${when('en')} Post p Body p Read more All NODAL news`);
});

test('the community feed pages through older news without duplicates', async () => {
  const feed = host({ nodalNewsLimit: '2', nodalNewsMore: '' });
  const { requests } = await mount([feed], async (url) => (url.includes('cursor=')
    ? ok({ items: [post('b', { publishedAt: '2026-09-02T12:00:00.000Z' }), post('c', { publishedAt: '2026-09-01T12:00:00.000Z' })], nextCursor: null })
    : ok({ items: [post('a', { publishedAt: '2026-09-03T12:00:00.000Z' }), post('b', { publishedAt: '2026-09-02T12:00:00.000Z' })], nextCursor: 'page-2' })));
  const more = all(feed).find((child) => child.tagName === 'button');
  assert.equal(more.hidden, false);
  assert.equal(more.textContent, 'More news');
  assert.equal(more.type, 'button');
  more.listeners.get('click')();
  await settle();
  assert.equal(requests[1].url, '/api/news?limit=2&cursor=page-2');
  assert.deepEqual(titles(feed), ['Post a', 'Post b', 'Post c']);
  assert.equal(more.hidden, true);
  assert.equal(more.disabled, false);
});

test('limits and heading levels are bounded, and every block loads independently', async () => {
  const dashboard = host({ nodalNewsLimit: '999', nodalNewsHeading: 'script' });
  const community = host({ nodalNewsLimit: '0', nodalNewsHeading: 'h4' });
  const { requests } = await mount([dashboard, community], async () => ok({ items: [post('a')], nextCursor: null }));
  assert.deepEqual(requests.map((request) => request.url).sort(), ['/api/news?limit=20', '/api/news?limit=5']);
  assert.equal(articles(dashboard)[0].children.at(-1).tagName, 'p');
  assert.ok(articles(dashboard)[0].children.some((child) => child.tagName === 'h3'), 'an unknown heading falls back to h3');
  assert.ok(articles(community)[0].children.some((child) => child.tagName === 'h4'));
});

test('the console and Community select their own feed layout after loading i18n', () => {
  for (const [page, attributes] of [
    ['dashboard.html', /<section class="ctx-block f-news-widget" id="nodalNews" data-nodal-news data-nodal-news-limit="3" data-nodal-news-all="community\.html#nodal-news" aria-labelledby="nodalNewsTitle" hidden>/],
    ['community.html', /<section class="community-feed" id="nodal-news" data-nodal-news data-nodal-news-cards data-nodal-news-limit="6" data-nodal-news-more aria-labelledby="nodalNewsTitle">/],
  ]) {
    const html = read('web', 'pages', page);
    assert.match(html, attributes, page);
    assert.match(html, page === 'community.html' ? /<h2 id="nodalNewsTitle" data-fiiu-text="communityNews">Urban news<\/h2>/ : /<h2 id="nodalNewsTitle" data-i18n="news\.title">NODAL news<\/h2>/, page);
    const i18n = html.indexOf('src="i18n.js'), feed = html.indexOf('<script defer src="news-feed.js');
    assert.ok(i18n > 0 && feed > i18n, `${page} must load news-feed.js after i18n.js`);
  }
  // The dashboard block clips each post to the festival widget's two lines; the full text lives on the community page.
  assert.match(read('web', 'pages', 'community.html'), /id="nodal-news"/);
});

test('a link to the news block lands on it once the first page is shown, and nothing else scrolls', async () => {
  // community.html#nodal-news: the block ships hidden, so the browser had nothing to jump to while the page loaded.
  const feed = Object.assign(host({ nodalNewsMore: '' }), { id: 'nodal-news' });
  let page = 0;
  const { i18n } = await mount([feed], async () => ok({ items: [post(`p${page += 1}`)], nextCursor: page < 2 ? 'next' : null }), 'en', { hash: '#nodal-news' });
  assert.equal(feed.hidden, false);
  assert.equal(JSON.stringify(feed.scrolls), JSON.stringify([{ block: 'start' }]));
  const more = all(feed).find((child) => child.tagName === 'button');
  await more.listeners.get('click')();
  await settle();
  i18n.apply('es');
  assert.equal(feed.scrolls.length, 1, 'the next page and a language change keep the reader where they are');
  // Another address, or a block without news, never scrolls.
  const other = Object.assign(host(), { id: 'nodal-news' });
  await mount([other], async () => ok({ items: [post('a')], nextCursor: null }), 'en', { hash: '#network' });
  assert.equal(other.scrolls, undefined);
  const empty = Object.assign(host(), { id: 'nodal-news' });
  await mount([empty], async () => ok({ items: [], nextCursor: null }), 'en', { hash: '#nodal-news' });
  assert.equal(empty.hidden, true);
  assert.equal(empty.scrolls, undefined);
});

test('the Community email control reads the saved state and submits only an explicit choice',async()=>{
  const section=host();section.append(...['h2','p','button','span'].map(tag=>new Node(tag)));
  const [,description,button,status]=section.children;
  const writes=[];
  await mount([host()],async(url,options)=>{
    if(url.startsWith('/api/news?'))return ok({items:[]});
    if(options?.method==='PUT'){writes.push(JSON.parse(options.body));return ok({enabled:true});}
    return ok({enabled:false});
  },'es',{preferences:[section]});
  assert.equal(section.hidden,false);assert.match(description.textContent,/oportunidades públicas destacadas/);
  assert.equal(button.textContent,'Suscríbete');assert.equal(writes.length,0);
  await button.listeners.get('click')();
  assert.deepEqual(writes,[{enabled:true,language:'es'}]);
  const manage=section.children.find(node=>node.getAttribute('aria-expanded')!==null);
  assert.equal(button.hidden,true);assert.equal(manage.textContent,'Gestionar avisos');
  // The panel reads: the state, "Manage alerts", and under it, once opened, "Unsubscribe": the control a click opens never appears above it.
  assert.deepEqual(section.children.slice(2).map(node=>node.tagName),['span','a','button','button']);
  assert.ok(section.children.indexOf(status)<section.children.indexOf(manage)&&section.children.indexOf(manage)<section.children.indexOf(button));
  await manage.listeners.get('click')();
  assert.equal(writes.length,1);assert.equal(button.hidden,false);assert.equal(button.textContent,'Darme de baja');assert.equal(status.textContent,'Suscripción activa.');
});

test('a signed-out reader can sign in and return directly to the preference in the email', async () => {
  const section = host();
  section.id = 'news-email';
  section.append(...['h2', 'p', 'button', 'span'].map(tag => new Node(tag)));
  const delivered = section.children[2];
  const { i18n } = await mount([host()], async url => url.includes('email-preference')
    ? { ok: false, status: 401 } : ok({ items: [] }), 'es', { hash: '#news-email', preferences: [section] });
  assert.equal(section.hidden, false);
  assert.equal(delivered.hidden, true);
  const link = all(section).find(child => child.tagName === 'a');
  const target = new URL(link.href, 'https://nodal.example');
  assert.equal(target.pathname, '/login.html');
  assert.equal(target.searchParams.get('next'), '/community.html#news-email');
  assert.equal(link.textContent,'Suscríbete');assert.match(link.getAttribute('aria-label'),/Iniciar sesión/);
  i18n.apply('pt');
  assert.equal(link.textContent,'Inscreva-se');assert.match(link.getAttribute('aria-label'),/Entrar/);
  assert.equal(section.scrolls.length, 1);
});

test('a temporary read or ambiguous write offers to re-read the actual setting before another change', async () => {
  const section = host();
  section.append(...['h2', 'p', 'button', 'span'].map(tag => new Node(tag)));
  const button = section.children[2];
  let attempts = 0, enabled = false;
  const { requests } = await mount([host()], async (url, options) => {
    if (!url.includes('email-preference')) return ok({ items: [] });
    if (!attempts++) return { ok: false, status: 503 };
    if (options?.method === 'PUT') { enabled = true; throw Error('response lost'); }
    return ok({ enabled });
  }, 'en', { preferences: [section] });
  assert.equal(section.hidden, false);
  assert.equal(button.textContent, 'Try again');
  await button.listeners.get('click')();
  assert.equal(button.textContent, 'Subscribe');
  await button.listeners.get('click')();
  assert.equal(button.textContent, 'Try again');
  await button.listeners.get('click')();
  assert.equal(button.textContent, 'Unsubscribe');
  assert.deepEqual(requests.filter(r => r.options?.method === 'PUT').map(r => JSON.parse(r.options.body)), [{ enabled: true, language: 'en' }]);
});

test('a linked news item beyond the first page opens first and is not repeated when browsing older news', async () => {
  const id = 'b98892a4-ddcb-4671-84e8-23bfa01b4242';
  const selected = post(id, { title: 'The linked item' });
  const feed = Object.assign(host({ nodalNewsMore: '' }), { id: 'nodal-news' });
  const { requests } = await mount([feed], async url => {
    if (url === '/api/news/' + id) return ok({ item: selected });
    if (url.includes('cursor=')) return ok({ items: [selected, post('older')] });
    return ok({ items: [post('pinned', { pinned: true })], nextCursor: 'more' });
  }, 'en', { search: '?news=' + id, hash: '#nodal-news' });
  assert.deepEqual(titles(feed), ['The linked item', 'Post pinned']);
  await all(feed).find(child => child.tagName === 'button').listeners.get('click')();
  await settle();
  assert.deepEqual(titles(feed), ['The linked item', 'Post pinned', 'Post older']);
  assert.equal(requests.filter(r => r.url === '/api/news/' + id).length, 1);
  assert.equal(feed.scrolls.length, 1);
});

test('a shared link opens its story whatever case its id was typed in', async () => {
  const id = 'b98892a4-ddcb-4671-84e8-23bfa01b4242';
  const feed = Object.assign(host({ nodalNewsCards: '' }), { id: 'nodal-news' });
  const { requests } = await mount([feed], async url => url.startsWith('/api/news/')
    ? ok({ item: post(id, { title: 'The linked item' }) }) : ok({ items: [post('other')] }), 'en', { search: '?news=' + id.toUpperCase() });
  assert.deepEqual(titles(feed), ['The linked item', 'Post other']);
  assert.equal(all(articles(feed)[0]).find(node => node.tagName === 'details').open, true, 'shown first and open');
  assert.equal(all(articles(feed)[1]).find(node => node.tagName === 'details').open, false);
  assert.ok(requests.some(request => request.url === '/api/news/' + id), 'asked for in the form the API answers with');
});

test('a link to the email panel lands on it only once the news above it is drawn', async () => {
  const section = host();
  section.id = 'news-email';
  section.append(...['h2', 'p', 'button', 'span'].map(tag => new Node(tag)));
  let arrive;
  const stories = new Promise((resolve) => { arrive = resolve; });
  await mount([host({ nodalNewsCards: '' })], async url => {
    if (url.includes('email-preference')) return ok({ enabled: false });
    await stories;
    return ok({ items: [post('a')] });
  }, 'en', { hash: '#news-email', preferences: [section] });
  assert.equal(section.hidden, false, 'the panel shows as soon as its own state is known');
  assert.equal(section.scrolls, undefined, 'the stories that stand above it have not arrived');
  arrive();
  await settle();
  assert.equal(section.scrolls.length, 1);
  assert.equal(section.scrolls[0].block, 'start');
});

test('a withdrawn linked item has a visible localised explanation and the regular feed stays usable', async () => {
  const feed = Object.assign(host(), { id: 'nodal-news' });
  const { i18n } = await mount([feed], async url => url.includes('?limit')
    ? ok({ items: [post('other')] }) : { ok: false, status: 404 }, 'es', { search: '?news=b98892a4-ddcb-4671-84e8-23bfa01b4242' });
  assert.match(textOf(feed), /publicación ya no está disponible/);
  assert.deepEqual(titles(feed), ['Post other']);
  i18n.apply('pt');
  assert.match(textOf(feed), /publicação não está mais disponível/);
});

test('Community features one pinned story and displays its chosen type, safe cover, and expandable text',async()=>{
  const id='be6a7fba-a4d8-44a5-a289-78d64dab1512',cover='/api/publication-covers/news/'+id+'/'+ 'a'.repeat(64)+'.jpg';
  const feed=host({nodalNewsCards:''});
  const {i18n}=await mount([feed],async()=>ok({items:[post(id,{pinned:true,category:'policy',coverUrl:cover,coverAlt:'Biblioteca de Lima'}),post('second',{coverUrl:'https://example.test/x.jpg'})]}),'es');
  const [first,other]=articles(feed);
  assert.match(first.className,/is-featured/);assert.doesNotMatch(other.className,/is-featured/);
  assert.equal(all(first).find(node=>node.tagName==='img').src,cover);
  assert.equal(all(other).find(node=>node.tagName==='img'), undefined, 'a secondary story without a published cover remains text-led');
  assert.match(textOf(first),/Normativa/);assert.match(textOf(first),/Leer más/);
  // The clamped preview repeats the story's text for the eye only: a screen reader hears the text once, from the opened story.
  assert.equal(all(first).find(node=>node.className==='community-preview').getAttribute('aria-hidden'),'true');
  const details=all(first).find(node=>node.tagName==='details');details.open=true;details.listeners.get('toggle')();
  i18n.apply('pt');assert.match(textOf(feed),/Legislação/);assert.match(textOf(feed),/Ler menos/);
});

test("a story's preview is its opening text on one run, without a first line that only repeats the title", async () => {
  const feed = host({ nodalNewsCards: '' });
  await mount([feed], async () => ok({ items: [
    post('a', { title: 'Now you can subscribe', body: ' Now you can subscribe\n\nWe want you to know what happens here.\n\nSubscribe to hear from us.' }),
    post('b', { title: 'Welcome', body: 'We believe better cities need shared knowledge.\r\n\r\nSo we opened this space.' }),
    post('c', { title: 'Only a headline', body: 'Only a headline\n' }),
  ] }));
  const preview = article => all(article).find(node => node.className === 'community-preview')?.textContent;
  const [repeated, plain, bare] = articles(feed);
  assert.equal(preview(repeated), 'We want you to know what happens here. Subscribe to hear from us.');
  assert.equal(preview(plain), 'We believe better cities need shared knowledge. So we opened this space.');
  assert.equal(preview(bare), undefined, 'a story whose text is only its title has nothing to preview');
  // The opened story keeps the text as it was written.
  assert.ok(all(repeated).some(node => node.textContent === ' Now you can subscribe\n\nWe want you to know what happens here.\n\nSubscribe to hear from us.'));
});

test('Community continues its cards with a text action, and the dashboard keeps the outlined More news button', async () => {
  const community = host({ nodalNewsCards: '', nodalNewsMore: '' });
  const plain = host({ nodalNewsMore: '' });
  await mount([community, plain], async () => ok({ items: [post('a'), post('b')], nextCursor: 'page-2' }));
  const more = (node) => all(node).find((child) => child.tagName === 'button' && child.className.split(' ').includes('nodal-news-more'));
  const classes = (node) => more(node).className.split(' ');
  assert.ok(classes(community).includes('f-text-link'));
  assert.ok(!classes(community).includes('f-button'));
  assert.ok(!classes(community).includes('secondary'));
  assert.equal(more(community).textContent, 'More news');
  assert.equal(more(community).hidden, false);
  assert.deepEqual(classes(plain).sort(), ['f-button', 'nodal-news-more', 'secondary']);
});
