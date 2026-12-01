/* match deck: live ranked profiles for the authenticated user.
   Like → follow (server invalidates both caches); skip → recorded interaction. */
(() => {
  'use strict';

  const I18N = window.nodalI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);
  const stack = document.getElementById('matchStack');
  const card = stack && stack.querySelector('.match-card');
  if (!card) return;

  const els = {
    initial: card.querySelector('.leader-initial'),
    name:    card.querySelector('.match-name'),
    role:    card.querySelector('.match-role'),
    tags:    card.querySelector('.tags'),
    why:     card.querySelector('.match-why'),
    skip:    card.querySelector('.m-skip'),
    like:    card.querySelector('.m-like'),
  };
  if (Object.values(els).some((el) => !el)) return;

  const actionLabel = card.querySelector('.match-state-label');
  let deck = [];
  let idx = 0;
  let live = false;
  let needsAuth = false;
  let needsRetry = false;
  let messageMode = '';
  let actionPending = false;

  const fling = (dir, after) => {
    card.style.transform = `translateX(${dir * 120}%) rotate(${dir * 12}deg)`;
    card.style.opacity = '0';
    setTimeout(() => {
      card.style.transition = 'none';
      card.style.transform = `translateX(${-dir * 30}%)`;
      if (after) after();
      requestAnimationFrame(() => {
        card.style.transition = 'transform .45s cubic-bezier(.2,.8,.2,1), opacity .45s ease';
        card.style.transform = 'none';
        card.style.opacity = '1';
      });
    }, 380);
  };

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  const interestLabels = new Map([
    ['mobility', 'home.mobility'], ['movilidad', 'home.mobility'], ['mobilidade', 'home.mobility'],
    ['public space', 'home.publicSpace'], ['espacio público', 'home.publicSpace'], ['espaço público', 'home.publicSpace'],
    ['urban data', 'home.urbanData'], ['urban data & tech', 'home.urbanData'],
    ['datos urbanos', 'home.urbanData'], ['dados urbanos', 'home.urbanData'],
  ]);
  function interestLabel(interest) {
    const key = interestLabels.get(interest.trim().toLowerCase());
    const translated = key && t(key);
    return translated && translated !== key ? translated : cap(interest);
  }

  function show(p) {
    messageMode = '';
    card.setAttribute('data-state', 'member');
    els.initial.textContent = p.name.charAt(0).toUpperCase();
    els.name.textContent = p.name;
    /* 'Member' is the server's placeholder for a member without a title, and this page has no translation for it, so it is
       left out, as an empty city is, and no ' · ' is left hanging. */
    els.role.textContent = [p.role === 'Member' ? '' : p.role, p.city].filter(Boolean).join(' · ');
    els.tags.replaceChildren(...p.interests.slice(0, 3).map((i) => {
      const span = document.createElement('span');
      span.textContent = interestLabel(i);
      return span;
    }));
    const shared = (p.reasons?.sharedInterests || []).slice(0, 2).map(interestLabel).join(' · ');
    const mutuals = Number(p.reasons?.mutualConnections || 0);
    const extras = [];
    if (p.reasons?.sameCity) extras.push(t('recs.sameCity'));
    if (p.reasons?.complementaryRole) extras.push(t('recs.complementaryRole'));
    if (p.reasons?.professionalPeer) extras.push(t('recs.professionalPeer'));
    if (p.reasons?.sharedAvailability?.length) extras.push(t('recs.sharedAvailability'));
    if (p.reasons?.diversePerspective) extras.push(t('recs.diversePerspective'));
    els.why.textContent = t('recs.match', { pct: p.matchPct }) +
      (shared ? ` · ${shared}` : '') +
      (mutuals ? ` · ${t(mutuals === 1 ? 'recs.mutual.one' : 'recs.mutual.many', { n: mutuals })}` : '') +
      (extras.length ? ` · ${extras.join(' · ')}` : '');
    els.skip.setAttribute('aria-label', t('recs.skip'));
    els.like.setAttribute('aria-label', t('recs.connect'));
  }

  function showState(mode) {
    messageMode = mode;
    live = false;
    needsAuth = mode === 'auth';
    needsRetry = mode === 'unavailable';
    card.setAttribute('data-state', mode);
    els.name.textContent = t(`recs.${mode}.title`);
    els.initial.textContent = '';
    els.role.textContent = '';
    els.tags.replaceChildren();
    els.why.textContent = '';
    els.skip.disabled = true;
    els.like.disabled = !(needsAuth || needsRetry);
    const label = needsAuth ? t('recs.signIn') : needsRetry ? t('recs.retry') : '';
    els.like.setAttribute('aria-label', label);
    if (actionLabel) actionLabel.textContent = label;
  }

  async function api(path, body) {
    const res = await fetch(path, body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    } : undefined);
    if (res.status === 401) throw Object.assign(new Error('auth required'), { code: 'auth' });
    if (!res.ok) throw new Error(`api ${res.status}`);
    return res.json();
  }

  // one request: /me answers 401 when signed out, which api() maps to the sign-in state
  async function load() {
    const data = await api('/api/recommendations/me');
    if (!Array.isArray(data.recommendations) || data.recommendations.length === 0) {
      showState('empty');
      return;
    }
    deck = data.recommendations;
    idx = 0;
    live = true;
    needsAuth = false;
    needsRetry = false;
    els.skip.disabled = false;
    els.like.disabled = false;
    show(deck[idx]);
  }

  function advance() {
    idx += 1;
    if (idx < deck.length) show(deck[idx]);
    else startLoad();   // deck spent — caches were invalidated, re-rank
  }

  function act(kind) {
    if (needsAuth) { location.assign('/login.html?next=/dashboard.html'); return; }
    if (needsRetry) { startLoad(); return; }
    if (!live || !deck[idx]) return;
    const target = deck[idx].id;
    const req = kind === 'like'
      ? api('/api/users/me/follow', { targetId: target })
      : api('/api/users/me/interactions', { targetId: target, type: 'skip' });
    els.skip.disabled = true;
    els.like.disabled = true;
    req.then(() => {
      if (window.nodalPilot && !document.getElementById('matchingFeedback')) {
        const feedback = window.nodalPilot.feedback('matching');
        feedback.id = 'matchingFeedback';
        stack.after(feedback);
      }
      advance();
    }).catch(() => showState('unavailable')).finally(() => {
      actionPending = false;
      if (live) {
        els.skip.disabled = false;
        els.like.disabled = false;
      }
    });
  }

  function choose(kind) {
    const control = kind === 'like' ? els.like : els.skip;
    if (actionPending || control.disabled) return;
    if (needsAuth || needsRetry) { act(kind); return; }
    if (!live || !deck[idx]) return;
    actionPending = true;
    els.skip.disabled = true;
    els.like.disabled = true;
    fling(kind === 'like' ? 1 : -1, () => act(kind));
  }

  els.skip.addEventListener('click', () => choose('skip'));
  els.like.addEventListener('click', () => choose('like'));

  function startLoad() {
    showState('loading');
    load().catch((err) => showState(err.code === 'auth' ? 'auth' : 'unavailable'));
  }

  I18N?.onChange(() => {
    if (live && deck[idx]) show(deck[idx]);
    else if (messageMode) showState(messageMode);
  });

  const disclosure = stack.closest?.('details');
  let initialized = false;
  function openDeck() {
    if (initialized || (disclosure && !disclosure.open)) return;
    initialized = true;
    stack.hidden = false;
    startLoad();
  }
  disclosure?.addEventListener('toggle', openDeck);
  openDeck();
})();
