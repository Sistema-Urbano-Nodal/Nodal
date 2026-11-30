import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const script=name=>readFileSync(new URL(`../web/scripts/${name}.js`,import.meta.url),'utf8');
class Node {
 constructor(tag='div'){this.tagName=tag;this.dataset={};this.children=[];this.listeners={};this.attributes={};this.classList={toggle(){},contains:()=>false};this.hidden=false;this.value='';this._text='';this.style={};}
 set textContent(value){this._text=String(value);this.children=[];}
 get textContent(){return this._text+this.children.map(child=>typeof child==='string'?child:child.textContent).join('');}
 append(...nodes){for(const node of nodes){if(typeof node==='object')node.parent=this;this.children.push(node);}}
 appendChild(node){this.append(node);return node;}
 replaceChildren(...nodes){this._text='';this.children=[];this.append(...nodes);}
 replaceWith(node){const i=this.parent.children.indexOf(this);node.parent=this.parent;this.parent.children.splice(i,1,node);}
 remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;}
 setAttribute(key,value){this.attributes[key]=String(value);}
 getAttribute(key){return this.attributes[key]??null;}
 removeAttribute(key){delete this.attributes[key];}
 addEventListener(name,fn){this.listeners[name]=fn;}
 matches(selector){return selector[0]==='.'?this.className?.split(' ').includes(selector.slice(1)):selector[0]==='['?this.dataset[selector.slice(6,-1).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]!==undefined:selector==='input:checked'?this.tagName==='input'&&this.checked:this.tagName===selector;}
 querySelectorAll(selector){return this.children.flatMap(child=>typeof child==='object'?[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]:[]);}
 querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
 closest(selector){let node=this;while(node&&!node.matches?.(selector))node=node.parent;return node||null;}
}
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
function harness({url='https://nodal.test/profile.html',saved='en',nodes=[],respond=()=>({user:{fullName:'Member'}}),storage=new Map([['nodal.lang',saved]]),initializeI18n=true}={}){
 const body=new Node('body');body.append(...nodes);const location=new URL(url),requests=[],errors=[],historyCalls=[];
 const document={body,documentElement:{},addEventListener(){},querySelectorAll:s=>body.querySelectorAll(s),querySelector:s=>body.querySelector(s),getElementById:id=>find(body,node=>node.id===id),createElement:tag=>new Node(tag)};
 const history={state:{keep:'navigation state'},replaceState(state,unused,next){historyCalls.push({state,next});location.href=new URL(next,location).href;}};
 const context={document,URL,URLSearchParams,location,history,console:{error:(...args)=>errors.push(args)},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},setTimeout(){},fetch:async path=>{requests.push(path);const data=await respond(path);return{ok:data.status===undefined||data.status<400,status:data.status||200,json:async()=>data};}};
 context.window={location,history,addEventListener(){}};vm.createContext(context);
 // The console pages load their own strings just before i18n.js, as their HTML does.
 if(initializeI18n){if(/\/(?:dashboard|profile|payments|admin)\.html$/.test(location.pathname))vm.runInContext(script('i18n-dashboard'),context);vm.runInContext(script('i18n'),context);}
 return{context,body,document,storage,location,requests,errors,historyCalls,api:context.window.nodalI18n,run:name=>vm.runInContext(script(name),context)};
}
function find(node,predicate){if(predicate(node))return node;for(const child of node.children||[]){if(typeof child!=='object')continue;const found=find(child,predicate);if(found)return found;}return null;}
function node(id,key,text){const n=new Node();n.id=id;if(key)n.dataset.i18n=key;if(text)n.textContent=text;return n;}

test('dashboard news requests the news feed instead of hiding news behind a mixed first page',async()=>{
 const widget=node('fiiuDashboardBody');
 const h=harness({nodes:[widget],respond:path=>path==='/api/fiiu/registration'?{registration:null}:path==='/api/fiiu?kind=news'?{content:[{kind:'news',title:'Festival announcement',body:'Published news',url:''}]}:{content:[{kind:'material',title:'Recent material',body:'',url:''}],nextCursor:'more'}});
 h.context.AbortSignal=AbortSignal;h.run('fiiu-ui');h.run('fiiu-hubs');await flush();
 assert.match(widget.textContent,/Festival announcement/);assert.doesNotMatch(widget.textContent,/Recent material/);
});

