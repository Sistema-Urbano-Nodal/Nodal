(() => {
  'use strict';
  const { el, tr, link, button, api, locale, rows } = window.Fiiu;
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

  function calendar(hub) {
    const courses = section(hub, 'calendar', 'learnCourses');
    if (!paused) courses.append(tr('p', 'learnChoice'));
    const list = el('div', 'programme-grid');
    for (const [month, topic] of [['learnMar','learnPublic'],['learnJul','learnMobility'],['learnSep','learnClimate']]) {
      const item = el('article', 'programme-card course-date');
      item.append(tr('p', month, 'programme-date'),tr('h3', topic));
      if (!paused) item.append(tr('p','learnCoursePrice','programme-access'));
      list.append(item);
    }
    courses.append(list, link('learnGo','courses.html','f-text-link'));
    const band = el('div','programme-pair');
    hub.append(band);
    const master = section(band,'masterclasses','learnMaster');
    master.append(tr('p','learnMasterMonths'));
    if (!paused) master.append(tr('p','learnMasterPrice','programme-access'));
    const mentor = section(band,'mentoring','learnMentor');
    mentor.append(tr('p',paused ? 'learnMentorMembers' : 'learnMentorPrice'));
    mentor.append(link('learnRequest','community.html?propose=mentoring#proposals','f-button'));
    hub.append(link('learnRecord','fiiu.html#materials','f-text-link'));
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
      const when = el('time','',new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeZone:utcDate?'UTC':'America/Lima'}).format(date));
      when.dateTime = item.deadlineAt;
      line.append(tr('span','resDeadline'),when); node.append(line);
    }
    if (paused && item.locked) node.append(el('p','programme-access',window.nodalI18n.t('mem.fund.notice')));
    else node.append(link(item.locked ? 'resFounder' : 'resRead', item.locked ? '/fundadores.html' : 'opportunities.html?id=' + encodeURIComponent(item.id),'f-text-link'));
    return node;
  }

  function listings(parent, kinds, emptyKey) {
    const grid = el('div','programme-grid');
    parent.append(grid);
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
        if (!items.length && emptyKey) grid.append(tr('p',emptyKey));
      } catch {
        if (current === version) grid.replaceChildren(tr('p','resLoadError'), button('retry',read));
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
    listings(library,'resource');
    const cases = section(hub,'cases','resCases');
    listings(cases,'case_study,project');
    cases.append(link('resNoCases','community.html?propose=resource#proposals','f-text-link'));
    const learn = section(hub,'external-learning','resLearn');
    learn.append(link('resLearnLink','https://cursos.iadb.org/es/cost-type/gratis-0','f-text-link'));
  }

  window.renderProgrammeHub = (hub, page) => {
    const intro = hub.querySelector('.f-hub-intro');
    const heading = hub.querySelector('h1');
    const copy = el('div', 'programme-intro-copy');
    const knowledge = page === 'knowledge';
    copy.append(heading,
      link(knowledge ? 'learnCalendar' : 'resAdd',knowledge ? '#calendar' : 'community.html?propose=resource#proposals','f-button'));
    intro.prepend(copy);
    if (knowledge) calendar(hub); else resources(hub);
  };
})();
