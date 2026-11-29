(() => {
'use strict';
const {t,el,tr,api,status,button,field,select,date,limaDate,bind,dynamic,source,setPageTitle,founderBadge}=window.nodalPilot;
const root=document.getElementById('pilotRoot'),msg=document.getElementById('pilotStatus');
let courses=[],selectedId=null,workspace,selectionVersion=0;
// Course and session editors with unsaved changes: switching course, opening All feedback or New course asks first.
const dirty=new Set();
const leave=()=>{if(dirty.size&&!confirm(t('discardEdits')))return false;dirty.clear();return true;};
// The staff bar (admin-nav.js) asks before it signs out while an editor has unsaved changes; once signed out, nothing could be saved, so leaving asks nothing more.
window.nodalUnsaved=()=>dirty.size>0;
window.addEventListener?.('beforeunload',e=>{if(dirty.size&&!window.nodalSignedOut){e.preventDefault();e.returnValue='';}});
const endpoint=id=>'/api/admin/courses'+(id?'/'+id:'');
function setWorkspaceAddress(course, tab) {
  const params = new URLSearchParams();
  if (course) {
    params.set('course', course);
    params.set('tab', tab);
  }
  const lang = new URLSearchParams(location.search).get('lang');
  if (['en', 'es', 'pt'].includes(lang)) params.set('lang', lang);
  try {
    history.replaceState(history.state, '', params.size ? '?' + params : location.pathname);
  } catch { /* The workspace also works without browser history. */ }
}

// Publication status plus a closed-enrollment marker, re-read on language change.
const courseState=(c,cls)=>dynamic(cls?'span':'small',()=>t(c.status)+(c.enrollmentOpen===false?' · '+t('closed'):''),cls);
function translationEditor(record,keys){
  const section=el('section','pilot-translation-editor');
  const locale=select('translationLanguage',['en','es','pt'],window.nodalI18n?.lang||'en');
  const panes={},inputs={};
  section.append(locale.wrap,tr('p','translationHint','pilot-data-note'));
  for(const lang of ['en','es','pt']){
    const pane=el('div','pilot-form');inputs[lang]={};
    for(const key of keys){
      const f=field(key,record?.translations?.[lang]?.[key]||'',key==='title'?'text':'textarea');
      f.input.name='translations.'+lang+'.'+key;f.input.maxLength=key==='title'?180:key==='instructions'?10000:6000;
      f.input.dataset.pilotPlaceholder='translationPlaceholder';f.input.setAttribute('placeholder',t('translationPlaceholder'));
      inputs[lang][key]=f.input;pane.append(f.wrap);
    }
    panes[lang]=pane;section.append(pane);
  }
  function show(){for(const [lang,pane] of Object.entries(panes))pane.hidden=lang!==locale.input.value;}
  locale.input.addEventListener('change',show);
  let previousLanguage;
  bind(section,()=>{
    const current=window.nodalI18n?.lang||'en';
    if(current!==previousLanguage){locale.input.value=current;previousLanguage=current;}
    show();
  });
  return{section,value:()=>Object.fromEntries(Object.entries(inputs).map(([lang,fields])=>[lang,Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,input.value]))]))};
}

