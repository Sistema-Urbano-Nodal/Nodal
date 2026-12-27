(() => {
  'use strict';
  const { el, tr, t, link, button, api, locale, rows } = window.Fiiu;
  const paused = document.documentElement?.dataset?.enrollment === 'paused';
  Object.assign(rows, {
    resLoadError: ['We could not load these listings. Try again.','No pudimos cargar estas publicaciones. Intenta de nuevo.','Não foi possível carregar estas publicações. Tente novamente.'],
    resAdd: ['Contribute a resource','Aportar un recurso','Contribuir com um recurso'],
    resOpp: ['Opportunities for Founders','Oportunidades para Fundadores','Oportunidades para Fundadores'],
    resFree: ['Open resources','Recursos de libre acceso','Recursos de livre acesso'],
    resLibrary: ['Publications and guides','Publicaciones y guías','Publicações e guias'],
    resCases: ['Case studies and member projects','Casos de estudio y proyectos de miembros','Estudos de caso e projetos de membros'],
    resLearn: ['Learn outside NODAL','Aprendizaje fuera de NODAL','Aprendizagem fora da NODAL'],
    resLearnLink: ['Explore IDB’s open courses','Explorar los cursos abiertos del BID','Explorar os cursos abertos do BID'],
    resMore: ['Browse all opportunities','Ver todas las oportunidades','Ver todas as oportunidades'],
    resFounder: ['Founder access','Acceso Fundador','Acesso Fundador'],
    resFeatured: ['Featured','Destacada','Destaque'],
    resDeadline: ['Closes','Cierra','Encerra'],
    resNoOpp: ['No open calls today.','Hoy no hay convocatorias abiertas.','Hoje não há chamadas abertas.'],
    resNoCases: ['Share a project','Comparte un proyecto','Compartilhe um projeto'],
    resRead: ['Read more','Leer más','Leia mais'],
    resJob:['Job','Empleo','Emprego'], resGrant:['Grant','Fondo','Financiamento'], resConsulting:['Consultancy','Consultoría','Consultoria'],
    resCall:['Open call','Convocatoria','Chamada'], resFellowship:['Fellowship','Beca','Bolsa'], resOther:['Opportunity','Oportunidad','Oportunidade'],
    resProject:['Project','Proyecto','Projeto'], resCase:['Case study','Caso de estudio','Estudo de caso'],
    resResource:['Resource','Recurso','Recurso'], resCircle:['Learning circle','Círculo de aprendizaje','Círculo de aprendizagem'],
    learnCalendar:['View 2027 calendar','Ver calendario 2027','Ver calendário de 2027'],
    learnYear:['2027 calendar','Calendario 2027','Calendário de 2027'],
    learnCourses:['Courses','Cursos','Cursos'],
    learnChoice:['Founders choose one of the three courses.','Elige uno de los tres cursos con tu Membresía Fundador.','Escolha um dos três cursos com a Membresia Fundador.'],
    learnPublic:['Public space','Espacio público','Espaço público'], learnMobility:['Mobility','Movilidad','Mobilidade'], learnClimate:['Climate','Clima','Clima'],
    learnMar:['March','Marzo','Março'], learnJul:['July','Julio','Julho'], learnSep:['September','Septiembre','Setembro'],
    learnCoursePrice:['Paid · one course included for Founders','De pago · un curso incluido para Fundadores','Pago · um curso incluído para Fundadores'],
    learnMaster:['Masterclasses','Masterclasses','Masterclasses'], learnMasterMonths:['April, June, August and November','Abril, junio, agosto y noviembre','Abril, junho, agosto e novembro'],
    learnMasterPrice:['Paid · 20% off for Founders','De pago · 20% de descuento para Fundadores','Pago · 20% de desconto para Fundadores'],
    learnMentor:['Mentoring','Mentorías','Mentorias'], learnMentorPrice:['Included with Founder Membership','Incluidas en la Membresía Fundador','Incluídas na Membresia Fundador'],
    learnMentorMembers:['For current Founders','Para miembros Fundadores activos','Para membros Fundadores ativos'],
    learnRequest:['Request mentoring','Solicitar mentoría','Solicitar mentoria'], learnGo:['Go to courses','Ir a los cursos','Ir para os cursos'],
    learnRecord:['Festival recordings','Grabaciones del festival','Gravações do festival']
  });
  // fiiu-ui.js labelled the page before these rows existed: the intro's button, which the page delivers, takes its label now.
  for (const node of document.querySelectorAll?.('.programme-intro-copy > .f-button[data-fiiu-text]') || []) node.textContent = t(node.dataset.fiiuText);

  function section(parent, id, title) {
    const node = el('section', 'programme-section');
    node.id = id;
    const heading = tr('h2', title);
    heading.id = id + '-title';
    node.setAttribute('aria-labelledby', heading.id);
    node.append(heading);
    parent.append(node);
    return node;
  }

  // The year as one schedule: a ruler of twelve months, a lane of courses and a lane of masterclasses.
  // Wide screens place each entry under its month (the is-m<month> class); phones read it as a dated list.
  function calendar(hub) {
    const year = section(hub, 'calendar', 'learnYear');
    const board = el('div', 'programme-year');
    const labels = [];
    const axis = el('ol', 'programme-months');
    axis.setAttribute('aria-hidden', 'true');
    for (let month = 1; month <= 12; month++) {
      const mark = el('li');
      labels.push([mark, month, 'short']);
      axis.append(mark);
    }
    const courses = el('div', 'programme-lane');
    const track = el('ol', 'programme-track');
    for (const [month, topic, at] of [['learnMar','learnPublic',3],['learnJul','learnMobility',7],['learnSep','learnClimate',9]]) {
      const item = el('li', 'course-date is-m' + at);
      item.append(tr('span', month, 'programme-date'), tr('strong', topic));
      track.append(item);
    }
    courses.append(tr('h3', 'learnCourses'), track);
    if (!paused) courses.append(tr('p', 'learnChoice', 'programme-access'), tr('p', 'learnCoursePrice', 'programme-access'));
    const master = el('div', 'programme-lane');
    master.id = 'masterclasses';
    // The sentence names the four months for a phone and for a screen reader; the marks draw them on the ruler.
    const marks = el('ol', 'programme-track is-marks');
    marks.setAttribute('aria-hidden', 'true');
    for (const at of [4, 6, 8, 11]) {
      const mark = el('li', 'is-m' + at);
      labels.push([mark, at, 'long']);
      marks.append(mark);
    }
    master.append(tr('h3', 'learnMaster'), tr('p', 'learnMasterMonths', 'programme-months-text'), marks);
    if (!paused) master.append(tr('p', 'learnMasterPrice', 'programme-access'));
    board.append(axis, courses, master);
    year.append(board, link('learnGo', 'courses.html', 'f-text-link'));
    // Month names come from the language alone, so the ruler agrees with the course months written above
    // (a regional locale abbreviates some months differently). The ruler shows their first three letters.
    const name = () => {
      const months = new Intl.DateTimeFormat(window.nodalI18n?.lang || 'en', { month: 'long', timeZone: 'UTC' });
      for (const [node, month, style] of labels) {
        const full = months.format(new Date(Date.UTC(2027, month - 1, 15)));
        // A masterclass mark carries the full name and its first three letters: a narrow month column shows the short one.
        if (style === 'short') node.textContent = full.slice(0, 3);
        else node.replaceChildren(el('span', 'programme-mark-long', full), el('span', 'programme-mark-short', full.slice(0, 3)));
      }
    };
    name();
    window.nodalI18n?.onChange(name);
    const mentor = section(hub, 'mentoring', 'learnMentor');
    mentor.className += ' programme-action';
    mentor.append(tr('p', paused ? 'learnMentorMembers' : 'learnMentorPrice'),
      link('learnRequest', 'community.html?propose=mentoring#proposals', 'f-button'));
    const more = el('p', 'programme-more');
    more.append(link('learnRecord', 'fiiu.html#materials', 'f-text-link'));
    year.append(more);
  }

  const types = { job:'resJob', grant:'resGrant', consulting:'resConsulting', open_call:'resCall', fellowship:'resFellowship', project:'resProject', case_study:'resCase', resource:'resResource', learning_circle:'resCircle' };
  function card(item) {
    const node = el('article','programme-card' + (item.featured ? ' programme-featured' : ''));
    const meta = el('p','programme-type');
    meta.append(tr('span', types[item.subtype] || types[item.kind] || 'resOther'));
    if (item.featured) meta.append(tr('strong','resFeatured'));
    node.append(meta,el('h3','',item.title),el('p','programme-org',item.organization));
    if (item.deadlineAt) {
      const date = new Date(item.deadlineAt);
      const line = el('p','programme-close');
      // Legacy date-only fields use a UTC boundary. All other deadlines fall on their Lima calendar day.
      const utcDate = /^\d{4}-\d{2}-\d{2}(?:T(?:00:00:00(?:\.000)?|23:59:59\.999)Z)?$/.test(item.deadlineAt);
      const zone = utcDate ? 'UTC' : 'America/Lima';
      // The day and the month with its year are set apart, so the Founders' band can set the day large at the top of the listing;
      // elsewhere they read as one small line. The space opening the month keeps the text one date for a screen reader.
      const when = el('time','programme-when');
      when.append(el('span','programme-day',new Intl.DateTimeFormat(locale(),{day:'numeric',timeZone:zone}).format(date)),
        el('span','programme-month',' ' + new Intl.DateTimeFormat(locale(),{month:'short',year:'numeric',timeZone:zone}).format(date)));
      when.dateTime = item.deadlineAt;
      line.append(tr('span','resDeadline'),when); node.append(line);
    }
    if (!(paused && item.locked)) node.append(link(item.locked ? 'resFounder' : 'resRead', item.locked ? '/fundadores.html' : 'opportunities.html?id=' + encodeURIComponent(item.id),'f-text-link'));
    return node;
  }

  function listings(parent, kinds, emptyKey) {
    const grid = el('div','programme-grid');
    // While enrolment is paused a locked preview has no link: the section says so once, above its listings.
    const notice = el('p','programme-access programme-locked');
    notice.hidden = true;
    parent.append(notice, grid);
    let version = 0;
    async function read() {
      const current = ++version;
      grid.setAttribute('aria-busy','true');
      grid.replaceChildren();
      try {
        const lang = window.nodalI18n?.lang || 'en';
        const {items} = await api('/api/catalog?kind=' + kinds + '&limit=3&sort=recent&lang=' + lang);
        if (current !== version) return;
        grid.replaceChildren(...items.map(card));
        notice.hidden = !(paused && items.some(item => item.locked));
        if (!notice.hidden) notice.textContent = window.nodalI18n.t('mem.fund.notice');
        if (!items.length && emptyKey) grid.append(tr('p',emptyKey));
      } catch {
        if (current === version) { notice.hidden = true; grid.replaceChildren(tr('p','resLoadError'), button('retry',read)); }
      } finally {
        if (current === version) grid.setAttribute('aria-busy','false');
      }
    }
    window.nodalI18n?.onChange(read); read();
  }

  function resources(hub) {
    const opportunities = section(hub,'opportunities','resOpp');
    listings(opportunities,'opportunity','resNoOpp');
    opportunities.append(link('resMore','opportunities.html?kind=opportunity','f-text-link'));
    const open = section(hub,'open-resources','resFree');
    const library = el('div','resource-library');
    open.append(library);
    const title = tr('h3','resLibrary');
    library.append(title);
    const publications = el('div','f-buc');
    const libraryLink = link('bucLibrary','https://buc.sistemaurbano.org/','f-text-link');
    library.append(libraryLink,publications);
    window.Buc?.mount(publications, {context:'resources', limit:6});
    // The network's own resources stand on a shelf of their own, beside the library's categories on a wide screen.
    const shelf = el('div','resource-shelf');
    library.append(shelf);
    listings(shelf,'resource');
    const cases = section(hub,'cases','resCases');
    listings(cases,'case_study,project');
    cases.append(link('resNoCases','community.html?propose=resource#proposals','f-text-link'));
    const learn = section(hub,'external-learning','resLearn');
    learn.className += ' programme-closing';
    learn.append(link('resLearnLink','https://cursos.iadb.org/es/cost-type/gratis-0','f-text-link'));
  }

  window.renderProgrammeHub = (hub, page) => {
    const intro = hub.querySelector('.f-hub-intro');
    const heading = hub.querySelector('h1');
    const knowledge = page === 'knowledge';
    // The page delivers the intro's column (kicker, title, button) in its HTML, so the band keeps its layout when this runs;
    // the button's label is set here, once its row exists. An older cached page gets the column built.
    const delivered = intro.querySelector('.programme-intro-copy');
    const action = delivered?.querySelector('.f-button');
    if (action) action.textContent = t(action.dataset.fiiuText);
    else {
      const copy = delivered || el('div', 'programme-intro-copy');
      const kicker = intro.querySelector('.hub-kicker');
      if (kicker && !delivered) copy.append(kicker);
      if (!delivered) copy.append(heading);
      copy.append(link(knowledge ? 'learnCalendar' : 'resAdd',knowledge ? '#calendar' : 'community.html?propose=resource#proposals','f-button'));
      if (!delivered) intro.prepend(copy);
    }
    if (knowledge) calendar(hub); else resources(hub);
  };
})();
