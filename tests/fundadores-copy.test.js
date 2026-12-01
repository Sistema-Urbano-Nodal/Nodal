/* The Founder Membership 2027 copy (Membresía Fundador, Membresia Fundador) across the payments page, the landing card
   and the course note (docs/superpowers/specs/2026-10-21-nodal-fundadores-design.md, written when it was called Nodal
   Fundadores): every new string in English, Spanish and Portuguese, the Spanish of the team's document word for word
   once the product is renamed, and nothing left from the Supporting membership that contradicts the terms. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const payments=read('web/pages/payments.html'),landing=read('web/pages/index.html');
const LANGS=['en','es','pt'];
function console_(){const context={window:{}};vm.runInNewContext(read('web/scripts/i18n-dashboard.js'),context);return context.window.NODAL_I18N_DASH;}
// The shared dictionaries as the landing page has them, read through nodalI18n.t (English from i18n.js only: the markup is not loaded here).
function shared(lang){
 const context={document:{body:{dataset:{page:'home'}},documentElement:{},querySelectorAll:()=>[]},window:{location:{search:''}},localStorage:{getItem(){return null;},setItem(){}},URLSearchParams,console};
 vm.runInNewContext(read('web/scripts/i18n.js'),context);const api=context.window.nodalI18n;api.apply(lang,{persist:false});return api;
}
function pilot(){const context={window:{}};vm.runInNewContext(read('web/scripts/pilot-i18n.js'),context);return context.window.pilotI18n.rows;}
const placeholders=value=>[...String(value).matchAll(/\{(\w+)\}/g)].map(match=>match[1]).sort().join();
// The markup's own text of a data-i18n element, entities as written.
const markup=(html,key)=>[...html.matchAll(new RegExp(`data-i18n="${key.replace(/\./g,'\\.')}">([^<]*)<`,'g'))].map(match=>match[1]);

test('every Founder Membership string of the payments page is in English, Spanish and Portuguese, and the markup reads as the English',()=>{
 const dict=console_();
 const used=new Set([...payments.matchAll(/data-i18n="(y\.fund\.[^"]+)"/g),...read('web/scripts/payments.js').matchAll(/'(y\.fund\.[A-Za-z0-9]+)'/g)].map(match=>match[1]));
 assert.ok(used.size>=70,`${used.size} keys`);
 for(const key of used){
  for(const lang of LANGS)assert.ok(typeof dict[lang][key]==='string'&&dict[lang][key].trim(),`${key} in ${lang}`);
  assert.notEqual(dict.es[key],dict.en[key],`${key} is translated into Spanish`);
  assert.equal(placeholders(dict.es[key]),placeholders(dict.en[key]),`${key}: Spanish placeholders`);assert.equal(placeholders(dict.pt[key]),placeholders(dict.en[key]),`${key}: Portuguese placeholders`);
  // The English dictionary wins over the markup once i18n.js runs, so both must say the same.
  for(const text of markup(payments,key))assert.equal(text,dict.en[key],`${key}: markup and English dictionary`);
 }
 // Every key in the dictionaries is used, so none drifts unseen.
 for(const lang of LANGS)for(const key of Object.keys(dict[lang]).filter(key=>key.startsWith('y.fund.')))assert.ok(used.has(key),`${lang} ${key} is unused`);
});

test('the Spanish checkout reflects the invitation-only 2027 offer and keeps the published seller',()=>{
 const es=console_().es;
 assert.match(es['y.fund.intro'],/invitación.*11 de enero de 2027/i);
 assert.match(es['y.fund.b5'],/uno de los tres cursos/);
 assert.match(es['y.fund.b3'],/mentorías.*Chelas/);
 assert.match(es['y.fund.courseNote'],/primer pago.*cupos/);
 assert.match(es['y.fund.term2'],/29 de febrero de 2028/);
 assert.match(es['y.fund.authRenew'],/1 de marzo de 2028/);
 // The seller as section 1 names it, with "154 A" (the spec's choice where section 2 says 154).
 assert.match(payments,/<span id="paySellerName">Sistema Urbano<\/span>[\s\S]*<dd id="paySellerRuc">20605878815<\/dd>[\s\S]*<dd id="paySellerAddress">Calle General Varela 154 A, Miraflores<\/dd>/);
});

test('the landing card and the course note name the Founder Membership, in all three languages',()=>{
 const card=landing.split('<article class="plan plan-pro">')[1].split('</article>')[0];
 const keys=[...card.matchAll(/data-i18n="(home\.[^"]+)"/g)].map(match=>match[1]);
 assert.ok(keys.includes('home.founderTraining') && keys.includes('home.founderMentors'));
 for(const key of keys){
  assert.ok(markup(landing,key).length>0,key+' in English');
  for(const lang of ['es','pt'])assert.notEqual(shared(lang).t(key),key,key+' in '+lang);
 }
 const rows=pilot();
 for(const key of ['supportersOnly','supportersNote','supportersNoteOpen','supportersNoteEnded','participantsSupporters']){
  assert.equal(rows[key].length,3,key);
  [/the Founder Membership/,/la Membresía Fundador/,/da Membresia Fundador/].forEach((name,index)=>assert.match(rows[key][index],name,`${key} ${LANGS[index]}`));
 }
 // The course note's button names the membership as the landing card does.
 assert.deepEqual([...rows.becomeSupporter],['Join the Founder Membership','Únete a la Membresía Fundador','Junte-se à Membresia Fundador']);
 // The course is a 2026 one: members join it during their early access, and it is not the course included in 2027 (sections 4, 8 and 15).
 assert.deepEqual([...rows.supportersOnly],['For members of the Founder Membership','Para miembros de la Membresía Fundador','Para membros da Membresia Fundador']);
 assert.deepEqual([...rows.supportersNote],[
  "This course is part of the Founder Membership’s 2026 early access. The 2027 course place is separate. Enrolled participants keep access.",
  "Este curso forma parte del acceso anticipado de la Membresía Fundador en 2026. El cupo de 2027 es independiente. Quienes ya se inscribieron conservan el acceso.",
  "Este curso faz parte do acesso antecipado da Membresia Fundador em 2026. A vaga de 2027 é separada. Quem já se inscreveu mantém o acesso."]);
 assert.deepEqual([...rows.supportersNoteOpen],[
  "Members of the Founder Membership can take this course during 2026 early access and keep their 2027 course place. Enrolled participants keep access.",
  "Los miembros de la Membresía Fundador pueden tomar este curso durante el acceso anticipado de 2026 y conservar su cupo de 2027. Quienes ya se inscribieron conservan el acceso.",
  "Os membros da Membresia Fundador podem fazer este curso durante o acesso antecipado de 2026 e manter a vaga no curso de 2027. Quem já se inscreveu mantém o acesso."]);
 assert.deepEqual([...rows.supportersNoteEnded],[
  "Early access to this course through the Founder Membership ended on 31 December 2026. The 2027 course place is separate. Enrolled participants keep access.",
  "El acceso anticipado a este curso con la Membresía Fundador terminó el 31 de diciembre de 2026. El cupo de 2027 es independiente. Quienes ya se inscribieron conservan el acceso.",
  "O acesso antecipado da Membresia Fundador a este curso terminou em 31 de dezembro de 2026. A vaga de 2027 é separada. Quem já se inscreveu mantém o acesso."]);
 // The teaching team adds each member whose payment was approved, not "each Supporter who paid".
 assert.deepEqual([...rows.participantsSupporters],['Enrollment is closed to the public. Add here each member of the Founder Membership whose payment was approved on Mercado Pago, with the email of their NODAL account.',
  'Las inscripciones están cerradas al público. Agrega aquí a cada miembro de la Membresía Fundador cuyo pago fue aprobado en Mercado Pago, con el correo de su cuenta de NODAL.',
  'As inscrições estão fechadas ao público. Adicione aqui cada membro da Membresia Fundador cujo pagamento foi aprovado no Mercado Pago, com o e-mail da conta dele na NODAL.']);
});

/* 20 Oct 2026, the team: the membership is the "Membresía Fundador" everywhere, translated (Founder Membership,
   Membresia Fundador). It is feminine in Spanish and Portuguese, so the old name's articles and contractions changed
   with it. Internal identifiers keep the old word: FUNDADORES-2027-v1, FUNDADORES_2027, terminos-fundadores.html.
   21 Oct 2026: "Nodal Fundadores" is back only as the name of the join page, as the team's landing text is titled
   ("Texto Para Landing Page de Nodal Fundadores"): the landing card's button to it and the page's own tab title. Those
   exact strings are the only ones allowed; the membership itself is never called that. */
