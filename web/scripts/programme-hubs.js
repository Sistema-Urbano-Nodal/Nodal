(() => {
  'use strict';
  const { el, tr, t, link, button, api, leaf, limaDate, rows } = window.Fiiu;
  const paused = document.documentElement?.dataset?.enrollment === 'paused';
  const words = {
    resLede: ['Open calls, publications and case studies for your urban practice.','Convocatorias, publicaciones y casos de estudio para tu práctica urbana.','Chamadas, publicações e estudos de caso para a sua prática urbana.'],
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
    learnLede:['Courses, masterclasses and mentoring in 2027.','Cursos, masterclasses y mentorías en 2027.','Cursos, masterclasses e mentorias em 2027.'],
    learnCalendar:['View 2027 calendar','Ver calendario 2027','Ver calendário de 2027'],
    learnYear:['2027 calendar','Calendario 2027','Calendário de 2027'],
    learnCourse:['Course','Curso','Curso'], learnCourses:['Courses','Cursos','Cursos'],
    learnChoice:['Founders choose one of the three courses.','Elige uno de los tres cursos con tu Membresía Fundador.','Escolha um dos três cursos com a Membresia Fundador.'],
    learnPublic:['Public space','Espacio público','Espaço público'], learnMobility:['Mobility','Movilidad','Mobilidade'], learnClimate:['Climate','Clima','Clima'],
    learnCoursePrice:['Paid · one course included for Founders','De pago · un curso incluido para Fundadores','Pago · um curso incluído para Fundadores'],
    learnMasterclass:['Masterclass','Masterclass','Masterclass'], learnMaster:['Masterclasses','Masterclasses','Masterclasses'],
    learnMasterPrice:['Paid · 20% off for Founders','De pago · 20% de descuento para Fundadores','Pago · 20% de desconto para Fundadores'],
    learnMentor:['Mentoring','Mentorías','Mentorias'], learnMentorPrice:['Included with Founder Membership','Incluidas en la Membresía Fundador','Incluídas na Membresia Fundador'],
    learnMentorMembers:['For current Founders','Para miembros Fundadores activos','Para membros Fundadores ativos'],
    learnRequest:['Request mentoring','Solicitar mentoría','Solicitar mentoria'], learnGo:['Go to courses','Ir a los cursos','Ir para os cursos'],
    learnRecord:['Festival recordings','Grabaciones del festival','Gravações do festival']
  };
  Object.assign(rows, words);
  // fiiu-ui.js labelled the page before these rows existed: what the page delivers under one of their keys takes its words now.
  for (const node of document.querySelectorAll?.('[data-fiiu-text]') || []) if (Object.hasOwn(words, node.dataset.fiiuText)) node.textContent = t(node.dataset.fiiuText);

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

  // The year as a planner of twelve months. A course is named in the month it starts and a masterclass in its own; a wide
  // screen shows all twelve, a phone lists the months that hold something (.year-planner in fiiu.css).
  const COURSES = { 3: 'learnPublic', 7: 'learnMobility', 9: 'learnClimate' }, MASTERCLASSES = [4, 6, 8, 11];
  function calendar(hub) {
    const year = section(hub, 'calendar', 'learnYear');
    const planner = el('ol', 'year-planner');
    const thisMonth = limaDate().slice(0, 7);
    for (let month = 1; month <= 12; month++) {
      const cell = el('li', 'year-month');
      cell.append(el('span', 'year-month-name'));
      if (COURSES[month]) {
        cell.className += ' is-course';
        cell.append(tr('span', 'learnCourse', 'year-month-kind'), tr('strong', COURSES[month]));
      } else if (MASTERCLASSES.includes(month)) {
        cell.className += ' is-masterclass';
        cell.append(tr('span', 'learnMasterclass', 'year-month-kind'));
      }
      if (thisMonth === '2027-' + String(month).padStart(2, '0')) cell.setAttribute('aria-current', 'date');
      planner.append(cell);
    }
    // Month names follow the language alone: a regional locale spells some differently ("setiembre" in Peru).
    const name = () => {
      const months = new Intl.DateTimeFormat(window.nodalI18n?.lang || 'en', { month: 'long', timeZone: 'UTC' });
      [...planner.children].forEach((cell, at) => { cell.children[0].textContent = months.format(new Date(Date.UTC(2027, at, 15))); });
    };
    name();
    window.nodalI18n?.onChange(name);
    year.append(planner);
    if (!paused) {
      const notes = el('div', 'year-notes');
      for (const [title, ...lines] of [['learnCourses', 'learnCoursePrice', 'learnChoice'], ['learnMaster', 'learnMasterPrice']]) {
        const note = el('p');
        note.append(tr('b', title), ...lines.map(line => tr('span', line)));
        notes.append(note);
      }
      year.append(notes);
    }
    const more = el('p', 'programme-more');
    more.append(link('learnRecord', 'fiiu.html#materials', 'f-text-link'));
    year.append(link('learnGo', 'courses.html', 'f-text-link'), more);
    const mentor = section(hub, 'mentoring', 'learnMentor');
    mentor.className += ' programme-action';
    mentor.append(tr('p', paused ? 'learnMentorMembers' : 'learnMentorPrice'),
      link('learnRequest', 'community.html?propose=mentoring#proposals', 'f-button'));
  }

  const types = { job:'resJob', grant:'resGrant', consulting:'resConsulting', open_call:'resCall', fellowship:'resFellowship', project:'resProject', case_study:'resCase', resource:'resResource', learning_circle:'resCircle' };
  function card(item) {
    const node = el('article', 'programme-card');
    const kind = el('p', 'programme-type');
    kind.append(tr('span', types[item.subtype] || types[item.kind] || 'resOther'));
    if (item.featured) kind.append(tr('strong', 'resFeatured'));
    node.append(kind, el('h3', '', item.title));
    if (item.organization) node.append(el('p', 'programme-org', item.organization));
    if (item.deadlineAt) {
      // A date-only deadline (the older form) is a UTC boundary; any other falls on its Lima calendar day.
      const utcDate = /^\d{4}-\d{2}-\d{2}(?:T(?:00:00:00(?:\.000)?|23:59:59\.999)Z)?$/.test(item.deadlineAt);
      const closes = leaf(new Date(item.deadlineAt), utcDate ? 'UTC' : 'America/Lima', true);
      closes.dateTime = item.deadlineAt;
      closes.prepend(tr('span', 'resDeadline', 'hub-leaf-label'));
      node.append(closes);
    }
    if (!(paused && item.locked)) node.append(link(item.locked ? 'resFounder' : 'resRead', item.locked ? '/fundadores.html' : 'opportunities.html?id=' + encodeURIComponent(item.id), 'f-text-link'));
    return node;
  }

  // The three latest of the given catalogue kinds, or with byClosing the three that close first, in the order they close:
  // the Founders' calls read as an agenda. emptyKey: what the section says when it has none.
  function listings(parent, kinds, { emptyKey, byClosing = false } = {}) {
    const grid = el('div', 'programme-grid');
    // While enrolment is paused a locked preview has no link: the section says so once, above its listings.
    const notice = el('p', 'programme-access programme-locked');
    notice.hidden = true;
    parent.append(notice, grid);
    const closes = item => Date.parse(item.deadlineAt) || Number.MAX_SAFE_INTEGER;
    let version = 0;
    async function read() {
      const current = ++version;
      grid.setAttribute('aria-busy', 'true');
      grid.replaceChildren();
      try {
        const lang = window.nodalI18n?.lang || 'en';
        // Without a sort the catalogue answers featured items first and, within each group, the soonest to close.
        const { items } = await api('/api/catalog?kind=' + kinds + '&limit=3' + (byClosing ? '' : '&sort=recent') + '&lang=' + lang);
        if (current !== version) return;
        if (byClosing) items.sort((a, b) => closes(a) - closes(b));
        grid.replaceChildren(...items.map(card));
        notice.hidden = !(paused && items.some(item => item.locked));
        if (!notice.hidden) notice.textContent = window.nodalI18n.t('mem.fund.notice');
        if (!items.length && emptyKey) grid.append(tr('p', emptyKey));
      } catch {
        if (current === version) { notice.hidden = true; grid.replaceChildren(tr('p', 'resLoadError'), button('retry', read)); }
      } finally {
        if (current === version) grid.setAttribute('aria-busy', 'false');
      }
    }
    window.nodalI18n?.onChange(read);
    read();
  }

  function resources(hub) {
    const opportunities = section(hub, 'opportunities', 'resOpp');
    listings(opportunities, 'opportunity', { emptyKey: 'resNoOpp', byClosing: true });
    opportunities.append(link('resMore', 'opportunities.html?kind=opportunity', 'f-text-link'));
    // The library is a panel of its own (its link and BUC's eight categories); the network's resources are listed beside it.
    const open = section(hub, 'open-resources', 'resFree');
    const columns = el('div', 'resource-columns'), library = el('div', 'resource-library'), shelf = el('div', 'resource-shelf');
    const categories = el('div', 'f-buc');
    library.append(tr('h3', 'resLibrary'), tr('p', 'bucLibraryHint'), link('bucLibrary', 'https://buc.sistemaurbano.org/', 'f-text-link'), categories);
    window.Buc?.mount(categories, { context: 'resources', limit: 6 });
    columns.append(library, shelf);
    open.append(columns);
    listings(shelf, 'resource');
    const cases = section(hub, 'cases', 'resCases');
    listings(cases, 'case_study,project');
    cases.append(link('resNoCases', 'community.html?propose=resource#proposals', 'f-text-link'));
    const learn = section(hub, 'external-learning', 'resLearn');
    learn.className += ' programme-closing';
    learn.append(link('resLearnLink', 'https://cursos.iadb.org/es/cost-type/gratis-0', 'f-text-link'));
  }

  window.renderProgrammeHub = (hub, page) => (page === 'knowledge' ? calendar : resources)(hub);
})();
