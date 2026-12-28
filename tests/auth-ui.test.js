import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../web/scripts/auth.js',import.meta.url),'utf8');
function harness(reply=async()=>({ok:true,status:200,data:{user:{id:'u1'}}}),search='',storage=null,hash='',now=null,extra=[]){
 const nodes={},listeners=[],requests=[];let assigned='',timeout;
 for(const id of ['loginForm','signupForm','loginError','signupError','loginEmail','loginPassword','signupName','signupEmail','signupPassword','signupLink','paymentNext','loginPasswordToggle','signupPasswordToggle',...extra])nodes[id]={id,value:'',textContent:'',hidden:true,listeners:{},dataset:{},classes:new Set(),classList:{toggle(k,on){on?nodes[id].classes.add(k):nodes[id].classes.delete(k);}},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},addEventListener(k,f){this.listeners[k]=f;},focus(){this.focused=true;},select(){this.selected=true;}};
 for(const id of ['loginForm','signupForm']){nodes[id].button={disabled:true,textContent:'',dataset:{},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},focus(){this.focused=true;}};nodes[id].querySelector=()=>nodes[id].button;}
 nodes.authGrid={setAttribute(k,v){this[k]=v;}};
 const context={document:{getElementById:id=>nodes[id],querySelector:selector=>selector==='.auth-grid'?nodes.authGrid:null,body:{}},URL,URLSearchParams,Error,window:{addEventListener(type,fn){this[type]=fn;},nodalI18n:{lang:'en',onChange:f=>listeners.push(f)}},location:{origin:'https://nodal.test',pathname:'/login.html',search,hash,assign:path=>assigned=path},history:{calls:[],replaceState(state,title,url){this.calls.push(url);}},...(storage?{localStorage:storage}:{}),...(now?{Date:{now}}:{}),AbortSignal:{timeout:ms=>{timeout=ms;return{timeout:ms};}},fetch:async(path,options)=>{requests.push({path,options,body:JSON.parse(options.body)});const result=await reply(path,options);return{ok:result.ok,status:result.status,json:async()=>{if(result.jsonError)throw result.jsonError;return result.data;}};}};
 vm.createContext(context);vm.runInContext(source,context);
 const submit=id=>nodes[id].listeners.submit({preventDefault(){}});
 const valid=()=>{nodes.loginEmail.value='member@example.test';nodes.loginPassword.value='password123';nodes.signupName.value='Test Member';nodes.signupEmail.value='new@example.test';nodes.signupPassword.value='newpassword123';};
 return{nodes,requests,submit,valid,context,assigned:()=>assigned,timeout:()=>timeout,lang:value=>{context.window.nodalI18n.lang=value;nodes.loginForm.button.textContent='main i18n sign-in label';nodes.signupForm.button.textContent='main i18n create label';listeners.forEach(f=>f());}};
}
test('sign-in and signup become usable only after their submit handlers are installed',()=>{
 const h=harness();
 for(const id of ['loginForm','signupForm']){
  assert.equal(typeof h.nodes[id].listeners.submit,'function');
  assert.equal(h.nodes[id].button.disabled,false);
 }
 assert.equal(h.requests.length,0);
});
test('login validates email and required password locally with translated field feedback',async()=>{
 const h=harness();h.lang('pt');await h.submit('loginForm');assert.equal(h.requests.length,0);assert.match(h.nodes.loginError.textContent,/e-mail válido/);assert.equal(h.nodes.loginEmail['aria-invalid'],'true');assert.equal(h.nodes.loginEmail.focused,true);
 h.nodes.loginEmail.value='member@example.test';await h.submit('loginForm');assert.equal(h.requests.length,0);assert.match(h.nodes.loginError.textContent,/senha/);assert.equal(h.nodes.loginPassword['aria-invalid'],'true');assert.equal(h.nodes.loginEmail['aria-invalid'],undefined);
});
test('signup validates name, email and server password limits before requests',async()=>{
 const h=harness();h.valid();h.nodes.signupName.value=' A ';await h.submit('signupForm');assert.equal(h.requests.length,0);assert.match(h.nodes.signupError.textContent,/at least 2/);
 h.nodes.signupName.value='Member';h.nodes.signupEmail.value='invalid';await h.submit('signupForm');assert.equal(h.requests.length,0);
 // The provider counts UTF-8 bytes (at most 72): 37 accented letters are 74 bytes, a 19-emoji password is 76.
 h.nodes.signupEmail.value='new@example.test';for(const password of ['short','x'.repeat(73),'é'.repeat(37),'\u{1F600}'.repeat(19)]){h.nodes.signupPassword.value=password;await h.submit('signupForm');assert.equal(h.requests.length,0);assert.match(h.nodes.signupError.textContent,/8.72/);}
 h.nodes.signupPassword.value='x'.repeat(72);await h.submit('signupForm');assert.equal(h.requests.length,1);
 const accented=harness();accented.valid();accented.nodes.signupPassword.value='é'.repeat(36);await accented.submit('signupForm');assert.equal(accented.requests.length,1);
});
test('login permits existing short passwords and preserves password bytes and safe return query',async()=>{
 const h=harness(undefined,'?next=%2Fcourse.html%3Fid%3Dc1%26module%3Dm1');h.valid();h.nodes.loginEmail.value=' member@example.test ';h.nodes.loginPassword.value=' a ';await h.submit('loginForm');assert.equal(h.requests[0].body.email,'member@example.test');assert.equal(h.requests[0].body.password,' a ');assert.equal(h.assigned(),'/course.html?id=c1&module=m1');
});
test('the signup request carries the language visible at submit time', async () => {
  for (const language of ['en', 'es', 'pt']) {
    const h = harness(undefined, '', null, '#signupForm');
    h.valid();
    h.lang(language);
    await h.submit('signupForm');
    assert.equal(h.requests[0].path, '/api/auth/signup');
    assert.equal(h.requests[0].body.language, language);
  }
  const h = harness();
  h.valid();
  await h.submit('loginForm');
  assert.deepEqual(h.requests[0].body, {email:'member@example.test', password:'password123'});
});
test('API errors are localized and visible messages update on a language change without another request',async()=>{
 const h=harness(async()=>({ok:false,status:401,data:{error:'invalid email or password'}}));h.valid();h.lang('pt');await h.submit('loginForm');assert.match(h.nodes.loginError.textContent,/E-mail ou senha/);h.lang('es');assert.match(h.nodes.loginError.textContent,/Correo o contraseña/);assert.equal(h.requests.length,1);assert.equal(h.nodes.loginForm.button.disabled,false);
});
test('confirmation and signup failures remain localizable without leaking provider errors',async()=>{
 const h=harness(async()=>({ok:true,status:202,data:{requiresEmailConfirmation:true}}));h.valid();await h.submit('signupForm');assert.equal(h.assigned(),'');h.lang('pt');assert.match(h.nodes.signupError.textContent,/confirme sua conta/);assert.equal(h.nodes.signupForm.button.disabled,false);
 const failed=harness(async()=>({ok:false,status:502,data:{error:'PRIVATE PROVIDER DETAIL'}}));failed.valid();failed.lang('es');await failed.submit('signupForm');assert.doesNotMatch(failed.nodes.signupError.textContent,/PRIVATE/);assert.match(failed.nodes.signupError.textContent,/crear la cuenta/);
});
test('timeout and offline errors re-enable submission, retain inputs and localize retry feedback',async()=>{
 for(const name of ['TimeoutError','TypeError']){const h=harness(async()=>{throw Object.assign(new Error('sensitive network internals'),{name});});h.valid();h.lang('es');await h.submit('loginForm');assert.equal(h.timeout(),45000);assert.equal(h.nodes.loginForm.button.disabled,false);assert.equal(h.nodes.loginForm['aria-busy'],'false');assert.equal(h.nodes.loginPassword.value,'password123');assert.doesNotMatch(h.nodes.loginError.textContent,/sensitive/);assert.match(h.nodes.loginError.textContent,/conexión|tardó/);}
});
test('pending submissions ignore duplicate submit and busy labels follow language changes',async()=>{
 let resolve;const h=harness(()=>new Promise(r=>{resolve=r;}));h.valid();const first=h.submit('loginForm');await h.submit('loginForm');assert.equal(h.requests.length,1);assert.equal(h.nodes.loginForm['aria-busy'],'true');h.lang('pt');assert.equal(h.nodes.loginForm.button.textContent,'Entrando…');resolve({ok:false,status:429,data:{error:'too many authentication attempts'}});await first;assert.equal(h.nodes.loginForm.button.disabled,false);assert.equal(h.nodes.loginForm.button.textContent,'Entrar');assert.match(h.nodes.loginError.textContent,/Muitas tentativas/);
});
test('return-path guards retain same-origin navigation and reject external and malformed destinations',async()=>{
 for(const next of ['https://attacker.test','//attacker.test','/\\attacker.test','/\nattacker.test','/.//attacker.test/x','/%2e//attacker.test','/x/..//attacker.test','/..//attacker.test','/./%2e/.//attacker.test']){const h=harness(undefined,'?next='+encodeURIComponent(next));h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'/dashboard.html');}
});
test('email-confirmation requirement maps separately from forbidden requests',async()=>{
 const h=harness(async()=>({ok:false,status:403,data:{error:'Confirm your email before signing in.'}}));h.valid();h.lang('pt');await h.submit('loginForm');assert.match(h.nodes.loginError.textContent,/Confirme seu e-mail/);assert.equal(h.assigned(),'');
});