// septemberTick: the course has a September group (perkCourse from the server), so each material can be kept to it.
function makeEditor(record,module,courseId,onSaved,septemberTick=false){
  const form=el('form','pilot-form'),inputs={};
  form.addEventListener('input',e=>{const n=e.target;if(n?.name==='translationLanguage'||n?.type==='file')return;dirty.add(form);});
  const contentKeys=module?['title','description','objectives','instructions']:['title','description'];
  const original=el('details','pilot-editor-original');original.open=!record;
  original.append(tr('summary','sourceContent'));const originalFields=el('div','pilot-form');original.append(originalFields);
  for(const key of contentKeys){
    const f=field(key,record?.[key]||'',key==='title'?'text':'textarea');
    f.input.required=key==='title';f.input.maxLength=key==='title'?180:key==='instructions'?10000:6000;
    inputs[key]=f.input;originalFields.append(f.wrap);
  }
  const translations=translationEditor(record,contentKeys);
  const grid=el('div','pilot-form-grid');
  for(const key of module?['sessionDate','position']:['startsOn','endsOn','enrollmentOpen']){
    const type=key==='position'?'number':key==='enrollmentOpen'?'checkbox':'date';
    const f=field(key,record?.[key]??(key==='position'?1:key==='enrollmentOpen'?true:''),type);
    if(type==='number'){f.input.min=1;f.input.max=100;}
    inputs[key]=f.input;grid.append(f.wrap);
  }
  const state=select('status',module?['draft','published']:['draft','published','archived'],record?.status||'draft');inputs.status=state.input;
  form.append(original,translations.section,grid,state.wrap);
  let resourceInputs=[],refreshFiles=()=>{},uploadBusy=false,saveBusy=false;
  if(module&&record){const moduleKind=el('p','pilot-data-note');moduleKind.append(tr('span','moduleKind'),el('span',null,': '),tr('strong',record.kind||'session'));form.append(moduleKind);}
  if(module){
    const resources=el('div'),rows=el('div');resources.append(tr('h3','resources'));
    function add(r={},user=true){
      if(r.attachmentId&&resourceInputs.some(entry=>entry.attachmentId===r.attachmentId))return;
      if(user)dirty.add(form);
      const row=el('div','pilot-resource-edit'),title=field('title',r.title||''),url=field('url',r.url||'','url'),kind=select('kind',['slides','reading','link','recording','activity'],r.kind||'link');
      title.input.required=true;url.input.required=!r.attachmentId;title.input.maxLength=180;url.input.maxLength=2000;
      const translated=translationEditor(r,['title']),details=el('details');details.append(tr('summary','translations'),translated.section);
      const september=septemberTick?field('septemberOnly',r.septemberOnly===true,'checkbox'):null;
      const entry={title:title.input,url:url.input,attachmentId:r.attachmentId,kind:kind.input,translations:translated.value,septemberOnly:september?.input};resourceInputs.push(entry);
      row.append(title.wrap);
      if(r.attachmentId){const download=tr('a','downloadFile');download.href='/api/course-attachments/'+encodeURIComponent(r.attachmentId);row.append(download);}else row.append(url.wrap);
      row.append(kind.wrap,...(september?[september.wrap]:[]),details,button('remove',()=>{row.remove();resourceInputs=resourceInputs.filter(x=>x!==entry);dirty.add(form);},true));rows.append(row);
    }
    for(const resource of record?.resources||[])add(resource,false);
    resources.append(rows,button('addResource',()=>add(),true));
    const manager=el('details','pilot-file-manager');manager.append(tr('summary','manageFiles'),tr('p','officialFileNotice','pilot-data-note'));
    const file=field('officialFile','','file');file.input.accept='image/jpeg,image/png,image/webp,application/pdf,text/plain';
    const fileStatus=el('p','pilot-status');fileStatus.setAttribute('role','status');const library=el('div','pilot-file-library');
    const upload=button('uploadFile',async()=>{
      if(saveBusy||uploadBusy)return;
      if(!record?.id){status(fileStatus,t('saveModuleFirst'));return;}
      const chosen=file.input.files?.[0];
      if(!chosen||chosen.size>3*1024*1024||!['image/jpeg','image/png','image/webp','application/pdf','text/plain'].includes(chosen.type)){status(fileStatus,t('officialFileError'));return;}
      uploadBusy=true;upload.disabled=true;submit.disabled=true;
      try{
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error(t('officialFileError')));reader.readAsDataURL(chosen);});
        const {attachment}=await api(endpoint(courseId)+'/modules/'+record.id+'/attachments',{name:chosen.name,mime:chosen.type,data});
        add({title:attachment.name,attachmentId:attachment.id,kind:'reading'});file.input.value='';status(fileStatus,t('fileReadyToSave'));await refreshFiles();
      }catch(err){status(fileStatus,err);}finally{uploadBusy=false;upload.disabled=false;submit.disabled=false;}
    },true);
    const reloadFiles=button('refreshFiles',()=>refreshFiles(),true);
    refreshFiles=async()=>{
      if(!manager.open)return;
      if(!record?.id){status(fileStatus,t('saveModuleFirst'));return;}
      reloadFiles.disabled=true;
      try{
        const result=await api(endpoint(courseId)+'/modules/'+record.id+'/attachments');library.replaceChildren();
        for(const attachment of result.attachments||[]){
          const row=el('div','pilot-managed-file'),name=el('a',null,attachment.name);name.href='/api/course-attachments/'+encodeURIComponent(attachment.id);
          const inDraft=resourceInputs.some(r=>r.attachmentId===attachment.id);
          row.append(name,tr('span',attachment.referenced?'filePublished':'fileUnlinked','pilot-tag'));
          if(!inDraft&&attachment.status==='ready')row.append(button('useFile',()=>{add({title:attachment.name,attachmentId:attachment.id,kind:'reading'});status(fileStatus,t('fileReadyToSave'));refreshFiles();},true));
          if(!attachment.referenced&&!inDraft&&['ready','deleting'].includes(attachment.status))row.append(button('deleteFile',async()=>{
            if(!confirm(t('confirmDeleteFile')))return;
            try{await api(endpoint(courseId)+'/modules/'+record.id+'/attachments/'+attachment.id,{},'DELETE');await refreshFiles();status(fileStatus,t('fileDeleted'));}catch(err){status(fileStatus,err);}
          },true));
          library.append(row);
        }
        if(!result.attachments?.length)library.append(tr('p','noUploadedFiles','pilot-data-note'));
      }catch(err){status(fileStatus,err);}finally{reloadFiles.disabled=false;}
    };
    manager.addEventListener('toggle',()=>{if(manager.open)refreshFiles();});
    manager.append(file.wrap,upload,fileStatus,reloadFiles,library);resources.append(manager);form.append(resources);
  }

  const submit=button(record?'save':module?'newModule':'newCourse');submit.type='submit';
  const local=el('p','pilot-status');local.setAttribute('role','status');form.append(submit,local);
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(uploadBusy||saveBusy)return;saveBusy=true;form.setAttribute('aria-busy','true');
    const controls=[...form.querySelectorAll('input,textarea,select,button')].map(input=>({input,disabled:Boolean(input.disabled)}));
    for(const {input} of controls)input.disabled=true;
    try{
      const body=Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value]));
      body.translations=translations.value();if(record)body.version=record.version;
      if(module){body.resources=resourceInputs.map(r=>({title:r.title.value,...(r.attachmentId?{attachmentId:r.attachmentId}:{url:r.url.value}),kind:r.kind.value,translations:r.translations(),...(r.septemberOnly?.checked?{septemberOnly:true}:{})}));if(body.resources.some(r=>!r.attachmentId&&!window.nodalPilot.safeUrl(r.url)))throw new Error(t('urlError'));}
      const path=module?endpoint(courseId)+'/modules'+(record?'/'+record.id:''):endpoint(record?.id);
      const result=await api(path,body,record?'PATCH':'POST'),saved=result.course||result.module;if(record)Object.assign(record,saved);else record=saved;submit.dataset.pilotText='save';submit.textContent=t('save');status(local,t('saved'));dirty.delete(form);await onSaved(saved);await refreshFiles();
    }catch(err){
      status(local,err);
      if(err.status===409&&!form.querySelector('[data-reload]')){
        const reload=button('reload',async()=>{
          reload.disabled=true;
          try{
            const result=await api(module?'/api/courses/'+courseId+'/modules/'+record.id:'/api/courses/'+record.id);
            const fresh=result.module||result.course;
            dirty.delete(form);form.replaceWith(makeEditor(fresh,module,courseId,onSaved,septemberTick));await onSaved(fresh);
          }catch(error){status(local,error);reload.disabled=false;}
        },true);reload.dataset.reload='true';form.append(reload);
      }
    }finally{saveBusy=false;form.setAttribute('aria-busy','false');for(const {input,disabled} of controls)input.disabled=disabled;}
  });
  return form;
}

function csvLink(id,type,key){
  const a=tr('a',key,'pilot-export-link');
  a.href=id?endpoint(id)+'/export?type='+type:'/api/admin/feedback/export';
  return a;
}

