/* NODAL news: the network-wide posts staff publish from the publishing desk,
   pinned first and then newest, rendered into every [data-nodal-news] block
   (the member console's context column and the community page).
   Options on the block: data-nodal-news-limit (posts per page, 1–20),
   data-nodal-news-heading (h2–h6 for post titles, default h3),
   data-nodal-news-more (offer the next page) and data-nodal-news-all (a link
   to the full list). Post text is set with textContent only; a link is shown
   only for an https URL and opens in a new tab with rel=noopener. The block
   stays hidden while there is nothing to show, including on static hosting
   with no API. Markup classes are the festival news ones (fiiu.css), so both
   kinds of news read the same. */
(() => {
  'use strict';
  const hosts = [...document.querySelectorAll('[data-nodal-news]')];
  if (!hosts.length) return;

  const I18N = window.nodalI18n;
  const t = (key) => (I18N ? I18N.t(key) : key);
  const LOCALES = { en: 'en-GB', es: 'es-ES', pt: 'pt-BR' };
  const language = () => Object.hasOwn(LOCALES, I18N?.lang) ? I18N.lang : 'en';
  const unavailable = {
    en: { missing: 'This post is no longer available.', error: 'This post could not be loaded. Reload the page to try again.' },
    es: { missing: 'Esta publicación ya no está disponible.', error: 'No se pudo cargar esta publicación. Recarga la página para intentarlo de nuevo.' },
    pt: { missing: 'Esta publicação não está mais disponível.', error: 'Não foi possível carregar esta publicação. Recarregue a página para tentar novamente.' },
  };
  const cardWords = {
    en: {types:{news:'Urban news',policy:'Policy',case:'Case study',funding:'Funding',network:'Network news'}, source:'Open source', read:'Read more', close:'Read less', empty:'No stories have been published yet.', retry:'Reload news', failed:'The news could not be loaded.'},
    es: {types:{news:'Noticia urbana',policy:'Normativa',case:'Caso de estudio',funding:'Financiamiento',network:'Noticias de la red'}, source:'Ver fuente', read:'Leer más', close:'Leer menos', empty:'Aún no hay noticias publicadas.', retry:'Volver a cargar las noticias', failed:'No se pudieron cargar las noticias.'},
    pt: {types:{news:'Notícia urbana',policy:'Legislação',case:'Estudo de caso',funding:'Financiamento',network:'Notícias da rede'}, source:'Ver fonte', read:'Ler mais', close:'Ler menos', empty:'Ainda não há notícias publicadas.', retry:'Carregar as notícias novamente', failed:'Não foi possível carregar as notícias.'},
  };
  const formats = new Map();
  function dateText(value) {
    const date = typeof value === 'string' && value ? new Date(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return '';
    const locale = LOCALES[I18N?.lang] || 'en-GB';
    if (!formats.has(locale)) formats.set(locale, new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }));
    return formats.get(locale).format(date);
  }
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function httpsUrl(value) {
    if (typeof value !== 'string' || !/^https:\/\/[^/?#\\\s]/i.test(value) || /[\\\u0000-\u001f\u007f]/.test(value)) return '';
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }
  const time = (value) => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  // The API already sends pinned first, then newest; sorting again keeps an appended page in that order.
  const ordered = (items) => [...items].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || time(b.publishedAt) - time(a.publishedAt));
  const valid = (item) => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string' && item.title.trim();

  function feed(host) {
    const limit = Math.min(Math.max(Number.parseInt(host.dataset.nodalNewsLimit, 10) || 5, 1), 20);
    const heading = /^h[2-6]$/.test(host.dataset.nodalNewsHeading || '') ? host.dataset.nodalNewsHeading : 'h3';
    const allHref = host.dataset.nodalNewsAll || '';
    const cards = 'nodalNewsCards' in host.dataset;
    const state = { items: [], cursor: null, loading: false, settled: false, failed: false };
    const expanded = new Map();
    // An id in the address is compared in the form the API answers with, whatever case the link was typed or pasted in.
    const linkedId = host.id === 'nodal-news' ? new URLSearchParams(window.location?.search).get('news')?.toLowerCase() ?? null : null;
    let linkedPost = null, linkedMessage = '', readingLinked = Boolean(linkedId);
    const list = el('div', 'f-news nodal-news-list');
    // On the Community cards the list continues with a text action; elsewhere it stays the outlined button.
    const more = 'nodalNewsMore' in host.dataset ? el('button', (cards ? 'f-text-link' : 'f-button secondary') + ' nodal-news-more') : null;
    const all = allHref ? el('a', 'f-text-link nodal-news-all') : null;
    if (more) {
      more.type = 'button';
      more.addEventListener('click', () => load(state.cursor));
    }
    if (all) all.href = allHref;
    host.append(list, ...[more, all].filter(Boolean));

    function post(item, index) {
      const words = cardWords[language()];
      const article = el('article', 'f-news-item');
      if (cards) {
        article.className += ' community-story' + (item.pinned && index === 0 ? ' is-featured' : '');
        const uploaded = /^\/api\/publication-covers\/news\/[a-f0-9-]{36}\/[a-f0-9]{64}\.jpg$/.test(item.coverUrl || '');
        if (uploaded || (item.pinned && index === 0)) {
          const photo = el('img','community-story-photo');
          photo.src = uploaded ? item.coverUrl : '/assets/email/nodal-network-map-v1.png';
          photo.alt = uploaded ? (item.coverAlt || '') : '';
          if (!uploaded) photo.className += ' is-illustration';
          photo.loading = index < 2 ? 'eager' : 'lazy';
          article.append(photo);
          article.className += ' has-cover';
        }
      }
      const meta = el('p', 'f-news-meta');
      if (cards) meta.append(el('span', 'story-type', words.types[item.category] || words.types.news));
      if (item.pinned === true) meta.append(el('span', 'f-news-pinned', t('news.pinned')));
      const when = dateText(item.publishedAt);
      if (when) {
        const stamp = el('time', 'f-news-date', when);
        stamp.dateTime = item.publishedAt;
        meta.append(stamp);
      }
      if (meta.children.length) article.append(meta);
      article.append(el(heading, 'f-news-title', item.title));
      const hasBody = typeof item.body === 'string' && item.body.trim();
      const detail = cards ? el('details','community-story-detail') : article;
      if (cards) {
        // The preview is the story's opening as one run of text; a first line that only repeats the title is left out.
        const lines = hasBody ? item.body.trim().split(/\s*\n\s*/) : [];
        if (lines[0] === item.title.trim()) lines.shift();
        if (lines.length) {
          // The two clamped lines are for the eye: a screen reader gets the title and "Read more", then the text once the story is open.
          const preview = el('p', 'community-preview', lines.join(' '));
          preview.setAttribute('aria-hidden', 'true');
          article.append(preview);
        }
        detail.open = expanded.get(item.id) ?? (item.id === linkedId);
        const summary = el('summary', 'f-text-link', detail.open ? words.close : words.read);
        summary.setAttribute('aria-label',summary.textContent+' · '+item.title);
        detail.append(summary);
        detail.addEventListener('toggle', () => {
          expanded.set(item.id,detail.open);
          summary.textContent = detail.open ? words.close : words.read;
          summary.setAttribute('aria-label',summary.textContent+' · '+item.title);
        });
        if (item.publicByline) detail.append(el('p', 'community-byline', item.publicByline));
      }
      if (hasBody) detail.append(el('p', 'f-news-body', item.body));
      const url = httpsUrl(item.url);
      if (url) {
        const label = cards ? words.source : t('news.open');
        const link = el('a', 'f-text-link', label);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', `${label}: ${item.title} (${t('news.newTab')})`);
        detail.append(link);
      }
      if (cards && (hasBody || url)) article.append(detail);
      return article;
    }

    function render() {
      const rows = ordered(state.items);
      const selected = linkedPost || rows.find(item => item.id === linkedId);
      const displayed = selected ? [selected, ...rows.filter(item => item.id !== selected.id)] : rows;
      const notice = linkedMessage && !selected ? el('p', 'f-status', unavailable[language()][linkedMessage]) : null;
      list.replaceChildren(...(notice ? [notice] : []), ...displayed.map(post));
      host.hidden = !cards && !notice && displayed.length === 0;
      if (cards && !state.loading && !readingLinked) {
        if (!notice && !displayed.length && !state.failed) list.append(el('p','community-news-empty',cardWords[language()].empty));
        if (state.failed) {
          const message = el('p','community-news-error',cardWords[language()].failed);
          const retry = el('button','f-text-link',cardWords[language()].retry);
          retry.type = 'button'; retry.addEventListener('click', () => load(state.cursor));
          list.append(message, retry);
        }
      }
      if (more) {
        more.textContent = t('news.more');
        more.hidden = !state.cursor || (cards && state.failed);
        more.disabled = state.loading;
      }
      if (all) all.textContent = t('news.all');
      // The block ships hidden, so a link to it (community.html#nodal-news from the console) finds nothing to jump to
      // while the page loads. Once the first page is shown, go to it once; a later page or a language change never scrolls.
      if (!state.settled && !state.loading && !readingLinked) {
        state.settled = true;
        if (!host.hidden && host.id && window.location?.hash === `#${host.id}`) host.scrollIntoView({ block: 'start' });
      }
    }

    async function loadLinked() {
      if (!linkedId) return;
      try {
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(linkedId)) {
          linkedMessage = 'missing';
          return;
        }
        const response = await fetch('/api/news/' + encodeURIComponent(linkedId), { headers: { Accept: 'application/json' } });
        if (response.status === 404) { linkedMessage = 'missing'; return; }
        if (!response.ok) throw Error('news unavailable');
        const { item } = await response.json();
        if (!valid(item) || item.id !== linkedId) throw Error('invalid news item');
        linkedPost = item;
      } catch {
        linkedMessage = 'error';
      } finally {
        readingLinked = false;
        render();
      }
    }

    async function load(cursor = null) {
      if (state.loading) return;
      state.loading = true; state.failed = false;
      if (more) more.disabled = true;
      try {
        const params = new URLSearchParams({ limit: String(limit) });
        if (cursor) params.set('cursor', cursor);
        const response = await fetch(`/api/news?${params}`, { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`news ${response.status}`);
        const data = await response.json();
        const items = Array.isArray(data?.items) ? data.items.filter(valid) : [];
        const seen = new Set(state.items.map((item) => item.id));
        state.items = cursor ? [...state.items, ...items.filter((item) => !seen.has(item.id))] : items;
        state.cursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
      } catch {
        state.failed = true;
      } finally {
        state.loading = false;
        render();
      }
    }

    return { load, loadLinked, render };
  }

  const feeds = hosts.map(feed);
  // The lists' first pages: once they have answered, what stands above the email panel has its height.
  const firstPages = Promise.all(feeds.map((entry) => entry.load()));
  feeds.forEach((entry) => entry.loadLinked());
  I18N?.onChange(() => feeds.forEach((entry) => entry.render()));

  // The member manages only their own address. A failed read never shows a guessed subscription state.
  for (const section of document.querySelectorAll('[data-news-email]')) {
    const [heading, description, button, status] = section.children;
    const copy = {
      en: { heading: 'Email updates', description: 'Get NODAL news and featured public opportunities by email.', manage:'Manage alerts', subscribe: 'Subscribe', unsubscribe: 'Unsubscribe', on: 'Subscribed.', off: 'Subscription off.', error: 'We could not confirm your preference.', retry: 'Try again', login: 'Sign in to manage email updates' },
      es: { heading: 'Novedades por correo', description: 'Recibe noticias de NODAL y oportunidades públicas destacadas por correo.', manage:'Gestionar avisos', subscribe: 'Suscríbete', unsubscribe: 'Darme de baja', on: 'Suscripción activa.', off: 'Suscripción desactivada.', error: 'No pudimos confirmar tu preferencia.', retry: 'Volver a intentar', login: 'Iniciar sesión para gestionar los avisos' },
      pt: { heading: 'Novidades por e-mail', description: 'Receba notícias da NODAL e oportunidades públicas em destaque por e-mail.', manage:'Gerenciar avisos', subscribe: 'Inscreva-se', unsubscribe: 'Cancelar inscrição', on: 'Inscrição ativa.', off: 'Inscrição desativada.', error: 'Não foi possível confirmar sua preferência.', retry: 'Tentar novamente', login: 'Entrar para gerenciar os avisos' },
    };
    const login = el('a', 'f-button');
    const manage = el('button','f-text-link');
    manage.type = 'button';
    let managing = false;
    manage.addEventListener('click', () => { managing = !managing; render(); });
    // The panel reads: its sentence, the state, then what can be done. The delivered button goes last, so "Unsubscribe" opens under "Manage alerts".
    section.append(login, manage, button);
    let enabled = false, view = 'loading';
    const render = () => {
      if (view === 'loading') return;
      const words = copy[language()];
      heading.textContent = words.heading;
      description.textContent = words.description;
      manage.hidden = view !== 'ready' || !enabled;
      manage.textContent = words.manage;
      manage.setAttribute('aria-expanded',String(managing && !manage.hidden));
      button.hidden = view === 'guest' || (view === 'ready' && enabled && !managing);
      button.className = view === 'ready' && enabled ? 'f-text-link' : 'f-button';
      button.textContent = view === 'error' ? words.retry : enabled ? words.unsubscribe : words.subscribe;
      status.textContent = view === 'error' ? words.error : view === 'guest' ? '' : enabled ? words.on : words.off;
      login.hidden = view !== 'guest';
      login.href = '/login.html?' + new URLSearchParams({ next: '/community.html#news-email', lang: language() });
      login.textContent = words.subscribe;
      login.setAttribute('aria-label',words.subscribe+' · '+words.login);
      const wasHidden = section.hidden;
      section.hidden = false;
      // A link to the panel (the email's own, or the way back from signing in) lands on it once the news above it has its height.
      if (wasHidden && window.location?.hash === '#news-email') firstPages.then(() => section.scrollIntoView({ block: 'start' }));
    };
    async function update(options) {
      button.disabled = true;
      try {
        const response = await fetch('/api/news/email-preference', options);
        if (response.status === 401) { view = 'guest'; return; }
        if (!response.ok) throw Error('preference unavailable');
        const data = await response.json();
        if (typeof data.enabled !== 'boolean') throw Error('invalid preference');
        enabled = data.enabled;
        managing = false;
        view = 'ready';
      } catch {
        view = 'error';
      } finally {
        button.disabled = false;
        render();
      }
    }
    button.addEventListener('click', () => update(view === 'ready' ? {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !enabled, language: language() }),
    } : undefined));
    update();
    I18N?.onChange(render);
  }

})();