test('HTML error responses retain HTTP-specific login and signup guidance',async()=>{
 const cases=[
  [429,'loginForm',/Muitas tentativas/],
  [429,'signupForm',/Muitas tentativas/],
  [403,'loginForm',/Recarregue esta página/],
  [503,'loginForm',/temporariamente indisponível/],
  [503,'signupForm',/Não foi possível criar a conta/],
 ];
 for(const [status,form,expected] of cases){
  const h=harness(async()=>({ok:false,status,jsonError:new SyntaxError('Unexpected token <')}));h.valid();h.lang('pt');
  await h.submit(form);
  assert.match(h.nodes[form==='loginForm'?'loginError':'signupError'].textContent,expected);
  assert.equal(h.nodes[form].button.disabled,false);assert.equal(h.assigned(),'');
  assert.equal(h.nodes.loginPassword.value,'password123');
 }
});

test('unreadable successful authentication responses never redirect and permit retry',async()=>{
 for(const jsonError of [new SyntaxError('Truncated body'),Object.assign(new Error('Timeout'),{name:'TimeoutError'})]){
  const h=harness(async()=>({ok:true,status:200,jsonError}));h.valid();h.lang('pt');await h.submit('loginForm');
  assert.equal(h.assigned(),'');assert.equal(h.nodes.loginForm.button.disabled,false);
  assert.match(h.nodes.loginError.textContent,jsonError.name==='TimeoutError'?/demorou demais/:/Conexão interrompida/);
 }
});