const PAGE_NAME={
 'web/pages/fundadores.html':['<title>Nodal Fundadores · Membresía Fundador 2027</title>'],
 'web/scripts/fundadores.js':["'Nodal Fundadores · Membresía Fundador 2027'","'Nodal Fundadores · Founder Membership 2027'","'Nodal Fundadores · Membresia Fundador 2027'"],
};
test('no page, dictionary or offer the member sees calls the membership Nodal Fundadores, and the new name takes its articles',async()=>{
 const {OFFER_VIEW}=await import('../server/membership-offer.js');
 assert.equal(OFFER_VIEW.name,'Membresía Fundador 2027');
 const files=['web/pages/payments.html','web/pages/index.html','web/pages/terminos-fundadores.html','web/pages/privacy.html','web/pages/fundadores.html','web/scripts/i18n-dashboard.js','web/scripts/i18n.js','web/scripts/pilot-i18n.js','web/scripts/payments.js','web/scripts/app.js','web/scripts/courses.js','web/scripts/membership-terms.js','web/scripts/fundadores.js'];
 for(const file of files){
  const allowed=PAGE_NAME[file]||[];
  for(const name of allowed)assert.equal(read(file).split(name).length,2,`${file}: ${name} once`);
  const text=allowed.reduce((value,name)=>value.split(name).join(''),read(file));
  assert.doesNotMatch(text,/Nodal Fundadores|Nodal <em>Fundadores/i,file);
  // Spanish: la Membresía Fundador (never el/del/al/un, nor "membresía Membresía").
  assert.doesNotMatch(text,/\b(?:el|del|al|un) Membresía|membresía Membresía/i,file);
  // Portuguese: a Membresia Fundador (never o/do/no/ao/pelo/um, nor "membresia Membresia").
  assert.doesNotMatch(text,/\b(?:o|do|no|ao|pelo|um) Membresia|membresia Membresia/i,file);
  assert.doesNotMatch(text,/Founder Membership membership|\bthe the\b/i,file);
 }
 // The payments page is named in the language it shows.
 const dict=console_();
 assert.match(payments,/<title data-i18n="y\.fund\.pageTitle">NODAL · Founder Membership<\/title>/);
 assert.match(payments,/<h1 class="pay-title"><span data-i18n="y\.fund\.titleA">Founder<\/span> <em data-i18n="y\.fund\.titleB">Membership<\/em><\/h1>/);
 assert.deepEqual(LANGS.map(lang=>[dict[lang]['y.fund.pageTitle'],`${dict[lang]['y.fund.titleA']} ${dict[lang]['y.fund.titleB']}`]),
  [['NODAL · Founder Membership','Founder Membership'],['NODAL · Membresía Fundador','Membresía Fundador'],['NODAL · Membresia Fundador','Membresia Fundador']]);
 // Where the old name followed "membresía" or "membership", the sentence names it once.
 assert.deepEqual(LANGS.map(lang=>dict[lang]['y.fund.authOnce']),['I authorize the charge of {amount}, IGV included, for my Founder Membership 2027.',
  'Autorizo el cobro de {amount}, incluido IGV, por mi Membresía Fundador 2027.','Autorizo a cobrança de {amount}, com IGV incluído, pela minha Membresia Fundador 2027.']);
 assert.deepEqual(LANGS.map(lang=>dict[lang]['y.fund.termsLink']),['Founder Membership commercial terms (in Spanish)','Términos comerciales de la Membresía Fundador','Termos comerciais da Membresia Fundador (em espanhol)']);
 assert.deepEqual(LANGS.map(lang=>dict[lang]['y.fund.faqTitle']),['Questions about the Founder Membership','Preguntas sobre la Membresía Fundador','Dúvidas sobre a Membresia Fundador']);
});

