import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import { preparePageHtml } from '../server/page-shell.js';

const SCRIPT=readFileSync(new URL('../web/scripts/i18n.js',import.meta.url),'utf8');
// The console's own strings, which the console pages load just before i18n.js.
const CONSOLE=readFileSync(new URL('../web/scripts/i18n-dashboard.js',import.meta.url),'utf8');
// Snapshot the copy the homepage actually renders, including role labels added by the diagram.
const HTML=preparePageHtml(readFileSync(new URL('../web/pages/index.html',import.meta.url),'utf8'),{enrollmentOpen:true});
const HOME_KEYS=[...new Set([...HTML.matchAll(/data-i18n(?:-content|-aria-label)?="((?:home|homeAbout|graph|platform|profile|uc|mem)\.[^"]+)"/g)].map(([,key])=>key))].sort();
const SNAPSHOTS={
  "home": {
    "es": "a739cb6ef947a85f4ef105a657fe25e7463bfd7c7fddc99d2e1b31805b85b5e3",
    "pt": "41248531f190be0e3d2c7d0442a8f9668a43e70509c31221cbb692af0b173428"
  },
  "nonhome": {
    "es": "7979bda0d8531c419f0b914df3202d53c17da663834e79b0b7380bfb4b40c3dc",
    "pt": "33f283da6d620e1724f927489cfd37a43223f63a3c38eff0c2459c1b9887a5de"
  }
};

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function load(page,nodes=[],{withConsole=false}={}){
  const context={document:{body:{dataset:page?{page}:{}},documentElement:{},querySelectorAll:selector=>selector==='[data-i18n]'?nodes:[]},window:{location:{search:''}},localStorage:{getItem(){return null;},setItem(){}},URLSearchParams};
  vm.createContext(context);
  if(withConsole)vm.runInContext(CONSOLE,context);
  // Snapshot the resolved dictionaries after every normal assignment. This
  // catches duplicate-key overrides that source-key scans cannot detect.
  vm.runInContext(SCRIPT.replace('const listeners = new Set();','window.dictionaryForTest = DICT; const listeners = new Set();'),context);
  return{api:context.window.nodalI18n,dictionaries:context.window.dictionaryForTest};
}
const profilePhotoKeys = new Set([
  'p.photoAdd','p.photoChange','p.photoRemove','p.photoSave','p.photoCancel','p.photoPreparing','p.photoPreview',
  'p.photoUploading','p.photoRemoving','p.photoSaved','p.photoRemoved','p.photoInvalid','p.photoFailed','p.photoWait',
]);
for(const lang of ['es','pt']){
  test('homepage runtime copy matches its reviewed snapshot in '+lang,()=>{
    const {api}=load('home');api.apply(lang);
    assert.equal(hash(HOME_KEYS.map(key=>[key,api.t(key)])),SNAPSHOTS.home[lang]);
    assert.equal(api.t('nav.opportunities'),'Programas');
    assert.equal(api.t('graph.n.architect.k2'),lang==='es'?'Especialistas en vivienda':'Especialistas em moradia');
    for(const key of HOME_KEYS) assert.notEqual(api.t(key),key,key);
  });
  test('nonhome catalog and console dictionaries remain unchanged in '+lang,()=>{
    for(const page of [undefined,'dashboard','course','opportunities']){
      // With the console strings, as a console page has them; tests/i18n-split.test.js checks the other pages get the rest.
      const{api,dictionaries}=load(page,[],{withConsole:true});api.apply(lang);
      // Later additions have their own translation coverage; preserve the original copy baseline.
      // The publishing desk (ops.*), NODAL news (news.*) and the console's desk link are covered by catalog-ui and news-ui;
      // the account-deletion refusal (October 3 review) by review-fix-5-integration;
      // the console's loading/failure lines, accessible names (d.aria.*) and staff group label (d.nav.team) by dashboard-publishing,
      // the catalog's nothing-published state by catalog-ui, and the console's Show more / Show less (d.news.*) and FIIU badges
      // (d.badge.fiiu.*) by dashboard-console-ui, the console's readings from BUC under Community paths (d.buc.*) by buc-ui, and the
      // console's two-character name refusal (d.uc.errNameShort) just below and by dashboard-console-ui, and the Founder Membership 2027
      // (y.fund.* on the payments page, mem.fund.* on the landing card) by payments-links-ui, landing-membership and the plan copy
      // test at the end of this file. The Supporter courses lines (mem.p7, y.p6) and the Mercado Pago links page (y.mp.*) they replaced are gone.
      const later=key=>profilePhotoKeys.has(key)||['nav.privacy','catalog.retry','catalog.moreError','nav.program','nav.community','nav.learn','nav.fiiu','d.nav.publish','d.nav.team','d.nav.messages','p.groupVisibility','d.nav.messagesUnread','d.search.message','d.search.messageTo','d.uc.deleteSubscription','d.greet.hello','d.greet.loading','d.load.failed','catalog.emptyNothingPublished','d.uc.errNameShort','d.save.reviewDirectory','page.community.title','page.knowledge.title','page.resources.title'].includes(key)||/^(?:ops|news|d\.aria|d\.news|d\.badge\.fiiu|d\.buc|y\.fund|mem\.fund)\./.test(key);
      const actual=Object.entries(dictionaries[lang]).filter(([key])=>!later(key)).sort(([a],[b])=>a.localeCompare(b,'en'));
      assert.equal(hash(actual),SNAPSHOTS.nonhome[lang],String(page));
      const accountLabels = ['d.notif.account','d.notif.clear','d.notif.clearDone'].map(key=>api.t(key));
      assert.deepEqual(accountLabels,lang==='es'
        ? ['Novedades de la cuenta','Marcar las novedades como leídas','Novedades leídas']
        : ['Novidades da conta','Marcar as novidades como lidas','Novidades lidas']);
      for (const key of profilePhotoKeys) assert.ok(dictionaries[lang][key],key+' has '+lang+' copy');
      assert.equal(api.t('nav.privacy'),lang==='es'?'Política de privacidad':'Política de privacidade');
      assert.equal(api.t('d.uc.errNameShort'),lang==='es'?'Escribe tu nombre con al menos 2 caracteres.':'Digite seu nome com pelo menos 2 caracteres.');
      assert.match(api.t('d.save.reviewDirectory'), lang==='es' ? /confirmar tu elección sobre el directorio/ : /confirmar sua escolha sobre o diretório/);
      assert.equal(api.t('nav.opportunities'),lang==='es'?'Trabajo abierto':'Trabalhos abertos');
      assert.notEqual(api.t('catalog.title'),'catalog.title');assert.notEqual(api.t('d.nav.overview'),'d.nav.overview');
    }
  });
}
// The member suggestions deck was the only screen that suggested people, and it is gone (28 Dec 2026): members find each
// other in the directory and on the Global network map, and write to each other.
test('the home page promises no suggestions or recommendations, which no page shows',()=>{
  const promise=/suggest|recommend|sugier|sugerenc|sugest|sugere|recomiend|recomend/i;
  const lines=[...HTML.matchAll(/data-i18n="((?:home|homeAbout|graph|platform|plat|profile|step|uc|mem)\.[^"]+)"[^>]*>([^<]*)</g)];
  assert.ok(lines.length>40,'the page\'s own lines were found');
  for(const [,key,text] of lines)assert.doesNotMatch(text,promise,'en: '+key);
  for(const lang of ['es','pt']){const {api}=load('home');api.apply(lang);for(const [,key] of lines)assert.doesNotMatch(api.t(key),promise,lang+': '+key);}
  const {api}=load('home');api.apply('es');
  assert.equal(api.t('step.t2'),'Abrir una conversación');assert.match(api.t('home.suggest'),/directorio de miembros.*Red global/);
});
test('original markup and lazy graph labels switch ES/PT and restore captured English',()=>{
  const hero={dataset:{i18n:'home.hero1'},textContent:'Original English introduction'};
  const nodes=[hero],{api}=load('home',nodes);api.apply('pt');assert.match(hero.textContent,/Conecte-se, aprenda e/);
  const graph={dataset:{i18n:'graph.n.project.k2'},textContent:'Start from real needs and lived experience'};nodes.push(graph);
  api.apply('es');assert.match(hero.textContent,/Conecta, aprende y/);assert.equal(graph.textContent,'Empieza desde necesidades reales y experiencia vivida');
  api.apply('en');assert.equal(hero.textContent,'Original English introduction');assert.equal(graph.textContent,'Start from real needs and lived experience');
});
test('the benefits, network count, fictional profile and framework switch languages and restore the English markup',()=>{
  const rows=[...HTML.matchAll(/data-i18n="(home\.[^"]+)">([^<]+)</g)];
  const nodes=rows.map(([,i18n,textContent])=>({dataset:{i18n},textContent}));
  const english=nodes.map(n=>n.textContent), {api}=load('home',nodes);
  const values=(...keys)=>keys.map(key=>api.t('home.'+key));
  api.apply('es');
  assert.equal(values('hero1','hero2','hero3').join(' '),'Conecta, aprende y haz crecer tu práctica urbana en América Latina');
  assert.deepEqual(values('apply','benefitOpps','learn','connect','transform'),['Quiero ser Fundador/a','Oportunidades curadas para Fundadores','Aprender en colectivo','Conectar distintas miradas','Transformar en conjunto']);
  assert.deepEqual(values('mobility','publicSpace','urbanData'),['Movilidad','Espacio público','Datos urbanos']);
  assert.match(api.t('home.censusSource'),/14 de noviembre de 2026.*equipo/);
  assert.match(api.t('home.shared'),/espacio público/i);
  assert.match(api.t('home.example'),/ficticio/i);
  for(const lang of ['es','pt']){
    api.apply(lang);
    assert.equal(api.t('home.census'),lang==='es'?'personas registradas en la red NODAL':'pessoas cadastradas na rede NODAL');
    assert.doesNotMatch(api.t('home.censusSource'),/cuentas|contas/);
    assert.doesNotMatch(nodes.map(node=>node.textContent).join(' '),/S\/\s*\d|41[.,]58/);
    for(const node of nodes) assert.notEqual(api.t(node.dataset.i18n), node.dataset.i18n);
  }
  assert.deepEqual(values('mobility','publicSpace','urbanData'),['Mobilidade','Espaço público','Dados urbanos']);
  api.apply('en');
  assert.deepEqual(nodes.map(n=>n.textContent),english);
  assert.equal(api.t('home.census'),'people registered in the NODAL network');
  assert.match(HTML,/training-city-684\.webp 684w, \/assets\/training-city\.webp 1368w[\s\S]*Steffen Schmitz[\s\S]*CC BY-SA 4.0/);
});

test('paused membership labels and community actions switch languages in both directions',()=>{
  const html=preparePageHtml(readFileSync(new URL('../web/pages/index.html',import.meta.url),'utf8'),{enrollmentOpen:false});
  const nodes=[...html.matchAll(/data-i18n="(mem\.fund\.[^"]+|home\.founder\w*)">([^<]+)</g)].map(([,i18n,textContent])=>({dataset:{i18n},textContent}));
  const {api}=load('home',nodes);
  const founders=preparePageHtml(readFileSync(new URL('../web/pages/fundadores.html',import.meta.url),'utf8'),{enrollmentOpen:false});
  const detail=load('fundadores',[...founders.matchAll(/data-i18n="(mem\.fund\.[^"]+)">([^<]+)</g)].map(([,i18n,textContent])=>({dataset:{i18n},textContent})));
  const english=nodes.map(node=>node.textContent);
  assert.equal(nodes.filter(node=>node.dataset.i18n.startsWith('home.founder')).length,8);
  for(const [lang,name,soon] of [['es','Membresía Fundador','Próximamente'],['pt','Membresia Fundador','Em breve'],['en','Founders Membership','Coming soon']]){
    api.apply(lang);
    detail.api.apply(lang);
    assert.equal(detail.api.t('mem.fund.name'),name);
    assert.equal(detail.api.t('mem.fund.soon'),soon);
    assert.equal(api.t('home.founder'),{en:'Founder 2027',es:'Fundador/a 2027',pt:'Fundador(a) 2027'}[lang]);
    assert.equal(api.t('mem.fund.soon'),soon);
    assert.equal(api.t('mem.fund.notice'),name+' · '+soon);
    for(const node of nodes)assert.notEqual(node.textContent,node.dataset.i18n);
  }
  assert.deepEqual(nodes.map(node=>node.textContent),english);
});