test('real API status variants map to specific feedback and malformed success never redirects',async()=>{
 const cases=[
  [429,'Confirmation email is temporarily unavailable. Please try again later.','signupForm',/correo de confirmación/],
  [429,'too many authentication attempts','loginForm',/Demasiados intentos/],
  [403,'cross-origin request rejected','loginForm',/Recarga esta página/],
  [409,'signup could not be completed','signupForm',/crear la cuenta/],
  [502,'provider unreachable','loginForm',/temporalmente/],
 ];
 for(const [status,error,form,expected] of cases){const h=harness(async()=>({ok:false,status,data:{error}}));h.valid();h.lang('es');await h.submit(form);assert.match(h.nodes[form==='loginForm'?'loginError':'signupError'].textContent,expected);assert.equal(h.nodes[form].button.disabled,false);assert.equal(h.assigned(),'');}
 const h=harness(async()=>({ok:true,status:200,data:{}}));h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'');assert.equal(h.nodes.loginForm.button.disabled,false);
});
test('sign-in and signup still send their request where AbortSignal has no timeout (Safari before 16, every iOS 15 browser)',async()=>{
 for(const form of ['loginForm','signupForm']){const h=harness();h.context.AbortSignal={};h.valid();await h.submit(form);assert.equal(h.requests.length,1,form);assert.equal(h.requests[0].options.signal,undefined);assert.match(h.assigned(),/^\/[a-z]+\.html$/,'the account opens as usual');}
});