function feedbackTable(records,where){
  const table=el('table','pilot-table pilot-feedback-table'),head=el('tr');
  ['participant','feedbackAction','rating','feedbackComment'].forEach(k=>head.append(tr('th',k)));
  const thead=el('thead'),body=el('tbody');thead.append(head);table.append(thead,body);
  for(const f of records){
    const row=el('tr'),who=el('td','pilot-response-person'),action=el('td');
    if(f.name)who.append(el('strong',null,f.name));
    if(f.email)who.append(el('div','pilot-response-email',f.email));
    const place=where?.(f);action.append(tr('span',f.action));if(place)action.append(source('div',place,'title','pilot-response-email'));
    action.append(dynamic('time',()=>new Date(f.createdAt).toLocaleString(window.nodalI18n?.lang||'en'),'pilot-response-date'));
    const rating=el('td','pilot-response-rating');rating.append(el('strong',null,String(f.rating)),el('span',null,' / 5'));
    row.append(who,action,rating,el('td','pilot-response-comment',f.comment||''));body.append(row);
  }
  return table;
}

// `context` maps the session (one course) or the course (all feedback) each response is about to its record.
function responseView(records,courseId,context=new Map()){
  const section=el('section','pilot-response-view');
  const heading=el('div','pilot-section-heading');heading.append(tr('h2',courseId?'responses':'allFeedback'),csvLink(courseId,'feedback','downloadAll'));
  const controls=el('div','pilot-response-filters'),search=field('searchResponses','','search');
  const actions=['allActions',...new Set(records.map(f=>f.action))];
  const action=select('feedbackAction',actions,'allActions');controls.append(search.wrap,action.wrap);
  const results=el('div','pilot-table-wrap'),where=f=>context.get(courseId?f.moduleId:f.courseId),titles=r=>r?[r.title,...Object.values(r.translations||{}).map(x=>x?.title)]:[];
  function render(){
    const term=search.input.value.trim().toLocaleLowerCase();
    const filtered=records.filter(f=>(action.input.value==='allActions'||f.action===action.input.value)&&[f.name,f.email,f.comment,...titles(where(f))].some(v=>String(v||'').toLocaleLowerCase().includes(term)));
    results.replaceChildren(filtered.length?feedbackTable(filtered,where):tr('p',records.length?'noMatchingResponses':'noFeedback','pilot-empty'));
  }
  search.input.addEventListener('input',render);action.input.addEventListener('change',render);
  section.append(heading,controls,results,tr('p','limitNote','pilot-data-note'));render();return section;
}