// Finding 52: a screen reader heard English, Español, Português and never which one was on, on every page i18n.js serves.
test('the language buttons say which language is on, from the first language through every change',()=>{
 const langs=['en','es','pt'].map(lang=>{const b=new Node('button');b.className='lang-btn';b.dataset.lang=lang;return b;});
 const h=harness({nodes:langs,saved:'es'});
 assert.deepEqual(langs.map(b=>b.attributes['aria-pressed']),['false','true','false']);
 h.api.apply('pt');assert.deepEqual(langs.map(b=>b.attributes['aria-pressed']),['false','false','true']);
 for(const page of ['nav','dashboard'])assert.doesNotMatch(script(page),/\.lang-btn[\s\S]{0,200}aria-pressed/,page+' leaves the pressed state to i18n.js');
});
test('saved language wins over an old link and later choices survive reload without losing navigation state',()=>{
 const h=harness({url:'https://nodal.test/login.html?lang=pt&next=%2Fcourse.html%3Fid%3Dc1#signin',saved:'en'});assert.equal(h.api.lang,'en');h.api.apply('es');
 assert.equal(h.location.searchParams.get('lang'),'es');assert.equal(h.location.searchParams.get('next'),'/course.html?id=c1');assert.equal(h.location.hash,'#signin');assert.equal(h.storage.get('nodal.lang'),'es');assert.equal(h.historyCalls.at(-1).state.keep,'navigation state');
 assert.equal(harness({url:h.location.href,storage:h.storage}).api.lang,'es');
});
test('a language link initializes a new visitor without overriding an existing choice',()=>{
 const storage=new Map(),url='https://nodal.test/login.html?lang=pt';
 assert.equal(harness({url,storage}).api.lang,'pt');
 assert.equal(harness({url:'https://nodal.test/profile.html?lang=es',storage}).api.lang,'pt');
});
test('the default language is shown without being saved, and only choices persist',()=>{
 const storage=new Map(),h=harness({storage});assert.equal(h.api.lang,'en');assert.equal(storage.size,0);
 h.api.apply('es',{persist:false});assert.equal(h.api.lang,'es');assert.equal(storage.size,0);
 h.api.apply('pt');assert.equal(storage.get('nodal.lang'),'pt');assert.equal(harness({url:'https://nodal.test/profile.html?lang=es',storage}).api.lang,'pt');
});
test('invalid and inherited URL locale names never override a supported saved preference',()=>{
 for(const lang of ['fr','constructor','__proto__',''])assert.equal(harness({url:'https://nodal.test/course.html?lang='+lang,saved:'pt'}).api.lang,'pt',lang);
 const h=harness({saved:'es'});h.api.apply('pt');assert.equal(h.location.searchParams.has('lang'),false);
});
test('reselecting the current locale leaves stateful labels alone and scoped refresh translates inserted navigation',()=>{
 const button=node('submit','a.signinBtn','Sign in'),h=harness({nodes:[button],saved:'pt'});let notifications=0;h.api.onChange(()=>notifications++);button.textContent='Entrando…';h.api.apply('pt');
 assert.equal(notifications,0);assert.equal(button.textContent,'Entrando…');h.storage.set('nodal.lang','es');h.api.apply('pt');assert.equal(h.storage.get('nodal.lang'),'pt');assert.equal(notifications,0);
 const link=node('join','nav.panel','My console');h.body.append(link);h.api.refresh(link);assert.equal(link.textContent,'Meu painel');assert.equal(notifications,0);assert.equal(button.textContent,'Entrando…');
});
// M103: nav.js no longer rewrites an old "Join NODAL" link (nav.join); every header ships "My console" (nav.panel).
test('account navigation is markup: nav.js asks for no session and leaves the link to i18n.js, in either load order',async()=>{
 const header=()=>{const nav=node('navbar'),toggle=node('navToggle'),link=node('join','nav.panel','My console');nav.className='navbar';link.tagName='a';link.href='dashboard.html';nav.append(link);return{nav,toggle,link};};
 const first=header(),h=harness({nodes:[first.nav,first.toggle],saved:'pt'});
 let calls=0;h.api.onChange(()=>calls++);h.run('nav');await flush();
 assert.equal(first.link.textContent,'Meu painel');assert.equal(first.link.href,'dashboard.html');assert.equal(calls,0);
 h.api.apply('es');assert.equal(first.link.textContent,'Mi panel');
 h.api.apply('en');assert.equal(first.link.textContent,'My console');
 assert.deepEqual(h.requests,[]);
 const early=header(),before=harness({nodes:[early.nav,early.toggle],saved:'pt',initializeI18n:false});
 before.run('nav');assert.equal(early.link.textContent,'My console');assert.equal(early.link.href,'dashboard.html');
 before.run('i18n');assert.equal(early.link.textContent,'Meu painel');assert.deepEqual(before.requests,[]);
});
test('one failing locale subscriber cannot prevent other views updating',async()=>{
 const h=harness();let translated=false;h.api.onChange(()=>{throw new Error('broken view');});h.api.onChange(()=>Promise.reject(new Error('async broken view')));h.api.onChange(()=>{translated=true;});
 assert.doesNotThrow(()=>h.api.apply('pt'));await flush();assert.equal(translated,true);assert.equal(h.api.lang,'pt');assert.equal(h.errors.length,2);
});