// A tiny localStorage: the login page remembers where a sign-in should return to.
const memoryStorage=(entries={})=>({data:{...entries},getItem(k){return k in this.data?this.data[k]:null;},setItem(k,v){this.data[k]=String(v);},removeItem(k){delete this.data[k];}});
test('provider callback fields never enter sign-in history or the saved return, including after a checkout detour', async () => {
  const storage = memoryStorage();
  const path = '/payments.html?apply=1&access_token=sample&refresh_token=sample#apply';
  const search = '?next=' + encodeURIComponent(path) + '&lang=es&token_hash=sample&access_token=sample';
  const h = harness(undefined, search, storage, '#provider_token=sample');
  const expected = '/payments.html?apply=1#apply';
  assert.deepEqual(h.context.history.calls, ['/login.html?next=' + encodeURIComponent(expected) + '&lang=es']);
  assert.equal(JSON.parse(storage.getItem('nodal.returnTo')).path, expected);
  h.valid();
  await h.submit('loginForm');
  assert.equal(h.assigned(), expected);

  const old = memoryStorage({'nodal.returnTo': JSON.stringify({path:'/profile.html?id=1#token_hash=sample',at:Date.now()})});
  const back = harness(undefined, '', old);
  assert.equal(JSON.parse(old.getItem('nodal.returnTo')).path, '/profile.html?id=1');
  back.valid();
  await back.submit('loginForm');
  assert.equal(back.assigned(), '/profile.html?id=1');
});
test('a sign-in without a destination opens the member console, not the course pilot',async()=>{
 const h=harness();h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'/dashboard.html');
});
test('a destination survives a detour through password recovery or email confirmation on the same device',async()=>{
 const storage=memoryStorage(),checkin='/fiiu-checkin.html?a=day0-lab&c=AbCdEfGhIjKlMnOpQrStUv';
 // The scan opens sign-in with its own return; the person goes to "Forgot password?" instead of signing in.
 harness(undefined,'?next='+encodeURIComponent(checkin),storage);
 // Back from the email link, sign-in opens without a next and still returns to the check-in, once.
 // The one-minute screen code is not kept: back at the check-in, the page shows the confirmation or asks for the code.
 const back=harness(undefined,'',storage);back.valid();await back.submit('loginForm');assert.equal(back.assigned(),'/fiiu-checkin.html?a=day0-lab');
 assert.equal(storage.getItem('nodal.returnTo'),null,'a used return is forgotten');
 const later=harness(undefined,'',storage);later.valid();await later.submit('loginForm');assert.equal(later.assigned(),'/dashboard.html');
});
test('a remembered destination is ignored when it is old, foreign or malformed, and an explicit next always wins',async()=>{
 const old=JSON.stringify({path:'/fiiu-checkin.html?a=day0-lab',at:Date.now()-31*60000});
 for(const value of [old,JSON.stringify({path:'https://attacker.test/x',at:Date.now()}),JSON.stringify({path:'//attacker.test',at:Date.now()}),'not json']){
  const h=harness(undefined,'',memoryStorage({'nodal.returnTo':value}));h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'/dashboard.html',value);
 }
 const fresh=memoryStorage({'nodal.returnTo':JSON.stringify({path:'/fiiu-checkin.html?a=day0-lab',at:Date.now()})});
 const h=harness(undefined,'?next=%2Fopportunities.html',fresh);h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'/opportunities.html');
 // Storage that throws (private mode, blocked site data) never blocks sign-in.
 const broken={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');},removeItem(){throw Error('blocked');}};
 const b=harness(undefined,'?next=%2Ffiiu.html',broken);b.valid();await b.submit('loginForm');assert.equal(b.assigned(),'/fiiu.html');
});
test('a remembered check-in never carries its one-minute code, so a later sign-in cannot check anyone in by itself',async()=>{
 const storage=memoryStorage(),checkin='/fiiu-checkin.html?a=day0-lab&c=AbCdEfGhIjKlMnOpQrStUv';
 const first=harness(undefined,'?next='+encodeURIComponent(checkin),storage);first.valid();
 assert.equal(JSON.parse(storage.getItem('nodal.returnTo')).path,'/fiiu-checkin.html?a=day0-lab');
 await first.submit('loginForm');assert.equal(first.assigned(),checkin,'signing in straight away still finishes the scan');
 storage.setItem('nodal.returnTo',JSON.stringify({path:checkin,at:Date.now()}));
 const later=harness(undefined,'',storage);later.valid();await later.submit('loginForm');assert.equal(later.assigned(),'/fiiu-checkin.html?a=day0-lab');
});
test('check-in aliases also keep the one-time screen code only for the immediate sign-in', async () => {
  for (const alias of ['/checkin', '/fiiu-checkin', '/fiiu-checkin.htm', '/FIIU-CHECKIN.HTML/']) {
    const storage = memoryStorage();
    const scan = alias + '?a=day0-lab&c=ABC123';
    const h = harness(undefined, '?next=' + encodeURIComponent(scan), storage);
    assert.equal(JSON.parse(storage.getItem('nodal.returnTo')).path, alias + '?a=day0-lab');
    assert.deepEqual(h.context.history.calls, ['/login.html?next=' + encodeURIComponent(alias + '?a=day0-lab')]);
    h.valid();
    await h.submit('loginForm');
    assert.equal(h.assigned(), scan);
  }
});
test('a remembered destination stamped in the future is ignored, so a wrong phone clock cannot keep it alive',async()=>{
 for(const at of [Date.now()+5*60000,'soon',null]){
  const h=harness(undefined,'',memoryStorage({'nodal.returnTo':JSON.stringify({path:'/fiiu.html',at})}));h.valid();await h.submit('loginForm');assert.equal(h.assigned(),'/dashboard.html',String(at));
 }
});
test('a confirmation link’s session tokens are removed from the address bar at once, and other pages keep their address',()=>{
 for(const [hash,expected,es,ok] of [['#access_token=a.b.c&refresh_token=r&type=signup',/Email confirmed/,/Correo confirmado/,true],['#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid',/expired or was already used/,/venció o ya se usó/,false]]){
  const h=harness(undefined,'?next=%2Ffiiu.html',null,hash);assert.deepEqual(h.context.history.calls,['/login.html?next=%2Ffiiu.html'],hash);
  // The person learns what the link did instead of landing on an unchanged sign-in form.
  assert.equal(h.nodes.loginError.hidden,false,hash);assert.match(h.nodes.loginError.textContent,expected);assert.equal(h.nodes.loginError.classes.has('is-ok'),ok);
  assert.equal(h.nodes.loginEmail.focused,true);assert.equal(h.nodes.loginEmail['aria-invalid'],undefined);
  h.lang('es');assert.match(h.nodes.loginError.textContent,es);
 }
 const plain=harness(undefined,'',null,'#signup');assert.deepEqual(plain.context.history.calls,[]);assert.equal(plain.nodes.loginError.hidden,true);
 // A recovery or invitation fragment is not a signup confirmation.
 assert.equal(harness(undefined,'',null,'#access_token=a.b.c&type=recovery').nodes.loginError.hidden,true);
});
/* The link is PKCE now: it comes back as ?code= (worth nothing, its verifier was never kept), or with the error in the
   query and the fragment. Either way the outcome shows, the link's parameters leave the address, and next= stays. */
