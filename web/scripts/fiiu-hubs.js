(() => {
 'use strict';
 const {el,tr,link,button,source,api,status,dateNode,leaf,timeNode,contentCards,badges,countLabel,nextFor,underway,festivalOver,contactLine,limaDate,newTabNote,hoursLine,pulse,talkLink,checkinActivities,checkinState}=window.Fiiu;
 const hub=document.getElementById('fiiuHub'),widget=document.getElementById('fiiuDashboardBody'),message=document.getElementById('fiiuStatus');
 function communityActivity(){
  const project=document.getElementById('communityProjectFeature'),chela=document.getElementById('communityChelaFeature');
  // Once the meeting is over it is no longer "next": the label goes, its name and dates stay.
  if(limaDate()>'2027-01-15')document.getElementById('communitySchedule')?.remove();
  if(!project||!chela)return;
  let generation=0;
  const render=async()=>{
   const current=++generation,lang=window.nodalI18n?.lang||'en';
   const [projects,meetups]=await Promise.allSettled([
    api('/api/catalog?kind=project&sort=recent&state=all&limit=1&lang='+lang),
    api('/api/catalog?kind=learning_circle&q=Chela&sort=recent&state=all&limit=16&lang='+lang),
   ]);
   if(current!==generation)return;
   const first=projects.value?.items?.[0];
   const dated=(meetups.value?.items||[]).filter(item=>/\bchelas?\b/i.test(item.title)&&Number.isFinite(Date.parse(item.startsAt))).sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt));
   // A meetup is stored in UTC: an evening in Lima is already the next day there, so the day is read in Lima time.
   const day=item=>limaDate(new Date(item.startsAt));
   const today=limaDate(),next=dated.find(item=>day(item)>=today)||dated[dated.length-1];
   // A featured item is its name, linked, and who is behind it; an empty host shows nothing.
   const feature=(host,item)=>{
    host.replaceChildren();
    if(!item)return;
    const anchor=el('a','f-text-link',item.title);
    anchor.href='opportunities.html?id='+encodeURIComponent(item.id);
    host.append(anchor);
    if(item.publicByline||item.organization)host.append(el('p','community-byline',item.publicByline||item.organization));
   };
   feature(project,first);feature(chela,next);
   if(next){const when=leaf(new Date(next.startsAt));when.dateTime=day(next);chela.prepend(when);}
  };
  render();window.nodalI18n?.onChange(render);
 }
 function communityProposal(){
  const section=document.getElementById('proposals');
  if(!section)return;
  const kind=new URLSearchParams(window.location?.search).get('propose');
  if(!['chela','news','resource','mentoring'].includes(kind))return;
  const heading=document.getElementById('proposalHeading'),gate=document.getElementById('proposalGate'),form=document.getElementById('communityProposalForm'),feedback=document.getElementById('proposalStatus');
  const subject=form.elements.subject,details=form.elements.message,submit=form.querySelector('button');
  heading.replaceChildren(tr('span',kind+'Proposal'));
  // The form is what the person came for, so it stands right under the opening band: at the end of the page the news, which loads above it, pushed it
  // out of view after the page had gone to it.
  hub.after(section);
  let state='loading';
  const draw=()=>{
   gate.replaceChildren();form.hidden=state!=='ready';section.hidden=false;
   if(state==='loading')gate.append(tr('p','loading'));
   if(state==='guest'){
    const params=new URLSearchParams({next:'/community.html?propose='+kind+'#proposals',lang:window.nodalI18n?.lang||'en'});
    gate.append(link('proposalInvite','login.html?'+params,'f-button'));
   }
   if(state==='restricted'){
    gate.append(tr('p','proposalFounder'));
    if(document.documentElement?.dataset?.enrollment!=='paused')gate.append(link('communityFounder','fundadores.html','f-text-link'));
   }
   if(state==='error')gate.append(tr('p','proposalLoadError'),button('retry',check));
   if(state==='sent')gate.append(button('proposalAgain',()=>{state='ready';feedback.replaceChildren();draw();subject.focus();},'f-text-link'));
  };
  async function check(){
   state='loading';draw();
   try{
    const {eligible}=await api('/api/community/proposals?kind='+kind);
    if(typeof eligible!=='boolean')throw Error('missing eligibility');
    state=eligible?'ready':'restricted';
   }catch(error){state=error.status===401?'guest':'error';}
   draw();
  }
  form.addEventListener('submit',async event=>{
   event.preventDefault();if(submit.disabled||state!=='ready')return;
   submit.disabled=true;feedback.replaceChildren();
   try{
    await api('/api/community/proposals',{kind,title:subject.value,message:details.value,language:window.nodalI18n?.lang||'en'});
    state='sent';form.reset();feedback.replaceChildren(tr('span','proposalSent'));
   }catch(error){
    if(error.status===401)state='guest';
    else if(error.code==='founder_required')state='restricted';
    else feedback.replaceChildren(tr('span',error.status===429?'proposalRate':'proposalFailure'));
   }finally{submit.disabled=false;draw();}
  });
  check();window.nodalI18n?.onChange(draw);
  if(window.location?.hash==='#proposals')section.scrollIntoView({block:'start'});
 }
 if(hub){
  // Each section page delivers its opening band in its HTML; the rest of Resources and Knowledge is drawn by programme-hubs.js.
  if(hub.dataset.hub==='community'){communityActivity();communityProposal();}
  else window.renderProgrammeHub?.(hub,hub.dataset.hub);
  hub.append(newTabNote());status(message,'');
 }
 // The answers a complete registration has, the same rule as missingAnswers in fiiu.js: a count of those still missing.
 const missingAnswers=a=>['country','city','profile','nationalId','gender','motivation','previousAttendance'].filter(k=>!a[k]).length+(Number.isInteger(a.age)?0:1)+(Array.isArray(a.accessibility)&&a.accessibility.length?0:1)+(typeof a.publicOfficial==='boolean'?0:1);
 // Dashboard widget: registration state and next step first, then festival news. The h2 in dashboard.html names the festival.
 if(widget){
  const meta=el('p','f-widget-meta'),state=el('div','f-widget-status'),updates=el('section','f-widget-news'),newsHost=el('div','f-news');
  meta.append(tr('span','dates'),tr('span','spanishContent','content-language'));updates.append(tr('h3','news'),newsHost);widget.append(meta,state,updates,newTabNote());
  /* The registration and one news page (which also carries the event and the registration settings) draw the whole block: status, next session,
     badges and hours, then the news. On venue Wi-Fi either read can fail. That shows one error with one retry, which reads both again and redraws
     everything; a retry that redrew only the news used to leave a stale error, a second link to the same page and no next session.
     A refresh on the way back (background) reads behind the drawn block: a phone waking on venue Wi-Fi often fails a read for a moment, and clearing
     first turned a working block into the error box and collapsed it while it read. Only two good reads redraw it, in one step; a failed refresh
     keeps the block and the old loadedAt, so the next return tries again. Only an unconfirmed registration link is replaced. */
  let loading=false,loadedAt=0,registerLink=null;
  const programmeLink=()=>link('viewProgramme','fiiu.html#programme','f-button');
  /* "Next for you" reads "Happening now" while that block is under way, as on fiiu.html. shown: the plan and programme last drawn and their mark: what the
     line said (the block's id, ':live' while under way) and which blocks' check-in had closed. During the festival a check once a minute reads the block
     again when the mark changes, as a block starts or ends, or as a block's check-in closes, 30 minutes after it ends: the console's Recognition ledger
     (dashboard.js) then stops offering a block missed, though the line may not move. It runs while the console is on screen and stops after the last day. */
  let shown=null,timer=null;
  const markOf=(next,live,event)=>(next?next.id+(live?':live':''):'')+'|'+checkinActivities(event).filter(activity=>checkinState(activity)==='closed').map(activity=>activity.id).join(',');
  const mark=(registration,event)=>{const next=nextFor(registration,event);return markOf(next,Boolean(next&&underway(next)),event);};
  const moved=()=>Boolean(shown)&&mark(shown.registration,shown.event)!==shown.mark;
  const follow=()=>{if(!shown||limaDate()>shown.event.endsOn){clearInterval(timer);timer=null;return;}if(document.visibilityState!=='hidden'&&moved())load(true);};
  /* The live line (fiiu-live.js) for registered people and organisers: what is on, today's check-ins and the live conversations, with a way to the band on
     fiiu.html. It is mounted once and keeps itself up to date; a redraw of the block moves the same node, so it neither reads again nor starts over.
     Without a registration there is none, and no read for it. */
  const liveLine=el('div');liveLine.hidden=true;let live=null,liveNamed=null;
  const stopLive=()=>{live?.stop();live=null;liveLine.hidden=true;liveLine.replaceChildren();};
  const failure=()=>{const box=el('div','f-widget-error'),retry=button('retry',()=>{retry.disabled=true;load();});box.append(tr('p','loadError'),retry);return box;};
  async function load(background=false){
   if(loading)return;loading=true;
   if(!background){state.replaceChildren(tr('p','loading','f-muted'));newsHost.replaceChildren();updates.hidden=false;}
   const [mine,page]=await Promise.allSettled([api('/api/fiiu/registration'),api('/api/fiiu?kind=news')]);
   loading=false;
   const data=page.status==='fulfilled'?page.value:null;
   const open=data?.config?.registrationOpen===true;
   if(background&&(mine.status!=='fulfilled'||!data)){
    if(registerLink&&!open){registerLink.replaceWith(programmeLink());registerLink=null;}
    return;
   }
   if(data){contentCards(newsHost,data.content.slice(0,5),'noNews','h4');newsHost.append(link('allNews','fiiu.html#news','f-text-link'));}
   updates.hidden=!data;
   // Without the registration there is no status to show, so the error stands in for it, with the festival page as the way round.
   if(mine.status!=='fulfilled'){stopLive();state.replaceChildren(failure(),link('registration','fiiu.html','f-text-link'));return;}
   loadedAt=Date.now();shown=null;
   const me=mine.value,registration=me.registration,chips=el('div','f-widget-chips'),next=el('div','f-widget-next');
   // dashboard.js places the block by this on a phone: first for a registrant, after the greeting for an invitation to register.
   widget.dataset.registered=String(Boolean(registration));
   chips.append(registration?tr('span','statusRegistered','f-pill is-ok'):tr('span','statusNotRegistered','f-pill'));
   // A registration made at the door holds only a name, an email, a city and the block: it says it needs completing, as fiiu.html's hero does, and the
   // button below leads to it (eve audit #7).
   if(registration&&missingAnswers(registration.answers||{}))chips.append(tr('span','actionNeeded','f-pill is-pending'));
   if(registration&&registration.labStatus!=='none')chips.append(tr('span',registration.labStatus+'Short','f-pill is-'+registration.labStatus));
   // A registration keeps its way back; without one, the call to action follows the registration settings.
   if(!registration&&!me.isAdmin)stopLive();
   registerLink=!registration&&open?link('register','fiiu.html#registration','f-button'):null;
   state.replaceChildren(chips,next,registration?link('viewRegistration','fiiu.html#registration','f-button'):registerLink||programmeLink());
   // The festival-wide General conversation, with its open questions from the public pulse; nothing while none is open. A refresh reads the pulse again.
   const general=el('p','f-widget-general');general.hidden=true;state.append(general);
   pulse({fresh:background}).then(counts=>{const n=counts.open?.get('general');if(!n)return;general.append(talkLink('general',n,'f-text-link f-talk-link f-talk-general','talkGeneral'));general.hidden=false;});
   if(me.isAdmin){
    // The organisers' way in is a link beside its count: a second outlined button competed with the registration's own.
    const admin=el('div','f-widget-admin'),pending=el('span');admin.append(link('admin','fiiu-admin.html#participants','f-text-link'),pending);state.append(admin);
    api('/api/admin/fiiu/summary').then(data=>{const n=data.summary?.lab?.pending;if(Number.isSafeInteger(n)&&n>0)pending.append(countLabel(n,'pendingReviewOne','pendingReviewMany','f-pill is-pending'));}).catch(()=>{});
   }
   // The live line comes after the status's own actions, as a group under its h3: put between them, it took the registration button and the General link
   // under "En vivo" in the outline and moved the button away from the status it belongs to.
   state.append(liveLine);
   // The status stays; the next session and the badges need the event, so a failed news read puts the block's one retry here.
   if(!data){loadedAt=0;state.append(failure());return;}
   // The line leaves out the session the block names as the person's next (liveNamed, set below), so it never says the same thing twice.
   liveNamed=null;if((registration||me.isAdmin)&&!live&&window.Fiiu.live)live=window.Fiiu.live.mount(liveLine,{compact:true,event:data.event,organiser:Boolean(me.isAdmin),named:()=>liveNamed});
   // The console's Recognition ledger draws its FIIU family from these same two reads, so it makes no request of its own: dashboard.js (loaded before
   // this file) listens on document for this event. Only two good reads hand over, on the first draw and on a refresh; after a failed read the ledger
   // keeps what it shows, and without a registration (null) it shows no festival family.
   if(typeof CustomEvent==='function')document.dispatchEvent?.(new CustomEvent('nodal:fiiu-festival',{detail:{registration,attendance:me.attendance,event:data.event}}));
   if(registration){
    const box=el('div','f-badges');state.append(box);const upcoming=nextFor(registration,data.event),now=Boolean(upcoming&&underway(upcoming));liveNamed=upcoming?.id||null;
    shown={registration,event:data.event,mark:markOf(upcoming,now,data.event)};if(!timer&&limaDate()<=data.event.endsOn)timer=setInterval(follow,60000);
    if(upcoming){const line=el('p','f-next');line.append(tr('span',now?'nowForYou':'nextForYou','f-next-label'),dateNode(upcoming.date,'span','short','f-next-date'));if(upcoming.time)line.append(timeNode(upcoming.time,'span','f-next-time'));line.append(source('span',upcoming.title,'f-next-title'));if(upcoming.venue)line.append(source('span',upcoming.venue,'f-next-venue'));next.append(line);
     // The next block's session page, with its questions, from the same pulse read as the General link above.
     pulse().then(counts=>{const n=counts.get(upcoming.id);if(n)line.append(talkLink(upcoming.id,n));});}
    // One short line until attendance is confirmed keeps the widget compact; fiiu.html carries the full explanation. Confirmed sessions add their hours.
    // After the festival there is no QR to scan, so the line says how to claim a block attended without checking in.
    const missed=festivalOver(data.event)&&contactLine('missedAttendance',data.event.contact);
    badges(box,me.attendance,data.event,{hint:missed||'badgesHintShort'});const hours=hoursLine(me.attendance,data.event);if(hours)box.append(hours);
   }
  }
  load();
  // A phone left on the console between sessions reads the block again when it comes back after a while, or at once when its session started or ended meanwhile.
  document.addEventListener?.('visibilitychange',()=>{if(document.visibilityState==='visible'&&loadedAt&&(Date.now()-loadedAt>15*60000||moved()))return load(true);});
 }
})();