function profileHarness(options={}){
 const ids=['pfName','pfKicker','pfRole','pfCoord','pfInitial','pfTags','pfMeta','pfLinkedin','pfLinkedinText','pfMatch','pfBtns','pfAbout','pfQuote','pfProjects','pfActConn','pfActProj','pfActCourses','pfActSince','pfConnList'];
 const nodes=ids.map(id=>node(id)),signals=node('signals');signals.className='pf-locked';nodes.push(signals,node('title','p.title','NODAL member profile'));
 // Listed in the directory, so the profile offers its link (a hidden one says how to list it instead).
 const user={id:'member',fullName:'Ana Silva',title:'Planner',city:'Lima',topics:[{name:'Mobility',level:2}],partC:{consent:true},createdAt:'2026-01-01T00:00:00Z'};
 return harness({nodes,respond:path=>path==='/api/users?limit=5'?{users:[{id:'other',name:'Other member',role:'Architect'}]}:{user},...options});
}
test('profile dynamic labels and signals follow language changes without reloading data or replacing user content',async()=>{
 const h=profileHarness();h.run('profile');await flush();const about=h.document.getElementById('pfAbout'),tags=h.document.getElementById('pfTags');assert.match(about.textContent,/Add a bio/);assert.equal(tags.textContent,'Mobility');
 h.api.apply('pt');assert.match(about.textContent,/Adicione uma biografia/);assert.equal(tags.textContent,'Mobilidade');assert.match(h.document.getElementById('pfBtns').textContent,/Copiar/);assert.match(h.body.textContent,/Disponibilidade/);assert.equal(h.document.getElementById('pfName').textContent,'Ana Silva');assert.deepEqual(h.requests,['/api/auth/me','/api/users?limit=5']);
 h.api.apply('es');assert.match(about.textContent,/Añade una biografía/);assert.equal(tags.textContent,'Movilidad');assert.match(h.body.textContent,/Disponibilidad/);assert.deepEqual(h.requests,['/api/auth/me','/api/users?limit=5']);
});
test('profile asks for its few connections alongside the profile instead of after it',async()=>{
 let release;const h=profileHarness();const respond=h.context.fetch;h.context.fetch=async path=>{if(path==='/api/auth/me')await new Promise(r=>{release=r;});return respond(path);};
 h.run('profile');await flush();assert.deepEqual(h.requests,['/api/users?limit=5'],'the directory request does not wait for the profile');
 release();await flush();assert.deepEqual(h.requests,['/api/users?limit=5','/api/auth/me']);assert.match(h.document.getElementById('pfConnList').textContent,/Other member · Architect/);
 const failed=profileHarness({respond:path=>path==='/api/users?limit=5'?{status:500}:{user:{id:'member',fullName:'Ana Silva'}}});failed.run('profile');await flush();
 assert.equal(failed.document.getElementById('pfName').textContent,'Ana Silva');assert.equal(failed.document.getElementById('pfConnList').textContent,'');
});
test('profile failure messages follow the chosen language without retrying the failed request',async()=>{
 const h=profileHarness({respond:()=>({status:404,error:'missing'})});h.run('profile');await flush();const initial=h.document.getElementById('pfRole').textContent;h.api.apply('pt');assert.notEqual(h.document.getElementById('pfRole').textContent,initial);assert.equal(h.document.getElementById('pfRole').textContent,h.api.t('p.notFoundWhy'));assert.deepEqual(h.requests,['/api/auth/me','/api/users?limit=5']);
});

