import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const script=readFileSync(new URL('../web/scripts/founder-admission.js',import.meta.url),'utf8');
const page=name=>readFileSync(new URL('../web/pages/'+name+'.html',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function mount(name,controller,language='en',signal=AbortSignal) {
  const documentSource=page(name);
  const nodes=new Map(), events=[];
  function node() {
    return {dataset:{},listeners:{},children:[],
      append(...items){this.children.push(...items);},
      replaceChildren(...items){this.children=items;},
      addEventListener(event,handler){this.listeners[event]=handler;},
      focus(){this.focused=true;},
      trigger(event){this.listeners[event]({preventDefault(){}});},
    };
  }
  const get=id=>{
    if(!documentSource.includes('id="'+id+'"')) return null;
    if(!nodes.has(id)) nodes.set(id,node());
    return nodes.get(id);
  };
  const root=get(name==='admin'?'founderAdmissionsDesk':'founderAdmission');
  const status=node();
  root.querySelector=()=>status;
  root.querySelectorAll=()=>[];
  const document={getElementById:get,createElement:()=>node(),documentElement:{lang:language}};
  const window={nodalI18n:{lang:language,onChange(){}},location:{search:'?apply=1',assign(url){this.target=url;}},dispatchEvent:event=>events.push(event.type),
    addEventListener(event,listener){this[event]=listener;}};
  const fetch=async(url,opts)=>{
    const [status,body]=await controller(url,opts.body?JSON.parse(opts.body):null);
    return Response.json(body,{status});
  };
  vm.runInNewContext(script,{document,window,fetch,Event,URLSearchParams,AbortSignal:signal});
  return {get,window,events,status};
}

test('invitation checks still work when the browser lacks AbortSignal.timeout',async()=>{
  let eligible=false;
  const ui=mount('payments',(_url,body)=>{
    if(body?.action==='verify') eligible=true;
    return [200,{open:true,eligible}];
  },'es',{});
  await tick();
  assert.equal(ui.get('verifyInvitation').hidden,false);
  ui.get('verifyInvitation').trigger('submit');
  await tick();
  assert.equal(ui.window.nodalFounderAdmission.eligible,true);
});

test('returning to checkout clears cached invitation access before checking the current session',async()=>{
  let response=[200,{open:true,eligible:true}];
  const ui=mount('payments',()=>response);
  await tick();
  assert.equal(ui.status.textContent,'Invitation verified.');
  ui.window.pageshow({persisted:false});
  assert.equal(ui.window.nodalFounderAdmission.eligible,true);
  response=[503,{}];
  ui.window.pageshow({persisted:true});
  assert.equal(ui.window.nodalFounderAdmission.eligible,false);
  await tick();
  assert.equal(ui.get('retryAdmission').hidden,false);
  assert.equal(ui.window.nodalFounderAdmission.eligible,false);
  response=[200,{open:true,eligible:false}];
  ui.get('retryAdmission').trigger('click');
  await tick();
  assert.equal(ui.get('verifyInvitation').hidden,false);
});

test('signing in again returns to the application after a session expires',async()=>{
  const ui=mount('payments',(_url,body)=>body?[401,{}]:[200,{open:true,eligible:false}]);
  await tick();
  ui.get('apply').trigger('submit');
  await tick();
  assert.equal(ui.window.location.target,'/login.html?next=%2Fpayments.html%3Fapply%3D1');
});

test('an active Founder sees their current membership instead of another invitation or application',async()=>{
  const ui=mount('payments',()=>[200,{open:true,activeMembership:true,eligible:false}],'es');
  await tick();
  assert.equal(ui.get('verifyInvitation').hidden,true);
  assert.equal(ui.get('apply').hidden,true);
  assert.equal(ui.get('founderApplyLink').hidden,true);
  assert.equal(ui.window.nodalFounderAdmission.activeMembership,true);
  assert.match(ui.status.textContent,/membresía.*activa/i);
});

test('Founder application opens after sign-in, retries a failed read and acknowledges the actual reviewed status',async()=>{
  let fail=true, application=null, eligible=false;
  const flow=mount('payments',(url,body)=>{
    assert.equal(url,'/api/membership/admission');
    if(!body && fail) {fail=false;return [503,{}];}
    if(body?.action==='apply') {assert.equal(body.reason,'Movilidad');application='pending';}
    if(body?.action==='verify'){
      if(body.code!=='VALID')return [403,{code:'invitation_invalid'}];
      eligible=true;
    }
    return [200,{open:true,application,eligible}];
  },'es');
  await tick();
  assert.equal(flow.get('retryAdmission').hidden,false);
  flow.get('retryAdmission').trigger('click');await tick();
  assert.equal(flow.get('apply').hidden,false);assert.equal(flow.get('applicationReason').focused,true);
  flow.get('applicationReason').value='Movilidad';flow.get('apply').trigger('submit');await tick();
  assert.equal(flow.status.textContent,'Tu postulación está en revisión.');assert.equal(flow.get('founderApplyLink').hidden,true);
  flow.get('invitationCode').value='WRONG';flow.get('verifyInvitation').trigger('submit');await tick();
  assert.match(flow.status.textContent,/invitación válida/);
  flow.get('invitationCode').value='VALID';flow.get('verifyInvitation').trigger('submit');await tick();
  assert.equal(flow.window.nodalFounderAdmission.eligible,true);
  assert.equal(flow.get('verifyInvitation').hidden,true);assert.equal(flow.get('invitationCode').value,'');
  assert.equal(flow.events.at(-1),'nodal-founder-admission');
});

test('activation while a form was open clears it and informs the rest of the payments page',async()=>{
  const ui = mount('payments', (_url,body) => body ? [409,{code:'membership_active'}] : [200,{open:true,eligible:false}]);
  await tick();
  ui.get('invitationCode').value='UNUSED';
  ui.get('verifyInvitation').trigger('submit');
  await tick();
  assert.equal(ui.get('invitationCode').value,'');
  assert.equal(ui.get('verifyInvitation').hidden,true);
  assert.equal(ui.get('apply').hidden,true);
  assert.equal(ui.window.nodalFounderAdmission.activeMembership,true);
  assert.match(ui.status.textContent,/Membership is active/);
});

test('a restored administrator page clears the invitation code, applicant details and email before refreshing',async()=>{
  let denied = false;
  const ui = mount('admin',(_url,body) => {
    if (denied) return [403,{}];
    if (body) return [200,{status:'approved',email:'ana@example.test',code:'ONLY-ONCE'}];
    return [200,{open:true,applications:[{id:'one',email:'bea@example.test',reason:'Cities'}]}];
  });
  await tick();
  ui.get('invitedEmail').value='ana@example.test';
  ui.get('issueInvitation').trigger('submit');
  await tick();
  assert.match(ui.status.textContent,/ONLY-ONCE/);
  assert.equal(ui.get('admissionQueue').children.length,1);
  denied = true;
  ui.window.pageshow({persisted:true});
  assert.equal(ui.get('invitedEmail').value,'');
  assert.equal(ui.get('admissionQueue').children.length,0);
  assert.doesNotMatch(ui.status.textContent,/ONLY-ONCE/);
  await tick();
  assert.equal(ui.get('issueInvitation').hidden,true);
});

test('Organizer reviews an application and receives the shareable code once; a closed desk permits refresh only',async()=>{
  const item={id:'one',email:'ana@example.test',reason:'Urbanismo'};
  let open=true,applications=[item];
  const ui=mount('admin',(url,body)=>{
    assert.equal(url,'/api/admin/membership/admissions');
    if(body){
      assert.deepEqual(body,{action:'approve',id:item.id});applications=[];
      return [200,{status:'approved',email:item.email,code:'ONLY-ONCE'}];
    }
    return [200,{open,applications}];
  },'pt');
  await tick();
  const [who,why,approve]=ui.get('admissionQueue').children[0].children;
  assert.equal(who.textContent,item.email);assert.equal(why.textContent,item.reason);assert.equal(approve.textContent,'Aprovar');
  approve.trigger('click');await tick();
  assert.match(ui.status.textContent,/pessoa convidada · ana@example.test · ONLY-ONCE/);
  open=false;ui.get('refreshAdmissions').trigger('click');await tick();
  assert.equal(ui.get('issueInvitation').hidden,true);assert.match(ui.status.textContent,/encerraram/);
  assert.doesNotMatch(ui.status.textContent,/ONLY-ONCE/);
});
