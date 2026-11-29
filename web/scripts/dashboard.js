/* NODAL member console.
   The authenticated API user drives every field: identity, roles, trust ladder,
   route spine, paths, recognition, completeness, timeline. State persists in the
   server database. Every user-facing string goes through t() so the language
   chosen at sign-in carries through. All DOM is createElement/textContent —
   no HTML injection. */
(() => {
  'use strict';

  /* ================= i18n ================= */
  const I18N = window.nodalI18n;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);
  const localeTag = () => ({ en: 'en-GB', es: 'es-ES', pt: 'pt-BR' }[I18N?.lang] ?? 'en-GB');

  /* ================= persisted state ================= */
  const DEFAULT_PART_C = { bio: '', linkedin: '', portfolio: '', references: '', availability: '', consent: false, listName: true };
  const DEFAULT_INDICATORS = { leadership: 'No', transmission: 'No' };
  let confirmedProfile;
  let confirmedCity = '';

  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    if (res.status === 401) {
      location.assign(`/login.html?next=${encodeURIComponent(location.pathname)}`);
      throw new Error('authentication required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `api ${res.status}`), { status: res.status, code: data.code });
    return data;
  }

  function normalizeApiUser(user) {
    const partC = { ...DEFAULT_PART_C, ...(user.partC || {}) };
    return {
      id: user.id,
      photoUrl: user.photoUrl || null,
      name: user.fullName || user.name || '',
      role: user.title || user.role || 'Member',
      city: user.city || '',
      active: Array.isArray(user.active) ? user.active : [],
      assessed: Boolean(user.assessed),
      topics: Array.isArray(user.topics) ? user.topics : [],
      skills: Array.isArray(user.skills) ? user.skills : [],
      indicators: { ...DEFAULT_INDICATORS, ...(user.indicators || {}) },
      partC,
      requests: user.requests && typeof user.requests === 'object' ? user.requests : {},
      mentorApplied: Boolean(user.mentorApplied),
      notifRead: Boolean(user.notifRead),
      // The Founder badge: only an administrator gives it, so it is read here and never sent back (serializeUser leaves it out).
      founder: user.founder === true,
    };
  }

  function serializeUser(user) {
    const { consent: directoryConsent, ...partC } = user.partC;
    return {
      fullName: user.name,
      title: user.role,
      interests: user.topics.map((t2) => String(t2.name || t2).toLowerCase()).filter(Boolean),
      active: user.active,
      topics: user.topics,
      skills: user.skills,
      indicators: user.indicators,
      partC,
      directoryConsent,
      requests: user.requests,
      mentorApplied: user.mentorApplied,
      assessed: user.assessed,
      notifRead: user.notifRead,
    };
  }

  // Topics and other arrays are editable in place. A saved baseline must own its values.
  function profileSnapshot(user) {
    return JSON.parse(JSON.stringify(serializeUser(user)));
  }

  function changedFields(before, after, retry = {}) {
    const patch = {};
    for (const [key, value] of Object.entries(after)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const fields = changedFields(before[key] || {}, value, retry[key]);
        if (Object.keys(fields).length) patch[key] = fields;
      } else if (Object.hasOwn(retry, key) || JSON.stringify(value) !== JSON.stringify(before[key])) {
        patch[key] = value;
      }
    }
    return patch;
  }

  /* ================= model ================= */
  const LEVEL_KEYS = ['d.level.1', 'd.level.2', 'd.level.3', 'd.level.4'];
  const levelName = (level) => t(LEVEL_KEYS[Math.min(Math.max(level, 1), 4) - 1]);
  /* The stored topic name is the canonical English one — it is the join key for
     interests, matching and saved levels. Only the label is translated. */
  const TOPIC_KEYS = new Map([
    ['Mobility', 'mobility'], ['Public space', 'publicSpace'], ['Housing', 'housing'],
    ['Climate & resilience', 'climate'], ['Care & gender', 'care'],
    ['Governance & participation', 'governance'], ['Safety', 'safety'],
    ['Informality', 'informality'], ['Heritage', 'heritage'],
    ['Urban data & tech', 'urbanData'], ['Land use & planning', 'landUse'],
    ['Environment & nature', 'environment'],
  ]);
  const TAXONOMY = [...TOPIC_KEYS.keys()];
  const topicLabel = (name) => (TOPIC_KEYS.has(name) ? t(`d.topic.${TOPIC_KEYS.get(name)}`) : name);
  const makeTopic = (name, level = 1) => ({ name, level, validatedAt: 0, endorsedAt: 0 });
  const cleanCity = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const cleanRole = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 80);

  let U = null;
  const maxLevel = () => Math.max(0, ...U.topics.map((x) => x.level));
  const cityLabel = () => U.city || t('d.sheet.cityPending');

  function setUser(user) {
    U = user;
    touchUser();
    applyAll();
  }
  /* Profile saves are serialized so each city edit uses the last confirmed
     city as its conflict check. Older replies update that baseline without
     overwriting newer edits which are still waiting to be saved. */
  let retryFields = {};
  let reviewDirectoryGrant = false;
  let saveSeq = 0;
  let profileWrites = 0;
  let profileQueue = Promise.resolve();
  let locationSave = null;
  let finishLocationSave = null;
  const locationLockedFields = new Map();
  window.addEventListener('nodal:location-saving', ({ detail }) => {
    if (detail?.saving) {
      if (!locationSave) locationSave = new Promise(resolve => { finishLocationSave = resolve; });
      // Keep an open city editor from submitting a competing change.
      for (const id of ['ucCity', 'ucSubmit']) {
        const input = document.getElementById(id);
        if (input && !locationLockedFields.has(input)) { locationLockedFields.set(input, input.disabled); input.disabled = true; }
      }
    } else {
      for (const [input, disabled] of locationLockedFields) input.disabled = disabled;
      locationLockedFields.clear();
      const finish = finishLocationSave;
      locationSave = null; finishLocationSave = null; finish?.();
    }
  });
  window.addEventListener('nodal:location-updated', ({ detail }) => {
    if (!U || detail?.userId !== U.id || typeof detail.city !== 'string') return;
    const previousCity = U.city;
    confirmedCity = detail.city;
    U.city = detail.city;
    const cityInput = document.getElementById('ucCity');
    if (cityInput?.value === previousCity) cityInput.value = detail.city;
    if (keptCity !== null && detail.city !== keptCity) dropCityNotice();
    applyAll();
    window.dispatchEvent(new CustomEvent('nodal:profile-location-changed', { detail: { userId: U.id } }));
  });
  /* The stored city changed in another tab or on another device after this tab read it, so the server refused the city
     this tab sent, and the rest of the patch with it (409 location_conflict). Every later save would carry the same stale
     guard and be refused too. The console takes the stored city instead (in the profile editor too, unless something
     else has been typed there since), says so in the save box, and sends the other changes once more, without a city.
     If the session now belongs to another account, nothing of it is taken: the save fails as it would have.
     The notice names keptCity only while that is the stored city: a save or the location check storing another one
     drops it, and a newer city typed meanwhile (sent in the second patch) never raises it. */
  let keptCity = null;
  function dropCityNotice() {
    keptCity = null;
    // Hide the box only while it shows the notice: a failed save stays up with its Try again.
    const box = document.getElementById('saveAlert');
    if (box && document.getElementById('saveClose')?.hidden === false) box.hidden = true;
  }
  async function keepStoredCity(refusedCity, refusal) {
    const { user } = await api('/api/auth/me');
    if (!user || user.id !== U.id) throw refusal;
    const city = user.city || '';
    confirmedCity = city;
    // A lost response may have stored our previous city. Keep a newer edit against that confirmed value.
    const previousWriteStored = Object.hasOwn(retryFields, 'city') && city === retryFields.city;
    delete retryFields.city;
    if (U.city === refusedCity && !previousWriteStored) U.city = city;
    const cityInput = document.getElementById('ucCity');
    if (cityInput?.value === refusedCity) cityInput.value = U.city;
    window.nodalLocationCheck?.setUser(user);
    if (U.city === city && !previousWriteStored) keptCity = city;
    applyAll();
    window.dispatchEvent(new CustomEvent('nodal:profile-location-changed', { detail: { userId: U.id } }));
    return user;
  }
  async function saveProfile() {
    if (!U) return;
    const seq = saveSeq + 1;
    saveSeq = seq;
    profileWrites += 1;
    window.nodalLocationCheck?.setSaving(true);
    const previousSave = profileQueue;
    let release;
    profileQueue = new Promise(resolve => { release = resolve; });
    try {
      await previousSave;
      // Serialize after location acceptance, so other queued edits cannot
      // inadvertently move the map back to the old city.
      if (locationSave) await locationSave;
      let submitted, submittedCity;
      const writeEdits = async () => {
        submittedCity = U.city;
        submitted = profileSnapshot(U);
        const patch = changedFields(confirmedProfile, submitted, retryFields);
        if (submittedCity !== confirmedCity || Object.hasOwn(retryFields, 'city')) {
          Object.assign(patch, { city: submittedCity, expectedCity: confirmedCity });
        }
        if (!Object.keys(patch).length) return null;
        try {
          const result = await api('/api/me', { method: 'PATCH', body: JSON.stringify(patch) });
          retryFields = {};
          return result;
        } catch (error) {
          // The server may have committed a write before the connection failed.
          if (!error.status || error.status >= 500) retryFields = patch;
          // A later withdrawal must win over an automatic retry of an unconfirmed grant.
          if (patch.directoryConsent === true && error.message !== 'location_conflict') {
            delete retryFields.directoryConsent;
            if (U.partC.consent) {
              U.partC.consent = confirmedProfile.directoryConsent;
              reviewDirectoryGrant = true;
            }
          }
          throw error;
        }
      };
      let data;
      try { data = await writeEdits(); }
      catch (error) {
        if (error?.status !== 409 || error.message !== 'location_conflict') throw error;
        const user = await keepStoredCity(submittedCity, error);
        data = await writeEdits() || { user };
      }
      if (!data) return;
      reviewDirectoryGrant = false;
      // Keep edits made while the request was in flight on top of the server's latest profile.
      const pending = changedFields(submitted, serializeUser(U));
      const previousCity = confirmedCity;
      confirmedCity = data.user.city || '';
      if (keptCity !== null && confirmedCity !== keptCity) keptCity = null;
      const saved = normalizeApiUser(data.user);
      confirmedProfile = profileSnapshot(saved);
      const next = { ...data.user, ...pending, city: U.city === submittedCity ? confirmedCity : U.city };
      for (const key of ['partC', 'indicators', 'requests']) {
        if (pending[key]) next[key] = { ...saved[key], ...pending[key] };
      }
      if (Object.hasOwn(pending, 'directoryConsent')) next.partC = { ...next.partC, consent: pending.directoryConsent };
      U = normalizeApiUser(next);
      window.nodalLocationCheck?.setUser(data.user);
      if (previousCity !== confirmedCity) {
        applyAll();
        window.dispatchEvent(new CustomEvent('nodal:profile-location-changed', { detail: { userId: U.id } }));
      }
      if (seq !== saveSeq) return;
      if (U.assessed && partCCount() === partCTotal && window.nodalPilot && !document.getElementById('profileFeedback')) {
        const feedback = window.nodalPilot.feedback('profile');
        feedback.id = 'profileFeedback';
        document.getElementById('assessment')?.append(feedback);
      }
    } finally {
      release();
      profileWrites -= 1;
      window.nodalLocationCheck?.setSaving(profileWrites > 0);
    }
  }
  /* A failed PATCH used to be swallowed: the change stayed on screen and never
     reached the server, which reads exactly like success. Now it says so. A city
     kept from another tab or device is said in the same box, with Close instead of
     Try again, and stays until the member closes it or another city is stored: a later
     save of anything else does not hide it. */
  function reportSave(ok, retrying) {
    const box = document.getElementById('saveAlert');
    if (!box) return;
    const notice = ok && keptCity !== null;
    if (ok && !notice) { box.hidden = true; return; }
    setText('saveAlertText', reviewDirectoryGrant ? t('d.save.reviewDirectory') : notice ? t('d.save.cityKept', { city: keptCity || t('d.sheet.cityPending') })
      : t(retrying ? 'd.save.stillFailing' : 'd.save.failed'));
    setText('saveRetry', t('d.save.retry'));
    const retry = document.getElementById('saveRetry');
    const close = document.getElementById('saveClose');
    if (retry) retry.hidden = notice;
    if (close) close.hidden = !notice;
    box.hidden = false;
  }
  function touchUser() {
    saveProfile().then(() => reportSave(true)).catch(() => reportSave(false));
  }

  const stageOf = (x) => (x.validatedAt >= x.level ? 'validated' : x.endorsedAt >= x.level ? 'endorsed' : 'self');
  const stageName = (stage) => t(`d.stage.${stage}`);

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const byId = (id) => document.getElementById(id);
  const setText = (id, text) => { const node = byId(id); if (node) node.textContent = text; };

  /* ================= identity + title block ================= */
  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '·';
    return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
  }

  function renderIdentity() {
    const hour = new Date().getHours();
    setText('greetWord', t(hour < 12 ? 'd.greet.morning' : hour < 18 ? 'd.greet.afternoon' : 'd.greet.evening'));
    setText('userName', U.name || t('d.role.member'));
    setText('sheetCity', cityLabel());
    setText('sheetRole', U.role === 'Member' ? t('d.role.member') : U.role);   // 'Member' is the server's no-title sentinel
    /* The Membresía Fundador's Founder badge (pilot.js draws it), after the role. Its " · " comes with it, so a member
       without the badge sees no separator left over. */
    const founder = byId('sheetFounder');
    if (founder) {
      const badge = U.founder ? window.nodalPilot?.founderBadge?.() : null;
      founder.replaceChildren(...(badge ? [' · ', badge] : []));
      founder.hidden = !badge;
    }
    setText('metaTopics', String(U.topics.length));
    setText('metaLevel', U.assessed && maxLevel() > 0 ? levelName(maxLevel()) : t('d.meta.levelNone'));
    const avatar = byId('userBtn');
    if (avatar) {
      const url = U.photoUrl;
      const previous = avatar.querySelector('img');
      if (!url || previous?.getAttribute('src') !== url) {
        avatar.textContent = initials(U.name);
        if (url?.startsWith('/api/users/' + encodeURIComponent(U.id) + '/photo?v=')) {
          const photo = el('img');
          photo.alt = '';
          photo.addEventListener('error', () => photo.remove(), { once: true });
          photo.src = url;
          avatar.append(photo);
        }
      }
      avatar.title = t('d.uc.titleEdit');
    }
    const photoLink = byId('ucPhotoLink');
    if (photoLink) {
      photoLink.dataset.i18n = U.photoUrl ? 'p.photoChange' : 'p.photoAdd';
      photoLink.textContent = t(photoLink.dataset.i18n);
    }
    setText('greetSub', t(U.assessed ? 'd.greet.subAssessed' : 'd.greet.subNew'));

    const liChip = byId('userLinkedIn');
    const liText = byId('userLinkedInText');
    if (liChip && liText) {
      const url = U.partC?.linkedin ?? '';
      const safe = /^https:\/\/(www\.)?linkedin\.com\/(in|company)\/[A-Za-z0-9_-]+/.test(url);
      liChip.hidden = !safe;
      if (safe) {
        liChip.href = url;
        const m = url.match(/linkedin\.com\/((?:in|company)\/[A-Za-z0-9_-]+)/);
        liText.textContent = m ? m[1] : 'LinkedIn';
      }
    }
  }

  /* ================= route spine =================
     The member's actual sequence through the network. Every stop is a control
     that opens the work it describes. */
  function spineStops() {
    const partCount = partCCount();
    const mentorReady = U.assessed && maxLevel() >= 3 && U.indicators.transmission !== 'No';
    // the API returns every branch key, most of them false — count real ones
    const roleRequested = Object.values(U.requests).some(Boolean) || U.mentorApplied;
    const core = partADone();
    return [
      {
        label: t(core ? 'd.spine.profile' : 'd.uc.titleNew'),
        meta: t(core ? 'd.spine.profileMeta' : 'd.spine.profileTodo'),
        done: core,
        go: () => openUserDialog(),
      },
      {
        label: t('d.spine.assess'),
        meta: t(U.assessed ? 'd.spine.assessDone' : 'd.spine.assessTodo'),
        done: U.assessed,
        go: () => goTo('assessment'),
      },
      {
        label: t('d.spine.depth'),
        meta: partCDone() ? t('d.spine.depthDone') : t('d.spine.depthCount', { n: partCount, total: partCTotal }),
        done: partCDone(),
        go: () => openPartC(),
      },
      {
        label: t('d.spine.contribution'),
        meta: t('d.spine.contributionMeta'),
        done: false,
        go: () => goTo('badges'),
      },
      {
        label: t('d.spine.role'),
        meta: t(roleRequested ? 'd.spine.roleReview' : mentorReady ? 'd.spine.roleOpen' : 'd.spine.roleLocked'),
        done: false,
        go: () => goTo('growth'),
      },
    ];
  }

  function renderSpine() {
    const host = byId('spineStops');
    const fill = byId('spineFill');
    if (!host) return;
    const stops = spineStops();
    // you are at the first stop that is not done yet
    const at = stops.findIndex((s) => !s.done);
    const now = at === -1 ? stops.length - 1 : at;

    host.replaceChildren(...stops.map((stop, i) => {
      const li = document.createElement('li');
      const btn = el('button', 'stop');
      btn.type = 'button';
      if (stop.done) btn.classList.add('is-done');
      if (i === now) btn.classList.add('is-now');
      const mark = el('span', 'stop-mark');
      mark.setAttribute('aria-hidden', 'true');
      const text = el('span', 'stop-text');
      text.append(el('b', null, stop.label), el('em', null, stop.meta));
      btn.append(mark, text);
      btn.addEventListener('click', stop.go);
      li.appendChild(btn);
      return li;
    }));

    // the drawn line runs from the first stop to where you are now
    if (fill) {
      const span = Math.max(stops.length - 1, 1);
      fill.style.setProperty('--spine-pct', `${Math.round((now / span) * 100)}%`);
    }
    host.setAttribute('aria-label', t('d.spine.aria', { n: now + 1, total: stops.length }));
  }

  const calmly = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function goTo(id) {
    const target = byId(id);
    // scrollIntoView's behavior option wins over the stylesheet's opt-out
    if (target) target.scrollIntoView({ behavior: calmly() ? 'auto' : 'smooth', block: 'start' });
  }

  /* ================= roles ================= */
  function userRoles() {
    const roles = [{ label: t('d.role.member'), scope: t('d.role.memberScope'), cls: 'r-validated' }];
    roles.push({ label: t('d.role.contributor'), scope: t('d.role.contributorScope'), cls: 'r-path' });
    if (U.assessed && maxLevel() >= 3 && U.indicators.transmission !== 'No') {
      roles.push({ label: t('d.role.mentor'), scope: t('d.role.mentorScope'), cls: 'r-path' });
    } else if (U.assessed && maxLevel() >= 2) {
      const top = U.topics.find((x) => x.level === maxLevel());
      roles.push({ label: t('d.role.practitioner'), scope: t('d.role.practitionerScope', { topic: topicLabel(top.name) }), cls: 'r-path' });
    }
    return roles;
  }

  function renderRoles() {
    const list = byId('roleList');
    if (!list) return;
    const roles = userRoles();
    list.replaceChildren(...roles.map((r) => {
      const li = document.createElement('li');
      li.append(el('span', `role-pill ${r.cls}`, r.label), el('span', 'role-scope', r.scope));
      return li;
    }));
    setText('standingEyebrow', t('d.eyebrow.standing', { n: roles.length }));
  }

  /* ================= trust ladder ================= */
  function renderTrust() {
    const list = byId('trustList');
    if (!list) return;
    const items = [el('li', 't-group', t('d.trust.topics'))];
    U.topics.forEach((topic) => {
      const row = document.createElement('li');
      const stage = stageOf(topic);
      const dots = el('span', 't-dots');
      dots.setAttribute('aria-label', t('d.trust.aria', { n: topic.level, stage: stageName(stage) }));
      for (let i = 1; i <= 4; i += 1) {
        const dot = document.createElement('i');
        dot.className = i <= topic.validatedAt ? 'f' : i <= topic.endorsedAt ? 'h' : i <= topic.level ? 'd' : 'o';
        dots.appendChild(dot);
      }
      row.append(
        el('span', 't-name', topicLabel(topic.name)),
        dots,
        el('span', `t-level tag-${stage}`, `${levelName(topic.level)} · ${stageName(stage)}`),
      );
      items.push(row);
    });
    // Skills are words (domain.js: string[]), not topics: no level or stage to draw, so each is listed as written.
    if (U.skills.length) {
      items.push(el('li', 't-group', t('d.trust.skills')));
      U.skills.forEach((skill) => {
        const row = document.createElement('li');
        row.append(el('span', 't-name', String(skill)));
        items.push(row);
      });
    }
    list.replaceChildren(...items);
  }

  /* ================= activity =================
     The API has no contribution feed yet, so the plot shows what is true:
     six empty slots waiting for a first action. */
  const CONTRIBUTIONS = [0, 0, 0, 0, 0, 0];
  const SVGNS = 'http://www.w3.org/2000/svg';
  // palette lives in the stylesheet; the plot reads it rather than repeating it
  const brand = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#3d5c38';
  const svgEl = (tag, attrs) => {
    const node = document.createElementNS(SVGNS, tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    return node;
  };

  function renderActivity() {
    const stats = byId('activityStats');
    if (stats) {
      const rows = [
        { n: '0', label: t('d.activity.actions') },
        { n: '0', label: t('d.activity.resources') },
        { n: '0', label: t('d.activity.streak') },
      ];
      stats.replaceChildren(...rows.map((row) => {
        const wrap = el('div', `stat${row.n === '0' ? ' is-zero' : ''}`);
        wrap.append(el('span', 'stat-n', row.n), el('span', 'stat-l', row.label));
        return wrap;
      }));
    }

    const plot = byId('activityPlot');
    if (plot) {
      const W = 280;
      const H = 74;
      const base = H - 2;
      const peak = Math.max(1, ...CONTRIBUTIONS);
      const slot = W / CONTRIBUTIONS.length;
      const ink = brand('--forest');
      const accent = brand('--green');
      const nodes = [svgEl('line', {
        x1: 0, y1: base, x2: W, y2: base, stroke: ink, 'stroke-width': 1.5, opacity: '.45',
      })];
      CONTRIBUTIONS.forEach((value, i) => {
        const height = value === 0 ? 3 : Math.round((value / peak) * (H - 14));
        nodes.push(svgEl('rect', {
          x: (i * slot + slot * 0.28).toFixed(1),
          y: (base - height).toFixed(1),
          width: (slot * 0.44).toFixed(1),
          height: String(height),
          fill: value === 0 ? ink : accent,
          opacity: value === 0 ? '.22' : '1',
        }));
      });
      plot.replaceChildren(...nodes);
      plot.setAttribute('aria-label', t('d.activity.aria'));
    }

    const axis = byId('plotAxis');
    if (axis) {
      const fmt = new Intl.DateTimeFormat(localeTag(), { month: 'short' });
      const now = new Date();
      const months = [];
      for (let i = CONTRIBUTIONS.length - 1; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push(el('span', null, fmt.format(d).replace('.', '')));
      }
      axis.replaceChildren(...months);
    }

    const note = byId('plotNote');
    if (note) {
      const link = el('a', null, t('d.activity.emptyCta'));
      link.href = '#badges';
      note.replaceChildren(`${t('d.activity.empty')} `, link);
    }
  }

  /* ================= mentoring ================= */
  function renderMentorCard() {
    setText('mentorHours', '00:00');
    setText('mentorMentees', '0');
    const qualifies = U.assessed && maxLevel() >= 3 && U.indicators.transmission !== 'No';
    setText('mentorNote', t(qualifies ? 'd.mentor.ready' : 'd.mentor.notYet'));
    const cta = byId('mentorCta');
    if (cta) cta.textContent = t(U.assessed ? 'd.mentor.ctaReview' : 'd.mentor.ctaStart');
  }

  /* ================= community paths ================= */
  function branchDefs() {
    const teaches = U.indicators.transmission !== 'No';
    const top = U.topics.find((x) => x.level === maxLevel());
    const city = cityLabel();
    const mentorReady = U.assessed && maxLevel() >= 3 && teaches;
    return {
      knowledge: {
        route: t('d.br.knowledge.route'),
        stateLabel: t(mentorReady ? 'd.br.knowledge.stateReady' : 'd.br.knowledge.stateOpen'),
        stateCls: mentorReady ? 'st-ready' : 'st-next',
        kicker: t('d.br.knowledge.kicker'),
        title: t('d.br.knowledge.title'),
        now: t('d.br.now', { role: t('d.role.member') }),
        criteria: [
          { label: t('d.br.knowledge.c1'), done: U.assessed && maxLevel() >= 3 },
          { label: t('d.br.knowledge.c2'), done: U.assessed && teaches },
          { label: t('d.br.knowledge.c3'), done: U.partC.availability !== '' },
          { label: t('d.br.knowledge.c4'), done: U.partC.references !== '' },
        ],
        unlock: t('d.br.knowledge.unlock'),
        cta: t('d.br.knowledge.cta'),
        requested: t('d.br.knowledge.sent'),
      },
      project: {
        route: t('d.br.project.route'),
        stateLabel: null, stateCls: null,
        kicker: t('d.br.project.kicker'),
        title: t('d.br.project.title'),
        now: t('d.br.now', { role: t('d.role.member') }),
        criteria: [
          { label: t('d.br.project.c1'), done: U.assessed && maxLevel() >= 2 },
          { label: t('d.br.project.c2'), done: U.partC.portfolio !== '' || U.partC.linkedin !== '' },
          { label: t('d.br.project.c3'), done: partCDone() },
          { label: t('d.br.project.c4'), done: false },
        ],
        unlock: top ? t('d.br.project.unlockTopic', { topic: topicLabel(top.name) }) : t('d.br.project.unlock'),
        cta: t('d.br.project.cta'),
        requested: t('d.br.project.sent'),
      },
      territory: {
        route: t('d.br.territory.route'),
        stateLabel: t('d.br.territory.state'), stateCls: 'st-next',
        kicker: t('d.br.territory.kicker'),
        title: t('d.br.territory.title', { city }),
        now: t('d.br.now', { role: t('d.role.member') }),
        criteria: [
          { label: t('d.br.territory.c1', { city }), done: U.city !== '' },
          { label: t('d.br.territory.c2'), done: false },
          { label: t('d.br.territory.c3'), done: false },
        ],
        unlock: t('d.br.territory.unlock'),
        cta: t('d.br.territory.cta'),
        requested: t('d.br.territory.sent'),
      },
      community: {
        route: t('d.br.community.route'),
        stateLabel: t('d.br.community.state', { n: 0 }), stateCls: 'st-next',
        kicker: t('d.br.community.kicker'),
        title: t('d.br.community.title'),
        now: t('d.br.now', { role: t('d.role.member') }),
        criteria: [
          { label: t('d.br.community.c1', { n: 0 }), done: false },
          { label: t('d.br.community.c2', { n: 0 }), done: false },
        ],
        unlock: t('d.br.community.unlock'),
        cta: t('d.br.community.cta'),
      },
    };
  }

  let currentBranch = 'knowledge';
  const pd = {
    kicker: byId('pdKicker'),
    title: byId('pdTitle'),
    now: byId('pdNow'),
    criteria: byId('pdCriteria'),
    unlock: byId('pdUnlock'),
    cta: byId('pdCta'),
  };

  function showBranch(key) {
    const b = branchDefs()[key];
    if (!b || !pd.criteria) return;
    currentBranch = key;
    pd.kicker.textContent = b.kicker;
    pd.title.textContent = b.title;
    pd.now.textContent = b.now;
    pd.unlock.textContent = b.unlock;
    pd.criteria.replaceChildren(...b.criteria.map((c) => {
      const li = el('li', c.done ? 'done' : null, c.label);
      return li;
    }));
    pd.cta.disabled = false;
    pd.cta.classList.remove('is-sent');
    if (U.requests[key]) {
      // an already-submitted request stays acknowledged, even if Part C later
      // gains new fields and drops below "complete"
      pd.cta.textContent = b.requested ?? t('d.common.done');
      pd.cta.classList.add('is-sent');
      pd.cta.disabled = true;
    } else if (key === 'project' && !partCDone()) {
      pd.cta.textContent = t('d.path.completeFirst');
    } else {
      pd.cta.textContent = b.cta;
    }
  }

  function renderPaths() {
    const defs = branchDefs();
    document.querySelectorAll('#pathList .path-row').forEach((row) => {
      const def = defs[row.dataset.branch];
      if (!def) return;
      const em = row.querySelector('em');
      if (em) em.textContent = def.route;
      const pill = row.querySelector('.path-state');
      if (pill) {
        let label = def.stateLabel;
        let cls = def.stateCls;
        if (label === null) {           // practice: derived from remaining steps
          const remaining = def.criteria.filter((c) => !c.done).length;
          label = remaining === 0 ? t('d.path.ready')
            : remaining === 1 ? t('d.path.stepLeft')
              : t('d.path.stepsLeft', { n: remaining });
          cls = remaining === 0 ? 'st-ready' : 'st-next';
        }
        pill.textContent = label;
        pill.className = `path-state ${cls}`;
      }
    });
    setText('pathsEyebrow', t('d.eyebrow.paths', { n: Object.keys(defs).length }));
    showBranch(currentBranch);
  }

  /* These controls are in the page before the member is loaded, and stay there if loading fails: until a member is in
     hand they do nothing, rather than show a choice that is never stored. */
  const pathList = byId('pathList');
  if (pathList && pd.criteria && pd.cta) {
    pathList.querySelectorAll('.path-row').forEach((row) => {
      row.addEventListener('click', () => {
        if (!U) return;
        // the picked path is said by aria-pressed as well as by colour
        pathList.querySelectorAll('.path-row').forEach((r) => {
          r.classList.toggle('is-on', r === row);
          r.setAttribute('aria-pressed', String(r === row));
        });
        showBranch(row.dataset.branch);
      });
    });
    pd.cta.addEventListener('click', () => {
      if (!U) return;
      if (currentBranch === 'project' && !partCDone()) { openPartC(); return; }
      if (currentBranch === 'community') { goTo('badges'); return; }
      U.requests[currentBranch] = true;
      touchUser();
      showBranch(currentBranch);
      renderSpine();
    });
  }

  /* ================= BUC readings ================= */
  /* "Lecturas de la BUC" under Community paths (#growth): readings from BUC, Sistema Urbano's open library, for the member's topics
     (three at most, the highest rated first), drawn by buc.js from NODAL's /api/readings. The topics reach BUC only in
     the links the member follows. Before any topic is chosen there is one way into BUC instead, and nothing is read.
     The console redraws often; buc.js keeps a block whose query has not changed. Without buc.js, or when the read
     fails, the band shows no block. */
  function renderReadings() {
    const box = byId('bucReadings');
    const body = byId('bucReadingsBody');
    const Buc = window.Buc;
    if (!box || !body || !Buc) return;
    const topics = [...U.topics].sort((a, b) => b.level - a.level).slice(0, 3).map((x) => x.name);
    // data-i18n follows the message, so a language switch re-translates it
    const sub = byId('bucReadingsSub');
    if (sub) { sub.dataset.i18n = topics.length ? 'd.buc.sub' : 'd.buc.subNoTopics'; sub.textContent = t(sub.dataset.i18n); }
    if (!topics.length) { Buc.explore(body, 'console'); box.hidden = false; return; }
    // An answer overtaken by newer topics resolves false and leaves the block to the newer one.
    Buc.mount(body, { topics, context: 'console', limit: 4 }).then((shown) => {
      if (shown) box.hidden = false;
      else if (body.hidden) box.hidden = true;
    });
  }

  /* ================= recognition ================= */
  function familyMark(fam) {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    const add = (tag, attrs) => svg.appendChild(svgEl(tag, attrs));
    if (fam === 'role') {
      add('line', { x1: 12.5, y1: 10.6, x2: 16, y2: 8.6, stroke: 'currentColor', 'stroke-width': 1.8 });
      add('circle', { cx: 9, cy: 12.5, r: 4.5, fill: 'currentColor' });
      add('circle', { cx: 17.5, cy: 7.8, r: 2.6, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 });
    } else if (fam === 'fiiu') {
      // the festival: a check-in square, the session QR's corner mark
      add('rect', { x: 5.5, y: 5.5, width: 13, height: 13, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 });
      add('circle', { cx: 12, cy: 12, r: 3, fill: 'currentColor' });
    } else if (fam === 'recognition') {
      add('circle', { cx: 12, cy: 12, r: 3.6, fill: 'currentColor' });
      [[12, 4.5, 12, 7.5], [12, 16.5, 12, 19.5], [4.5, 12, 7.5, 12], [16.5, 12, 19.5, 12]].forEach(([x1, y1, x2, y2]) =>
        add('line', { x1, y1, x2, y2, stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
    } else {
      add('line', { x1: 9, y1: 14.2, x2: 14.8, y2: 9.8, stroke: 'currentColor', 'stroke-width': 1.8 });
      add('circle', { cx: 7.2, cy: 15.8, r: 3, fill: 'currentColor' });
      add('circle', { cx: 16.8, cy: 8.2, r: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 });
    }
    return svg;
  }

  /* FIIU Fest 11 attendance, handed over as { registration, attendance, event } by fiiu-hubs.js from the festival
     block's own two reads, on its first draw and on each refresh, so the ledger makes no request of its own. That
     file loads after this one, so this listener is in place first. The family shows only for a member with a
     registration; until the reads succeed, or when they fail, it is simply absent. */
  let festival = null;
  document.addEventListener('nodal:fiiu-festival', (event) => {
    festival = event.detail || null;
    if (U) renderBadges();
  });

  /* The festival rows come from Fiiu.festivalBadges (fiiu-ui.js), the rule the check-in page uses too, so a badge it
     announces is the badge shown here. fiiu-ui.js loads after this file, so it is looked up at drawing time. A session
     keeps its block's Spanish title; earned, it reads the block's day, time and venue as the programme now stands. */
  function festivalBadgeData() {
    const Fiiu = window.Fiiu;
    if (!festival?.registration || !festival.event || typeof Fiiu?.festivalBadges !== 'function') return [];
    const all = Fiiu.festivalBadges(festival.registration, festival.attendance, festival.event);
    // An earned badge can be shared (Fiiu.shareControl), with the text of the language on screen when it is pressed. Four panels says four of
    // five, so once all five are earned only the further milestone offers a share.
    const allFive = all.some((b) => b.id === 'milestone:conferences' && b.state === 'earned');
    const shareOf = (b) => (b.state === 'earned' && !(allFive && b.id === 'milestone:four') && typeof Fiiu.shareText === 'function' ? () => Fiiu.shareText(b, all) : null);
    // Milestones, the laboratory, workshops and routes can also go on LinkedIn (Fiiu.certifiable); the panel sessions are in the panel milestones.
    const certifyOf = (b) => (shareOf(b) && typeof Fiiu.certifiable === 'function' && Fiiu.certifiable(b) ? () => Fiiu.certificationName(b) : null);
    /* A milestone out of reach is never next; unearned, it keeps its meter as a record. The panel milestones go once the last panel's check-in has
       closed, and Full FIIU with them unless all five are in; First activity and Full FIIU go with the festival, as the team confirms a route on its day. */
    const panelsShut = festival.event.activities.filter((a) => a.registration === 'general' && !a.legacy).every((a) => Fiiu.checkinState(a) === 'closed');
    const over = Fiiu.festivalOver(festival.event);
    const shut = { first: over, four: panelsShut, conferences: panelsShut, full: over || (panelsShut && !allFive) };
    return all.map((b) => {
      if (b.kind === 'milestone') {
        const key = b.id.slice('milestone:'.length);
        return {
          fam: 'fiiu', id: b.id, state: b.state, closed: b.state !== 'earned' && shut[key] === true, meter: b.meter, share: shareOf(b), certify: certifyOf(b),
          name: t(`d.badge.fiiu.${key}.name`), req: t(`d.badge.fiiu.${key}.req`), unlock: t(`d.badge.fiiu.${key}.unlock`),
        };
      }
      const a = b.activity;
      // Once its check-in has closed the server refuses every scan, so a block missed stays locked, says so as the session page does, and is never next.
      const closed = b.state !== 'earned' && Fiiu.checkinState(a) === 'closed';
      return {
        fam: 'fiiu', id: b.id, state: b.state, closed, name: a.title, lang: 'es', share: shareOf(b), certify: certifyOf(b),
        req: b.state === 'earned' ? blockWhen(Fiiu, a) : closed ? [Fiiu.dateNode(a.date, 'span', 'short', 'bl-day'), Fiiu.windowNode(a, 'closed')] : t('d.badge.fiiu.checkIn'),
        // certificate hours as the server counts them; a workshop, a route or an untimed block counts as participation
        unlock: b.minutes ? t('d.badge.fiiu.hours', { hours: Fiiu.hoursText(b.minutes / 60) }) : t('d.badge.fiiu.participation'),
      };
    });
  }
  function blockWhen(Fiiu, a) {
    const parts = [Fiiu.dateNode(a.date, 'span', 'short', 'bl-day')];
    if (a.time) parts.push(el('span', null, Fiiu.timeLabel(a.time)));
    if (a.venue) {
      const venue = el('span', null, a.venue);
      venue.lang = 'es';
      parts.push(venue);
    }
    return parts;
  }

  /* "New" marks a festival badge earned since the member last opened the console. The earned ids are kept per account
     on this device, written as the ledger is drawn, just before its rows go up: storage that throws (private mode,
     blocked site data), or reads but cannot write, then shows no tag rather than the same tags on every visit. A tag
     stays through this visit's redraws (a language switch, a refresh) and is gone on the next visit. */
  const SEEN_KEY = 'nodal.fiiuBadgesSeen.';
  const newThisVisit = new Set();
  function newlyEarned(badges) {
    const earned = badges.filter((b) => b.fam === 'fiiu' && b.state === 'earned').map((b) => b.id);
    if (!U?.id || !earned.length) return newThisVisit;
    try {
      const stored = JSON.parse(localStorage.getItem(SEEN_KEY + U.id) || '[]');
      const seen = new Set(Array.isArray(stored) ? stored : []);
      const unseen = earned.filter((id) => !seen.has(id));
      if (unseen.length) {
        localStorage.setItem(SEEN_KEY + U.id, JSON.stringify([...seen, ...unseen]));
        unseen.forEach((id) => newThisVisit.add(id));
      }
    } catch { /* no storage, no New tags */ }
    return newThisVisit;
  }

  function badgeData() {
    const mentorReady = U.assessed && maxLevel() >= 3 && U.indicators.transmission !== 'No';
    const B = (fam, id, req, state2, meter) => ({
      fam,
      name: t(`d.badge.${id}.name`),
      req,
      unlock: t(`d.badge.${id}.unlock`),
      state: state2,
      meter,
    });
    return [
      ...festivalBadgeData(),
      B('contribution', 'pioneer', t(U.assessed ? 'd.badge.pioneer.scopeDone' : 'd.badge.pioneer.scopeTodo'), U.assessed ? 'earned' : 'progress'),
      B('contribution', 'first', t('d.badge.first.scope'), 'locked'),
      B('contribution', 'sharer', t('d.badge.sharer.req'), 'locked', { done: 0, total: 5 }),
      B('contribution', 'host', t('d.badge.host.scope'), 'locked'),
      B('contribution', 'connector', t('d.badge.connector.req'), 'locked', { done: 0, total: 5 }),
      B('contribution', 'graduate', t('d.badge.graduate.scope'), 'locked'),
      B('contribution', 'consistent', t('d.badge.consistent.req'), 'locked', { done: 0, total: 6 }),
      B('role', 'practitioner', t('d.badge.practitioner.scope'), 'locked'),
      B('role', 'mentor', t(mentorReady ? 'd.badge.mentor.scopeReady' : 'd.badge.mentor.scopeTodo'), mentorReady ? 'progress' : 'locked'),
      B('role', 'local', cityLabel(), 'locked'),
      B('recognition', 'founding', t('d.badge.founding.scope'), 'locked'),
    ];
  }

  /* the registry: one ruled ledger, grouped by family — each badge is a line
     entry with its requirement, what it opens, and (where countable) a tally.
     The first badge not yet earned that can still be earned carries the "next" tag. A registrant's
     FIIU Fest 11 family comes first. */
  // The share controls drawn for earned FIIU badges, by badge id, so a redraw (a background refresh on the way back from the share sheet, a
  // language switch) gives focus back to the same button of the same badge instead of dropping it.
  const shareBoxes = new Map();
  function renderBadges() {
    const grid = byId('badgeGrid');
    if (!grid) return;
    const active = document.activeElement;
    const held = active ? [...shareBoxes].find(([, box]) => [...box.children].includes(active)) : null;
    const refocus = held ? { id: held[0], at: [...held[1].children].indexOf(active) } : null;
    shareBoxes.clear();
    const badges = badgeData();
    const next = badges.find((b) => b.state !== 'earned' && !b.closed);
    const fresh = newlyEarned(badges);
    const families = [...(badges.some((b) => b.fam === 'fiiu') ? ['fiiu'] : []), 'contribution', 'role', 'recognition'];
    let index = 0;

    grid.replaceChildren(...families.map((famKey) => {
      const members = badges.filter((b) => b.fam === famKey);
      const group = el('section', 'bl-group');

      const head = el('header', 'bl-head');
      const mark = el('span', 'bl-mark');
      mark.appendChild(familyMark(famKey));
      const earnedHere = members.filter((b) => b.state === 'earned').length;
      head.append(
        mark,
        el('span', 'bl-fam', t(famKey === 'fiiu' ? 'd.badge.fiiu.family' : `d.badge.fam.${famKey}`)),
        el('span', 'bl-count', `${earnedHere}/${members.length}`),
      );
      group.appendChild(head);

      for (const b of members) {
        index += 1;
        const row = el('article', `bl-row is-${b.state}`);

        const idx = el('span', 'bl-idx', String(index).padStart(2, '0'));

        const body = el('div', 'bl-body');
        const name = el('h3', 'bl-name');
        if (b.lang) {
          // a festival block's own title, in Spanish, like the programme
          const title = el('span', null, b.name);
          title.lang = b.lang;
          title.translate = true;
          name.appendChild(title);
        } else name.textContent = b.name;
        if (b === next) name.appendChild(el('span', 'bl-next', t('d.badge.next')));
        if (fresh.has(b.id)) name.appendChild(el('span', 'bl-next bl-new', t('d.badge.fiiu.new')));
        const req = el('p', 'bl-req');
        if (Array.isArray(b.req)) b.req.forEach((part, i) => req.append(...(i ? [document.createTextNode(' · '), part] : [part])));
        else req.textContent = b.req;
        const opens = el('p', 'bl-opens');
        opens.append(el('strong', null, t('d.badge.opens')), b.unlock);
        body.append(name, req, opens);
        if (b.share && typeof window.Fiiu?.shareControl === 'function') {
          const control = window.Fiiu.shareControl(b.share, b.name, b.certify);
          shareBoxes.set(b.id, control);
          body.appendChild(control);
        }

        const status = el('div', 'bl-status');
        if (b.meter) {
          const meter = el('span', 'bl-meter');
          for (let i = 0; i < b.meter.total; i += 1) {
            meter.appendChild(el('i', i < b.meter.done ? 'is-on' : null));
          }
          status.append(meter, el('span', 'bl-frac', `${b.meter.done}/${b.meter.total}`));
        } else {
          /* the console's own completion mark — the same drawn checkbox the
             path criteria use: hollow, outlined green while in reach, filled
             with the tick once held. No status words down the column. */
          const check = el('span', 'bl-check');
          check.setAttribute('role', 'img');
          check.setAttribute('aria-label', t(
            b.state === 'earned' ? 'd.badge.earnedState'
              : b.state === 'progress' ? 'd.badge.progress' : 'd.badge.locked',
          ));
          status.appendChild(check);
        }

        row.append(idx, body, status);
        group.appendChild(row);
      }
      return group;
    }));

    // Without scrolling: the redraw may come while the person reads another part of the console.
    if (refocus) [...(shareBoxes.get(refocus.id)?.children || [])][refocus.at]?.focus?.({ preventScroll: true });
    const earned = badges.filter((b) => b.state === 'earned').length;
    setText('badgesEyebrow', t('d.eyebrow.recognition', { n: earned, total: badges.length }));
  }

  /* ================= self-assessment ================= */
  function evaluateTrack() {
    const teaches = U.indicators.transmission !== 'No';
    const leads = U.indicators.leadership !== 'No';
    let key;
    if (!U.assessed) key = 'pending';
    else if (maxLevel() >= 3 && teaches) key = 'leader';
    else if (maxLevel() >= 3 && leads) key = 'specialist';
    else if (maxLevel() >= 2) key = 'practitioner';
    else key = 'learner';
    setText('trackName', t(`d.track.${key}.name`));
    setText('trackWhy', t(`d.track.${key}.why`));
    const fastTrack = byId('fastTrack');
    if (fastTrack) fastTrack.hidden = key !== 'leader';
  }

  function markAssessed() {
    if (!U.assessed) U.assessed = true;
    touchUser();
  }

  function renderAssessment() {
    const host = byId('assessTopics');
    if (!host) return;
    host.replaceChildren(...U.topics.map((topic) => {
      const wrap = el('div', 'assess-topic');
      const head = el('div', 'assess-head');
      head.append(
        el('strong', null, topicLabel(topic.name)),
        el('span', null, `${levelName(topic.level)} · ${stageName(stageOf(topic))}`),
      );
      const seg = el('div', 'seg');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', topicLabel(topic.name));
      LEVEL_KEYS.forEach((levelKey, i) => {
        const level = i + 1;
        const btn = el('button', level === topic.level ? 'is-on' : null, t(levelKey));
        btn.type = 'button';
        btn.dataset.topic = topic.name;
        btn.dataset.level = String(level);
        btn.setAttribute('aria-pressed', String(level === topic.level));
        if (level === 4 && topic.validatedAt < 4) {
          btn.disabled = true;
          btn.title = t('d.assess.referenceLocked');
        }
        btn.addEventListener('click', () => {
          // A save replaces U with the server's copy, so the topic is the one in U now, not the object this list was drawn from.
          const current = U.topics.find((x) => x.name === topic.name);
          if (current) current.level = level;
          markAssessed();
          renderAssessment();
          // The rows are drawn again, so the button that had focus is gone: focus goes to its new copy, without scrolling.
          [...host.querySelectorAll('button')].find((b) => b.dataset.topic === topic.name && b.dataset.level === String(level))
            ?.focus({ preventScroll: true });
          renderTrust();
          evaluateTrack();
          renderCompleteness();
          renderRoles();
          renderIdentity();
          renderMentorCard();
          renderBadges();
          renderPaths();
          renderSpine();
        });
        seg.appendChild(btn);
      });
      wrap.append(head, seg);
      return wrap;
    }));
    // reflect the stored indicator answers
    document.querySelectorAll('.seg[data-ind]').forEach((seg) => {
      const saved = U.indicators[seg.dataset.ind];
      seg.querySelectorAll('button').forEach((btn) => {
        const on = btn.dataset.val === saved;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', String(on));
      });
    });
    setText('assessEyebrow', t(U.topics.length === 1 ? 'd.eyebrow.assessmentOne' : 'd.eyebrow.assessment', { n: U.topics.length }));
  }

  document.querySelectorAll('.seg[data-ind]').forEach((seg) => {
    seg.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!U) return;   // before the member is loaded, or when loading failed
        seg.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('is-on', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        U.indicators[seg.dataset.ind] = btn.dataset.val;
        markAssessed();
        evaluateTrack();
        renderRoles();
        renderMentorCard();
        renderBadges();
        renderPaths();
        renderCompleteness();
        renderSpine();
      });
    });
  });

  const fastBtn = byId('fastTrackBtn');
  function renderFastBtn() {
    if (!fastBtn) return;
    fastBtn.disabled = U.mentorApplied;
    fastBtn.classList.toggle('is-sent', U.mentorApplied);
    fastBtn.textContent = t(U.mentorApplied ? 'd.fast.sent' : 'd.fast.start');
  }
  fastBtn?.addEventListener('click', () => {
    U.mentorApplied = true;
    touchUser();
    renderFastBtn();
    renderSpine();
  });

  /* ================= Part C + completeness ================= */
  const partCFields = ['bio', 'linkedin', 'portfolio', 'references', 'availability'];
  const partCTotal = partCFields.length;
  const partCCount = () => partCFields.filter((f) => String(U.partC[f] ?? '').trim() !== '').length;
  const partCDone = () => partCCount() === partCTotal;

  function renderCompleteness() {
    const pct = (partADone() ? 30 : 0) + (U.assessed ? 30 : 0) + Math.round(40 * (partCCount() / partCTotal));
    const ringVal = byId('ringVal');
    if (ringVal) {
      const C = 2 * Math.PI * 34;
      const on = (C * pct) / 100;
      ringVal.setAttribute('stroke-dasharray', `${on.toFixed(1)} ${(C - on).toFixed(1)}`);
    }
    setText('ringText', `${pct}%`);
    byId('ringSvg')?.setAttribute('aria-label', t('d.ring.aria', { n: pct }));

    byId('partAStatus')?.classList.toggle('done', partADone());
    const partB = byId('partBStatus');
    if (partB) {
      partB.classList.toggle('done', U.assessed);
      partB.textContent = t(U.assessed ? 'd.parts.b' : 'd.parts.bPending');
    }
    const partC = byId('partCStatus');
    if (partC) {
      partC.classList.toggle('done', partCDone());
      partC.textContent = partCDone() ? t('d.parts.c') : t('d.parts.cCount', { n: partCCount(), total: partCTotal });
    }
    setText('partCNote', t(partCDone() ? 'd.ctx.noteDone' : 'd.ctx.noteTodo'));
    const btn = byId('partCBtn');
    if (btn) btn.textContent = t(partCDone() ? 'd.ctx.btnEdit' : 'd.ctx.btnDo');
  }

  const pcDialog = byId('partCDialog');
  const pcForm = byId('partCForm');
  const pc = {
    bio: byId('pcBio'),
    linkedin: byId('pcLinkedin'),
    portfolio: byId('pcPortfolio'),
    references: byId('pcRefs'),
    availability: byId('pcAvail'),
    consent: byId('pcConsent'),
    listName: byId('pcListName'),
    error: byId('pcError'),
  };
  const LINKEDIN_RE = /^https:\/\/(www\.)?linkedin\.com\/(in|company)\/[A-Za-z0-9_-]+/;
  let initialPartC;
  function openPartC() {
    if (!pcDialog || !pcForm || !U) return;
    initialPartC = { ...U.partC };
    pc.bio.value = U.partC.bio;
    pc.linkedin.value = U.partC.linkedin;
    pc.portfolio.value = U.partC.portfolio;
    pc.references.value = U.partC.references;
    pc.availability.value = U.partC.availability;
    pc.consent.checked = U.partC.consent;
    // absent on older profiles, which means named
    pc.listName.checked = U.partC.listName !== false;
    pc.error.hidden = true;
    if (typeof pcDialog.showModal === 'function') pcDialog.showModal();
  }
  if (pcDialog && pcForm) {
    byId('partCBtn')?.addEventListener('click', openPartC);
    byId('pcCancel')?.addEventListener('click', () => pcDialog.close());
    pcForm.addEventListener('submit', (e) => {
      const url = pc.portfolio.value.trim();
      if (url && !/^https?:\/\/\S+\.\S+/.test(url)) {
        e.preventDefault();
        pc.error.textContent = t('d.pc.errPortfolio');
        pc.error.hidden = false;
        return;
      }
      const li = pc.linkedin.value.trim();
      if (li && !LINKEDIN_RE.test(li)) {
        e.preventDefault();
        pc.error.textContent = t('d.pc.errLinkedin');
        pc.error.hidden = false;
        return;
      }
      const entered = {
        bio: pc.bio.value.trim(),
        linkedin: li,
        portfolio: url,
        references: pc.references.value.trim(),
        availability: pc.availability.value,
        consent: pc.consent.checked,
        listName: pc.listName.checked,
      };
      // The grant may have reached the server. Submitting the review must also save an unchecked box.
      if (reviewDirectoryGrant) retryFields.directoryConsent = entered.consent;
      reviewDirectoryGrant = false;
      Object.assign(U.partC, changedFields(initialPartC, entered));
      touchUser();
      renderIdentity();
      renderCompleteness();
      renderPaths();
      renderSpine();
    });
  }

  /* ================= profile prompt =================
     A festival registration collects no NODAL topics, so every registrant's profile counts as incomplete, and the
     profile dialog opened by itself on every visit, over the festival block they came for. It now opens by itself
     until the member closes it once on this device; after that the route's first stop, the completeness block and
     the avatar still open it. */
  /* Part A, the core profile, is that complete profile: a city and at least one topic (the role always has a value, the
     server's 'Member' sentinel when no title is set). The prompt, the profile dialog's wording, the route's first stop, the
     completeness ring and the timeline all read it, so none of them calls a registrant's profile done while another asks
     to complete it. */
  const partADone = () => Boolean(U.city && U.topics.length);
  const PROMPT_KEY = 'nodal.profilePrompt.dismissed';
  const promptDeclined = () => {
    try { return Boolean(U?.id) && localStorage.getItem(PROMPT_KEY) === String(U.id); } catch { return false; }
  };
  const declinePrompt = () => {
    try { if (U?.id) localStorage.setItem(PROMPT_KEY, String(U.id)); } catch { /* blocked storage: it asks again next visit */ }
  };

  /* ================= profile dialog ================= */
  const userDialog = byId('userDialog');
  const userForm = byId('userForm');
  let openUserDialog = () => {};
  let relabelUserDialog = () => {};
  const uc = {
    name: byId('ucName'),
    city: byId('ucCity'),
    cityOptions: byId('ucCityOptions'),
    role: byId('ucRole'),
    topics: byId('ucTopics'),
    error: byId('ucError'),
    dataControls: byId('ucDataControls'),
    exportData: byId('ucExport'),
    deleteAccount: byId('ucDelete'),
  };
  if (userDialog && userForm) {
    let cityTimer = null;
    let cityAbort = null;
    const setCityOptions = (cities) => {
      if (!uc.cityOptions) return;
      uc.cityOptions.replaceChildren(...cities.map((city) => {
        const option = document.createElement('option');
        option.value = city.label || city.name;
        option.label = city.region ? `${city.name} · ${city.region}` : city.name;
        return option;
      }));
    };
    const scheduleCitySearch = () => {
      clearTimeout(cityTimer);
      const query = cleanCity(uc.city.value);
      if (query.length < 2) {
        setCityOptions([]);
        return;
      }
      cityTimer = setTimeout(async () => {
        if (cityAbort) cityAbort.abort();
        cityAbort = new AbortController();
        try {
          const data = await api(`/api/cities?q=${encodeURIComponent(query)}`, { signal: cityAbort.signal });
          setCityOptions(Array.isArray(data.cities) ? data.cities : []);
        } catch (err) {
          if (err.name !== 'AbortError') setCityOptions([]);
        }
      }, 280);
    };
    uc.city?.addEventListener('input', scheduleCitySearch);
    TAXONOMY.forEach((topic) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = topic;
      input.addEventListener('change', () => {
        const checked = uc.topics.querySelectorAll('input:checked');
        if (checked.length > 3) {
          input.checked = false;
          uc.error.textContent = t('d.uc.errTopicMax');
          uc.error.hidden = false;
        } else if (checked.length) {
          uc.error.hidden = true;
        }
      });
      label.append(input, topicLabel(topic));
      uc.topics.appendChild(label);
    });

    const ucTitle = byId('ucTitle');
    const ucSub = byId('ucSub');
    const ucSubmit = byId('ucSubmit');
    let editing = false, initialIdentity;
    const identityFormValues = () => ({
      name: uc.name.value.trim(),
      city: cleanCity(uc.city.value),
      role: cleanRole(uc.role.value),
      topics: [...uc.topics.querySelectorAll('input:checked')].map(input => input.value),
    });
    relabelUserDialog = () => {
      if (ucTitle) ucTitle.textContent = t(editing ? 'd.uc.titleEdit' : 'd.uc.titleNew');
      if (ucSub) ucSub.textContent = t(editing ? 'd.uc.subEdit' : 'd.uc.subNew');
      if (ucSubmit && !ucSubmit.disabled) ucSubmit.textContent = t(editing ? 'd.uc.submitSave' : 'd.uc.submitCreate');
    };
    openUserDialog = () => {
      if (!U) return;
      uc.error.hidden = true;
      // members edit in place; a fresh account completes its profile first
      editing = partADone();
      relabelUserDialog();
      /* Export and deletion belong to every loaded account, complete or not: they are the only way to either, and a festival
         registrant (no NODAL topics) must not have to add more personal data before taking theirs or leaving. */
      if (uc.dataControls) uc.dataControls.hidden = false;
      uc.name.value = U.name;
      uc.city.value = U.city;
      uc.role.value = U.role !== 'Member' ? U.role : '';
      setCityOptions(U.city ? [{ name: U.city, label: U.city }] : []);
      const current = new Set(U.topics.map((x) => x.name));
      uc.topics.querySelectorAll('input').forEach((i) => { i.checked = current.has(i.value); });
      initialIdentity = identityFormValues();
      if (typeof userDialog.showModal === 'function' && !userDialog.open) userDialog.showModal();
    };
    byId('userBtn')?.addEventListener('click', openUserDialog);
    byId('ucCancel')?.addEventListener('click', () => { declinePrompt(); userDialog.close(); });
    // Escape closes a modal dialog through its cancel event, which is the same answer.
    userDialog.addEventListener('cancel', declinePrompt);

    userForm.addEventListener('submit', (e) => {
      const entered = identityFormValues();
      const { name, city, role, topics } = entered;
      // The server requires at least two characters in a profile name.
      if (name.length < 2 || !city || !role || topics.length === 0) {
        e.preventDefault();
        uc.error.textContent = !name ? t('d.uc.errName') : name.length < 2 ? t('d.uc.errNameShort')
          : !city ? t('d.uc.errCity')
            : !role ? t('d.uc.errRole')
              : t('d.uc.errTopic');
        uc.error.hidden = false;
        return;
      }
      const changes = changedFields(initialIdentity, entered);
      if (changes.topics) {
        const byName = new Map(U.topics.map(topic => [topic.name, topic]));
        changes.topics = changes.topics.map(name => byName.get(name) ?? makeTopic(name));
      }
      Object.assign(U, changes);
      setUser(U);
    });

    uc.exportData?.addEventListener('click', async () => {
      try {
        const exported = await api('/api/me/export');
        const blob = new Blob([JSON.stringify(exported.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'nodal-member-data.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        // Safari and some Firefox setups start a blob download after click() returns;
        // revoking the URL in the same tick can cancel it, so it is released later.
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch {
        // The server's reasons are in English; the member reads the failure in their own language.
        uc.error.textContent = t('d.uc.exportFail');
        uc.error.hidden = false;
      }
    });

    uc.deleteAccount?.addEventListener('click', async () => {
      const email = prompt(t('d.uc.deletePrompt'));
      if (!email) return;
      try {
        await api('/api/me', { method: 'DELETE', body: JSON.stringify({ confirmEmail: email }) });
        location.assign('/login.html');
      } catch (err) {
        // The server explains a refusal in English; a known code is shown in the member's language, anything else as a
        // plain failure, never the server's sentence.
        const refusals = new Map([
          ['subscription_active', 'd.uc.deleteSubscription'],
          ['confirm_email_mismatch', 'd.uc.deleteEmailMismatch'],
          ['upload_in_progress', 'd.uc.deleteUploading'],
          ['certificate_upload_in_progress', 'd.uc.deleteCertificateUploading'],
          // a pending course upload waits for the teaching team, so trying again alone never helps
          ['upload_awaiting_reconciliation', 'd.uc.deleteReconciling'],
        ]);
        uc.error.textContent = t(refusals.get(err?.code) || 'd.uc.deleteFail');
        uc.error.hidden = false;
      }
    });
  }

  byId('logoutBtn')?.addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } finally {
      location.assign('/login.html');
    }
  });

  /* ================= this week + timeline ================= */
  function timelineData() {
    const first = U.topics[0] ? topicLabel(U.topics[0].name) : t('d.tl.yourTopic');
    const core = partADone();
    return [
      { time: t('d.tl.today'), name: t(core ? 'd.tl.createdName' : 'd.uc.titleNew'), sub: t(core ? 'd.tl.createdSub' : 'd.spine.profileTodo'), cls: 'tl-strong' },
      { time: t('d.tl.next'), name: t(U.assessed ? 'd.tl.assessedName' : 'd.tl.assessName'), sub: t('d.tl.assessSub') },
      { time: t('d.tl.suggested'), name: t('d.tl.feedName', { topic: first }), sub: t('d.tl.feedSub') },
      { time: t('d.tl.suggested'), name: t('d.tl.circleName', { city: cityLabel() }), sub: t('d.tl.circleSub'), cls: 'tl-soft' },
      { time: t('d.tl.later'), name: t('d.tl.mentorName'), sub: t('d.tl.mentorSub'), cls: 'tl-soft', extra: true },
      { time: t('d.tl.locked'), name: t('d.tl.introName'), sub: t('d.tl.introSub'), cls: 'tl-soft', extra: true },
    ];
  }

  function renderTimeline() {
    const tline = byId('tline');
    const more = byId('tlMore');
    if (!tline) return;
    const expanded = more?.getAttribute('aria-expanded') === 'true';
    tline.replaceChildren(...timelineData().map((item) => {
      const li = el('li', item.cls);
      if (item.extra) { li.classList.add('tl-extra'); li.hidden = !expanded; }
      li.append(
        el('span', 'tl-time', item.time),
        el('p', 'tl-name', item.name),
        el('p', 'tl-sub', item.sub),
      );
      return li;
    }));
    if (more) more.textContent = t(expanded ? 'd.tl.less' : 'd.tl.more');
  }

  const tlMore = byId('tlMore');
  tlMore?.addEventListener('click', () => {
    const expand = tlMore.getAttribute('aria-expanded') !== 'true';
    document.querySelectorAll('.tl-extra').forEach((li) => { li.hidden = !expand; });
    tlMore.setAttribute('aria-expanded', String(expand));
    tlMore.textContent = t(expand ? 'd.tl.less' : 'd.tl.more');
  });

  function renderWeek() {
    const strip = byId('weekStrip');
    if (!strip) return;
    const fmt = new Intl.DateTimeFormat(localeTag(), { weekday: 'short' });
    const today = new Date();
    const monday = new Date(today);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    const days = [];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const li = document.createElement('li');
      if (d.toDateString() === today.toDateString()) li.classList.add('is-today');
      li.append(
        el('span', 'w-day', fmt.format(d).replace('.', '').slice(0, 3)),
        el('span', 'w-num', String(d.getDate())),
      );
      days.push(li);
    }
    strip.replaceChildren(...days);
  }

  /* ================= search =================
     People keep using the consent-gated member directory. Every other scope
     uses the same published catalog API as the public open-work page. */
  const CATALOG_SCOPE_KINDS = Object.freeze({
    Projects: 'project',
    Knowledge: 'learning_circle,resource,case_study',
    Opportunities: 'opportunity',
  });

  const searchInput = byId('searchInput');
  const searchPop = byId('searchPop');
  const chipHost = byId('searchChips');
  const activeScope = () => chipHost?.querySelector('.chip.is-on')?.dataset.scope ?? 'People';
  const scopeLabel = () => chipHost?.querySelector('.chip.is-on')?.textContent ?? 'People';

  let peopleQuery = '';
  let peopleHits = [];
  let peopleTimer = null;
  let peopleAbort = null;
  let peopleSequence = 0;
  // Keep one successful answer per catalog tab for a minute in this document.
  // A language switch clears titles and kind labels together.
  const catalogByScope = new Map();
  let catalogTimer = null;
  let catalogAbort = null;
  let catalogSequence = 0;

  function cancelPeopleLookup() {
    clearTimeout(peopleTimer);
    peopleTimer = null;
    if (peopleAbort) peopleAbort.abort();
    peopleAbort = null;
    peopleSequence += 1;
  }

  function lookUpPeople(query) {
    cancelPeopleLookup();
    const normalizedQuery = query.toLowerCase();
    const sequence = peopleSequence;
    peopleTimer = setTimeout(async () => {
      peopleTimer = null;
      if (sequence !== peopleSequence || activeScope() !== 'People') return;
      const controller = new AbortController();
      peopleAbort = controller;
      try {
        // What was typed (an address, say) goes in the body: a URL ends up in the platform's request logs.
        const data = await api('/api/users/search', { method: 'POST', body: JSON.stringify({ q: query }), signal: controller.signal });
        if (sequence !== peopleSequence || activeScope() !== 'People'
          || searchInput.value.trim().toLowerCase() !== normalizedQuery) return;
        const hits = (Array.isArray(data.users) ? data.users : []).map((u) => ({
          label: u.name,
          memberId: u.id,
          // 'Member' is the server's no-title sentinel. Read when drawn, so a kept answer follows a language switch.
          get meta() { return [u.role === 'Member' ? t('d.role.member') : u.role, u.city].filter(Boolean).join(' · '); },
          href: `profile.html?id=${encodeURIComponent(u.id)}`,
        }));
        peopleHits = hits;
        peopleQuery = normalizedQuery;
        paint(peopleHits);
      } catch (err) {
        if (err.name === 'AbortError' || sequence !== peopleSequence
          || activeScope() !== 'People'
          || searchInput.value.trim().toLowerCase() !== normalizedQuery) return;
        if (err.status === 404 || err.status === 405) {
          // static hosting has no directory: nobody can be found, which is the answer
          peopleQuery = normalizedQuery;
          peopleHits = [];
          paint([]);
          return;
        }
        // An outage, the 40-searches-a-minute limit or a dropped connection is not "no matches": it says so and keeps
        // nothing, so the next look at these words asks again.
        paint([], 'people-error');
      } finally {
        if (peopleAbort === controller) peopleAbort = null;
      }
    }, 220);
  }

  function lookUpCatalog(scope, query) {
    clearTimeout(catalogTimer);
    catalogTimer = setTimeout(async () => {
      if (catalogAbort) catalogAbort.abort();
      catalogAbort = new AbortController();
      const sequence = catalogSequence + 1;
      catalogSequence = sequence;
      const params = new URLSearchParams({
        lang: I18N?.lang || 'en',
        kind: CATALOG_SCOPE_KINDS[scope],
        q: query,
        state: 'open',
        limit: '6',
      });
      try {
        const data = await api(`/api/catalog?${params}`, { signal: catalogAbort.signal });
        if (sequence !== catalogSequence) return;
        const hits = (Array.isArray(data.items) ? data.items : []).map((item) => ({
          label: item.title,
          meta: [item.organization, item.location, t(`catalog.kind.${item.kind}`)].filter(Boolean).join(' · '),
          href: `opportunities.html?${new URLSearchParams({ id: item.id })}`,
        }));
        const normalized = query.toLowerCase();
        catalogByScope.set(scope, {query: normalized, hits, until: Date.now() + 60000});
        if (activeScope() === scope && searchInput.value.trim().toLowerCase() === normalized) paint(hits);
      } catch (err) {
        if (err.name === 'AbortError' || sequence !== catalogSequence) return;
        if (activeScope() === scope && searchInput.value.trim().toLowerCase() === query.toLowerCase()) paint([], 'catalog-error');
      }
    }, 220);
  }

  function paint(hits, mode = 'ready') {
    if (!searchPop) return;
    const typed = searchInput.value.trim();
    if (hits === null) {
      const key = activeScope() === 'People' ? 'd.search.searching' : 'd.search.catalogSearching';
      searchPop.replaceChildren(el('p', 'search-empty', t(key)));
      searchPop.hidden = false;
      return;
    }
    if (mode === 'catalog-error' || mode === 'people-error') {
      const key = mode === 'catalog-error' ? 'd.search.catalogUnavailable' : 'd.search.directoryUnavailable';
      searchPop.replaceChildren(el('p', 'search-empty', t(key)));
      searchPop.hidden = false;
      return;
    }
    if (!hits.length) {
      const people = activeScope() === 'People';
      const key = people ? 'd.search.noMatch' : 'd.search.catalogEmpty';
      const empty = el('p', 'search-empty', t(key, { q: typed, scope: scopeLabel() }));
      if (people) empty.append(el('small', null, t('d.search.directoryNote')));
      searchPop.replaceChildren(empty);
      searchPop.hidden = false;
      return;
    }
    searchPop.replaceChildren(...hits.map((item) => {
      const a = el('a', 'search-hit');
      a.href = item.href;
      a.append(el('strong', null, item.label), el('span', null, item.meta));
      if (!item.memberId) return a;
      const row = el('div', 'person-hit');
      const message = el('a', 'person-message', t('d.search.message'));
      message.href = `messages.html?to=${encodeURIComponent(item.memberId)}`;
      message.setAttribute('aria-label', t('d.search.messageTo', { name: item.label }));
      row.append(a, message);
      return row;
    }));
    searchPop.hidden = false;
  }

  function runSearch() {
    if (!searchInput || !searchPop) return;
    const typed = searchInput.value.trim();
    const q = typed.toLowerCase();
    const scope = activeScope();
    clearTimeout(catalogTimer);
    if (scope !== 'People') cancelPeopleLookup();
    if (q.length < 2) { searchPop.hidden = true; return; }
    if (scope === 'People') {
      if (catalogAbort) catalogAbort.abort();
      catalogSequence += 1;
      if (peopleQuery === q) { cancelPeopleLookup(); paint(peopleHits); return; }
      lookUpPeople(typed);
      paint(null);
      return;
    }
    // The catalog is searched with a GET: an address left in the box (switching from People) is never put in its URL.
    if (typed.includes('@')) { if (catalogAbort) catalogAbort.abort(); catalogSequence += 1; paint([]); return; }
    const previous = catalogByScope.get(scope);
    if (previous?.query === q && previous.until > Date.now()) { paint(previous.hits); return; }
    lookUpCatalog(scope, typed);
    paint(null);
  }

  if (searchInput && searchPop && chipHost) {
    searchInput.addEventListener('input', runSearch);
    searchInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') searchPop.hidden = true; });
    chipHost.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        // the picked scope is said by aria-pressed as well as by colour
        chipHost.querySelectorAll('.chip').forEach((c) => {
          c.classList.toggle('is-on', c === chip);
          c.setAttribute('aria-pressed', String(c === chip));
        });
        runSearch();
        searchInput.focus();
      });
    });
  }

  /* ================= notifications ================= */
  function notifData() {
    return [
      { title: t('d.notif.welcome.t'), sub: t('d.notif.welcome.s') },
      {
        title: t(U.assessed ? 'd.notif.path.tDone' : 'd.notif.path.tTodo'),
        sub: t(U.assessed ? 'd.notif.path.sDone' : 'd.notif.path.sTodo'),
      },
      { title: t('d.notif.cohort.t'), sub: t('d.notif.cohort.s') },
    ];
  }
  const notifDot = byId('notifDot');
  const notifList = byId('notifList');
  const notifClear = byId('notifClear');
  function renderNotifs() {
    if (!notifList) return;
    notifList.replaceChildren(...notifData().map((n) => {
      const li = document.createElement('li');
      li.append(el('strong', null, n.title), el('span', null, n.sub));
      return li;
    }));
    if (notifDot) notifDot.hidden = U.notifRead;
    if (notifClear) {
      notifClear.disabled = U.notifRead;
      notifClear.textContent = t(U.notifRead ? 'd.notif.clearDone' : 'd.notif.clear');
    }
  }
  notifClear?.addEventListener('click', () => {
    if (!U) return;
    U.notifRead = true;
    touchUser();
    renderNotifs();
  });
  document.addEventListener('click', (e) => {
    if (searchPop && !searchPop.hidden && !e.target.closest('.search')) searchPop.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (searchPop) searchPop.hidden = true;
  });

  /* ================= scroll spy ================= */
  const sections = ['overview', 'network', 'growth', 'badges', 'assessment']
    .map((id) => byId(id)).filter(Boolean);
  const links = new Map(
    [...document.querySelectorAll('.side-link[href^="#"]')].map((a) => [a.getAttribute('href').slice(1), a]),
  );
  if (sections.length && links.size) {
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        links.forEach((a, id) => a.classList.toggle('is-active', id === entry.target.id));
      });
    }, { rootMargin: '-25% 0px -60% 0px' });
    sections.forEach((s) => spy.observe(s));
  }

  /* ================= apply everything ================= */
  function relabelTopicChips() {
    uc.topics?.querySelectorAll('label').forEach((label) => {
      const input = label.querySelector('input');
      if (input) label.replaceChildren(input, topicLabel(input.value));
    });
  }

  function applyAll() {
    if (!U) return;
    relabelTopicChips();
    renderIdentity();
    renderSpine();
    renderRoles();
    renderTrust();
    renderActivity();
    renderMentorCard();
    renderAssessment();
    evaluateTrack();
    renderFastBtn();
    renderCompleteness();
    renderBadges();
    renderPaths();
    renderReadings();
    renderWeek();
    renderTimeline();
    renderNotifs();
    renderWorkspaceCount();
  }
  let workspaceCount = 0;
  function renderWorkspaceCount() {
    const badge = byId('workspaceUnread');
    if (!badge) return;
    badge.hidden = workspaceCount === 0;
    badge.textContent = String(workspaceCount);
    badge.setAttribute('aria-label', t('d.nav.messagesUnread', { n: workspaceCount }));
  }

  document.addEventListener('nodal:workspace-count', event => {
    workspaceCount = event.detail.count;
    renderWorkspaceCount();
  });
  const saveRetry = byId('saveRetry');
  saveRetry?.addEventListener('click', () => {
    if (reviewDirectoryGrant) { openPartC(); return; }
    saveRetry.disabled = true;
    saveProfile()
      .then(() => { reportSave(true); applyAll(); })
      .catch(() => reportSave(false, true))
      .finally(() => { saveRetry.disabled = false; });
  });
  byId('saveClose')?.addEventListener('click', dropCityNotice);

  document.querySelectorAll('.side-link, .side-out').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      const r = btn.getBoundingClientRect();
      btn.style.setProperty('--gx', `${e.clientX - r.left}px`);
      btn.style.setProperty('--gy', `${e.clientY - r.top}px`);
      btn.classList.remove('glint');
      void btn.offsetWidth;              // restart the animation
      btn.classList.add('glint');
    });
    btn.addEventListener('animationend', () => btn.classList.remove('glint'));
  });

  I18N?.onChange(() => {
    if (userDialog?.open) relabelUserDialog();
    applyAll();
    // Invalidate the previous locale immediately, before the next debounce.
    clearTimeout(catalogTimer);
    catalogAbort?.abort();
    catalogSequence += 1;
    catalogByScope.clear();
    if (searchInput?.value.trim().length >= 2 && activeScope() !== 'People') runSearch();
  });

  let dashboardPermission;
  window.nodalDashboard = {
    resume(user) {
      if (!U || user.id !== U.id || user.permission !== dashboardPermission) return false;
      const fresh = normalizeApiUser(user);
      const needsRetry = byId('saveAlert')?.hidden === false && byId('saveRetry')?.hidden === false;
      if (!profileWrites && !needsRetry && JSON.stringify(fresh) !== JSON.stringify(U)) {
        U = fresh;
        confirmedCity = U.city;
        confirmedProfile = profileSnapshot(U);
        window.nodalLocationCheck?.setUser(user);
        applyAll();
      }
      return true;
    },
  };

  async function init() {
    try {
      const data = await (window.nodalMemberSession || api('/api/auth/me'));
      U = normalizeApiUser(data.user);
      dashboardPermission = data.user.permission;
      // The staff group (Team label and the admin home link) is for admins; the server still gates the admin pages.
      const publish = byId('publishLink');
      const staffLabel = byId('staffLabel');
      if (publish) publish.hidden = data.user?.permission !== 'admin';
      if (publish && staffLabel) staffLabel.hidden = publish.hidden;
      confirmedCity = U.city;
      confirmedProfile = profileSnapshot(U);
      window.nodalLocationCheck?.setUser(data.user);
      const retry = byId('loadRetry');
      if (retry) retry.hidden = true;
      applyAll();
      if (!partADone() && !promptDeclined()) openUserDialog();
    } catch (error) {
      // api() handles the login redirect for 401. Any other failure says so and
      // offers a retry instead of leaving the loading line up forever.
      if (error?.message === 'authentication required') return;
      loadNote('d.load.failed');
      const retry = byId('loadRetry');
      if (retry) retry.hidden = false;
    }
  }
  // data-i18n follows the message, so a language switch re-translates it
  function loadNote(key) {
    const note = byId('greetSub');
    if (note) { note.dataset.i18n = key; note.textContent = t(key); }
  }
  const loadRetry = byId('loadRetry');
  loadRetry?.addEventListener('click', () => {
    loadRetry.disabled = true;
    loadNote('d.greet.loading');
    init().finally(() => { loadRetry.disabled = false; });
  });
  // One column stacks the context widgets under the whole console, about eight phone screens down. The festival
  // block is what registrants open the console for (the next session, the way back to their registration), so on
  // one column it opens the work surface, right under the search bar. Under the greeting and the route it started
  // a screen and a half down on a phone. For a member without a registration it is an invitation, not their next
  // session: once fiiu-hubs.js has read that (data-registered="false"), the greeting and the page's h1 come first
  // and the block follows them, above the route. Until then, or when that read fails, it stays first.
  (function placeFestival() {
    const block = byId('fiiuDashboard'), overview = byId('overview'), body = byId('fiiuDashboardBody');
    if (!block || !overview || typeof window.matchMedia !== 'function') return;
    const home = block.parentElement, next = block.nextElementSibling, stacked = window.matchMedia('(max-width: 980px)');
    const spine = overview.querySelector?.('.spine');
    const place = () => {
      if (!stacked.matches) { if (block.parentElement !== home) home.insertBefore(block, next?.parentElement === home ? next : home.firstChild); return; }
      const before = body?.dataset.registered === 'false' && spine ? spine : overview;
      if (block.nextElementSibling !== before) before.before(block);
    };
    place();
    stacked.addEventListener?.('change', place);
    if (body && typeof MutationObserver === 'function') new MutationObserver(place).observe(body, { attributes: true, attributeFilter: ['data-registered'] });
  })();

  /* ================= news, read in place =================
     Both news blocks cut each body at six lines (dashboard.css), so a post of up to 5,000 characters cannot fill a
     phone screen. A body the cut actually shortens gets a Show more button under it, so a room or time change is
     read where it is shown. fiiu-hubs.js and news-feed.js draw the blocks on their own schedule and redraw them
     (news-feed.js on every language switch), so bodies are picked up as they appear. */
  (function readNewsInPlace() {
    const blocks = ['fiiuDashboard', 'nodalNews'].map((id) => byId(id)).filter(Boolean);
    if (!blocks.length || typeof MutationObserver !== 'function') return;
    let seq = 0;
    const label = (button, open) => {
      button.dataset.i18n = open ? 'd.news.less' : 'd.news.more';   // i18n.js relabels it on a language switch
      button.textContent = t(button.dataset.i18n);
      button.setAttribute('aria-expanded', String(open));
    };
    const cut = (body) => body.scrollHeight > body.clientHeight + 1;
    function offer(body) {
      const after = body.nextElementSibling;
      if (after?.classList.contains('news-more')) {
        // A rotated phone can make a cut body fit, or a fitting one cut.
        after.hidden = !body.classList.contains('is-open') && !cut(body);
        return;
      }
      if (!cut(body)) return;
      if (!body.id) { seq += 1; body.id = `newsBody${seq}`; }
      const button = el('button', 'news-more');
      button.type = 'button';
      button.setAttribute('aria-controls', body.id);
      label(button, false);
      button.addEventListener('click', () => label(button, body.classList.toggle('is-open')));
      body.after(button);
    }
    const scan = () => blocks.forEach((block) => block.querySelectorAll('.f-news-body').forEach(offer));
    const watch = new MutationObserver(scan);
    blocks.forEach((block) => watch.observe(block, { childList: true, subtree: true }));
    let frameId = 0;
    window.addEventListener('resize', () => { cancelAnimationFrame(frameId); frameId = requestAnimationFrame(scan); });
    scan();
  })();

  /* ================= the globe, on approach =================
     The globe needs coastline.js (195 KB, about 72 KB compressed), globe-geo.js and globe.js. As deferred scripts
     in the head they held DOMContentLoaded and the network data back by about 400 ms on a phone, for a band two
     screens down. They load once the band comes within 800px of the screen. The band is watched only once the page
     has loaded and gone idle: the greeting, the route and the festival block arrive after the first paint and push
     it down, so watched at once it looked near on every cold load. The wide console, where the band is on the
     first screen and the work column scrolls by itself, loads them at once, as does a browser without
     IntersectionObserver. An inserted script is async unless told otherwise; async = false keeps the order
     coastline, geo, globe. The globe's cache keys live here now. */
  (function loadGlobeOnApproach() {
    const band = byId('network');
    if (!band || !byId('globeCanvas')) return;
    const scripts = ['coastline.js?v=3', 'globe-geo.js?v=1', 'globe.js?v=20261123h'];
    let observer = null;
    const load = () => {
      observer?.disconnect();
      observer = null;
      for (const src of scripts) {
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        document.head.append(script);
      }
    };
    if (window.matchMedia?.('(min-width: 1241px)').matches || typeof window.IntersectionObserver !== 'function') {
      load();
      return;
    }
    observer = new IntersectionObserver((entries) => {
      if (observer && entries.some((entry) => entry.isIntersecting)) load();
    }, { rootMargin: '0px 0px 800px 0px' });
    // Safari has no requestIdleCallback; called through window, since a detached call throws Illegal invocation
    const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 300));
    const watch = () => idle(() => observer?.observe(band));
    if (document.readyState === 'complete') watch();
    else window.addEventListener('load', watch, { once: true });
  })();
  init();
})();
