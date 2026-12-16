import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSupabaseRepository } from '../server/supabase.js';
import { createApp } from '../server/server.js';

const env = { NEXT_PUBLIC_SUPABASE_URL:'https://project.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'public-test-key', SUPABASE_SECRET_KEY:'server-test-key', PUBLIC_BASE_URL:'https://nodal.example', NODE_ENV:'production' };
const userId='00000000-0000-0000-0000-000000000001';
const response=(body,status=200)=>new Response(body===null?null:JSON.stringify(body),{status});
function provider({method='recovery',expired=false,wrongOwner=false,recoverStatus=200,updateStatus=200,logoutStatus=204,tokenFailures=[]}={}) {
  const calls=[];let challenge,used=false;const failures=[...tokenFailures];
  const now=Math.floor(Date.now()/1000);
  const claims={sub:wrongOwner?'different-user':userId,iss:env.NEXT_PUBLIC_SUPABASE_URL+'/auth/v1',aud:'authenticated',exp:now+(expired?-1:3600),amr:[{method,timestamp:now}]};
  const token=['header',Buffer.from(JSON.stringify(claims)).toString('base64url'),'provider-signature'].join('.');
  const fetchImpl=async(raw,options)=>{
    const url=new URL(raw),body=options.body?JSON.parse(options.body):null;
    calls.push({url,options,body});
    if(url.pathname==='/auth/v1/recover'){challenge=body.code_challenge;return response(recoverStatus===200?{}:{msg:'private provider detail'},recoverStatus);}
    if(url.pathname==='/auth/v1/token'){
      assert.equal(url.searchParams.get('grant_type'),'pkce');
      const failure=failures.shift();if(failure==='network')throw new TypeError('fetch failed');if(failure)return response({msg:'provider down'},failure);
      if(used||body.auth_code!=='one-use-code'||createHash('sha256').update(body.code_verifier).digest('base64url')!==challenge)return response({msg:'bad code'},400);
      used=true;return response({access_token:token,refresh_token:'never-expose-refresh',user:{id:userId},expires_in:3600});
    }
    if(url.pathname==='/auth/v1/user'&&options.method==='PUT'){
      assert.equal(options.headers.Authorization,'Bearer '+token);return response(updateStatus===200?{id:userId}:{error_code:'weak_password',msg:'private strength detail'},updateStatus);
    }
    if(url.pathname==='/auth/v1/logout')return response(logoutStatus===204?null:{msg:'private logout error'},logoutStatus);
    throw new Error('Unexpected provider call '+url.pathname);
  };
  return {calls,repo:createSupabaseRepository({env,fetchImpl}),token};
}
const req=cookie=>({headers:{cookie}});
async function request(p){const result=await p.repo.requestPasswordRecovery({email:'member@example.test'});return result.cookies[0].split(';')[0];}

test('recovery request pins redirect and uses separate HttpOnly PKCE cookie without exposing a verifier',async()=>{
  const p=provider();const result=await p.repo.requestPasswordRecovery({email:'member@example.test',redirectTo:'https://attacker.test'});
  assert.equal(result.status,202);assert.deepEqual(Object.keys(result).sort(),['cookies','status']);
  assert.match(result.cookies[0],/^nodal_recovery=/);assert.match(result.cookies[0],/HttpOnly/);assert.match(result.cookies[0],/Secure/);assert.match(result.cookies[0],/SameSite=Lax/);
  assert.equal(p.calls[0].url.searchParams.get('redirect_to'),'https://nodal.example/reset-password.html');
  assert.equal(p.calls[0].body.code_challenge_method,'s256');assert.equal(p.calls[0].body.code_challenge.length,43);
  assert.equal(p.calls[0].options.headers.apikey,'public-test-key');assert.ok(p.calls[0].options.signal);
});
test('recovery completion consumes provider code once, updates only its owner and globally revokes sessions',async()=>{
  const p=provider(),cookie=await request(p);
  const result=await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password',userId:'victim'});
  assert.equal(result.status,200);assert.equal(result.passwordChanged,true);
  assert.ok(result.cookies.every(c=>c.includes('Max-Age=0')));assert.equal(result.cookies.length,3);
  const update=p.calls.find(c=>c.options.method==='PUT');assert.deepEqual(update.body,{password:'a-new-password'});
  assert.equal(p.calls.at(-1).url.searchParams.get('scope'),'global');
  assert.equal((await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'other-password'})).status,400);
  assert.equal(p.calls.filter(c=>c.options.method==='PUT').length,1);
  assert.doesNotMatch(JSON.stringify(result),/provider-signature|never-expose-refresh/);
});
// An outage on the code exchange used to answer recovery_invalid and drop the verifier cookie, burning a link that was never spent.
test('a provider outage or lost answer on the code exchange keeps the link for a retry, while a refused code ends it',async()=>{
  for(const failure of ['network',503,429]){
    const p=provider({tokenFailures:[failure]}),cookie=await request(p);
    const first=await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'});
    assert.equal(first.status,503,String(failure));assert.equal(first.code,'recovery_unavailable');assert.deepEqual(first.cookies,[],'the verifier cookie stays');
    assert.equal(p.calls.some(c=>c.options.method==='PUT'),false);
    const retry=await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'});
    assert.equal(retry.status,200,String(failure));assert.equal(retry.passwordChanged,true);
  }
  const p=provider(),cookie=await request(p);
  const refused=await p.repo.completePasswordRecovery({req:req(cookie),code:'another-code',password:'a-new-password'});
  assert.equal(refused.status,400);assert.equal(refused.code,'recovery_invalid');assert.match(refused.cookies[0],/^nodal_recovery=;.*Max-Age=0/);
});
test('ordinary auth, wrong owner and expired provider tokens never authorize recovery updates',async()=>{
  for(const options of[{method:'password'},{method:'magiclink'},{wrongOwner:true},{expired:true}]){
    const p=provider(options),cookie=await request(p);
    assert.equal((await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'})).status,400);
    assert.equal(p.calls.some(c=>c.options.method==='PUT'),false);
  }
});
test('missing or tampered recovery cookie and invalid passwords cannot consume the code',async()=>{
  const p=provider(),cookie=await request(p);
  for(const args of[{req:req(''),password:'a-new-password'},{req:req(cookie+'tampered'),password:'a-new-password'},{req:req(cookie),password:'short'},{req:req(cookie),password:'x'.repeat(161)}]){
    assert.equal((await p.repo.completePasswordRecovery({...args,code:'one-use-code'})).status,400);
  }
  assert.equal(p.calls.length,1);
});
test('provider recovery responses never expose account existence or provider messages',async()=>{
  for(const status of[200,400,404,422,429]){
    const p=provider({recoverStatus:status});assert.equal((await p.repo.requestPasswordRecovery({email:'absent@example.test'})).status,202);
  }
  const p=provider({recoverStatus:500});const result=await p.repo.requestPasswordRecovery({email:'member@example.test'});assert.equal(result.status,503);assert.doesNotMatch(JSON.stringify(result),/private provider/);
});
test('provider cooldown retains the browser verifier and signed state expires server-side',async()=>{
  const p=provider({recoverStatus:429}),cookie=await request(p);
  const next=await p.repo.requestPasswordRecovery({email:'member@example.test',req:req(cookie)});
  assert.equal(next.cookies[0].split('.')[0],cookie.split('.')[0]);assert.equal(p.calls[0].body.code_challenge,p.calls[1].body.code_challenge);
  const verifier=cookie.split('=')[1].split('.')[0],value=verifier+'.'+(Date.now()-3600_001);
  const signature=createHmac('sha256',env.SUPABASE_SECRET_KEY).update('nodal-password-recovery:'+value).digest('base64url');
  assert.equal((await p.repo.completePasswordRecovery({req:req('nodal_recovery='+value+'.'+signature),code:'one-use-code',password:'new-password'})).status,400);
  assert.equal(p.calls.length,2);
});
test('missing or unsafe recovery base URL fails closed before calling the provider',async()=>{
  for(const origin of['','http://nodal.example','https://user:password@nodal.example']){
    let calls=0;const repository=createSupabaseRepository({env:{...env,PUBLIC_BASE_URL:origin},fetchImpl:async()=>{calls++;throw Error('must not call');}});
    assert.equal((await repository.requestPasswordRecovery({email:'member@example.test'})).status,503);assert.equal(calls,0);
  }
});
test('a renewed email gets a fresh server expiry while retaining the verifier for prior cooldown links',async()=>{
  const originalNow=Date.now,started=originalNow(),verifier='a'.repeat(43),value=verifier+'.'+started;
  const signature=createHmac('sha256',env.SUPABASE_SECRET_KEY).update('nodal-password-recovery:'+value).digest('base64url');
  try {
    Date.now=()=>started+55*60_000;
    const p=provider();
    const renewed=await p.repo.requestPasswordRecovery({email:'member@example.test',req:req('nodal_recovery='+value+'.'+signature)});
    const cookie=renewed.cookies[0].split(';')[0];
    assert.equal(cookie.split('.')[1],String(Date.now()));
    Date.now=()=>started+61*60_000;
    assert.equal((await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'})).status,200);
  } finally { Date.now=originalNow; }
});
test('password policy and post-update revocation failures have honest sanitized outcomes',async()=>{
  const p=provider({updateStatus:422}),cookie=await request(p);
  const failed=await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'});
  assert.equal(failed.status,400);assert.equal(failed.code,'recovery_password_rejected');assert.notEqual(failed.passwordChanged,true);
  const q=provider({logoutStatus:500}),otherCookie=await request(q);
  const partial=await q.repo.completePasswordRecovery({req:req(otherCookie),code:'one-use-code',password:'a-new-password'});
  assert.equal(partial.passwordChanged,true);assert.equal(partial.code,'recovery_changed');assert.ok(partial.cookies.every(c=>c.includes('Max-Age=0')));
});
async function boot(t,repository){const server=createApp({repository,courseStore:null});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());return 'http://127.0.0.1:'+server.address().port;}
const post=(base,path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
test('recovery API is anonymous, same-origin, rate limited by email, and ignores caller redirect and target',async t=>{
  const calls=[];const repository={resolveSession:async()=>({user:null,cookies:[]}),requestPasswordRecovery:async args=>{calls.push(args);return{status:202,cookies:['nodal_recovery=opaque; HttpOnly']};},completePasswordRecovery:async args=>{calls.push(args);return{status:200,passwordChanged:true,cookies:[]};}};
  const base=await boot(t,repository),path='/api/auth/recovery/request';
  assert.equal((await post(base,path,{email:'member@example.test'},{Origin:'https://attacker.test'})).status,403);
  const first=await post(base,path,{email:' Member@example.test ',redirectTo:'https://attacker.test'});assert.equal(first.status,202);assert.equal(calls[0].email,'member@example.test');assert.equal(calls[0].redirectTo,undefined);
  for(let i=0;i<4;i++)await post(base,path,{email:'member@example.test'});
  assert.equal(calls.length,3);
  const complete=await post(base,'/api/auth/recovery/complete',{code:'provider-code',password:'valid-password',userId:'victim'});assert.equal(complete.status,200);assert.equal(calls.at(-1).userId,undefined);
  const page=await fetch(base+'/reset-password.html');assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'no-store');assert.equal(page.headers.get('referrer-policy'),'no-referrer');
});

function ui(fetchImpl,{search='?code=one-use-code',hash=''}={}){
  const nodes=new Map();const node=id=>({id,attributes:{},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},value:'',dataset:{},hidden:false,disabled:false,textContent:'',listeners:{},addEventListener(k,fn){this.listeners[k]=fn;},focus(){this.focused=true;},checkValidity:()=>true,reportValidity(){},querySelector(){return nodes.get(id+'Button');}});
  for(const id of['recoveryLanguages','recoveryTitle','recoveryRequest','recoveryReset','recoveryMessage','recoveryEmail','recoveryPassword','recoveryConfirm','recoveryAnother','recoveryRequestButton','recoveryResetButton'])nodes.set(id,node(id));
  for(const id of ['recoveryRequestButton','recoveryResetButton'])nodes.get(id).disabled=true;
  let change;const history=[];const calls=[];
  const context={URLSearchParams,AbortSignal,fetch:async(path,options)=>{calls.push({path,options,body:JSON.parse(options.body)});return fetchImpl(path,options);},location:{search,hash},history:{replaceState(...args){history.push(args);}},document:{body:{dataset:{page:'password-recovery'}},getElementById:id=>nodes.get(id),querySelector:selector=>selector==='.recovery-languages'?nodes.get('recoveryLanguages'):null,querySelectorAll:selector=>selector==='[data-recovery-text]'?[...nodes.values()].filter(n=>n.dataset.recoveryText):[]}};
  context.window=context;context.nodalI18n={lang:'en',onChange(fn){change=fn;}};
  vm.runInNewContext(readFileSync(new URL('../web/scripts/recovery-i18n.js',import.meta.url),'utf8'),context);
  vm.runInNewContext(readFileSync(new URL('../web/scripts/password-recovery.js',import.meta.url),'utf8'),context);
  return {nodes,calls,history,context,lang(language){context.nodalI18n.lang=language;change();},submit(id){return nodes.get(id).listeners.submit({preventDefault(){}});}};
}
test('recovery forms enable submission once their handlers are ready without sending a request',()=>{
 const h=ui(async()=>response({ok:true}));
 for(const id of ['recoveryRequest','recoveryReset']){
  assert.equal(typeof h.nodes.get(id).listeners.submit,'function');
  assert.equal(h.nodes.get(id+'Button').disabled,false);
 }
 assert.equal(h.calls.length,0);
});
test('reset UI removes callback code immediately, waits for explicit submit and preserves passwords across language changes',async()=>{
  const h=ui(async()=>response({ok:true,passwordChanged:true}));
  assert.equal(h.calls.length,0);assert.equal(h.history[0][2],'/reset-password.html');assert.equal(h.nodes.get('recoveryRequest').hidden,true);
  assert.equal(h.nodes.get('recoveryTitle').textContent,'Choose a new password');assert.equal(h.nodes.get('recoveryAnother').hidden,false);
  assert.equal(h.context.document.title,'Choose a new password · NODAL');
  h.nodes.get('recoveryPassword').value='safe-new-password';h.nodes.get('recoveryConfirm').value='safe-new-password';
  h.lang('pt');assert.equal(h.nodes.get('recoveryPassword').value,'safe-new-password');assert.equal(h.nodes.get('recoveryLanguages').attributes['aria-label'],'Idioma');
  await h.submit('recoveryReset');assert.deepEqual(h.calls[0].body,{code:'one-use-code',password:'safe-new-password'});
  assert.equal(h.nodes.get('recoveryPassword').value,'');assert.match(h.nodes.get('recoveryMessage').textContent,/Sua senha foi alterada/);
  assert.equal(h.nodes.get('recoveryTitle').textContent,'Senha atualizada');
  assert.equal(h.context.document.title,'Senha atualizada · NODAL');
  h.lang('es');assert.match(h.nodes.get('recoveryMessage').textContent,/Tu contraseña ha sido cambiada/);
});
test('reset UI blocks mismatched passwords and renders consumed-proof or ambiguous failures without a false success',async()=>{
  const h=ui(async()=>response({ok:false,code:'recovery_password_rejected'},400));
  h.nodes.get('recoveryPassword').value='safe-new-password';h.nodes.get('recoveryConfirm').value='other-password';await h.submit('recoveryReset');assert.equal(h.calls.length,0);
  assert.ok(h.nodes.get('recoveryConfirm').focused);assert.equal(h.nodes.get('recoveryConfirm').attributes['aria-invalid'],'true');
  h.nodes.get('recoveryConfirm').value='safe-new-password';await h.submit('recoveryReset');assert.equal(h.nodes.get('recoveryRequest').hidden,false);assert.match(h.nodes.get('recoveryMessage').textContent,/could not be accepted/);
  assert.equal(h.nodes.get('recoveryConfirm').attributes['aria-invalid'],undefined);
  // The server says recovery_uncertain only after the provider took the code, so that link is spent.
  const q=ui(async()=>response({code:'recovery_uncertain'},503));q.nodes.get('recoveryPassword').value=q.nodes.get('recoveryConfirm').value='safe-new-password';await q.submit('recoveryReset');assert.match(q.nodes.get('recoveryMessage').textContent,/could not confirm whether/);assert.equal(q.nodes.get('recoveryReset').hidden,true);
});
/* Venue Wi-Fi drops. A request that got no answer may never have reached NODAL, so the one-use code and the form stay
   and the person can simply try again. That is safe: the server answers recovery_invalid for a code already used, so a
   retry can never save a password twice; only then does the page let the link go. */
test('a dropped connection keeps the one-use code and the form, and says to check the connection',async()=>{
  const replies=[()=>{throw new TypeError('Failed to fetch');},()=>response({passwordChanged:true})];
  const h=ui(async()=>replies.shift()());h.lang('es');
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  await h.submit('recoveryReset');
  const message=h.nodes.get('recoveryMessage').textContent;
  assert.match(message,/No se pudo enviar la nueva contraseña\. Revisa tu conexión y vuelve a intentarlo\./);
  assert.match(message,/Si ya se guardó, inicia sesión con ella\./,'the first try might have arrived after all');
  assert.doesNotMatch(message,/no está disponible|Solicita otro/);
  assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryRequest').hidden,true);
  assert.equal(h.nodes.get('recoveryAnother').hidden,false);assert.equal(h.nodes.get('recoveryTitle').textContent,'Elige una nueva contraseña');
  assert.equal(h.nodes.get('recoveryPassword').value,'safe-new-password');assert.equal(h.nodes.get('recoveryPassword').disabled,false);
  assert.equal(h.nodes.get('recoveryResetButton').disabled,false);
  assert.equal(h.nodes.get('recoveryResetButton').focused,true,'focus comes back to the button that was disabled while sending');
  h.lang('pt');assert.match(h.nodes.get('recoveryMessage').textContent,/Verifique sua conexão/);
  await h.submit('recoveryReset');
  assert.equal(h.calls.length,2);assert.equal(h.calls[1].body.code,'one-use-code');
  assert.equal(h.nodes.get('recoveryReset').hidden,true);assert.match(h.nodes.get('recoveryMessage').textContent,/Sua senha foi alterada/);
});
test('after a lost answer, a link the server calls used reads as a password that may already be saved',async()=>{
  const replies=[()=>{throw new TypeError('Load failed');},()=>response({code:'recovery_invalid'},400)];
  const h=ui(async()=>replies.shift()());h.lang('es');
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  await h.submit('recoveryReset');await h.submit('recoveryReset');
  assert.equal(h.calls[1].body.code,'one-use-code');
  assert.match(h.nodes.get('recoveryMessage').textContent,/No pudimos confirmar si la contraseña se guardó\. Intenta iniciar sesión con la nueva contraseña/);
  assert.equal(h.nodes.get('recoveryReset').hidden,true);assert.equal(h.nodes.get('recoveryRequest').hidden,false);
  await h.submit('recoveryReset');assert.equal(h.calls.length,2,'the used code is gone');
  // Without an earlier lost answer the same reply still says the link is invalid.
  const fresh=ui(async()=>response({code:'recovery_invalid'},400));fresh.nodes.get('recoveryPassword').value=fresh.nodes.get('recoveryConfirm').value='safe-new-password';
  await fresh.submit('recoveryReset');assert.match(fresh.nodes.get('recoveryMessage').textContent,/invalid, expired, or already used/);
});
test('a timed-out or unreadable answer keeps the code too, without claiming nothing was sent',async()=>{
  for(const fail of [()=>{throw Object.assign(new Error('signal timed out'),{name:'TimeoutError'});},()=>new Response('<html>Bad gateway</html>',{status:502})]){
    const replies=[fail,()=>response({passwordChanged:true})];
    const h=ui(async()=>replies.shift()());
    h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
    await h.submit('recoveryReset');
    assert.match(h.nodes.get('recoveryMessage').textContent,/We could not confirm whether the password was saved\. Try again\. If it was already saved, sign in with the new password\./);
    assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryPassword').value,'safe-new-password');
    await h.submit('recoveryReset');assert.equal(h.calls[1].body.code,'one-use-code');assert.match(h.nodes.get('recoveryMessage').textContent,/Your password has been changed/);
  }
});
test('when the provider is down the page keeps the form and the code, so the same link works once it is back',async()=>{
  const replies=[()=>response({code:'recovery_unavailable'},503),()=>response({passwordChanged:true})];
  const h=ui(async()=>replies.shift()());
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  await h.submit('recoveryReset');
  assert.match(h.nodes.get('recoveryMessage').textContent,/temporarily unavailable/);
  assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryRequest').hidden,true);
  await h.submit('recoveryReset');assert.equal(h.calls[1].body.code,'one-use-code');assert.match(h.nodes.get('recoveryMessage').textContent,/Your password has been changed/);
});
// A live region that appears and gets its text in the same moment is often not read; one already on the page, empty, is.
test('the reset and invitation status line is on the page from the start, empty and taking no room, so the first answer is read too',()=>{
  for(const page of ['reset-password','accept-invitation']){
    const html=readFileSync(new URL(`../web/pages/${page}.html`,import.meta.url),'utf8');
    assert.match(html,/<p id="recoveryMessage" role="status" aria-live="polite"><\/p>/,page);
  }
  assert.match(readFileSync(new URL('../web/styles/recovery.css',import.meta.url),'utf8'),/#recoveryMessage:empty\{margin:0\}/);
  assert.doesNotMatch(readFileSync(new URL('../web/scripts/password-recovery.js',import.meta.url),'utf8'),/message\.hidden=true/,'emptied, never hidden');
});
test('the server refuses a recovery code a second time with recovery_invalid, which the page relies on to retry safely',async()=>{
  const p=provider(),cookie=await request(p);
  assert.equal((await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'})).passwordChanged,true);
  const again=await p.repo.completePasswordRecovery({req:req(cookie),code:'one-use-code',password:'a-new-password'});
  assert.equal(again.code,'recovery_invalid');assert.notEqual(again.passwordChanged,true);
});
/* When an answer ends the reset, the form that held focus disappears and focus would fall to the page, so a keyboard
   or screen-reader user is left nowhere. It goes to the heading, which now names what the page offers. */
test('when a server answer ends the reset, focus goes to the heading rather than the page',async()=>{
  const replies=[()=>{throw new TypeError('Failed to fetch');},()=>response({code:'recovery_invalid'},400)];
  const h=ui(async()=>replies.shift()());const title=h.nodes.get('recoveryTitle');
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  await h.submit('recoveryReset');assert.notEqual(title.focused,true,'a retry keeps focus on the button');
  // As in Chrome, focus still sits on the button the answer just hid until the browser moves it to the page.
  const button=h.nodes.get('recoveryResetButton');h.nodes.get('recoveryReset').contains=node=>node===button;h.context.document.activeElement=button;
  await h.submit('recoveryReset');
  assert.equal(h.nodes.get('recoveryReset').hidden,true);assert.equal(title.textContent,'Reset your password');
  assert.equal(title.tabIndex,-1);assert.equal(title.focused,true);
  const done=ui(async()=>response({passwordChanged:true}));done.nodes.get('recoveryPassword').value=done.nodes.get('recoveryConfirm').value='safe-new-password';
  await done.submit('recoveryReset');assert.equal(done.nodes.get('recoveryTitle').focused,true,'and after the password is saved');
});
// Once the password is saved no link is left to replace: "Request another link" would bring the request form back as
// if the change had not taken, so only "Back to sign in" stays.
test('a saved password leaves only the way back to sign in, not a request for another link',async()=>{
  for(const reply of [{passwordChanged:true},{passwordChanged:true,code:'recovery_changed'}]){
    const h=ui(async()=>response(reply));assert.equal(h.nodes.get('recoveryAnother').hidden,false,'offered while the link is in use');
    h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
    await h.submit('recoveryReset');
    assert.equal(h.nodes.get('recoveryTitle').textContent,'Password updated');assert.equal(h.nodes.get('recoveryAnother').hidden,true,JSON.stringify(reply));
  }
});
/* The message is a live region. Two lost answers in a row write the same words, which screen readers may not
   announce again, so the message empties while each request is sent and every answer arrives as new text. */
test('the message empties while a request is sent, so a repeated answer is announced again',async()=>{
  const seen=[];let h;
  const replies=[()=>{throw Object.assign(new Error('signal timed out'),{name:'TimeoutError'});},()=>new Response('<html>Bad gateway</html>',{status:502})];
  h=ui(async()=>{h.lang('es');seen.push(h.nodes.get('recoveryMessage').textContent);return replies.shift()();});
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  await h.submit('recoveryReset');const first=h.nodes.get('recoveryMessage').textContent;
  await h.submit('recoveryReset');
  assert.deepEqual(seen,['',''],'empty while sending, even when the language changes meanwhile');
  assert.equal(h.nodes.get('recoveryMessage').textContent,first);assert.match(first,/No pudimos confirmar si la contraseña se guardó/);
  const offline=[];let r;
  r=ui(async()=>{offline.push(r.nodes.get('recoveryMessage').textContent);throw new TypeError('Failed to fetch');},{search:''});
  r.nodes.get('recoveryEmail').value='member@example.test';await r.submit('recoveryRequest');await r.submit('recoveryRequest');
  assert.deepEqual(offline,['','']);assert.match(r.nodes.get('recoveryMessage').textContent,/check your connection/i);
});
test('requesting a link while offline says to check the connection, not that recovery is unavailable',async()=>{
  const h=ui(async()=>{throw new TypeError('Failed to fetch');},{search:''});h.nodes.get('recoveryEmail').value='member@example.test';h.lang('es');
  await h.submit('recoveryRequest');
  assert.match(h.nodes.get('recoveryMessage').textContent,/Revisa tu conexión y vuelve a intentarlo/);assert.doesNotMatch(h.nodes.get('recoveryMessage').textContent,/no está disponible/);
  assert.equal(h.nodes.get('recoveryEmail').value,'member@example.test');assert.equal(h.nodes.get('recoveryRequestButton').disabled,false);
  assert.equal(h.nodes.get('recoveryRequestButton').focused,true);
  // A server that answers that recovery is down is still believed.
  const down=ui(async()=>response({code:'recovery_unavailable'},503),{search:''});down.nodes.get('recoveryEmail').value='member@example.test';
  await down.submit('recoveryRequest');assert.match(down.nodes.get('recoveryMessage').textContent,/temporarily unavailable/);
});
test('recovery UI rejects fragment sessions and provides account-neutral trilingual request feedback',async()=>{
  const h=ui(async()=>response({ok:true},202),{search:'',hash:'#access_token=arbitrary&type=recovery'});
  assert.equal(h.nodes.get('recoveryReset').hidden,true);assert.equal(h.calls.length,0);assert.match(h.nodes.get('recoveryMessage').textContent,/invalid, expired/);
  assert.equal(h.nodes.get('recoveryAnother').hidden,true);assert.equal(h.nodes.get('recoveryTitle').textContent,'Reset your password');
  h.nodes.get('recoveryEmail').value='member@example.test';h.lang('pt');await h.submit('recoveryRequest');assert.deepEqual(h.calls[0].body,{email:'member@example.test'});assert.match(h.nodes.get('recoveryMessage').textContent,/Se houver uma conta/);
  for(const values of Object.values(h.context.nodalRecoveryI18n.rows))assert.ok(values.length===3&&values.every(v=>typeof v==='string'&&v.trim()));
  const html=readFileSync(new URL('../web/pages/reset-password.html',import.meta.url),'utf8');assert.match(html,/recovery\.css\?v=/);
  const css=readFileSync(new URL('../web/styles/recovery.css',import.meta.url),'utf8');assert.match(css,/\[hidden\]\{display:none!important\}/);
  const source=readFileSync(new URL('../web/scripts/password-recovery.js',import.meta.url),'utf8');assert.doesNotMatch(source,/localStorage|sessionStorage/);
});
test('recovery request ignores repeated pending submissions and permits retry after failure',async()=>{
  let finish;const h=ui(()=>new Promise(resolve=>{finish=resolve;}),{search:''});h.nodes.get('recoveryEmail').value='member@example.test';
  const pending=h.submit('recoveryRequest'),duplicate=h.submit('recoveryRequest');assert.equal(h.calls.length,1);
  assert.equal(h.nodes.get('recoveryRequest').attributes['aria-busy'],'true');assert.equal(h.nodes.get('recoveryEmail').disabled,true);
  finish(response({code:'recovery_unavailable'},503));await Promise.all([pending,duplicate]);
  assert.equal(h.nodes.get('recoveryRequestButton').disabled,false);assert.equal(h.nodes.get('recoveryEmail').disabled,false);assert.equal(h.nodes.get('recoveryEmail').value,'member@example.test');
  const retry=h.submit('recoveryRequest');assert.equal(h.calls.length,2);finish(response({ok:true},202));await retry;assert.match(h.nodes.get('recoveryMessage').textContent,/If an account uses/);
});
test('pending password reset guards its one-use code and prevents switching to another-link mode',async()=>{
  let finish;const h=ui(()=>new Promise(resolve=>{finish=resolve;}));h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
  const pending=h.submit('recoveryReset'),duplicate=h.submit('recoveryReset');assert.equal(h.calls.length,1);
  h.nodes.get('recoveryAnother').listeners.click();assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryAnother').disabled,true);assert.equal(h.nodes.get('recoveryPassword').disabled,true);
  finish(response({code:'recovery_rate'},429));await Promise.all([pending,duplicate]);
  assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryPassword').value,'safe-new-password');assert.equal(h.nodes.get('recoveryPassword').disabled,false);assert.equal(h.nodes.get('recoveryAnother').disabled,false);
  const retry=h.submit('recoveryReset');assert.equal(h.calls.length,2);assert.equal(h.calls[1].body.code,'one-use-code');finish(response({passwordChanged:true}));await retry;
  assert.equal(h.nodes.get('recoveryReset').hidden,true);assert.equal(h.nodes.get('recoveryPassword').value,'');assert.match(h.nodes.get('recoveryMessage').textContent,/Your password has been changed/);
});
test('recovery requests still run where AbortSignal has no timeout (Safari before 16, every iOS 15 browser)',async()=>{
  const h=ui(async()=>response({ok:true},202),{search:''});h.context.AbortSignal={};h.nodes.get('recoveryEmail').value='member@example.test';await h.submit('recoveryRequest');
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].options.signal,undefined);assert.match(h.nodes.get('recoveryMessage').textContent,/If an account uses this email/);
});
test('a weak new password leaves the reset form and unspent code available',async()=>{
  const h=ui(async()=>response({code:'recovery_password_weak'},400));
  h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='Password123';
  await h.submit('recoveryReset');
  assert.equal(h.nodes.get('recoveryReset').hidden,false);
  assert.match(h.nodes.get('recoveryMessage').textContent,/less common password/);
  h.lang('es');
  assert.match(h.nodes.get('recoveryMessage').textContent,/contraseña menos común/);
  await h.submit('recoveryReset');
  assert.equal(h.calls[1].body.code,'one-use-code');
});

test('reset UI refuses passwords over the provider limit of 72 UTF-8 bytes before spending the code',async()=>{
  for(const password of ['x'.repeat(73),'é'.repeat(37),'\u{1F600}'.repeat(19)]){
    const h=ui(async()=>response({ok:true,passwordChanged:true}));
    h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value=password;await h.submit('recoveryReset');
    assert.equal(h.calls.length,0);assert.match(h.nodes.get('recoveryMessage').textContent,/8.72/);
    assert.equal(h.nodes.get('recoveryPassword').attributes['aria-invalid'],'true');assert.ok(h.nodes.get('recoveryPassword').focused);
  }
  for(const password of ['x'.repeat(72),'é'.repeat(36)]){
    const h=ui(async()=>response({ok:true,passwordChanged:true}));
    h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value=password;await h.submit('recoveryReset');
    assert.equal(h.calls.length,1);
  }
  const html=readFileSync(new URL('../web/pages/reset-password.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/maxlength="160"/);assert.match(html,/id="recoveryPassword"[^>]*maxlength="72"/);
});
// Vercel's Security Checkpoint answers a flagged venue address with its own page; only a page load passes it.
test('a request stopped by the Vercel checkpoint or another non-JSON 403 says to reload the page, as sign-in does, or at the reset step to open the email link again',async()=>{
  const checkpoint=()=>new Response('<html>Vercel Security Checkpoint</html>',{status:403,headers:{'content-type':'text/html','x-vercel-mitigated':'challenge'}});
  const plain403=()=>new Response('<html>Forbidden</html>',{status:403,headers:{'content-type':'text/html'}});
  const mitigatedOther=()=>new Response('<html>Too many requests</html>',{status:429,headers:{'content-type':'text/html','x-vercel-mitigated':'deny'}});
  for(const answer of [checkpoint,plain403,mitigatedOther]){
    const h=ui(async()=>answer(),{search:''});h.nodes.get('recoveryEmail').value='member@example.test';
    await h.submit('recoveryRequest');assert.equal(h.nodes.get('recoveryMessage').textContent,'Reload this page and try again.');
    h.lang('es');assert.equal(h.nodes.get('recoveryMessage').textContent,'Recarga esta página e inténtalo de nuevo.');
    h.lang('pt');assert.equal(h.nodes.get('recoveryMessage').textContent,'Recarregue esta página e tente novamente.');
    assert.equal(h.nodes.get('recoveryEmail').value,'member@example.test');assert.equal(h.nodes.get('recoveryRequestButton').disabled,false);
  }
  // On the reset form the request never reached NODAL: no "may already be saved", and the form and code stay. The code
  // already left the address, so a reload would only show the request form: the page says to open the email link again
  // (audit 22 Oct, A4), whose page load passes the checkpoint.
  for(const answer of [checkpoint,plain403,()=>response({code:'recovery_forbidden'},403)]){
    const h=ui(async()=>answer());h.nodes.get('recoveryPassword').value=h.nodes.get('recoveryConfirm').value='safe-new-password';
    await h.submit('recoveryReset');assert.equal(h.nodes.get('recoveryMessage').textContent,'Open the link in your email again, in this same browser, and choose your password there. If it says the link expired, request a new one.');
    assert.doesNotMatch(h.nodes.get('recoveryMessage').textContent,/[Rr]eload/);
    h.lang('es');assert.equal(h.nodes.get('recoveryMessage').textContent,'Vuelve a abrir el enlace de tu correo, en este mismo navegador, y elige tu contraseña ahí. Si dice que el enlace venció, solicita otro.');
    h.lang('pt');assert.equal(h.nodes.get('recoveryMessage').textContent,'Abra de novo o link do seu e-mail, neste mesmo navegador, e escolha sua senha lá. Se ele disser que o link expirou, solicite outro.');
    assert.equal(h.nodes.get('recoveryReset').hidden,false);assert.equal(h.nodes.get('recoveryRequest').hidden,true);
  }
  // Any other unreadable answer keeps its wording.
  const gateway=ui(async()=>new Response('<html>Bad gateway</html>',{status:502}),{search:''});gateway.nodes.get('recoveryEmail').value='member@example.test';
  await gateway.submit('recoveryRequest');assert.match(gateway.nodes.get('recoveryMessage').textContent,/temporarily unavailable/);
});