function participantView(data,id,version,notice,onRefresh,closed=false,supporters=false,training=false){
  const section=el('section'),heading=el('div','pilot-section-heading');
  heading.append(tr('h2','participants'),csvLink(id,'participants','downloadParticipants'));
  section.append(heading);
  const add=el('details','pilot-participant-add');add.append(tr('summary','addParticipant'));
  const form=el('form','pilot-form pilot-participant-form'),email=field('participantEmail','','email');
  email.input.name='email';email.input.required=true;email.input.maxLength=254;email.input.autocomplete='email';email.input.setAttribute('autocapitalize','none');email.input.spellcheck=false;
  const hint=tr('p','addParticipantHint','pilot-data-note');hint.id='participant-add-hint';email.input.setAttribute('aria-describedby',hint.id);
  const submit=button('addParticipant');submit.type='submit';
  const invite=button('sendInvitation',()=>mutate(true),true);invite.hidden=true;
  const actions=el('div','pilot-participant-actions');actions.append(submit,invite);
  const local=el('p','pilot-status');local.setAttribute('role','status');local.setAttribute('aria-live','polite');
  if(notice)status(local,t(notice));
  const invitationButtons=[];let busy=false;
  const current=()=>version===selectionVersion&&selectedId===id;
  function setBusy(value,sending){
    busy=value;form.setAttribute('aria-busy',String(value));email.input.disabled=value;submit.disabled=value;invite.disabled=value;
    for(const b of invitationButtons)b.disabled=value;
    const target=sending?invite:submit;target.dataset.pilotText=value?(sending?'sendingInvitation':'addingParticipant'):(sending?'sendInvitation':'addParticipant');target.textContent=t(target.dataset.pilotText);
  }
  async function mutate(sending=false,address=email.input.value.trim()){
    if(busy||!current())return;
    email.input.value=address;
    if(!address||!email.input.checkValidity()){email.input.reportValidity();return;}
    setBusy(true,sending);status(local,'');
    try{
      // api() applies its own 45 s limit where the browser supports AbortSignal.timeout (not Safari before 16).
      const result=await api(endpoint(id)+(sending?'/invitations':'/participants'),{email:address},'POST');
      if(!current())return;
      if(!['invited','enrolled','already_enrolled'].includes(result.result))throw new Error(t(sending?'invitationUncertain':'participantAddUncertain'));
      const key=result.result==='invited'?'invitationSent':result.result==='already_enrolled'?'participantAlreadyEnrolled':'participantAdded';
      status(local,t(key));
      await onRefresh(key);
    }catch(err){
      if(!current())return;
      // The Supporter course takes no invitation, so an unknown or unconfirmed email asks for the payer's own NODAL email instead.
      const supporterRefusal=supporters&&({participant_not_found:'supportersNotFound',participant_unconfirmed:'supportersUnconfirmed'})[err.code];
      status(local,supporterRefusal?t(supporterRefusal):err.name==='TimeoutError'||err.name==='AbortError'?new Error(t(sending?'invitationUncertain':'participantAddUncertain')):err);
      if(!sending&&!supporters&&['participant_not_found','participant_unconfirmed'].includes(err.code))invite.hidden=false;
    }finally{setBusy(false,sending);}
  }
  email.input.addEventListener('input',()=>{invite.hidden=true;status(local,'');});
  form.addEventListener('submit',event=>{event.preventDefault();return mutate(false);});
  form.append(hint,email.wrap,actions);add.append(form);
  // After an add or an invitation the panel stays open for the next person.
  if(notice&&!closed)add.open=true;section.focusEmail=()=>email.input.focus();
  // A closed course admits no one: staff reopen Enrollment open in Course setup. The Supporter course, closed to the public,
  // still takes each Supporter the team adds by hand once their Mercado Pago payment is in (docs/supporter-payments.md).
  if(supporters)section.append(tr('p','participantsSupporters','pilot-data-note'));
  const addControl = closed ? tr('div','participantsClosed','pilot-participant-add') : add;
  section.append(training ? window.nodalTrainingAdmin.participantNote() : addControl, local);
  const invitations=(data.invitations||[]).filter(item=>!item.acceptedAt);
  if(invitations.length){
    const pending=el('section','pilot-invitations');pending.append(tr('h3','pendingInvitations'),tr('p','invitationIntakeNote','pilot-data-note'));
    const list=el('ul','pilot-invitation-list');
    for(const invitation of invitations){
      const row=el('li'),details=el('div','pilot-invitation-person');
      details.append(el('strong',null,invitation.email),tr('span',({sent:'invitationDeliverySent',failed:'invitationDeliveryFailed',uncertain:'invitationDeliveryUncertain',pending:'invitationDeliveryPending'})[invitation.deliveryStatus]||'invitationDeliveryPending','pilot-data-note'));
      row.append(details);list.append(row);
      if(closed||supporters)continue;
      const resend=button('resendInvitation',()=>{email.input.value=invitation.email;add.open=true;return mutate(true,invitation.email);},true);invitationButtons.push(resend);
      row.append(resend);
    }
    pending.append(list);section.append(pending);
  }
  const wrap=el('div','pilot-table-wrap'),table=el('table','pilot-table'),head=el('tr');
  // Only the FIIU perk course reports a group (September 2026 or From October), so only its table has the column.
  const grouped=data.participants.some(p=>p.group);
  const manageSeats=supporters&&data.participants.some(p=>p.reconciliation);
  async function reconcile(p,control) {
    const {confirmed,enrollmentId}=p.reconciliation;
    if(busy||!current()||!confirm(fill(confirmed?'withdrawSeatConfirm':'reconcileSeatConfirm',{name:p.name||p.email})))return;
    setBusy(true,false);status(local,'');
    try {
      const result=await api(endpoint(id)+'/participants/'+encodeURIComponent(enrollmentId),confirmed?{}:{verified:true},confirmed?'DELETE':'PATCH');
      if(!current())return;
      if(result.result!==(confirmed?'withdrawn':'reconciled'))throw new Error(t('seatRefresh'));
      await onRefresh(confirmed?'seatWithdrawn':'seatReconciled');
    }catch(error){
      if(current()) {
        status(local,error.code==='participant_independent_access'?t('independentSeat'):t('seatRefresh'));
        control.focus();
      }
    }finally{setBusy(false,false);}
  }
  ['participant','enrolled',...(grouped?['group']:[]),'intakeResponses',...(manageSeats?['founderAccess']:[])].forEach(k=>head.append(tr('th',k)));table.append(head);
  for(const p of data.participants){
    // Organisers see who has the Founder badge of the Membresía Fundador (the report's founder), after the name.
    const row=el('tr'),who=el('td');who.append(el('strong',null,p.name||''),...(p.founder===true?[founderBadge()]:[]),el('div','pilot-response-email',p.email||''));
    row.append(who,dynamic('td',()=>new Date(p.enrolledAt).toLocaleDateString(window.nodalI18n?.lang||'en')));
    if(grouped)row.append(tr('td',p.group==='september'?'groupSeptember':'groupOctober'));
    const intake=el('td');
    if(p.intake){
      const details=el('details','pilot-intake-response'),dl=el('dl');details.append(tr('summary','intakeResponses'));
      for(const key of ['fullName','profession','city','motivation','experience','expectations','caseStudy','digitalFamiliarity'])dl.append(tr('dt',key),el('dd',null,p.intake[key]||''));
      details.append(dl);intake.append(details);
    }else intake.append(tr('span','pending'));
    row.append(intake);
    if(manageSeats) {
      const cell=el('td');
      if(p.reconciliation) {
        const control=button(p.reconciliation.confirmed?'withdrawSeat':'reconcileSeat',()=>reconcile(p,control),true);
        invitationButtons.push(control);cell.append(control);
      }
      row.append(cell);
    }
    table.append(row);
  }
  wrap.append(table);section.append(data.participants.length?wrap:tr('p','noParticipants','pilot-empty'));
  // The report lists at most 500 enrolments, oldest first, while the summary counts them all: a cut list says so and points to the CSV.
  if(data.participants.length<data.summary?.enrolled)section.append(tr('p','limitNote','pilot-data-note'));
  const footer=el('div','pilot-section-footer');footer.append(csvLink(id,'intake','downloadIntake'),tr('p','intakePrivateStaff','pilot-data-note'));section.append(footer);return section;
}

function activityView(data,id){
  const box=el('details','pilot-activity-summary');box.append(tr('summary','activityDetails'));
  const metrics=el('dl','pilot-metrics');
  for(const [key,value] of Object.entries(data.summary)){
    const row=el('div');row.append(tr('dt',key==='enrolled'?'participants':key),el('dd',null,String(value)));metrics.append(row);
  }
  box.append(metrics,tr('p','accessNote','pilot-data-note'),csvLink(id,'activity','export'));return box;
}

/* The final survey of Curso Movilidad Nivel 2 (docs/implementation/course-final-survey.md): who answered, their
   certificates and the two CSVs. The server lists enrolled participants only: administrators are organisers and are
   left out of every count. Bulk PDFs are matched to people here in the browser, so their file names, which are
   emails, never travel; one PDF goes per request because the hosting caps request bodies near 4.5 MB. */
