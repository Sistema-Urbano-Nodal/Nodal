import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=name=>readFileSync(new URL('../../web/scripts/'+name+'.js',import.meta.url),'utf8');
export const descendants=node=>node.children.flatMap(child=>[child,...descendants(child)]);
export class Node {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.listeners={};this.value='';this.textContent='';this.disabled=false;this.hidden=false;this.classList={toggle(){}};}
 append(...nodes){for(const node of nodes){if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node);node.parent=this;this.children.push(node);}}
 prepend(...nodes){this.append(...nodes);this.children=[...nodes,...this.children.filter(node=>!nodes.includes(node))];}
 replaceChildren(...nodes){for(const child of this.children)child.parent=null;this.children=[];this.append(...nodes);}
 replaceWith(node){const parent=this.parent;if(parent){node.parent=parent;parent.children.splice(parent.children.indexOf(this),1,node);this.parent=null;}}
 // The chat page inserts a row before a later one and removes a deleted one in place, so focus and the composer are never re-parented.
 before(...nodes){const parent=this.parent;if(!parent)return;for(const node of nodes){if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node);node.parent=parent;parent.children.splice(parent.children.indexOf(this),0,node);}}
 after(...nodes){const parent=this.parent;if(!parent)return;for(const node of nodes){if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node);node.parent=parent;}parent.children.splice(parent.children.indexOf(this)+1,0,...nodes);}
 remove(){if(this.parent){this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;}}
 setAttribute(key,value){this[key]=value;}
 getAttribute(key){return this[key]??null;}
 removeAttribute(key){delete this[key];}
 addEventListener(key,listener){this.listeners[key]=listener;}
 querySelectorAll(selector){return descendants(this).filter(node=>selector.split(',').some(part=>part.startsWith('.')?node.className?.split(' ').includes(part.slice(1)):part==='[data-fiiu-text]'?node.dataset.fiiuText:part==='[data-fiiu-date]'?node.dataset.fiiuDate:part==='[data-fiiu-range]'?node.dataset.fiiuRange:part==='[data-fiiu-time]'?node.dataset.fiiuTime:node.tagName===part));}
 querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
 get elements(){return Object.fromEntries(descendants(this).filter(node=>node.name).map(node=>[node.name,node]));}
 focus(){this.focused=true;}
 setCustomValidity(message){this.validationMessage=message;}
 reportValidity(){return [this,...descendants(this)].filter(node=>!node.disabled).every(node=>!node.validationMessage&&(!node.required||(node.type==='checkbox'?node.checked:Boolean(node.value))));}
 // Each call is recorded with its options, so a test can see what a page brought into view.
 scrollIntoView(options){(this.scrolls??=[]).push(options);}
 // Full screen goes through the harness that owns the document (see createFiiuHarness).
 requestFullscreen(){return Node.fullscreen?Node.fullscreen(this):Promise.resolve();}
}
class FormData {
 constructor(form){this.values=descendants(form).filter(node=>['input','select','textarea'].includes(node.tagName)&&node.name&&!node.disabled&&(node.type!=='checkbox'||node.checked)).map(node=>[node.name,node.value]);}
 [Symbol.iterator](){return this.values[Symbol.iterator]();}
 get(name){return this.values.find(([key])=>key===name)?.[1]??null;}
 getAll(name){return this.values.filter(([key])=>key===name).map(([,value])=>value);}
}
export const flush=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));};
export const key=(node,name)=>descendants(node).find(child=>child.dataset.fiiuText===name);
export const field=(node,name)=>descendants(node).find(child=>child.name===name);
export const content=node=>[node.textContent,...node.children.map(content)].join(' ');
// context adds or replaces globals of the page (for example a Date frozen at a festival hour, or a browser without AbortSignal.timeout).
// search and pathname are the page address; location.assign, history.replaceState and history.pushState are recorded (assigned, replaced, pushed) and
// the last two update location.search; back() goes to the previous pushed address and fires popstate, as a browser's Back does.
// document listeners (visibilitychange, fullscreenchange) run through fire(); visible() fires visibilitychange; wake-lock requests are recorded in locks.
// window listeners (beforeunload) are kept in windowListeners by type.
// respond answers {status, data} (or the data alone); headers (by lower-case name) and an html body in place of JSON stand in for a page the host serves.
export async function createFiiuHarness(respond,{page='fiiu',context={},search='',pathname='/'+page+'.html'}={}){
 const body=new Node('body'),root=new Node(),message=new Node(),requests=[],languageListeners=[],timers=[],assigned=[],replaced=[],pushed=[],trail=[],locks=[],documentListeners={},windowListeners={};body.append(root,message);let reloads=0;
 const fire=type=>Promise.all((documentListeners[type]||[]).map(listener=>listener({type})));
 const document={body,visibilityState:'visible',fullscreenEnabled:true,fullscreenElement:null,documentElement:{lang:'en'},getElementById:id=>['fiiuRoot','fiiuAdminRoot','fiiuCheckinRoot','fiiuQrRoot','fiiuTalkRoot'].includes(id)?root:message,createElement:tag=>new Node(tag),createElementNS:(namespace,tag)=>Object.assign(new Node(tag),{namespaceURI:namespace}),createTextNode:value=>Object.assign(new Node('text'),{textContent:value}),querySelectorAll:selector=>body.querySelectorAll(selector),querySelector:selector=>body.querySelector(selector),
  addEventListener:(type,listener)=>{(documentListeners[type]??=[]).push(listener);},exitFullscreen:async()=>{document.fullscreenElement=null;await fire('fullscreenchange');}};
 Node.fullscreen=async node=>{document.fullscreenElement=node;await fire('fullscreenchange');};
 const location={hash:'',search,pathname,reload(){reloads++;},assign(url){assigned.push(url);}};
 const sentinel=()=>({released:false,release(){this.released=true;return Promise.resolve();},addEventListener(){}});
 const ctx={document,FormData,Intl,Date,Error,AbortSignal,URL,URLSearchParams,atob,location,
  setInterval:(callback,delay)=>timers.push({callback,delay}),clearInterval:id=>{if(timers[id-1])timers[id-1].cleared=true;},
  history:{replaceState(state,title,url){replaced.push(url);location.search=url.includes('?')?url.slice(url.indexOf('?')):'';},pushState(state,title,url){trail.push(location.search);pushed.push(url);location.search=url.includes('?')?url.slice(url.indexOf('?')):'';}},
  navigator:{wakeLock:{request:async type=>{const lock=sentinel();locks.push({type,lock});return lock;}}},
  window:{confirm:()=>true,nodalI18n:{lang:'en',onChange:listener=>languageListeners.push(listener)},addEventListener:(type,listener)=>{(windowListeners[type]??=[]).push(listener);}},fetch:async(path,options={})=>{
  const request={path,method:options.method||'GET',body:options.body?JSON.parse(options.body):undefined};requests.push(request);const result=await respond(request);
  return{ok:!result.status||result.status<400,status:result.status||200,headers:{get:name=>result.headers?.[name.toLowerCase()]??null},json:async()=>typeof result.html==='string'?JSON.parse(result.html):result.data??result};
 }};
 vm.createContext(Object.assign(ctx,context));for(const name of ['fiiu-ui',page])vm.runInContext(source(name),ctx);await flush();
 const back=()=>{location.search=trail.pop()??location.search;return Promise.all((windowListeners.popstate||[]).map(listener=>listener({type:'popstate'})));};
 return{body,root,message,requests,ctx,timers,assigned,replaced,pushed,back,locks,fire,windowListeners,tickTimers:()=>Promise.all(timers.filter(timer=>!timer.cleared).map(timer=>timer.callback())),visible:value=>{document.visibilityState=value?'visible':'hidden';return fire('visibilitychange');},reloads:()=>reloads,lang:lang=>{ctx.window.nodalI18n.lang=lang;languageListeners.forEach(listener=>listener());}};
}