test('profile sharing identifies the displayed member even on the current-member page',async()=>{
 for(const url of ['https://nodal.test/profile.html','https://nodal.test/profile.html?id=member&lang=pt#details']){
  const h=profileHarness({url});let copied;
  h.context.navigator={clipboard:{writeText:async value=>{copied=value;}}};
  h.run('profile');await flush();
  const share=h.document.getElementById('pfBtns').querySelectorAll('button').find(b=>b.textContent===h.api.t('p.copy'));
  await share.listeners.click();
  assert.equal(copied,'https://nodal.test/profile.html?id=member');
 }
});
test('profile sharing offers the same member URL when clipboard access fails',async()=>{
 const h=profileHarness();h.context.navigator={clipboard:{writeText:async()=>{throw new Error('denied');}}};
 h.run('profile');await flush();
 const share=h.document.getElementById('pfBtns').querySelectorAll('button').find(b=>b.textContent===h.api.t('p.copy'));
 await share.listeners.click();
 assert.equal(share.textContent,'https://nodal.test/profile.html?id=member');
});
test('expired profile access preserves the requested member and language through sign-in',async()=>{
 const h=profileHarness({url:'https://nodal.test/profile.html?id=other&lang=pt',saved:'pt',respond:()=>({status:401})});let destination;
 let redirects=0;h.location.assign=value=>{destination=value;redirects++;};h.run('profile');await flush();assert.equal(redirects,1,'a signed-out visitor is sent to sign-in once');
 assert.equal(new URL(destination,h.location).searchParams.get('next'),'/profile.html?id=other&lang=pt');
});

test('an open dashboard profile dialog translates its labels while preserving typed fields and checked topics',async()=>{
 const ids=['userDialog','userForm','userBtn','ucName','ucCity','ucCityOptions','ucRole','ucTopics','ucError','ucTitle','ucSub','ucSubmit'];
 const nodes=ids.map(id=>node(id)),dialog=nodes[0];dialog.showModal=()=>{dialog.open=true;};
 const h=harness({url:'https://nodal.test/dashboard.html',nodes,respond:()=>({user:{id:'member',fullName:'Ana',title:'Planner',city:'Lima',topics:[{name:'Mobility',level:2}],partC:{}}})});h.run('dashboard');await flush();h.document.getElementById('userBtn').listeners.click();
 const name=h.document.getElementById('ucName'),city=h.document.getElementById('ucCity'),topics=h.document.getElementById('ucTopics');name.value='Unsaved name';city.value='Unsent city';const topic=topics.children[1].children[0];topic.checked=true;
 h.api.apply('pt');assert.equal(h.document.getElementById('ucTitle').textContent,'Edite seu perfil');assert.equal(h.document.getElementById('ucSubmit').textContent,h.api.t('d.uc.submitSave'));assert.equal(name.value,'Unsaved name');assert.equal(city.value,'Unsent city');assert.equal(topic.checked,true);assert.equal(topics.children[1].children[0],topic);assert.equal(dialog.open,true);assert.deepEqual(h.requests,['/api/auth/me']);
});