test('a PKCE confirmation link reads as confirmed or expired, and leaves only next= in the address',async()=>{
 const now=()=>Date.parse('2026-10-29T12:00:00Z');
 const confirmed=harness(undefined,'?next=%2Ffiiu.html&code=0b6f6d8e-1c1a-4c2e-9d5e-2f0e1f7a9b3c',null,'',now);
 assert.deepEqual(confirmed.context.history.calls,['/login.html?next=%2Ffiiu.html']);
 assert.equal(confirmed.nodes.loginError.hidden,false);assert.match(confirmed.nodes.loginError.textContent,/^Email confirmed\./);assert.equal(confirmed.nodes.loginError.classes.has('is-ok'),true);
 assert.equal(confirmed.nodes.loginEmail.focused,true);
 confirmed.lang('es');assert.match(confirmed.nodes.loginError.textContent,/^Correo confirmado\./);
 confirmed.valid();await confirmed.submit('loginForm');assert.equal(confirmed.assigned(),'/fiiu.html','the sign-in that follows still returns where it was asked to');
 const bare=harness(undefined,'?code=0b6f6d8e-1c1a-4c2e-9d5e-2f0e1f7a9b3c',null,'',now);assert.deepEqual(bare.context.history.calls,['/login.html']);assert.match(bare.nodes.loginError.textContent,/^Email confirmed\./);
 const error='error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
 for(const [search,hash,left] of [['?'+error,'#'+error,'/login.html'],['?next=%2Ffiiu.html&'+error,'#'+error,'/login.html?next=%2Ffiiu.html'],['?error_code=otp_expired&next=%2Ffiiu.html','','/login.html?next=%2Ffiiu.html'],['?code=x&'+error,'','/login.html']]){
  const h=harness(undefined,search,null,hash,now);assert.deepEqual(h.context.history.calls,[left],search);
  assert.match(h.nodes.loginError.textContent,/expired or was already used/,search);assert.equal(h.nodes.loginError.classes.has('is-ok'),false,search);
  h.lang('pt');assert.match(h.nodes.loginError.textContent,/expirou ou já foi usado/,search);
 }
 // A sign-in page without a link's parameters keeps its address, fragment included, and shows nothing.
 for(const [search,hash] of [['?next=%2Ffiiu.html',''],['?next=%2Ffiiu.html','#signupForm'],['?lang=es','']]){const h=harness(undefined,search,null,hash,now);assert.deepEqual(h.context.history.calls,[],search+hash);assert.equal(h.nodes.loginError.hidden,true,search+hash);}
});
test('a successful signup reads as good news, fills sign-in, and a quick second tap sends no second email',async()=>{
 const h=harness(async()=>({ok:true,status:202,data:{requiresEmailConfirmation:true}}));h.valid();h.nodes.loginEmail.value='';h.lang('es');
 await h.submit('signupForm');assert.equal(h.requests.length,1);assert.match(h.nodes.signupError.textContent,/Revisa tu correo/);assert.equal(h.nodes.signupError.classes.has('is-ok'),true);
 assert.equal(h.nodes.loginEmail.value,'new@example.test','the sign-in form is ready for after the email');assert.equal(h.nodes.signupForm.button.disabled,false);
 h.nodes.signupEmail.value=' NEW@example.test ';await h.submit('signupForm');assert.equal(h.requests.length,1,'the provider cooldown is not hit');assert.match(h.nodes.signupError.textContent,/Revisa tu correo/);assert.equal(h.nodes.signupError.hidden,false);
 // After a minute the same address really asks for another email; an error then shows as an error.
 h.context.Date={now:()=>Date.now()+61000};await h.submit('signupForm');assert.equal(h.requests.length,2);
 const typed=harness(async()=>({ok:true,status:202,data:{requiresEmailConfirmation:true}}));typed.valid();await typed.submit('signupForm');assert.equal(typed.nodes.loginEmail.value,'member@example.test','a typed sign-in email is kept');
 typed.nodes.signupEmail.value='other@example.test';await typed.submit('signupForm');assert.equal(typed.requests.length,2,'another address is sent at once');
 const failing=harness(async(path,options)=>JSON.parse(options.body).email==='new@example.test'?{ok:true,status:202,data:{requiresEmailConfirmation:true}}:{ok:false,status:429,data:{error:'too many authentication attempts'}});failing.valid();
 await failing.submit('signupForm');assert.equal(failing.nodes.signupError.classes.has('is-ok'),true);failing.nodes.signupEmail.value='late@example.test';await failing.submit('signupForm');assert.match(failing.nodes.signupError.textContent,/Too many attempts/);assert.equal(failing.nodes.signupError.classes.has('is-ok'),false);
});
test('signing in before confirming explains how to get a new confirmation link',async()=>{
 const h=harness(async()=>({ok:false,status:403,data:{error:'Confirm your email before signing in.'}}));h.valid();h.lang('es');await h.submit('loginForm');
 assert.match(h.nodes.loginError.textContent,/Confirma tu correo/);assert.match(h.nodes.loginError.textContent,/Crear cuenta con el mismo correo y contraseña/);assert.equal(h.nodes.loginError.classes.has('is-ok'),false);
});
test('registration and sign-in each show one form and links switch without losing checkout', async () => {
 const html=readFileSync(new URL('../web/pages/login.html',import.meta.url),'utf8');
 assert.match(html,/id="signupLink" href="#signupForm"/);
 assert.match(html,/href="#loginForm" data-recovery-text="alreadyMember"/);
 const h=harness(undefined,'?next=%2Fpayments.html');
 assert.equal(h.nodes.paymentNext.hidden,false);
 assert.equal(h.nodes.loginForm.hidden,false);
 assert.equal(h.nodes.signupForm.hidden,true);
 h.nodes.loginEmail.value='member@example.test';
 h.context.location.hash='#signupForm';
 h.context.window.hashchange();
 assert.equal(h.nodes.loginForm.hidden,true);
 assert.equal(h.nodes.signupForm.hidden,false);
 assert.equal(h.nodes.signupName.focused,true);
 assert.equal(h.nodes.signupEmail.value,'member@example.test');
 h.lang('es');
 assert.equal(h.context.document.title,'Crear cuenta · NODAL');
 h.context.location.hash='#loginForm';
 h.context.window.hashchange();
 assert.equal(h.nodes.loginForm.hidden,false);
 assert.equal(h.nodes.signupForm.hidden,true);
 assert.equal(h.nodes.loginEmail.focused,true);
 h.valid();
 await h.submit('loginForm');
 assert.equal(h.assigned(), '/payments.html');
});