const CERTIFICATE_LIMIT=3*1024*1024;
const normalized=value=>String(value??'').trim().normalize('NFC').toLowerCase();
const fill=(key,values)=>Object.entries(values).reduce((text,[name,value])=>text.split('{'+name+'}').join(String(value)),t(key));
function say(node,key,values={}){node.classList.toggle('is-error',false);bind(node,()=>{node.textContent=fill(key,values);});return node;}
function labelled(node,key,name){bind(node,()=>node.setAttribute('aria-label',fill(key,{name})));return node;}
function matchCertificates(files,people){
  const byEmail=new Map(people.filter(p=>normalized(p.email)).map(p=>[normalized(p.email),p])),found=new Map(),unmatched=[];
  for(const file of files){const person=byEmail.get(normalized(file.name).replace(/\.pdf$/,''));if(person)found.set(person,[...(found.get(person)||[]),file]);else unmatched.push(file);}
  const matched=[],duplicates=[];for(const [person,group] of found){if(group.length===1)matched.push({person,file:group[0]});else duplicates.push(...group);}
  return {matched,duplicates,unmatched};
}
// The same checks as the server, so a wrong file fails before it is sent: at most 3 MB and a body that starts with %PDF-.
function readCertificate(file){
  const invalid=()=>Object.assign(new Error(t('certificateInvalid')),{translationKey:'certificateInvalid',code:'certificate_invalid',local:true});
  return new Promise((resolve,reject)=>{
    if(!file||file.size>CERTIFICATE_LIMIT){reject(invalid());return;}
    const reader=new FileReader();reader.onload=()=>{const data=String(reader.result).split(',')[1]||'';if(/^JVBERi[0-3]/.test(data))resolve(data);else reject(invalid());};reader.onerror=()=>reject(invalid());reader.readAsDataURL(file);
  });
}
function finalSurveyView(id,version){
  const pane=el('section','pilot-survey-admin'),heading=el('div','pilot-section-heading'),exports=el('div','pilot-survey-exports');
  exports.append(csvLink(id,'survey','downloadSurveyResponses'),csvLink(id,'survey-status','downloadSurveyStatus'));heading.append(tr('h2','finalSurvey'),exports);
  const summary=el('div','pilot-survey-summary'),local=el('p','pilot-status');local.setAttribute('role','status');local.setAttribute('aria-live','polite');
  const reminder=field('surveyReminderLink',new URL('course.html?'+new URLSearchParams({id,encuesta:'1',lang:'es'}),location.href).href);reminder.wrap.className='pilot-survey-reminder';reminder.input.name='survey-reminder-link';reminder.input.readOnly=true;
  reminder.input.addEventListener('focus',()=>reminder.input.select?.());
  const bulk=el('details','pilot-file-manager pilot-survey-bulk'),files=field('certificateFiles','','file'),start=button('uploadCertificates',()=>uploadAll()),progress=el('p','pilot-status'),report=el('div','pilot-bulk-report');
  files.input.name='survey-certificate-files';files.input.multiple=true;files.input.accept='application/pdf,.pdf';start.className+=' pilot-plate';progress.setAttribute('role','status');progress.setAttribute('aria-live','polite');
  bulk.append(tr('summary','bulkCertificates'),tr('p','bulkCertificatesHint','pilot-data-note'),files.wrap,start,progress,report);
  const table=el('div','pilot-table-wrap');table.append(tr('p','loading','pilot-empty'));
  pane.append(heading,summary,local,reminder.wrap,tr('p','surveyReminderNote','pilot-data-note'),bulk,table);
  let data=null,busy=false,requested=false,loadedAt=0,actions=[],focusable=new Map(),notes=new Map();const sent=new Set();
  const current=()=>version===selectionVersion&&selectedId===id,fileKey=file=>[file.name,file.size,file.lastModified].join(':');
  const certificatePath=userId=>endpoint(id)+'/certificates/'+encodeURIComponent(userId);
  function setBusy(value){busy=value;pane.setAttribute('aria-busy',String(value));start.disabled=value;for(const control of actions)control.disabled=value;}
  async function load(){
    loadedAt=Date.now();
    try{const result=await api(endpoint(id)+'/final-survey',undefined,undefined,{redirectOnUnauthorized:false});if(!current())return false;data=result;render();return true;}
    catch(err){if(current()){status(local,err);if(!data)table.replaceChildren(button('retry',()=>load(),true));}return false;}
  }
  function render(){
    const day=()=>limaDate(data.lastDay+'T12:00:00Z',{day:'numeric',month:'long'});
    summary.replaceChildren(dynamic('p',()=>fill('surveyCounts',{answered:data.answered,total:data.total,certificates:data.certificates}),'pilot-survey-counts'));
    if(data.started)summary.append(dynamic('p',()=>fill('surveyStartedCount',{started:data.started}),'pilot-survey-line'));
    summary.append(dynamic('p',()=>fill(data.open?'surveyClosesOn':'surveyClosedOn',{date:day()}),'pilot-survey-line'));
    actions=[];focusable=new Map();notes=new Map();
    if(!data.participants.length){table.replaceChildren(tr('p','noParticipants','pilot-empty'));return;}
    const grid=el('table','pilot-table'),head=el('tr'),thead=el('thead'),rows=el('tbody');
    ['participant','surveyColumn','certificateColumn','actionsColumn'].forEach(k=>head.append(tr('th',k)));thead.append(head);grid.append(thead,rows);
    const when=(value,options)=>{const time=dynamic('time',()=>limaDate(value,options),'pilot-response-date');time.dateTime=value;return time;};
    for(const p of data.participants){
      const row=el('tr'),who=el('td','pilot-response-person'),answer=el('td'),certificate=el('td'),controls=el('td','pilot-survey-actions'),name=p.name||p.email;
      who.append(el('strong',null,p.name||''),el('div','pilot-response-email',p.email||''));
      // On a phone the rows stack, so each status names its column.
      answer.append(tr('span','surveyColumn','pilot-cell-label'));certificate.append(tr('span','certificateColumn','pilot-cell-label'));
      if(p.submittedAt)answer.append(tr('span','surveyAnswered','pilot-survey-done'),when(p.submittedAt,{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}));
      else answer.append(tr('span',p.startedAt?'surveyStartedOnly':'surveyNotYet','pilot-survey-pending'));
      if(p.certificate){const view=labelled(tr('a','downloadCertificateFile','pilot-survey-file'),'downloadCertificateOf',name);view.href=certificatePath(p.userId);certificate.append(tr('span','certificateUploaded','pilot-survey-done'),when(p.certificate.createdAt,{day:'numeric',month:'short'}),view);}
      else certificate.append(tr('span','certificateMissing','pilot-survey-pending'));
      // A refusal is also written in the row itself; `local` above the table stays the one announced.
      const note=el('p','pilot-status');certificate.append(note);notes.set(p.userId,note);
      const picker=labelled(el('input'),'certificateFileOf',name);picker.type='file';picker.accept='application/pdf,.pdf';picker.name='survey-certificate-'+p.userId;picker.hidden=true;
      const upload=labelled(button(p.certificate?'replaceCertificate':'uploadCertificate',()=>{if(!busy)picker.click?.();},true),p.certificate?'replaceCertificateFor':'uploadCertificateFor',name);
      picker.addEventListener('change',()=>{const file=picker.files?.[0];picker.value='';if(file)uploadOne(p,file);});
      controls.append(picker,upload);actions.push(upload);focusable.set(p.userId,upload);
      if(p.certificate){const remove=labelled(button('deleteCertificate',()=>removeOne(p),true),'deleteCertificateFor',name);controls.append(remove);actions.push(remove);}
      row.append(who,answer,certificate,controls);rows.append(row);
    }
    table.replaceChildren(grid);setBusy(busy);
  }
  // After a change the table is drawn again.
  async function refresh(key){if(await load())status(local,t(key));}
  /* The pressed button is disabled while busy (and a row's is replaced by the redraw), so focus falls to the page.
     Once the controls are enabled again it returns to that button, or to the same person's row, unless the organiser
     has moved it meanwhile. */
  function refocus(target){const active=document.activeElement;if(current()&&(!active||active===document.body))target?.focus();}
  function tell(p,err=''){if(!current())return;status(local,err);const note=notes.get(p.userId);if(note)status(note,err);}
  async function uploadOne(p,file){
    if(busy)return;setBusy(true);tell(p);
    const pressed=focusable.get(p.userId),label=key=>{if(pressed){pressed.dataset.pilotText=key;pressed.textContent=t(key);}};label('certificateUploading');
    try{const pdf=await readCertificate(file);await api(certificatePath(p.userId),{mime:'application/pdf',data:pdf},'PUT',{redirectOnUnauthorized:false});if(current())await refresh('certificateSaved');}
    catch(err){tell(p,err);}finally{label(p.certificate?'replaceCertificate':'uploadCertificate');setBusy(false);refocus(focusable.get(p.userId));}
  }
  async function removeOne(p){
    if(busy||!confirm(t('confirmDeleteCertificate')))return;setBusy(true);tell(p);
    try{await api(certificatePath(p.userId),{},'DELETE',{redirectOnUnauthorized:false});if(current())await refresh('certificateDeleted');}
    catch(err){tell(p,err);}finally{setBusy(false);refocus(focusable.get(p.userId));}
  }
  function fileList(key,items,line){const box=el('div');box.append(tr('p',key,'pilot-bulk-heading'));const list=el('ul');items.forEach(item=>list.append(line(item)));box.append(list);return box;}
  // Before anything is sent, each file is shown next to the person it would go to; duplicates and strangers are listed apart.
  function showPlan({matched,duplicates,unmatched}){
    report.replaceChildren();
    if(matched.length)report.append(fileList('bulkMatched',matched,({person,file})=>{const item=el('li');item.append(el('span',null,file.name+' → '+(person.name||person.email)));if(person.certificate)item.append(tr('span','bulkReplaces','pilot-bulk-note'));return item;}));
    if(duplicates.length)report.append(fileList('bulkDuplicate',duplicates,file=>el('li',null,file.name)));
    if(unmatched.length)report.append(fileList('bulkUnmatched',unmatched,file=>el('li',null,file.name)),tr('p','bulkUnmatchedHint','pilot-data-note'));
  }
  files.input.addEventListener('change',()=>{status(progress,'');if(data)showPlan(matchCertificates([...(files.input.files||[])],data.participants));});
  async function uploadAll(){
    if(busy||!data)return;
    const plan=matchCertificates([...(files.input.files||[])],data.participants),todo=plan.matched.filter(({file})=>!sent.has(fileKey(file)));showPlan(plan);
    if(!todo.length){status(progress,new Error(t(plan.matched.length?'bulkAlreadyUploaded':'bulkNothing')));return;}
    const replacing=todo.filter(({person})=>person.certificate).length;
    if(replacing&&!confirm(fill('confirmReplaceCertificates',{n:replacing})))return;
    const failed=[];let uploaded=0,stopped=null;setBusy(true);
    try{
      for(const [index,{person,file}] of todo.entries()){
        if(!current())return;say(progress,'bulkProgress',{current:index+1,total:todo.length});
        try{const pdf=await readCertificate(file);await api(certificatePath(person.userId),{mime:'application/pdf',data:pdf},'PUT',{redirectOnUnauthorized:false});sent.add(fileKey(file));uploaded++;}
        catch(err){
          // A refusal of one file is reported and the rest go on; anything else (session, rate limit, outage) stops the run.
          if(err.local||(/^certificate_/.test(err.code||'')&&[400,404,409,413].includes(err.status)))failed.push({file,err});else{stopped=err;break;}
        }
      }
    }finally{setBusy(false);refocus(start);}
    if(!current())return;
    say(progress,'bulkDone',{uploaded});report.replaceChildren();
    if(stopped){const reason=el('p','pilot-status');status(reason,stopped);report.append(reason,tr('p','bulkStopped','pilot-status is-error'));}
    if(failed.length)report.append(fileList('bulkFailed',failed,({file,err})=>{const item=el('li'),reason=el('span');status(reason,err);item.append(el('span',null,file.name+' — '),reason);return item;}));
    if(plan.duplicates.length)report.append(fileList('bulkDuplicate',plan.duplicates,file=>el('li',null,file.name)));
    if(plan.unmatched.length)report.append(fileList('bulkUnmatched',plan.unmatched,file=>el('li',null,file.name)),tr('p','bulkUnmatchedHint','pilot-data-note'));
    await load();
  }
  // Read on first opening of the tab, never for a course without the survey; opened again a minute later it reads again (never mid-upload).
  return {element:pane,invalidate(){requested=false;},open(){if(busy||(requested&&Date.now()-loadedAt<60000))return;requested=true;load().then(ok=>{if(!ok)requested=false;});}};
}

