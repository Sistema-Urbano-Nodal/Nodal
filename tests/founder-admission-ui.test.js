import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const script=readFileSync(new URL('../web/scripts/founder-admission.js',import.meta.url),'utf8');
const page=name=>readFileSync(new URL('../web/pages/'+name+'.html',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function mount(name,controller,language='en') {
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
  const window={nodalI18n:{lang:language,onChange(){}},location:{search:'?apply=1'},dispatchEvent:event=>events.push(event.type)};
  const fetch=async(url,opts)=>{
    const [status,body]=await controller(url,opts.body?JSON.parse(opts.body):null);
    return Response.json(body,{status});
  };
  vm.runInNewContext(script,{document,window,fetch,Event,URLSearchParams,AbortSignal});
  return {get,window,events,status};
}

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