test('free registration opens directly and a confirmation email returns to sign-in for checkout', async () => {
 const storage=memoryStorage();
 const free=harness(undefined,'?next=/dashboard.html',null,'#signupForm');
 assert.equal(free.nodes.signupForm.hidden,false);
 assert.equal(free.nodes.paymentNext.hidden,true);
 free.valid();
 await free.submit('signupForm');
 assert.equal(free.assigned(),'/dashboard.html');
 const signup=harness(async()=>({ok:true,status:202,data:{requiresEmailConfirmation:true}}),
   '?next=%2Fpayments.html',storage,'#signupForm');
 signup.valid();
 await signup.submit('signupForm');
 assert.equal(signup.nodes.signupError.hidden,false);
 const confirmed=harness(undefined,'?code=example',storage);
 assert.equal(confirmed.nodes.loginForm.hidden,false);
 assert.equal(confirmed.nodes.signupForm.hidden,true);
 assert.equal(confirmed.nodes.paymentNext.hidden,false);
 assert.equal(confirmed.nodes.loginEmail.focused,true);
 assert.deepEqual(harness(undefined,'?code=example',storage,'#signupForm').context.history.calls,['/login.html']);
 confirmed.valid();
 await confirmed.submit('loginForm');
 assert.equal(confirmed.assigned(),'/payments.html');
});

/* Activating "Entrar" disables it while the request runs, and a disabled button loses focus to the page. After a
   refusal the person goes back to what needs fixing: the password, selected, when it was wrong; the button otherwise,
   so a keyboard does not restart from the skip link. */
test('after a refused sign-in, focus returns to the password to retype or to the button, never the top of the page',async()=>{
 const h=harness(async()=>({ok:false,status:401,data:{error:'invalid email or password'}}));h.valid();h.context.document.activeElement=h.context.document.body;h.lang('es');
 await h.submit('loginForm');
 assert.match(h.nodes.loginError.textContent,/Correo o contraseña incorrectos/);
 assert.equal(h.nodes.loginPassword.focused,true);assert.equal(h.nodes.loginPassword.selected,true);assert.equal(h.nodes.loginPassword['aria-invalid'],'true');
 assert.equal(h.nodes.loginForm.button.focused,undefined);
 for(const reply of [async()=>({ok:false,status:429,data:{error:'too many authentication attempts'}}),async()=>{throw new TypeError('Failed to fetch');},async()=>({ok:false,status:503,data:{}})]){
  const other=harness(reply);other.valid();other.context.document.activeElement=other.context.document.body;await other.submit('loginForm');
  assert.equal(other.nodes.loginForm.button.focused,true);assert.equal(other.nodes.loginForm.button.disabled,false);
  assert.equal(other.nodes.loginPassword.focused,undefined);assert.equal(other.nodes.loginPassword['aria-invalid'],undefined);assert.equal(other.nodes.loginEmail['aria-invalid'],undefined);
 }
 // Enter from the password field never loses focus; the page leaves it there.
 const typed=harness(async()=>({ok:false,status:429,data:{error:'too many authentication attempts'}}));typed.valid();typed.context.document.activeElement=typed.nodes.loginPassword;
 await typed.submit('loginForm');assert.equal(typed.nodes.loginForm.button.focused,undefined);
 // A field the server refuses at signup gets the focus and the error state.
 const signup=harness(async()=>({ok:false,status:400,data:{error:'valid email is required'}}));signup.valid();signup.context.document.activeElement=signup.context.document.body;
 await signup.submit('signupForm');assert.equal(signup.nodes.signupEmail.focused,true);assert.equal(signup.nodes.signupEmail['aria-invalid'],'true');assert.equal(signup.nodes.signupForm.button.focused,undefined);
});
/* The status line is hidden while a request is sent and shown again with the answer, and a live region that reappears
   may not be announced. An answer about one field is read with that field, which focus goes to and which the line
   describes; any other answer (the confirmation email, a limit, a lost connection) is read with the button focus returns
   to, which the line describes until the next try. */