test('a previous-language catalog response cannot paint during the new-language debounce',async()=>{
 const input=node('searchInput'),pop=node('searchPop'),chips=node('searchChips'),chip=node('chip');chip.dataset.scope='Projects';chip.className='chip is-on';chips.append(chip);chips.querySelector=()=>chip;input.value='metro';
 const replies=[];const h=harness({url:'https://nodal.test/dashboard.html',nodes:[input,pop,chips],respond:path=>path.startsWith('/api/catalog')?new Promise(resolve=>replies.push(resolve)):{user:{id:'member',fullName:'Ana',title:'Planner',city:'Lima',topics:[],partC:{}}}});
 let timerId=0;const timers=new Map();h.context.setTimeout=fn=>{timers.set(++timerId,fn);return timerId;};h.context.clearTimeout=id=>timers.delete(id);h.context.AbortController=AbortController;
 const fireTimer=()=>{const [id,fn]=timers.entries().next().value;timers.delete(id);return fn();};h.run('dashboard');await flush();input.listeners.input();const old=fireTimer();await flush();h.api.apply('pt');
 replies[0]({items:[{id:'project',title:'English project title',kind:'project'}]});await old;assert.doesNotMatch(pop.textContent,/English project title/);assert.equal(input.value,'metro');
 const current=fireTimer();await flush();replies[1]({items:[{id:'project',title:'Projeto em português',kind:'project'}]});await current;assert.match(pop.textContent,/Projeto em português/);assert.equal(h.requests.filter(path=>path.startsWith('/api/catalog')).length,2);
});


test('returning to the same profile reuses its authenticated card and unchanged People rows; changed directory data replaces only People', async()=>{
 const self={id:'actor',fullName:'Ana Silva',title:'Planner'};
 let revision='1', people=[{id:'p1',name:'Beto Quispe',role:'Architect'}];
 const h=profileHarness({respond:()=>({users:people})});
 const fetch=h.context.fetch;
 h.context.fetch=async path=>({...await fetch(path),headers:{get:name=>name==='X-Nodal-Directory-Revision'?revision:null}});
 h.context.window.nodalMemberSession=Promise.resolve({user:self});
 h.run('profile');await flush();
 assert.deepEqual(h.requests,['/api/users?limit=5']);
 const list=h.document.getElementById('pfConnList'), buttons=h.document.getElementById('pfBtns');
 const row=list.children.at(-1), edit=buttons.children[0], resume=h.context.window.nodalProfile.resume;
 assert.equal(await resume(self,revision),true);
 assert.equal(list.children.at(-1),row);assert.equal(buttons.children[0],edit);
 assert.deepEqual(h.requests,['/api/users?limit=5']);
 assert.equal(await resume({...self,fullName:'Ana Torres'},revision),true);
 assert.equal(h.document.getElementById('pfName').textContent,'Ana Torres');
 assert.equal(list.children.at(-1),row);
 revision='2';people=[];
 assert.equal(await resume({...self,fullName:'Ana Torres'},revision),true);
 assert.doesNotMatch(list.textContent,/Beto Quispe/);
 assert.deepEqual(h.requests,['/api/users?limit=5','/api/users?limit=5']);
 assert.equal(await resume({id:'new-account'},revision),false);
 assert.equal(h.requests.length,2);
});

test('a peer card requires current visibility before reuse and cannot change into a different account’s self card', async()=>{
 const viewer={id:'actor',fullName:'Viewer'}, peer={id:'peer',fullName:'Peer'};
 let visible=true;
 const h=profileHarness({url:'https://nodal.test/profile.html?id=peer',respond:path=>{
  if(path==='/api/users?limit=5')return {users:[]};
  return visible?{user:peer,self:false}:{status:404};
 }});
 h.context.window.nodalMemberSession=Promise.resolve({user:viewer});
 h.run('profile');await flush();
 assert.equal(h.document.getElementById('pfName').textContent,'Peer');
 const resume=h.context.window.nodalProfile.resume;
 assert.equal(await resume(viewer,null),true);
 const n=h.requests.length;
 assert.equal(await resume(peer,null),false);assert.equal(h.requests.length,n);
 visible=false;
 await assert.rejects(resume(viewer,null),{status:404});
 assert.equal(h.requests.filter(path=>path==='/api/users/peer').length,3);
});