test('no copy left from the Supporting membership contradicts the terms: no twelve months from the payment, no membership that does not renew',()=>{
 const dict=console_(),rows=pilot();
 const texts=[payments,landing,...LANGS.flatMap(lang=>Object.entries(dict[lang]).filter(([key])=>key.startsWith('y.fund.')).map(([,value])=>value)),
  ...['es','pt'].flatMap(lang=>{const api=shared(lang);return ['home.founder','home.founderYear','home.founderPrice','home.founderTraining','home.deadline'].map(key=>api.t(key));}),
  ...['supportersOnly','supportersNote','supportersNoteOpen','supportersNoteEnded','becomeSupporter','participantsSupporters'].flatMap(key=>rows[key])];
 for(const text of texts)assert.doesNotMatch(text,/12 months from|12 meses desde|12 meses a partir|doesn['’]t renew|does not renew by itself|no se renueva sola|não renova sozinha|Supporting membership|membresía de apoyo|assinatura de apoio/i,text.slice(0,80));
 // The dictionaries no longer carry the Mercado Pago links page or the Supporter courses lines.
 for(const lang of LANGS)assert.deepEqual(Object.keys(dict[lang]).filter(key=>key.startsWith('y.mp.')||key==='y.p6'),[],lang);
 // Nor the landing card's price slot: its period suffixes, its "Soon!" and its two-payment line.
 for(const lang of LANGS){const api=shared(lang);for(const key of ['mem.fund.split','mem.priceSoon','y.perMonth','y.perYear'])assert.equal(api.t(key),key,`${lang} ${key}`);}
 // In Portuguese the paid plan is a membresia, as on the landing card, not an assinatura (a subscription).
 assert.equal(dict.pt['d.nav.membership'],'Membresia');assert.equal(shared('pt').t('res.link'),'Conheça a membresia');
});