test('an answer about no one field is read with the button focus returns to',async()=>{
 const h=harness(async()=>({ok:true,status:202,data:{requiresEmailConfirmation:true}}));h.valid();h.context.document.activeElement=h.context.document.body;
 await h.submit('signupForm');const button=h.nodes.signupForm.button;
 assert.match(h.nodes.signupError.textContent,/Check your email and confirm your account/);assert.equal(button.focused,true);assert.equal(button['aria-describedby'],'signupError');
 // The next try starts without it; a field the form refuses is read with that field instead.
 h.nodes.signupEmail.value='invalid';await h.submit('signupForm');assert.equal(button['aria-describedby'],undefined);assert.equal(h.nodes.signupEmail['aria-invalid'],'true');
 for(const reply of [async()=>({ok:false,status:429,data:{error:'too many authentication attempts'}}),async()=>{throw new TypeError('Failed to fetch');},async()=>({ok:false,status:503,data:{}})]){
  const login=harness(reply);login.valid();login.context.document.activeElement=login.context.document.body;await login.submit('loginForm');
  assert.equal(login.nodes.loginForm.button['aria-describedby'],'loginError');assert.equal(login.nodes.loginForm.button.focused,true);
 }
 const wrong=harness(async()=>({ok:false,status:401,data:{error:'invalid email or password'}}));wrong.valid();await wrong.submit('loginForm');
 assert.equal(wrong.nodes.loginForm.button['aria-describedby'],undefined,'a wrong password is read with the password field');assert.equal(wrong.nodes.loginPassword.focused,true);
});
test('the region around the sign-in forms is named in the page language',()=>{
 const h=harness();assert.equal(h.nodes.authGrid['aria-label'],'Sign-in forms');
 h.lang('es');assert.equal(h.nodes.authGrid['aria-label'],'Formularios de acceso');
 h.lang('pt');assert.equal(h.nodes.authGrid['aria-label'],'Formulários de acesso');
});
test('the eye in a password field shows what was typed, is named in the page language, and hides it again before sending',async()=>{
 const h=harness();h.valid();const field=h.nodes.loginPassword,eye=h.nodes.loginPasswordToggle;field.type='password';
 assert.equal(eye['aria-label'],'Show password');assert.equal(h.requests.length,0,'looking at a password sends nothing');
 eye.listeners.click();assert.equal(field.type,'text');assert.equal(eye['aria-pressed'],'true');
 eye.listeners.click();assert.equal(field.type,'password');assert.equal(eye['aria-pressed'],'false');
 h.lang('es');assert.equal(eye['aria-label'],'Mostrar contraseña');h.lang('pt');assert.equal(h.nodes.signupPasswordToggle['aria-label'],'Mostrar senha');
 eye.listeners.click();assert.equal(field.type,'text');
 await h.submit('loginForm');assert.equal(field.type,'password','a password is not left readable while it is sent');assert.equal(eye['aria-pressed'],'false');
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].body.password,'password123');
});
/* Sign-in with Google. The server answers a sign-in that did not end in a session with its own marker (google=), never
   with the provider's fields, which this page reads as an expired or a confirmed email link. */
