/* payments: the Founder Membership 2027 (Membresía Fundador 2027), the annual membership paid on Mercado Pago
   (docs/superpowers/specs/2026-10-21-nodal-fundadores-design.md). The page carries the text of one terms version;
   GET /api/billing/config says whether sign-ups are open, which payment options are offered at what amounts, and the
   contact details. Continuing records the member's three acceptances (POST /api/membership/acceptances), whose answer
   is the Mercado Pago link for the chosen option, opened in this tab. NODAL never sees the payment. */
(() => {
  'use strict';
  const I18N = window.nodalI18n;
  const english = window.NODAL_I18N_DASH?.en;
  const t = (key, vars) => {
    const localized = I18N?.t(key, vars);
    if (localized && localized !== key) return localized;
    return (english?.[key] || '').replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? '');
  };

  // The terms version this page's text describes. An answer on another version is not sold from it: the member reloads.
  const TERMS = 'FUNDADORES-2027-v2';
  const OPTIONS = ['once', 'installments'];
  const AUTHORIZATION = { once: 'y.fund.authOnce', installments: 'y.fund.authTwice' };
  // What the box says when there is nothing to buy. Until the offer is read it says only that it is loading.
  const CLOSED = { loading: 'y.fund.loading', failed: 'y.fund.loadError', disabled: 'y.fund.offline', ended: 'y.fund.ended', outdated: 'y.fund.outdated' };
  const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  // An amount is printed with no-break spaces, so a line never ends between the currency sign and its number.
  const amountText = (value) => text(value).replace(/\s+/g, '\u00a0');
  const nothing = (state) => ({ state, offers: {}, contact: null, seller: null, version: null });
  const httpsUrl = (value) => {
    try { const url = new URL(String(value)); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; }
  };

  function checkoutUrl(data, option) {
    const receipt = data?.acceptance;
    if (receipt?.option !== option || receipt.version !== TERMS || !text(receipt.id) ||
        !Number.isFinite(Date.parse(text(receipt.acceptedAt)))) return null;
    const href = httpsUrl(text(data.url));
    if (!href) return null;
    const url = new URL(href);
    const host = /^(?:[a-z0-9-]+\.)*mercadopago\.com\.pe$|^mpago\.l[ai]$/;
    if (!host.test(url.hostname) || url.port || !/[^/]/.test(url.pathname)) return null;
    // Mirror matchesPaymentOption() on the server before leaving the page.
    const plans = url.searchParams.getAll('preapproval_plan_id');
    if (/^\/subscriptions\/checkout\/?$/i.test(url.pathname)) {
      return option === 'installments' && plans.length === 1 && /^[a-z0-9_-]+$/i.test(plans[0]) ? href : null;
    }
    if (plans.length || /^\/subscriptions(?:\/|$)/i.test(url.pathname)) return null;
    return option === 'once' || /^mpago\.l[ai]$/.test(url.hostname) ? href : null;
  }

  const IDS = {
    tax: 'payTax', bothBenefits: 'payBothBenefits', splitNote: 'paySplitNote', help: 'payHelp', reload: 'payReload',
    form: 'fundForm', choose: 'modalidad', closed: 'payClosed', purchase: 'payPurchase', review: 'payReview', returned: 'payReturned',
    choiceOnce: 'payChoiceOnce', choiceInstallments: 'payChoiceInstallments', radioOnce: 'payOptionOnce', radioInstallments: 'payOptionInstallments',
    onceAmount: 'payOnceAmount', installmentsTotal: 'payInstallmentsTotal', installmentsText: 'payInstallmentsText',
    terms: 'payAcceptTerms', payment: 'payAcceptPayment', renewal: 'payAcceptRenewal', paymentRow: 'payPaymentRow', paymentText: 'payPaymentText', paymentHint: 'payPaymentHint',
    email: 'payEmail', emailStep: 'payEmailStep', submit: 'payContinue', hint: 'payHint', status: 'payStatus', retry: 'payRetry', choices: 'payChoices',
    seller: 'paySellerName', ruc: 'paySellerRuc', address: 'paySellerAddress', contact: 'payContactEmail', contactPending: 'payContactPending', complaints: 'payComplaints', complaintsPending: 'payComplaintsPending', complaintsRow: 'payComplaintsRow',
  };
  const els = Object.fromEntries(Object.entries(IDS).map(([name, id]) => [name, document.getElementById(id)]));
  if (Object.values(els).some((el) => !el)) return;
  if (!t('y.fund.authRenew')) {
    // Keep the purchase closed if the payment conditions cannot be displayed.
    els.closed.textContent = 'Could not load the payment conditions.';
    els.reload.hidden = false;
    els.reload.addEventListener('click', () => location.reload());
    return;
  }
  const choice = { once: els.choiceOnce, installments: els.choiceInstallments }, radio = { once: els.radioOnce, installments: els.radioInstallments };
  const boxes = [els.terms, els.payment, els.renewal];
  // Every acceptance is ticked on the visit that sends it: never one a browser brings back from an earlier visit.
  const untick = () => { for (const input of [...boxes, ...Object.values(radio)]) input.checked = false; };

  // The messages that say something went wrong; the others say what is happening.
  const ERRORS = new Set(['y.fund.error', 'y.fund.tooMany', 'y.fund.unavailable']);
  // Returning through a provider link creates a new history entry. The origin is enough for
  // the reminder even then; it tells us nothing about whether money changed hands.
  const referrer = httpsUrl(document.referrer);
  const fromProvider = referrer && /(?:^|\.)(?:mercadopago|mercadolibre)\.com(?:\.pe)?$/.test(new URL(referrer).hostname);
  // leaving: the fallback armed once the page should be on its way to Mercado Pago (see the submit handler).
  const query = new URLSearchParams(location.search);
  const providerStatus = ['approved','pending','in_process','rejected','cancelled','authorized','paused'];
  const providerReturn = ['status','collection_status'].some(key => providerStatus.includes(query.get(key))) || Boolean(query.get('preapproval_id') || query.get('payment_id'));
  const legacyReturn = ['success','cancelled'].includes(query.get('checkout'));
  let openedCheckout = Boolean(window.history?.state?.nodalFounderCheckout || fromProvider || providerReturn || legacyReturn);
  let offer = nothing('loading'), notice = '', busy = false, leaving = null;
  let loadNumber = 0, emailRequest = 0, accountId = null;

  // What the page may sell from an answer: only this page's terms version, with an offered option and the contact email.
  function read(data) {
    const valid = Boolean(data) && typeof data === 'object';
    const email = text(data?.contact?.email), complaints = httpsUrl(data?.contact?.complaintsUrl);
    // The contact email is required; the Libro de Reclamaciones link is optional until Sistema Urbano's book exists.
    const contact = valid && (EMAIL.test(email) || complaints) ? { email:EMAIL.test(email)?email:null, complaints } : null;
    const offers = {};
    for (const option of valid && Array.isArray(data.options) ? data.options : []) {
      const amount = amountText(option?.amount), each = amountText(option?.each);
      // Only offer the exact prices and schedule described in this page's terms.
      if (option?.id === 'once' && amount === amountText('S/ 499')) offers.once = { amount };
      if (option?.id === 'installments' && amount === amountText('S/ 550') && each === amountText('S/ 275') &&
          option.count === 2 && option.monthsApart === 2) offers.installments = { total: amount, each };
    }
    let state = !valid || !data.state ? 'failed' : data.state === 'ended' ? 'ended' : 'disabled';
    if (valid && data.state === 'open' && data.checkout === true && data.paused !== true && contact?.email && Object.keys(offers).length) state = data.offer?.version === TERMS ? 'open' : 'outdated';
    return { state, offers: state === 'open' ? offers : {}, contact, seller: valid ? data.offer?.seller : null, version: valid ? data.offer?.version : null };
  }

  const chosen = () => OPTIONS.find((option) => radio[option].checked && !radio[option].disabled) ?? null;

  const activeMember = () => window.nodalFounderAdmission?.activeMembership === true;
  const admitted = () => !activeMember() && window.nodalFounderAdmission?.eligible === true;
  window.addEventListener('nodal-founder-admission', () => render());
  function gate() {
    const ready = admitted() && Boolean(accountId) && offer.state === 'open' && Boolean(chosen()) && boxes.every((box) => box.checked);
    els.submit.disabled = busy || !ready;
    els.hint.hidden = ready;
    // The hint describes the button only while it shows.
    if (ready) els.submit.removeAttribute('aria-describedby'); else els.submit.setAttribute('aria-describedby', els.hint.id);
  }

  function render() {
    const { offers, contact, seller } = offer;
    const state = offer.state === 'open' && admitted() && !accountId
      ? (accountId === null ? 'loading' : 'failed') : offer.state;
    const open = state === 'open';
    els.choose.hidden = !open || !admitted();
    els.purchase.hidden = !open || !admitted();
    els.closed.hidden = activeMember() || (open && admitted());
    els.closed.textContent = open ? (admitted() ? '' : t('y.fund.verifyFirst')) : t(CLOSED[state]);
    els.retry.hidden = activeMember() || state !== 'failed';
    els.reload.hidden = activeMember() || state !== 'outdated';
    els.help.hidden = state === 'loading' || (open && !openedCheckout && !activeMember());
    els.help.href = contact?.email ? `mailto:${contact.email.replace(/%/g, '%25')}` : '#contact';
    els.bothBenefits.hidden = !(offers.once && offers.installments);
    els.tax.hidden = !!(offers.once && offers.installments);
    els.splitNote.hidden = !offers.installments;
    for (const option of OPTIONS) {
      choice[option].hidden = !offers[option];
      radio[option].disabled = !offers[option];
      if (!offers[option]) radio[option].checked = false;
    }
    els.onceAmount.textContent = offers.once?.amount ?? '';
    els.installmentsTotal.textContent = offers.installments ? t('y.fund.twiceTotal', { total: offers.installments.total }) : '';
    els.installmentsText.textContent = offers.installments ? t('y.fund.twiceText', { each: offers.installments.each }) : '';
    // The payment authorization is the chosen option's own, with its amounts.
    const option = chosen();
    els.review.hidden = !option;
    if (!option) els.payment.checked = false;
    els.paymentRow.hidden = !option;
    els.paymentHint.hidden = Boolean(option);
    els.paymentText.textContent = option ? t(AUTHORIZATION[option], offers[option]) : '';
    // The seller's details come with the offer; the markup's copy stands in on static hosting.
    for (const [el, value] of [[els.seller, seller?.name], [els.ruc, seller?.ruc], [els.address, seller?.address]]) if (text(value)) el.textContent = text(value);
    els.contact.hidden = !contact?.email;
    els.contactPending.hidden = Boolean(contact?.email);
    // Keep the book visible even if the operator has not published its URL yet.
    els.complaintsRow.hidden = false;
    els.complaints.hidden = !contact?.complaints;
    els.complaintsPending.hidden = Boolean(contact?.complaints);
    // '%' is the only character EMAIL allows that a mailto: URL would read as an escape (RFC 6068).
    if (contact?.email) { els.contact.href = `mailto:${contact.email.replace(/%/g, '%25')}`; els.contact.textContent = contact.email; }
    if (contact?.complaints) els.complaints.href = contact.complaints;
    els.status.textContent = notice ? t(notice) : '';
    els.status.dataset.tone = ERRORS.has(notice) ? 'error' : '';
    els.returned.hidden = activeMember() || !openedCheckout || busy;
    els.returned.textContent = openedCheckout ? t(legacyReturn ? 'y.fund.providerReturn' : 'y.fund.returned') : '';
    gate();
  }

  function say(key) { notice = key; render(); }

  // While an acceptance is saving, the choice and the boxes cannot change under it. The fieldset, not each radio, is
  // disabled, so chosen() still reads the choice and render() keeps its authorization.
  const lock = (on) => { els.choices.disabled = on; for (const box of boxes) box.disabled = on; };

  // A fresh box: nothing ticked, nothing pending, and no fallback left to fire later.
  function reset() {
    if (leaving) { clearTimeout(leaving.timer); document.removeEventListener('visibilitychange', leaving.back); leaving = null; }
    untick();
    busy = false;
    notice = '';
    lock(false);
    offer = nothing('loading');
    render();
    if (openedCheckout) els.returned.focus();
    return load();
  }

  // After an answer that changes the box under the member, focus moves to the message that says what happened: the
  // button they pressed is off or gone, and the page body would say nothing.
  const focusMessage = () => (els.purchase.hidden ? els.closed : els.status).focus();

  // As on sign-in, a request gives up after 45 s, so one a connection swallows (venue Wi-Fi) ends in a failure the member
  // can retry, not a locked box. Safari before 16 (every iOS 15 browser) has no AbortSignal.timeout; there the request
  // simply runs without the time limit.
  const limit = () => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(45000) } : {});

  async function load() {
    const currentLoad = ++loadNumber;
    let next;
    try {
      const res = await fetch('/api/billing/config', { headers: { Accept: 'application/json' }, ...limit() });
      next = res.ok ? read(await res.json()) : nothing('failed');
    } catch {
      next = nothing('failed');   // offline, no answer within the limit, or an answer that is not JSON
    }
    if (currentLoad !== loadNumber) return;
    offer = next;
    render();
  }

  els.retry.addEventListener('click', async () => {
    offer = nothing('loading');
    render();
    els.closed.focus();   // the button is hidden while the offer loads
    await Promise.all([load(), accountId ? null : showEmail()]);
    if (!els.purchase.hidden) (radio.once.disabled ? radio.installments : radio.once).focus();
    else els.closed.focus();
  });

  els.reload.addEventListener('click', () => location.reload());

  async function accept(option) {
    try {
      const res = await fetch('/api/membership/acceptances', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ expectedAccountId: accountId, option, version: offer.version, accept: { terms: true, payment: true, renewal: true } }),
        ...limit(),
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    } catch {
      return { status: 0, data: null };
    }
  }

  // A new option comes with its own authorization, which the member ticks again.
  els.form.addEventListener('change', (event) => {
    if (event.target?.name === 'option') els.payment.checked = false;
    render();
  });

  els.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const option = chosen();
    if (busy || els.submit.disabled || !option) return;
    busy = true;
    lock(true);
    say('y.fund.sending');
    const submittedLoad = loadNumber;
    const { status, data } = await accept(option);
    if (submittedLoad !== loadNumber) return;
    // Check the receipt and destination against the choice the member authorized.
    const url = status === 201 ? checkoutUrl(data, option) : null;
    if (url) {
      openedCheckout = true;
      // Back may restore the previous scroll position after scripts run. Keep focus and the viewport on the return reminder.
      try {
        window.history.replaceState({ ...window.history.state, nodalFounderCheckout: true }, '', '#payReturned');
        window.history.scrollRestoration = 'manual';
      } catch { /* private browser history may be unavailable */ }
      location.assign(url);
      // A page that stays (the Mercado Pago app took the link, or the member stopped the load) starts afresh once it is
      // shown again, or after a while; a page that leaves takes this with it.
      const back = () => { if (document.visibilityState === 'visible') reset(); };
      leaving = { back, timer: setTimeout(reset, 10000) };
      document.addEventListener('visibilitychange', back);
      return;
    }
    if (status === 401) {
      const next = query.get('apply') === '1' ? '/payments.html?apply=1' : location.pathname;
      location.assign('/login.html?next=' + encodeURIComponent(next));
      return;
    }
    if ((status === 403 && data?.code === 'invitation_required') ||
        (status === 409 && ['membership_active', 'account_changed'].includes(data?.code))) {
      // Access changed in another session. Discard the old selection before reloading the invitation.
      untick();
      location.reload();
      return;
    }
    busy = false;
    lock(false);
    if (status === 409) {
      // The terms changed since the page read them: nothing accepted before stands.
      untick();
      notice = 'y.fund.changed';
      await load();
    } else if (status === 410) {
      offer = { ...offer, state: 'ended', offers: {} };
      say('');
    } else if (status === 429) {
      say('y.fund.tooMany');
    } else if (status === 503) {
      // The option or the contact may have been withdrawn: the offer is read again and the page shows what stands.
      notice = 'y.fund.unavailable';
      await load();
    } else {
      say('y.fund.error');
    }
    focusMessage();
  });

  // A page brought back from the back/forward cache (Back from Mercado Pago) keeps its script state: its ticks, and the
  // button off while the browser was leaving. The member starts the acceptance again.
  window.addEventListener('pageshow', (event) => { if (event.persisted) return Promise.all([reset(), showEmail()]); });

  async function showEmail() {
    const request = ++emailRequest;
    accountId = null;
    els.emailStep.hidden = true;
    els.email.textContent = '';
    let user;
    try {
      const res = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, ...limit() });
      if (res.ok) user = (await res.json())?.user;
    } catch {
      // An unavailable identity keeps the form closed until the member retries.
    }
    if (request !== emailRequest) return;
    const email = text(user?.email);
    accountId = email && text(user?.id);
    els.email.textContent = email;
    els.emailStep.hidden = !email;
    render();
  }

  // A browser that restored the form's saved state did so while parsing it, before this deferred script.
  untick();
  render();
  if (openedCheckout) els.returned.focus();
  load();
  showEmail();
  I18N?.onChange(render);
})();
