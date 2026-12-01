(() => {
  'use strict';
  const TITLES = {
    es: 'Nodal Fundadores · Membresía Fundador 2027',
    en: 'Nodal Fundadores · Founder Membership 2027',
    pt: 'Nodal Fundadores · Membresia Fundador 2027',
  };
  const LINES = {
    ended: {
      es: 'La oferta Membresía Fundador 2027 cerró el 31 de diciembre de 2026.',
      en: 'The Founder Membership 2027 offer closed on 31 December 2026.',
      pt: 'A oferta Membresia Fundador 2027 foi encerrada em 31 de dezembro de 2026.',
    },
    unavailable: {
      es: 'La inscripción en línea no está disponible.',
      en: 'Online sign-up is unavailable.',
      pt: 'A inscrição online está indisponível.',
    },
    failed: {es: 'No se pudo consultar la inscripción.', en: 'Could not load sign-up options.', pt: 'Não foi possível carregar as opções de inscrição.'},
  };
  // The Spanish text is the team's; any other language the page cannot show reads as it.
  const language = (value) => (Object.hasOwn(TITLES, value) ? value : 'es');

  function nameTab() {
    document.title = TITLES[language(document.documentElement.lang)];
  }

  const all = selector => document.querySelectorAll(selector);
  const display = (selector, show) => all(selector).forEach(el => { el.hidden = !show; });
  const contactUrl = config => {
    const email = typeof config?.contact?.email === 'string' ? config.contact.email.trim() : '';
    return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) ? 'mailto:' + email.replace(/%/g, '%25') : '#contact';
  };

  function render(config, failed = false) {
    const methods = new Set();
    if (config?.state === 'open' && config.checkout === true && config.paused !== true &&
        config.offer?.version === 'FUNDADORES-2027-v1' && contactUrl(config) !== '#contact' && Array.isArray(config.options)) {
      for (const option of config.options) {
        if (option?.id === 'once' && option.amount) methods.add('once');
        if (option?.id === 'installments' && option.amount && option.each) methods.add('installments');
      }
    }
    const open = methods.size > 0;
    const ended = config?.state === 'ended';
    if (ended) document.documentElement.dataset.fundEnded = '';
    else delete document.documentElement.dataset.fundEnded;
    display('[data-fund-join]',open);
    display('[data-fund-prices]',open);
    display('[data-fund-full]',methods.size === 2);
    display('[data-fund-partial]',methods.size === 1);
    all('[data-fund-option]').forEach(row => { row.hidden = !methods.has(row.dataset.fundOption); });
    display('[data-fund-retry]',failed);
    all('[data-fund-contact]').forEach(link => {
      link.hidden = open;
      link.href = contactUrl(config);
    });
    const lines = LINES[ended ? 'ended' : failed ? 'failed' : 'unavailable'];
    all('[data-fund-state]').forEach(slot => {
      slot.hidden = open;
      slot.textContent = open ? '' : lines[language(slot.dataset.fundState)];
    });
  }

  let loading = false;
  async function load(trigger) {
    if (loading) return;
    loading = true;
    all('[data-fund-retry]').forEach(button => { button.disabled = true; });
    try {
      const res = await fetch('/api/billing/config', { headers: { Accept: 'application/json' }, ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? {signal: AbortSignal.timeout(15000)} : {}) });
      if (!res.ok) throw new Error();
      const config = await res.json();
      render(config, !config?.state);
    } catch { render(null, true); }
    finally {
      loading = false;
      all('[data-fund-retry]').forEach(button => { button.disabled = false; });
      if (trigger?.hidden && trigger === document.activeElement) {
        const link = trigger.parentElement.querySelector('[data-fund-join]:not([hidden]), [data-fund-contact]:not([hidden])');
        link?.focus();
      }
    }
  }

  nameTab();
  window.nodalI18n?.onChange(nameTab);
  all('[data-fund-retry]').forEach(button => button.addEventListener('click', () => load(button)));
  load();
})();