function courseCertificateView(course,version,onIssued){
  const pane=el('section','pilot-survey-admin'),description=el('div'),list=el('div','pilot-table-wrap'),message=el('p','pilot-status');
  message.setAttribute('role','status');
  pane.append(tr('h2','courseCertificates'),description,message,list);
  const path=endpoint(course.id)+'/certificates';
  const current=()=>selectedId===course.id&&selectionVersion===version;
  let busy=false;
  async function open(){
    if(busy)return;
    description.replaceChildren();list.replaceChildren();
    if(course.status!=='published'){status(message,t('certificatePublishedOnly'));return;}
    busy=true;status(message,t('loading'));
    try{
      const data=await api(path,undefined,undefined,{redirectOnUnauthorized:false});
      if(!current())return;
      const survey=data.rule==='survey';
      description.append(tr('p',survey?'certificateSurveyRule':'certificateStaffReview','pilot-data-note'));
      status(message,'');
      if(!data.participants.length){list.append(tr('p','noParticipants','pilot-empty'));return;}
      const table=el('table','pilot-table'),head=el('thead'),labels=el('tr'),rows=el('tbody');
      for(const key of ['participant','certificateColumn','actionsColumn'])labels.append(tr('th',key));
      head.append(labels);table.append(head,rows);list.append(table);
      for(const person of data.participants){
        const row=el('tr'),name=el('th','pilot-response-person'),state=el('td'),actions=el('td','pilot-survey-actions');
        name.append(el('strong',null,person.name));
        if(person.email)name.append(el('div','pilot-response-email',person.email));
        name.setAttribute('scope','row');row.append(name,state,actions);rows.append(row);
        const personPath=path+'/'+encodeURIComponent(person.userId);
        async function save(action){
          if(busy)return;
          busy=true;
          const controls=pane.querySelectorAll('input,textarea,select,button');
          for(const control of controls)control.disabled=true;
          status(message,t('loading'));
          try{
            await action();
            if(current()){
              person.issued=true;onIssued();
              const download=draw();
              say(message,'certificateIssueSaved',{name:person.name});
              if(!pane.hidden)download?.focus();
            }
          }catch(err){if(current())status(message,err);}finally{
            busy=false;for(const control of controls)control.disabled=false;
          }
        }
        function draw(){
          actions.replaceChildren();
          const stateKey=person.issued?'certificateIssued':!person.eligible?'certificateIneligible':survey?'certificateEligible':'certificateReview';
          state.replaceChildren(tr('span',stateKey,person.issued?'pilot-survey-done':'pilot-survey-pending'));
          let download;
          if(person.issued){
            download=labelled(tr('a','downloadCertificateFile','pilot-survey-file'),'downloadCertificateOf',person.name);
            download.href=personPath;actions.append(download);
          }else if(person.eligible){
            const issue=labelled(button('issueCertificate',()=>{
              if(busy||!confirm(fill(survey?'confirmSurveyIssue':'confirmStaffIssue',{name:person.name})))return;
              return save(()=>api(personPath+'/issue',survey?{}:{approved:true},'POST',{redirectOnUnauthorized:false}));
            },true),'issueCertificateFor',person.name);
            actions.append(issue);
          }
          // The survey course keeps its existing bulk and individual file manager in the Final survey tab.
          if(!survey&&(person.eligible||person.issued)){
            const custom=el('details','pilot-file-manager');
            custom.append(tr('summary',person.issued?'replaceCertificate':'certificateCustomFile'));
            const picker=labelled(el('input'),'certificateFileOf',person.name);
            picker.type='file';picker.accept='application/pdf,.pdf';
            picker.addEventListener('change',async()=>{
              const file=picker.files?.[0];picker.value='';
              const approval=person.issued?'confirmCustomReplace':'confirmStaffIssue';
              if(!file||busy||!confirm(fill(approval,{name:person.name})))return;
              await save(async()=>{
                const pdf=await readCertificate(file);
                await api(personPath,{mime:'application/pdf',data:pdf,approved:true},'PUT',{redirectOnUnauthorized:false});
              });
            });
            custom.append(picker);actions.append(custom);
          }
          return download;
        }
        draw();
      }
    }catch(err){
      if(current()){status(message,err);list.replaceChildren(button('retry',open,true));}
    }finally{busy=false;}
  }
  return {element:pane,open};
}