test('a Google sign-in that did not end in a session says so in the page language, and the marker leaves the address',()=>{
 for(const [marker,en,es,pt] of [['failed',/Google could not be completed/,/No se pudo completar el acceso con Google/,/Não foi possível concluir o acesso com o Google/],['cancelled',/Google was cancelled/,/Se canceló el acceso con Google/,/O acesso com o Google foi cancelado/],['unavailable',/Google is temporarily unavailable/,/Google no está disponible temporalmente/,/Google está temporariamente indisponível/],['rate',/Too many attempts/,/Demasiados intentos/,/Muitas tentativas/]]){
  const h=harness(undefined,'?google='+marker+'&next=%2Ffiiu.html&lang=pt');
  assert.equal(h.nodes.loginError.hidden,false,marker);assert.match(h.nodes.loginError.textContent,en,marker);assert.equal(h.nodes.loginError.classes.has('is-ok'),false);
  assert.equal(h.nodes.loginForm.hidden,false);assert.equal(h.nodes.signupForm.hidden,true);assert.equal(h.nodes.loginEmail.focused,true);
  assert.deepEqual(h.context.history.calls,['/login.html?next=%2Ffiiu.html&lang=pt'],'the marker goes, the destination stays');
  h.lang('es');assert.match(h.nodes.loginError.textContent,es,marker);h.lang('pt');assert.match(h.nodes.loginError.textContent,pt,marker);
 }
 // The provider's own fields never come with it; if they did, the server's marker would still decide what is said.
 const mixed=harness(undefined,'?google=failed&error=access_denied&code=abc');assert.match(mixed.nodes.loginError.textContent,/Google could not be completed/);assert.deepEqual(mixed.context.history.calls,['/login.html']);
 // It opens the sign-in form even when the address asked for the other one.
 const signup=harness(undefined,'?google=cancelled',null,'#signupForm');assert.equal(signup.nodes.loginForm.hidden,false);assert.equal(signup.nodes.signupForm.hidden,true);
 const unknown=harness(undefined,'?google=whatever');assert.equal(unknown.nodes.loginError.hidden,true);assert.deepEqual(unknown.context.history.calls,['/login.html']);
 // A value that names something every object has is still only an unknown value: the page keeps working.
 for(const odd of ['constructor','toString','__proto__','hasOwnProperty']){const h=harness(undefined,'?google='+odd,null,'',null,['loginGoogle']);assert.equal(h.nodes.loginError.hidden,true,odd);h.lang('pt');assert.equal(h.nodes.loginGoogle.href,'/api/auth/google?next=%2Fdashboard.html&lang=pt',odd);}
});
test('"Continue with Google" leaves with the destination and the page language, never a check-in code, and forgets the remembered return',()=>{
 const removed=[];const storage={getItem:()=>null,setItem(){},removeItem:key=>removed.push(key)};
 const h=harness(undefined,'?next='+encodeURIComponent('/fiiu-checkin.html?c=123456&day=2'),storage,'',null,['loginGoogle','signupGoogle']);
 const expected='/api/auth/google?next='+encodeURIComponent('/fiiu-checkin.html?day=2')+'&lang=en';
 assert.equal(h.nodes.loginGoogle.href,expected,'the one-minute code does not survive the trip through Google');assert.equal(h.nodes.signupGoogle.href,expected);
 h.lang('pt');assert.equal(h.nodes.loginGoogle.href,expected.replace('lang=en','lang=pt'));assert.equal(h.nodes.signupGoogle.href,expected.replace('lang=en','lang=pt'));
 removed.length=0;h.nodes.signupGoogle.listeners.click();assert.deepEqual(removed,['nodal.returnTo'],'a sign-in that succeeds never comes back here to forget it');
 assert.equal(h.requests.length,0,'the link is a navigation: this page sends nothing');
 // No destination asked for: the member console, as after a password sign-in. A return remembered on this device is used.
 assert.equal(harness(undefined,'',null,'',null,['loginGoogle']).nodes.loginGoogle.href,'/api/auth/google?next=%2Fdashboard.html&lang=en');
 const saved={getItem:()=>JSON.stringify({path:'/courses.html',at:Date.now()}),setItem(){},removeItem(){}};
 assert.equal(harness(undefined,'',saved,'',null,['loginGoogle']).nodes.loginGoogle.href,'/api/auth/google?next=%2Fcourses.html&lang=en');
 // An unsafe destination never reaches the link.
 assert.equal(harness(undefined,'?next=//attacker.example',null,'',null,['loginGoogle']).nodes.loginGoogle.href,'/api/auth/google?next=%2Fdashboard.html&lang=en');
});
test('the sign-in buttons use the page font, not the browser default for buttons',()=>{
 const css=readFileSync(new URL('../web/styles/auth.css',import.meta.url),'utf8');
 const rule=css.match(/\.auth-page \.auth-card \.btn \{([^}]*)\}/);assert.ok(rule,'the auth card button rule');
 assert.match(rule[1],/font-family:\s*inherit/);
});
// The FIIU's check-ins are closed, so a confirmed email no longer tells anyone to scan a festival screen again.
test('a confirmed email says only to sign in, with nothing about checking in at the FIIU',()=>{
 const h=harness(undefined,'?code=0b6f6d8e-1c1a-4c2e-9d5e-2f0e1f7a9b3c',null,'');
 assert.equal(h.nodes.loginError.textContent,'Email confirmed. Sign in to continue.');
 h.lang('es');assert.equal(h.nodes.loginError.textContent,'Correo confirmado. Inicia sesión para continuar.');
 h.lang('pt');assert.equal(h.nodes.loginError.textContent,'E-mail confirmado. Entre para continuar.');
 assert.equal(h.nodes.loginError.classes.has('is-ok'),true);
});
// GoTrue rolls a sign-up back when its confirmation email cannot be sent: no account exists, so "sign in" would be wrong.
// The FIIU is over, so it no longer points to the festival's registration desk.
test('a sign-up whose confirmation email could not be sent says so, and never to sign in',async()=>{
 for(const [lang,expected] of [['en',/^We could not send the confirmation email right now\. Try again in a few minutes\.$/],['es',/^No pudimos enviar el correo de confirmación en este momento\. Inténtalo de nuevo en unos minutos\.$/],['pt',/^Não foi possível enviar o e-mail de confirmação agora\. Tente novamente em alguns minutos\.$/]]){
  const h=harness(async()=>({ok:false,status:503,data:{error:'Confirmation email is temporarily unavailable. Please try again later.'}}));h.valid();h.lang(lang);
  await h.submit('signupForm');assert.match(h.nodes.signupError.textContent,expected,lang);
  assert.doesNotMatch(h.nodes.signupError.textContent,/sign in|inicia sesión|entre\b/i,lang);assert.equal(h.nodes.signupError.classes.has('is-ok'),false);
  assert.equal(h.nodes.signupForm.button.disabled,false);assert.equal(h.assigned(),'');
 }
});
// Audit 22 Oct, A2: the provider's own refusals at sign-up reach the page as the field to fix, not "sign in instead".
test('a sign-up the provider refuses for a weak password or an invalid address says which, in the page language',async()=>{
 for(const [lang,expected] of [['en',/^Choose a stronger password: make it longer and avoid common passwords\.$/],['es',/^Elige una contraseña más segura: que sea más larga y no una contraseña común\.$/],['pt',/^Escolha uma senha mais forte: mais longa e que não seja uma senha comum\.$/]]){
  const h=harness(async()=>({ok:false,status:400,data:{error:'password is too weak',code:'weak_password'}}));h.valid();h.context.document.activeElement=h.context.document.body;h.lang(lang);
  await h.submit('signupForm');assert.equal(h.requests.length,1);assert.match(h.nodes.signupError.textContent,expected,lang);
  assert.doesNotMatch(h.nodes.signupError.textContent,/sign in|inicia sesión|entre\b/i,lang);
  assert.equal(h.nodes.signupPassword.focused,true);assert.equal(h.nodes.signupPassword['aria-invalid'],'true');assert.equal(h.nodes.signupForm.button.disabled,false);assert.equal(h.assigned(),'');
 }
 // The code alone is enough; the English sentence is only a fallback for an older server.
 const coded=harness(async()=>({ok:false,status:400,data:{code:'weak_password'}}));coded.valid();await coded.submit('signupForm');assert.match(coded.nodes.signupError.textContent,/stronger password/);
 // An address the provider refuses reads as the address to fix.
 const address=harness(async()=>({ok:false,status:400,data:{error:'valid email is required'}}));address.valid();address.lang('pt');await address.submit('signupForm');
 assert.equal(address.nodes.signupError.textContent,'Digite um e-mail válido.');assert.equal(address.nodes.signupEmail['aria-invalid'],'true');
});