function setupView(course,modules,id,onCourseSaved,septemberTick=false,onConfigured){
  const pane=el('section','pilot-setup');
  const courseDetails=el('details','pilot-editor-section');
  courseDetails.append(tr('summary','courseSetup'),makeEditor(course,false,null,onCourseSaved));
  pane.append(courseDetails);
  if(window.nodalTrainingAdmin) pane.append(window.nodalTrainingAdmin.coursePanel(course,dirty,onConfigured));
  pane.append(tr('h2','sessions'));
  function moduleEditor(initial=null){
    const details=el('details','pilot-editor-section'),summary=el('summary');
    let current=initial,created=false;
    function updateSummary(){
      summary.replaceChildren(source('span',current,'title'),dynamic('small',()=>date(current.sessionDate)),tr('span',current.status,'pilot-tag'));
    }
    if(current)updateSummary();else summary.append(tr('span','newModule'));
    details.append(summary,makeEditor(initial,true,id,saved=>{
      if(current)Object.assign(current,saved);else current=saved;
      updateSummary();
      if(!initial&&!created){created=true;pane.append(moduleEditor());}
    },septemberTick));
    return details;
  }
  for(const module of modules)pane.append(moduleEditor(module));
  pane.append(moduleEditor());return pane;
}

async function showCourse(id,selected='responses',participantNotice=null){
  const version=++selectionVersion;selectedId=id;status(msg,t('loading'));
  try{
    const [{course,modules,finalSurvey,perkCourse,trainingConfigured},data]=await Promise.all([api('/api/courses/'+id),api(endpoint(id)+'/report')]);
    if(version!==selectionVersion)return;
    workspace.replaceChildren();dirty.clear();
    const header=el('header','pilot-teaching-course');
    const title=el('div');title.append(courseState(course,'pilot-tag'),source('h2',course,'title'));
    const view=tr('a','open','pilot-text-link');view.href='course.html?id='+id;header.append(title,view);workspace.append(header);
    const tabs=el('div','pilot-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label',t('teaching'));
    tabs.dataset.pilotAria='teaching';
    const closedToAll=()=>course.enrollmentOpen===false&&perkCourse!==true,supportersOnly=()=>course.enrollmentOpen===false&&perkCourse===true;
    let paneClosed=closedToAll(),paneSupporters=supportersOnly(),training=Boolean(trainingConfigured);
    const updateCourse=async saved=>{
      Object.assign(course,saved);
      title.replaceChildren(courseState(course,'pilot-tag'),source('h2',course,'title'));
      courses=courses.map(item=>item.id===course.id?{...item,...saved}:item);
      await refreshList(false);
      if(closedToAll()!==paneClosed||supportersOnly()!==paneSupporters)await refreshParticipants();
    };
    function onTrainingConfigured() {
      if (training) return;
      training = true;
      refreshParticipants();
    }
    let activity=activityView(data,id);
    async function refreshParticipants(notice){
      try{
        const fresh=await api(endpoint(id)+'/report');
        if(version!==selectionVersion||selectedId!==id)return;
        paneClosed=closedToAll();paneSupporters=supportersOnly();
        const previous=panes.participants,next=participantView(fresh,id,version,notice,refreshParticipants,paneClosed,paneSupporters,training);
        next.id=previous.id;next.setAttribute('role','tabpanel');next.setAttribute('aria-labelledby','staff-tab-participants');next.hidden=previous.hidden;
        previous.replaceWith(next);panes.participants=next;
        const active=document.activeElement;if(notice&&!next.hidden&&(!active||active===document.body))next.focusEmail?.();
        const nextActivity=activityView(fresh,id);nextActivity.open=activity.open;activity.replaceWith(nextActivity);activity=nextActivity;
        status(msg,'');
      }catch(error){if(version===selectionVersion&&selectedId===id)status(msg,new Error(t('participantListRefreshError')));}
    }
    // The course page sends finalSurvey only for the one course that has the survey, so only that course gets the tab.
    const survey=finalSurvey?finalSurveyView(id,version):null;
    const certificates=courseCertificateView(course,version,()=>survey?.invalidate());
    const panes={responses:responseView(data.feedback,id,new Map(modules.map(m=>[m.id,m]))),participants:participantView(data,id,version,participantNotice,refreshParticipants,paneClosed,paneSupporters,training),...(survey?{finalSurvey:survey.element}:{}),courseCertificates:certificates.element,courseSetup:setupView(course,modules,id,updateCourse,perkCourse===true,onTrainingConfigured)};
    const buttons={};
    function activate(key){
      for(const name of Object.keys(panes)){
        panes[name].hidden=name!==key;buttons[name].setAttribute('aria-selected',String(name===key));buttons[name].tabIndex=name===key?0:-1;
      }
      // The address keeps the course and tab, so a reload or a return from the course page lands here again.
      setWorkspaceAddress(id, key);
      if(key==='finalSurvey')survey.open();
      if(key==='courseCertificates')certificates.open();
    }
    Object.entries(panes).forEach(([key,pane],index)=>{
      const b=button(key,()=>activate(key),true);b.id='staff-tab-'+key;b.setAttribute('role','tab');b.setAttribute('aria-controls','staff-pane-'+key);
      pane.id='staff-pane-'+key;pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby',b.id);
      b.addEventListener('keydown',e=>{
        const keys=Object.keys(panes);let next;
        if(e.key==='ArrowRight')next=keys[(index+1)%keys.length];
        else if(e.key==='ArrowLeft')next=keys[(index+keys.length-1)%keys.length];
        else if(e.key==='Home')next=keys[0];else if(e.key==='End')next=keys.at(-1);
        if(next){e.preventDefault();activate(next);buttons[next].focus();}
      });
      buttons[key]=b;tabs.append(b);
    });
    if(!Object.hasOwn(panes,selected))selected='responses';
    workspace.append(tabs,...Object.values(panes),activity);activate(selected);
    document.querySelectorAll('#staffCourses button').forEach(b=>{if(b.dataset.course===id)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
    status(msg,'');
  }catch(err){if(version===selectionVersion)status(msg,err);}
}

async function refreshList(fetchLatest=true){
  if(fetchLatest)({courses}=await api(endpoint()));const list=document.getElementById('staffCourses');list.replaceChildren();
  courses.forEach(c=>{
    const b=el('button','pilot-course-select');b.type='button';b.dataset.course=c.id;
    b.append(source('span',c,'title'),courseState(c));b.addEventListener('click',()=>{if(leave())showCourse(c.id);});
    if(c.id===selectedId)b.setAttribute('aria-current','page');list.append(b);
  });
}
async function allFeedback(){
  const version=++selectionVersion;selectedId=null;status(msg,t('loading'));
  document.querySelectorAll('#staffCourses button').forEach(b=>b.removeAttribute('aria-current'));
  setWorkspaceAddress();
  try{const data=await api('/api/admin/feedback');if(version!==selectionVersion)return;workspace.replaceChildren(responseView(data.feedback,null,new Map(courses.map(c=>[c.id,c]))));dirty.clear();status(msg,'');}
  catch(err){if(version===selectionVersion)status(msg,err);}
}
async function start(){status(msg,t('loading'));
  setPageTitle('teaching');
  try{
    ({courses}=await api(endpoint()));document.getElementById('teachingLink').hidden=false;root.replaceChildren();
    const hero=el('header','pilot-hero pilot-teaching-hero');hero.append(tr('h1','teaching'),tr('p','teachingIntro'));
    const layout=el('div','pilot-staff-layout'),nav=el('aside','pilot-staff-nav'),list=el('div','pilot-staff-list');list.id='staffCourses';workspace=el('div','pilot-staff-work');
    const create=button('newCourse',()=>{
      if(!leave())return;selectionVersion++;selectedId=null;workspace.replaceChildren();status(msg,'');const section=el('section','pilot-setup');
      setWorkspaceAddress();
      // The course is created once the POST answers: a list that cannot be read again right after must not read as a failed save
      // (staff would create it twice), so the list shows the course as the server returned it, and the course opens.
      section.append(tr('h2','newCourse'),makeEditor(null,false,null,async c=>{try{await refreshList();}catch{courses=[...courses.filter(x=>x.id!==c.id),c];await refreshList(false);}await showCourse(c.id,'courseSetup');}));workspace.append(section);
    },true);
    nav.append(tr('h2','courses'),list,button('allFeedback',()=>{if(leave())allFeedback();},true),create);layout.append(nav,workspace);root.append(hero,layout);
    await refreshList(false);
    const q=new URLSearchParams(location.search),wanted=courses.find(c=>c.id===q.get('course'))?.id||courses[0]?.id;
    // showCourse clears the line once the course is drawn, and leaves its error there when it cannot be; New course clears it itself.
    if(wanted)await showCourse(wanted,q.get('tab')||undefined);else create.click();
  }catch(err){status(msg,err);}
}
start();
})();
