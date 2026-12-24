import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createFiiuHarness,descendants,key,flush,content} from './helpers/fiiu-ui-harness.js';

const Q='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',Q2='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const M1='10000000-0000-4000-8000-000000000001',M2='10000000-0000-4000-8000-000000000002',M3='10000000-0000-4000-8000-000000000003',M4='10000000-0000-4000-8000-000000000004';
const F1='f0000000-0000-4000-8000-000000000001',F2='f0000000-0000-4000-8000-000000000002';
const CLIENT='cccccccc-cccc-4ccc-8ccc-000000000000';
const ACTIVITY={id:'day1-am',title:'El poder de lo local',date:'2026-10-21',time:'09:00–13:00',venue:'Auditorio MALI, Cercado de Lima',sessions:[['09:00–10:00','¡Bienvenidos al FIIU 11!']],registration:'general',period:'morning'};
const question=(over={})=>({id:Q,activityId:'day1-am',talk:'¡Bienvenidos al FIIU 11!',body:'¿Qué te llevas de esta mañana?',status:'open',revision:3,messageCount:2,createdAt:'2026-10-21T13:55:00.000Z',...over});
const message=(id,over={})=>({id,author:'Ana T.',organiser:false,mine:false,body:'Hola a todas',files:[],likeCount:0,liked:false,createdAt:'2026-10-21T14:05:00.000Z',seq:1,...over});
const thread=(over={})=>({question:question(over.question),activity:ACTIVITY,messages:over.messages??[message(M1,{seq:1}),message(M2,{author:'Flavia R.',organiser:true,body:'Bienvenidas',createdAt:'2026-10-21T14:07:00.000Z',seq:2})],before:over.before??null,revision:over.revision??3,me:{draftKey:'viewer-ana',organiser:false,canPost:true,...over.me}});
// A ?since= answer as the server sends it: the changes, then the question as it is now (its text, talk and status ride on every answer).
const since=(revision,changes=[],over={})=>({revision,changes,question:question({revision,...over})});
// Changes carry no liked flag: one answer serves every viewer, and the page keeps its own.
const bare=view=>{const {liked,...rest}=view;return rest;};
// A clock frozen at one Lima moment (the festival's first morning) that a test can move forward.
const clock=(iso='2026-10-21T09:30:00-05:00')=>{let at=Date.parse(iso);return class extends Date{constructor(...args){super(...(args.length?args:[at]));}static now(){return at;}static advance(ms){at+=ms;}};};
// routes answer 'METHOD path'; a function answer gets the request. Unknown requests are 404s, so a stray call shows up as a failure.
async function page(routes={},{search='?q='+Q,context={}}={}){
 let n=0;const table={['GET /api/fiiu/questions/'+Q]:thread(),['GET /api/fiiu/questions?activityId=day1-am']:{activity:ACTIVITY,questions:[question()]},'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',3,'open']]},...routes};
 return createFiiuHarness(request=>{const answer=table[request.method+' '+request.path];return answer===undefined?{status:404,data:{error:'not found'}}:typeof answer==='function'?answer(request):answer;},
  {page:'fiiu-talk',search,pathname:'/fiiu-session.html',context:{Date:clock(),crypto:{randomUUID:()=>'cccccccc-cccc-4ccc-8ccc-'+String(n++).padStart(12,'0')},...context}});
}
const rows=h=>h.root.querySelectorAll('.f-talk-msg');
const row=(h,id)=>rows(h).find(node=>node.dataset.id===id);
const composer=h=>h.root.querySelector('.f-talk-composer');
const classes=node=>node.className.split(' ');
const sent=(h,method,path)=>h.requests.filter(request=>request.method===method&&(path instanceof RegExp?path.test(request.path):request.path===path));
const submit=h=>composer(h).listeners.submit({preventDefault(){}});
const later=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const links=node=>node.querySelectorAll('a');
const MESSAGES='/api/fiiu/questions/'+Q+'/messages';
// The session page's parts: the header, the questions area, and the question list's links (a tap is a plain click).
const sessionHead=h=>h.root.querySelector('.f-talk-session'),qa=h=>h.root.querySelector('.f-talk-qa'),picks=h=>h.root.querySelectorAll('.f-talk-pick');
const tap=node=>node.listeners.click({preventDefault(){node.prevented=true;},button:0});
const LIST='/api/fiiu/questions?activityId=day1-am';
// After a refusal that says the question closed, the page reads it again: the first read is the page load, the next ones see the close.
const closesOnRefusal=()=>{let reads=0;return ()=>reads++?thread({question:{status:'closed',revision:4},me:{canPost:false},revision:4}):thread();};

test('the chat shows the block, the talk and the question, then the messages oldest first with the organiser label and Lima times',async()=>{
 const yesterday=message(M3,{body:'Llegué temprano',createdAt:'2026-10-20T20:00:00.000Z',seq:1});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[yesterday,message(M1,{seq:2}),message(M2,{author:'Flavia R.',organiser:true,body:'Bienvenidas',createdAt:'2026-10-21T14:07:00.000Z',seq:3})]})});
 const box=h.root.querySelector('.f-talk'),head=sessionHead(h);
 assert.equal(head.querySelector('h1').textContent,'El poder de lo local');assert.equal(head.querySelector('.f-talk-kicker').querySelector('[data-fiiu-date]').dataset.fiiuDate,'2026-10-21');
 const when=head.querySelector('.f-talk-when');assert.match(content(when),/09:00–13:00/);assert.match(content(when),/Auditorio MALI/);
 assert.equal(box.querySelector('.f-talk-talk').textContent,'¡Bienvenidos al FIIU 11!');
 const quote=box.querySelector('.f-talk-question');assert.equal(quote.tagName,'blockquote');assert.equal(quote.textContent,'¿Qué te llevas de esta mañana?');
 const log=box.querySelector('.f-talk-log');assert.equal(log.tagName,'ol');assert.equal(log.role,'log');assert.equal(log['aria-live'],'off');assert.equal(log['aria-label'],'Conversation');
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M3,M1,M2]);assert.equal(row(h,M1).dataset.seq,'2');
 assert.equal(key(row(h,M1),'talkOrganiser'),undefined);assert.ok(key(row(h,M2),'talkOrganiser'),'an organiser message carries the FIIU organisers label');
 const time=row(h,M1).querySelector('time');assert.equal(time.textContent,'09:05','Lima time, UTC−5');assert.equal(time.dateTime,'2026-10-21T14:05:00.000Z');
 assert.equal(row(h,M1).querySelector('[data-fiiu-date]'),null,'a message from today shows the time only');
 assert.equal(row(h,M3).querySelector('time').querySelector('[data-fiiu-date]').dataset.fiiuDate,'2026-10-20','an older message adds its Lima date');assert.match(content(row(h,M3).querySelector('time')),/15:00/);
 assert.equal(box.querySelector('.f-talk-empty').hidden,true);assert.equal(box.querySelector('.f-talk-earlier').hidden,true);
 assert.equal(h.ctx.document.title,'NODAL · El poder de lo local','the tab names the session');assert.equal(h.message.textContent,'');
 assert.equal(h.timers.length,1);assert.equal(h.timers[0].delay,4000);
 assert.ok(h.root.querySelectorAll('span').some(node=>node.id==='f-newtab'),'links that open a new tab are described');
});

test('an empty conversation invites the first answer',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[]})});
 assert.equal(h.root.querySelector('.f-talk-empty').hidden,false);assert.ok(key(h.root,'talkEmpty'));
});

test('a guest is asked to sign in and come back, an account without a registration to register, and a hidden question is unavailable',async()=>{
 // A question the public pulse does not list has no session to show: the whole page says how to take part (a listed one: see the lane B review tests).
 const unlisted={'GET /api/fiiu/pulse':{questions:[]}};
 const guest=await page({...unlisted,['GET /api/fiiu/questions/'+Q]:{status:401,data:{error:'sign in required'}}});
 assert.ok(key(guest.root,'talkSignIn'));assert.ok(key(guest.root,'talkSignInHint'));
 assert.equal(links(guest.root).find(a=>a.href.startsWith('login.html')).href,'login.html?next='+encodeURIComponent('/fiiu-session.html?q='+Q));
 assert.equal(guest.timers.length,0,'nothing polls before access is settled');
 const outsider=await page({...unlisted,'GET /api/fiiu?kind=news':PROGRAMME,['GET /api/fiiu/questions/'+Q]:{status:403,data:{error:'festival registration required',code:'not_registered'}}});
 assert.ok(key(outsider.root,'talkRegister'));assert.ok(key(outsider.root,'talkRegisterHint'));assert.ok(links(outsider.root).some(a=>a.href==='fiiu.html#registration'));
 const hidden=await page({['GET /api/fiiu/questions/'+Q]:{status:404,data:{error:'not found',code:'question_unavailable'}}});
 assert.ok(key(hidden.root,'talkUnavailable'));assert.ok(links(hidden.root).some(a=>a.href==='fiiu.html#programme'));
 assert.deepEqual(hidden.timers.map(timer=>timer.delay),[8000],'a hidden question only watches the public pulse, slowly');
 // An outage is an error with a retry, never "signed out".
 let calls=0;const down=await page({['GET /api/fiiu/questions/'+Q]:()=>calls++?thread():{status:503,data:{}}});
 assert.ok(key(down.root,'talkError'));assert.equal(key(down.root,'talkSignIn'),undefined);
 await key(down.root,'retry').listeners.click();await flush();assert.ok(down.root.querySelector('.f-talk-log'));assert.equal(down.timers.length,1);
 const broken=await page({},{search:'?q=nope'});assert.ok(key(broken.root,'talkUnavailable'));assert.equal(broken.requests.length,0,'a malformed address asks the server nothing');
});

test('a message appears at once as sending and leaves the composer; a failure keeps it in its row with Retry and the same clientId; success shows the server row',async()=>{
 const answers=[later(),later()];let n=0;
 const h=await page({['POST '+MESSAGES]:()=>answers[n++].promise});
 const text=composer(h).querySelector('textarea');text.value='  Me llevo la idea de barrio  ';text.focus();
 submit(h);await flush();assert.equal(text.value,'','the composer empties at once');
 submit(h);await flush();assert.equal(sent(h,'POST',MESSAGES).length,1,'a second tap while sending posts nothing');assert.equal(rows(h).filter(node=>node.dataset.pending).length,1);
 const pending=rows(h).at(-1);assert.ok(classes(pending).includes('is-pending'));assert.ok(key(pending,'talkSending'));assert.equal(content(pending.querySelector('.f-talk-body')).trim(),'Me llevo la idea de barrio');
 answers[0].resolve({status:503,data:{error:'unavailable'}});await flush();
 const failed=rows(h).at(-1);assert.ok(classes(failed).includes('is-failed'));assert.ok(key(failed,'talkNotSent'));assert.ok(key(failed,'talkRetry'));
 assert.equal(content(failed.querySelector('.f-talk-body')).trim(),'Me llevo la idea de barrio','the failed row keeps the message');assert.equal(text.value,'');assert.equal(composer(h).querySelector('.f-talk-status').dataset.fiiuText,'talkError');
 text.focused=false;key(failed,'talkRetry').listeners.click();await flush();
 assert.ok(classes(rows(h).at(-1)).includes('is-pending'),'a retry shows the sending state again');
 answers[1].resolve({status:201,data:{message:message(M3,{mine:true,body:'Me llevo la idea de barrio',createdAt:'2026-10-21T14:20:00.000Z',seq:4})}});await flush();
 const posts=sent(h,'POST',MESSAGES);
 assert.deepEqual(posts.map(request=>request.body),[{clientId:CLIENT,body:'Me llevo la idea de barrio',fileIds:[]},{clientId:CLIENT,body:'Me llevo la idea de barrio',fileIds:[]}],'the retry repeats the same clientId and content');
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3]);assert.ok(classes(row(h,M3)).includes('is-mine'));assert.ok(!classes(row(h,M3)).includes('is-pending'));
 assert.equal(text.value,'');assert.equal(text.focused,true,'focus returns to the composer');assert.equal(composer(h).querySelector('.f-talk-status').textContent,'');
 assert.equal(row(h,M3).querySelector('.f-talk-like'),null,'your own message has no like button');assert.ok(key(row(h,M3),'talkDelete'));
});

test('a message that reached the server before its answer was lost appears once after Retry',async()=>{
 let revision=3,posts=0;
 const mine=message(M3,{mine:true,body:'Una vez',createdAt:'2026-10-21T14:20:00.000Z',seq:4});
 const h=await page({['POST '+MESSAGES]:()=>posts++?{status:200,data:{message:mine}}:{status:503,data:{}},'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[mine])});
 composer(h).querySelector('textarea').value='Una vez';submit(h);await flush();
 assert.ok(classes(rows(h).at(-1)).includes('is-failed'));
 revision=4;await h.tickTimers();assert.ok(row(h,M3),'the poll brings the message the server kept');
 await key(rows(h).find(node=>classes(node).includes('is-failed')),'talkRetry').listeners.click();await flush();
 assert.deepEqual(sent(h,'POST',MESSAGES).map(request=>request.body.clientId),[CLIENT,CLIENT]);
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3],'one row, no pending or failed copy');
 assert.equal(composer(h).querySelector('textarea').value,'');
});

test('Ctrl or Command with Enter sends, an empty draft sends nothing, and the counter appears near the limit',async()=>{
 const h=await page({['POST '+MESSAGES]:request=>({status:201,data:{message:message(M3,{mine:true,body:request.body.body,seq:4})}})});
 const text=composer(h).querySelector('textarea'),left=composer(h).querySelector('.f-talk-left');
 text.value='   ';await text.listeners.keydown({key:'Enter',ctrlKey:true,preventDefault(){}});await flush();assert.equal(sent(h,'POST',MESSAGES).length,0);
 text.value='x'.repeat(950);text.listeners.input();assert.equal(left.hidden,false);assert.equal(left.textContent,'50 characters left');
 text.value='😀'.repeat(999);text.listeners.input();assert.equal(left.textContent,'1 character left','an emoji counts once, as the server counts code points');
 text.value='😀'.repeat(1001);text.listeners.input();submit(h);await flush();assert.equal(sent(h,'POST',MESSAGES).length,0,'over the limit nothing is sent');assert.equal(composer(h).querySelector('.f-talk-status').dataset.fiiuText,'talkTooLong');
 text.value='Hola';text.listeners.input();assert.equal(left.hidden,true);
 await text.listeners.keydown({key:'Enter',metaKey:true,preventDefault(){}});await flush();assert.equal(sent(h,'POST',MESSAGES).length,1);
});

test('polling asks for changes only when the pulse moves, patches rows in place and leaves the draft and focus alone',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q2,'day1-am',9,'open'],[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(5,[message(M3,{body:'Nuevo',createdAt:'2026-10-21T14:06:00.000Z',seq:4}),{id:M1,seq:5,gone:true}])});
 const text=composer(h).querySelector('textarea');text.value='borrador';text.focus();
 await h.tickTimers();assert.equal(sent(h,'GET','/api/fiiu/pulse').length,1);assert.equal(sent(h,'GET',/since=/).length,0,'an unchanged revision fetches nothing');
 revision=5;await h.tickTimers();assert.equal(sent(h,'GET',/since=/).length,1);
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M3,M2],'the new message takes its place by time and the gone one leaves');
 assert.equal(text.value,'borrador');assert.equal(text.focused,true);assert.ok(descendants(h.root).includes(text),'the composer is the same element');
 await h.tickTimers();assert.equal(sent(h,'GET',/since=/).length,1,'the known revision moved to 5');
 await h.visible(false);await h.tickTimers();assert.equal(sent(h,'GET','/api/fiiu/pulse').length,3,'a hidden tab does not poll');
 await h.visible(true);await flush();assert.equal(sent(h,'GET','/api/fiiu/pulse').length,4,'coming back polls at once');
});

// Eve audit #8: iOS 15.0–15.3 and old Android WebViews have no Array.prototype.at, so a poll that used it threw and the chat stopped updating.
test('the live chat keeps updating on a phone without Array.prototype.at (iOS 15.0–15.3)',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(5,[message(M3,{body:'Nuevo',createdAt:'2026-10-21T14:30:00.000Z',seq:4})])});
 vm.runInContext('delete Array.prototype.at',h.ctx);
 revision=5;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3],'the new answer arrives');assert.equal(key(h.root,'talkPaused'),undefined,'and the updates are not paused');
});

test('no script of the festival pages calls Array.prototype.at, which iOS 15.0–15.3 lacks',()=>{
 for(const name of ['fiiu-ui','fiiu','fiiu-talk','fiiu-hubs','fiiu-live','fiiu-checkin','fiiu-qr','fiiu-admin'])assert.doesNotMatch(readFileSync(new URL('../web/scripts/'+name+'.js',import.meta.url),'utf8'),/\.at\(/,name);
});

test('a failing pulse backs off exponentially, says in the dock that updates are paused, and recovers',async()=>{
 const Clock=clock();let up=false;
 const h=await page({'GET /api/fiiu/pulse':()=>up?{questions:[[Q,'day1-am',3,'open']]}:{status:503,data:{}}},{context:{Date:Clock}});
 const pulses=()=>sent(h,'GET','/api/fiiu/pulse').length;
 const paused=()=>h.root.querySelector('.f-talk-dock').querySelector('.f-talk-note');
 await h.tickTimers();assert.equal(pulses(),1);assert.equal(paused().dataset.fiiuText,'talkPaused');
 Clock.advance(8000);await h.tickTimers();assert.equal(pulses(),2,'8 s after the first failure');
 Clock.advance(8000);await h.tickTimers();assert.equal(pulses(),2,'after 2 failures the next try waits 16 s');
 Clock.advance(8000);up=true;await h.tickTimers();assert.equal(pulses(),3);assert.equal(paused().textContent,'');
 await h.tickTimers();assert.equal(pulses(),4,'success resets the backoff');
});

test('a firewall challenge pauses the chat like an outage, waits as long as it asks, and never takes the conversation away',async()=>{
 // Vercel's Security Checkpoint answers every request from a flagged address (a venue's Wi-Fi) with its own 403 page for a minute or two.
 const Clock=clock(),checkpoint={status:403,html:'<!DOCTYPE html><title>Vercel Security Checkpoint</title>',headers:{'x-vercel-mitigated':'challenge','retry-after':'30'}};let blocked=true;
 const h=await page({'GET /api/fiiu/pulse':()=>blocked?checkpoint:{questions:[[Q,'day1-am',3,'open']]},['POST '+MESSAGES]:checkpoint},{context:{Date:Clock}});
 const pulses=()=>sent(h,'GET','/api/fiiu/pulse').length,paused=()=>h.root.querySelector('.f-talk-dock').querySelector('.f-talk-note');
 await h.tickTimers();assert.equal(pulses(),1);
 assert.equal(paused().dataset.fiiuText,'talkPaused','updates are paused: not the reader’s connection, not their account');assert.equal(rows(h).length,2,'the conversation stays');assert.ok(composer(h),'and so does the composer');
 const text=composer(h).querySelector('textarea');text.value='Desde la sala';submit(h);await flush();
 assert.equal(composerStatus(h),'talkError');assert.ok(rows(h).find(node=>classes(node).includes('is-failed')),'the message waits with Retry');
 Clock.advance(29000);await h.tickTimers();assert.equal(pulses(),1,'the backoff alone would try after 8 s; the checkpoint asked for 30');
 Clock.advance(1000);blocked=false;await h.tickTimers();assert.equal(pulses(),2);assert.equal(paused().textContent,'');
});

test('a reset reloads the conversation and keeps the draft; a question that leaves the pulse becomes unavailable and polling stops',async()=>{
 let loads=0,pulse=[[Q,'day1-am',4,'open']];
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>{loads++;return loads===3?{status:404,data:{code:'question_unavailable'}}:thread({revision:loads===2?250:3,messages:loads===2?[message(M4,{seq:250})]:undefined});},
  'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+MESSAGES+'?since=3']:{reset:true,revision:250}});
 const text=composer(h).querySelector('textarea');text.value='sigo escribiendo';text.focus();
 await h.tickTimers();assert.equal(loads,2);assert.deepEqual(rows(h).map(node=>node.dataset.id),[M4]);
 assert.equal(composer(h).querySelector('textarea'),text,'the same composer');assert.equal(text.value,'sigo escribiendo');assert.equal(text.focused,true);
 pulse=[];await h.tickTimers();assert.equal(loads,3);assert.ok(key(qa(h),'talkUnavailable'));
 assert.equal(sessionHead(h).querySelector('h1').textContent,'El poder de lo local','the session stays above');assert.equal(h.timers[0].cleared,true);
});

test('new messages below the fold raise the pill instead of scrolling, and near the bottom the page follows them',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[message(M3,{seq:4,createdAt:'2026-10-21T14:10:00.000Z'})]),
  ['GET '+MESSAGES+'?since=4']:since(5,[message(M4,{seq:5,createdAt:'2026-10-21T14:11:00.000Z'})])});
 const scroller={scrollHeight:3000,scrollTop:0,clientHeight:800};h.ctx.document.scrollingElement=scroller;
 const pill=h.root.querySelector('.f-talk-new');assert.equal(pill.hidden,true);assert.equal(pill.dataset.fiiuText,'talkNew');
 revision=4;await h.tickTimers();assert.equal(pill.hidden,false);assert.equal(scroller.scrollTop,0,'a reader higher up stays where they are');
 pill.listeners.click();assert.equal(pill.hidden,true);assert.equal(scroller.scrollTop,3000);
 scroller.scrollTop=2150;revision=5;await h.tickTimers();assert.equal(pill.hidden,true);assert.equal(scroller.scrollTop,3000,'near the bottom the page follows');
});

test('earlier messages load above the first page',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({before:'cursor-1'}),['GET '+MESSAGES+'?before=cursor-1']:{messages:[message(M3,{createdAt:'2026-10-21T13:58:00.000Z',seq:0})],before:null}});
 const earlier=h.root.querySelector('.f-talk-earlier');assert.equal(earlier.hidden,false);
 await earlier.listeners.click();await flush();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M3,M1,M2]);assert.equal(earlier.hidden,true);
});

test('a like on a message older than the loaded page changes nothing on screen until earlier messages are loaded',async()=>{
 let revision=3;const old=over=>message(M3,{body:'Llegué temprano',createdAt:'2026-10-21T13:58:00.000Z',...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({before:'cursor-1'}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[old({likeCount:1,seq:4})]),
  ['GET '+MESSAGES+'?since=4']:since(5,[message(M4,{seq:5,createdAt:'2026-10-21T14:10:00.000Z'})]),
  ['GET '+MESSAGES+'?before=cursor-1']:{messages:[old({likeCount:1,seq:4})],before:null}});
 const scroller={scrollHeight:3000,scrollTop:0,clientHeight:800};h.ctx.document.scrollingElement=scroller;const pill=h.root.querySelector('.f-talk-new');
 revision=4;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2],'no row out of context above the gap');assert.equal(pill.hidden,true,'nothing new is below');assert.equal(scroller.scrollTop,0);
 revision=5;await h.tickTimers();assert.equal(sent(h,'GET',MESSAGES+'?since=4').length,1,'the known revision still moved');
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M4]);assert.equal(pill.hidden,false,'a really new message still raises the pill');
 await h.root.querySelector('.f-talk-earlier').listeners.click();await flush();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M3,M1,M2,M4]);assert.match(content(row(h,M3)),/Llegué temprano/);
});

test('a like shows at once, the server count wins, a failure reverts it, and your own messages show their count without a button',async()=>{
 const put=later();
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{likeCount:1,seq:1}),message(M2,{mine:true,likeCount:2,seq:2})]}),
  ['PUT /api/fiiu/messages/'+M1+'/like']:()=>put.promise,['DELETE /api/fiiu/messages/'+M1+'/like']:{status:503,data:{}}});
 const like=row(h,M1).querySelector('.f-talk-like'),count=()=>like.querySelector('.f-talk-like-n').textContent;
 assert.equal(like['aria-pressed'],'false');assert.equal(count(),'1');assert.ok(key(like,'talkLike'));
 like.listeners.click();await flush();assert.equal(like['aria-pressed'],'true');assert.equal(count(),'2','optimistic');
 like.listeners.click();await flush();assert.equal(sent(h,'PUT','/api/fiiu/messages/'+M1+'/like').length,1,'a second tap waits for the first');
 put.resolve({likeCount:5,liked:true});await flush();assert.equal(count(),'5','the server count wins');assert.equal(row(h,M1).querySelector('.f-talk-like'),like,'patched in place');
 await like.listeners.click();await flush();assert.equal(sent(h,'DELETE','/api/fiiu/messages/'+M1+'/like').length,1);
 assert.equal(like['aria-pressed'],'true');assert.equal(count(),'5','a failure reverts');assert.equal(composer(h).querySelector('.f-talk-status').dataset.fiiuText,'talkError');
 assert.equal(row(h,M2).querySelector('.f-talk-like'),null);assert.match(content(row(h,M2)),/2 likes/);
});

test('deleting your own message asks first, then removes it',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{mine:true,seq:1})]}),['DELETE /api/fiiu/messages/'+M1]:{ok:true}});
 h.ctx.window.confirm=()=>false;await key(row(h,M1),'talkDelete').listeners.click();await flush();assert.equal(sent(h,'DELETE','/api/fiiu/messages/'+M1).length,0);assert.ok(row(h,M1));
 let asked='';h.ctx.window.confirm=text=>{asked=text;return true;};await key(row(h,M1),'talkDelete').listeners.click();await flush();
 assert.equal(asked,'Delete this message for everyone?');assert.equal(row(h,M1),undefined);assert.equal(h.root.querySelector('.f-talk-empty').hidden,false);
});

const file=(name,type,size)=>({name,type,size,lastModified:1});
const b64=text=>Buffer.from(text).toString('base64');
// FileReader as the page uses it: readAsDataURL, then onload with a data: URL (blob: URLs are forbidden by the CSP).
class Reader{readAsDataURL(blob){this.result=`data:${blob.type};base64,`+b64(blob.label||blob.name);this.onload();}}
const choose=(h,files)=>{const input=composer(h).querySelector('input');input.files=files;input.listeners.change();};
const composerStatus=h=>composer(h).querySelector('.f-talk-status').dataset.fiiuText;
const chips=h=>composer(h).querySelectorAll('.f-talk-chip');

test('choosing files checks the count, the type and the PDF size before any work',async()=>{
 const h=await page(),input=composer(h).querySelector('input');
 assert.equal(input.type,'file');assert.equal(input.multiple,true);assert.equal(input.accept,'image/jpeg,image/png,image/webp,application/pdf');assert.equal(input.hidden,true);assert.ok(key(composer(h),'talkAttach'));
 choose(h,[1,2,3,4].map(i=>file(`foto${i}.jpg`,'image/jpeg',1000)));assert.equal(composerStatus(h),'talkTooManyFiles');assert.equal(chips(h).length,0);
 choose(h,[file('notas.txt','text/plain',10)]);assert.equal(composerStatus(h),'talkFileType');
 choose(h,[file('foto.heic','image/heic',10)]);assert.equal(composerStatus(h),'talkFileType');
 choose(h,[file('grande.pdf','application/pdf',4*1024*1024)]);assert.equal(composerStatus(h),'talkFileSize');
 choose(h,[file('programa.pdf','application/pdf',1000),file('foto.jpg','image/jpeg',5*1024*1024)]);assert.equal(chips(h).length,2);assert.equal(composer(h).querySelector('.f-talk-status').textContent,'');
 choose(h,[file('a.png','image/png',1),file('b.png','image/png',1)]);assert.equal(composerStatus(h),'talkTooManyFiles','3 files per message in total');assert.equal(chips(h).length,2);
 key(chips(h)[0],'talkRemoveFile').listeners.click();assert.equal(chips(h).length,1);assert.match(content(chips(h)[0]),/foto\.jpg/);
});

test('a photo the browser cannot decode is refused over 3 MB and sent as it is under, without a thumbnail',async()=>{
 const broken={createImageBitmap:async()=>{throw new Error('cannot decode');},FileReader:Reader};
 const big=await page({},{context:broken});
 big.ctx.document.createElement=(make=>tag=>tag==='canvas'?assert.fail('nothing is drawn'):make(tag))(big.ctx.document.createElement);
 const text=composer(big).querySelector('textarea');text.value='Mira esto';choose(big,[file('enorme.jpg','image/jpeg',4*1024*1024)]);
 submit(big);await flush();
 assert.equal(composerStatus(big),'talkFileSize');assert.equal(big.requests.filter(request=>request.method==='POST').length,0,'nothing is sent');
 assert.equal(rows(big).filter(node=>node.dataset.pending).length,0,'no pending or failed row is left');assert.equal(text.value,'Mira esto');assert.equal(chips(big).length,1,'the draft keeps its file');
 const small=await page({'POST /api/fiiu/files':{status:201,data:{file:{id:F1,name:'foto.jpg',mime:'image/jpeg',size:2097152,width:null,height:null,thumb:false}}},['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'',files:[{id:F1,name:'foto.jpg',mime:'image/jpeg',size:2097152,width:null,height:null,thumb:false}],seq:4})}}},{context:broken});
 choose(small,[file('foto.jpg','image/jpeg',2*1024*1024)]);submit(small);await flush();
 assert.deepEqual(sent(small,'POST','/api/fiiu/files').map(request=>request.body),[{name:'foto.jpg',mime:'image/jpeg',data:b64('foto.jpg')}]);
 assert.deepEqual(sent(small,'POST',MESSAGES)[0].body,{clientId:CLIENT,body:'',fileIds:[F1]});
 const image=row(small,M3).querySelector('.f-talk-image');assert.equal(image.href,'/api/fiiu/files/'+F1);assert.equal(image.target,'_blank');
 const img=image.querySelector('img');assert.equal(img.src,'/api/fiiu/files/'+F1+'?size=thumb');assert.equal(img.loading,'lazy');assert.equal(img.alt,'foto.jpg');
 assert.equal(chips(small).length,0,'the sent file leaves the draft');
});

test('a decoded photo is redrawn on white as a JPEG of at most 1600 px with a thumbnail of at most 480 px under 100 KB',async()=>{
 const drawn=[],opened=[];
 const canvas=()=>({width:0,height:0,getContext:()=>({set fillStyle(value){drawn.push('fill '+value);},fillRect(){drawn.push('rect');},drawImage(image,x,y,w,hgt){drawn.push(`draw ${w}x${hgt}`);}}),
  toBlob(callback,type,quality){callback({type,size:quality===0.7?150*1024:quality===0.5?60*1024:400*1024,label:`${this.width}x${this.height}@${quality}`});}});
 const h=await page({'POST /api/fiiu/files':request=>({status:201,data:{file:{id:request.body.mime==='application/pdf'?F2:F1,name:request.body.name,mime:request.body.mime,size:1,width:request.body.width??null,height:request.body.height??null,thumb:Boolean(request.body.thumb)}}}),
  ['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'Fotos',seq:4,files:[{id:F1,name:'foto.jpg',mime:'image/jpeg',size:409600,width:1600,height:1200,thumb:true},{id:F2,name:'programa.pdf',mime:'application/pdf',size:1258291,width:null,height:null,thumb:false}]})}}},
  {context:{createImageBitmap:async(source,options)=>{opened.push(options);return {width:4000,height:3000,close(){}};},FileReader:Reader}});
 h.ctx.document.createElement=(make=>tag=>tag==='canvas'?canvas():make(tag))(h.ctx.document.createElement);
 composer(h).querySelector('textarea').value='Fotos';choose(h,[file('foto.png','image/png',6*1024*1024),file('programa.pdf','application/pdf',1258291)]);submit(h);await flush();
 assert.equal(opened.length,1);assert.equal(opened[0].imageOrientation,'from-image','the photo is turned upright before it is redrawn');
 assert.deepEqual(drawn.slice(0,3),['fill #fff','rect','draw 1600x1200'],'white first, so transparency does not turn black');
 const [photo,pdf]=sent(h,'POST','/api/fiiu/files').map(request=>request.body);
 assert.deepEqual(photo,{name:'foto.jpg',mime:'image/jpeg',data:b64('1600x1200@0.85'),width:1600,height:1200,thumb:{mime:'image/jpeg',data:b64('480x360@0.5'),width:480,height:360}},'a thumbnail over 100 KB is encoded again at 0.5');
 assert.deepEqual(pdf,{name:'programa.pdf',mime:'application/pdf',data:b64('programa.pdf')});
 assert.deepEqual(sent(h,'POST',MESSAGES)[0].body.fileIds,[F1,F2]);
 const shown=row(h,M3);assert.equal(shown.querySelector('img').width,1600);assert.equal(shown.querySelector('img').height,1200);
 const pdfLink=shown.querySelector('.f-talk-file');assert.equal(pdfLink.href,'/api/fiiu/files/'+F2);assert.match(content(pdfLink),/programa\.pdf/);assert.match(content(pdfLink),/1\.2 MB/);
});

// Eve audit #13: a browser without the 'from-image' orientation (iOS 15, which those iPhones cannot leave) refuses the option. The photo is still
// redrawn, read without it (current engines turn it upright by its EXIF anyway), instead of going up full size or being refused over 3 MB.
test('a browser that refuses the orientation option still redraws the photo, so a large camera photo is shared resized',async()=>{
 const opened=[];
 const canvas=()=>({width:0,height:0,getContext:()=>({set fillStyle(value){},fillRect(){},drawImage(){}}),toBlob(callback,type,quality){callback({type,size:quality===0.85?400*1024:60*1024,label:`${this.width}x${this.height}@${quality}`});}});
 const h=await page({'POST /api/fiiu/files':request=>({status:201,data:{file:{id:F1,name:request.body.name,mime:request.body.mime,size:1,width:request.body.width??null,height:request.body.height??null,thumb:Boolean(request.body.thumb)}}}),
  ['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'',seq:4,files:[{id:F1,name:'foto.jpg',mime:'image/jpeg',size:409600,width:1600,height:1200,thumb:true}]})}}},
  {context:{createImageBitmap:async(source,options)=>{opened.push(options);if(options)throw new TypeError('The provided value is not a valid enum value of type ImageOrientation.');return {width:4000,height:3000,close(){}};},FileReader:Reader}});
 h.ctx.document.createElement=(make=>tag=>tag==='canvas'?canvas():make(tag))(h.ctx.document.createElement);
 choose(h,[file('IMG_0001.jpg','image/jpeg',4*1024*1024)]);submit(h);await flush();
 assert.deepEqual(opened.map(options=>options?.imageOrientation??null),['from-image',null],'tried with the option, then without it');
 const [photo]=sent(h,'POST','/api/fiiu/files').map(request=>request.body);
 assert.deepEqual(photo,{name:'IMG_0001.jpg',mime:'image/jpeg',data:b64('1600x1200@0.85'),width:1600,height:1200,thumb:{mime:'image/jpeg',data:b64('480x360@0.7'),width:480,height:360}});
 assert.notEqual(composerStatus(h),'talkFileSize');assert.ok(row(h,M3));
});

test('uploads show their progress, are not repeated by a retry, and the festival allowance is explained',async()=>{
 const message3=message(M3,{mine:true,body:'',seq:4});let posts=0;const upload=later();
 const h=await page({'POST /api/fiiu/files':()=>upload.promise,['POST '+MESSAGES]:()=>posts++?{status:201,data:{message:message3}}:{status:503,data:{}}},{context:{createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 choose(h,[file('a.jpg','image/jpeg',1000)]);submit(h);await flush();
 assert.equal(rows(h).at(-1).querySelector('.f-talk-state').textContent,'Uploading 1 of 1…');
 upload.resolve({status:201,data:{file:{id:F1,name:'a.jpg',mime:'image/jpeg',size:1000,width:null,height:null,thumb:false}}});await flush();
 assert.ok(classes(rows(h).at(-1)).includes('is-failed'));
 await key(rows(h).at(-1),'talkRetry').listeners.click();await flush();
 assert.equal(sent(h,'POST','/api/fiiu/files').length,1,'the retry reuses the uploaded file');assert.deepEqual(sent(h,'POST',MESSAGES).map(request=>request.body.fileIds),[[F1],[F1]]);assert.ok(row(h,M3));
 const full=await page({'POST /api/fiiu/files':{status:413,data:{error:'festival upload allowance reached',code:'upload_allowance'}}},{context:{createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 choose(full,[file('a.jpg','image/jpeg',1000)]);submit(full);await flush();
 assert.equal(composerStatus(full),'talkAllowance');assert.equal(sent(full,'POST',MESSAGES).length,0);assert.equal(rows(full).filter(node=>node.dataset.pending).length,0);
});

test('https and http addresses become links that open in a new tab, and nothing else does',async()=>{
 const body='Mira https://example.org/a?b=1. Y javascript:alert(1) o <img src=x onerror=alert(1)> (http://x.test)';
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{body})]})});
 const text=row(h,M1).querySelector('.f-talk-body');
 assert.deepEqual(links(text).map(a=>[a.href,a.target,a.rel,a.textContent]),[['https://example.org/a?b=1','_blank','noopener noreferrer','https://example.org/a?b=1'],['http://x.test/','_blank','noopener noreferrer','http://x.test']]);
 assert.equal(text.children.map(node=>node.textContent).join(''),body,'every character is kept, in order');
 assert.equal(descendants(text).filter(node=>node.tagName==='img').length,0,'markup in a message stays text');
 assert.ok(links(text).every(a=>!/^javascript:/i.test(a.href)));
 // f-talk-link is the shared conversation entry link (a speech-bubble glyph and a tall touch target); a URL in a message must not look like one.
 assert.deepEqual(links(text).map(a=>a.className),['f-talk-url','f-talk-url']);
});

test('a closed question is readable without a composer or likes, and a sync that closes it removes the composer',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false},messages:[message(M1,{seq:1}),message(M2,{mine:true,seq:2})]}),'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',3,'closed']]}});
 assert.equal(composer(h),null);assert.ok(key(h.root,'talkClosed'));assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,true);
 assert.ok(key(row(h,M2),'talkDelete'),'your own message can still be deleted');
 let state='open';
 // Closing bumps the question's revision, so the pulse moves past the page, which asks for the changes; their answer carries the closed question.
 const live=await page({['GET /api/fiiu/questions/'+Q]:()=>thread({question:{status:state,revision:state==='open'?3:4},me:{canPost:state==='open'},revision:state==='open'?3:4}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',state==='open'?3:4,state]]}),['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'})});
 assert.ok(composer(live));assert.equal(row(live,M1).querySelector('.f-talk-like').disabled,false);
 state='closed';await live.tickTimers();
 assert.equal(composer(live),null);assert.ok(key(live.root,'talkClosed'));assert.equal(row(live,M1).querySelector('.f-talk-like').disabled,true);
 const closing=await page({['GET /api/fiiu/questions/'+Q]:closesOnRefusal(),['POST '+MESSAGES]:{status:403,data:{error:'question closed',code:'question_closed'}}});
 composer(closing).querySelector('textarea').value='Tarde';submit(closing);await flush();
 assert.equal(composer(closing),null,'a refusal because it closed switches the page to closed');assert.ok(key(closing.root,'talkClosed'));
});

test('a pulse the CDN cached before the question closed does not bring the composer back',async()=>{
 // The pulse can be seconds old: it only says that something moved past the page's revision, and its status is never applied.
 const closing=await page({['GET /api/fiiu/questions/'+Q]:closesOnRefusal(),['POST '+MESSAGES]:{status:403,data:{error:'question closed',code:'question_closed'}}});
 composer(closing).querySelector('textarea').value='Tarde';submit(closing);await flush();assert.equal(composer(closing),null);
 await closing.tickTimers();assert.equal(composer(closing),null,'the stale open pulse at the shown revision is ignored');assert.ok(key(closing.root,'talkClosed'));
 assert.equal(sent(closing,'GET',/since=/).length,0);
 const fresh=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed',revision:4},me:{canPost:false},revision:4})});
 await fresh.tickTimers();assert.equal(composer(fresh),null,'a first load that says closed wins over an older pulse that says open');assert.equal(row(fresh,M1).querySelector('.f-talk-like').disabled,true);
});

test('a refused send reads the question again, so an answer computed before the close cannot reopen the composer',async()=>{
 // The first read is the page load; after the refusal the page reads the question again and gets the close's revision.
 let reads=0;const loaded=thread(),closed=thread({question:{status:'closed',revision:5},me:{canPost:false},revision:5});
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>reads++?closed:loaded,['POST '+MESSAGES]:{status:403,data:{error:'question closed',code:'question_closed'}},
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',5,'open']]},['GET '+MESSAGES+'?since=3']:since(4,[],{status:'open'})});
 composer(h).querySelector('textarea').value='Tarde';submit(h);await flush();
 assert.equal(composer(h),null);assert.equal(reads,2,'the question was read again after the refusal');
 await h.tickTimers();await flush();
 assert.equal(sent(h,'GET',/since=3/).length,1,'the pulse moved, so the page synced');
 assert.equal(composer(h),null,'an answer older than the close is ignored');assert.ok(key(h.root,'talkClosed'));
});

test('a session address lists its questions open first and opens the open one, a single one needs no list, and none says so',async()=>{
 const older=question({id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null,createdAt:'2026-10-21T13:00:00.000Z'});
 const h=await page({'GET /api/fiiu/questions?activityId=day1-am':{activity:ACTIVITY,questions:[older,question()]}},{search:'?a=day1-am'});
 assert.deepEqual(picks(h).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q,'fiiu-session.html?a=day1-am&q='+Q2]);
 assert.ok(key(h.root,'talkQuestions'));assert.ok(key(h.root.querySelector('.f-talk-switch'),'talkClosedChip'),'a closed question says so');assert.equal(h.root.querySelector('h1').textContent,'El poder de lo local');
 assert.equal(h.replaced.length,0);assert.ok(composer(h),'the open question’s chat');assert.deepEqual(h.timers.map(timer=>timer.delay),[4000]);
 const one=await page({},{search:'?a=day1-am'});
 assert.deepEqual(one.replaced,[]);assert.ok(one.root.querySelector('.f-talk-log'));assert.equal(sent(one,'GET','/api/fiiu/questions?activityId=day1-am').length,1,'the list is not asked for twice');assert.equal(picks(one).length,0);
 const none=await page({'GET /api/fiiu/questions?activityId=day1-am':{activity:ACTIVITY,questions:[]}},{search:'?a=day1-am'});
 assert.ok(key(none.root,'talkEmptyBlock'));assert.ok(links(none.root).some(a=>a.href==='fiiu.html#programme'));
 const unknown=await page({'GET /api/fiiu/questions?activityId=nope':{status:400,data:{error:'invalid activity',code:'invalid_activity'}}},{search:'?a=nope'});assert.ok(key(unknown.root,'talkUnavailable'));assert.equal(sessionHead(unknown),null);
 const siblings=await page({'GET /api/fiiu/questions?activityId=day1-am':{activity:ACTIVITY,questions:[question(),older]}});
 assert.deepEqual(picks(siblings).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q,'fiiu-session.html?a=day1-am&q='+Q2],'every question of the session, this one marked');assert.equal(picks(siblings)[0]['aria-current'],'true');
});

test('organisers get Hide on each message and the full name; members do not',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true},messages:[message(M1,{authorFull:'Ana Test',hidden:false}),message(M2,{authorFull:'Bea Ruiz',hidden:true,seq:2})]})});
 assert.ok(key(row(h,M1),'talkHide'));assert.ok(key(row(h,M2),'talkUnhide'));assert.match(content(row(h,M1)),/Ana Test/);
 const member=await page();assert.equal(key(member.root,'talkHide'),undefined);
});

test('a long name with no spaces wraps in the chat, in the organisers’ full name and on the projector, instead of making a phone pan sideways',async()=>{
 const long='carolina.fernandez.mendoza.arq@gmail.com T.',full='carolina.fernandez.mendoza.arq@gmail.com Torres-Villanueva';
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true},messages:[message(M1,{author:long,authorFull:full,hidden:false})]})});
 const meta=row(h,M1).querySelector('.f-talk-meta');assert.equal(meta.querySelector('.f-talk-author').textContent,long);assert.equal(meta.querySelector('.f-talk-full').textContent,full);
 const wall=await projector({},{messages:[message(M1,{author:long})]});assert.equal(wall.root.querySelector('.f-talk-wall-meta').querySelector('.f-talk-author').textContent,long);
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8'),names=css.match(/(?:^|\})([^{}]*\.f-talk-full[^{}]*)\{([^}]*)\}/m);
 assert.ok(names,'the full name has a rule');assert.match(names[1],/\.f-talk-author/,'the same rule as the name, in the chat and on the projector');
 assert.match(names[2],/min-width:0/,'a flex item that may shrink below its longest word');assert.match(names[2],/overflow-wrap:anywhere/,'and breaks inside it');
});

test('stacked combining marks stay inside their message, in the chat and on the projector, and the text is shown as it was sent',async()=>{
 const body='a'+'\u0301'.repeat(999);
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{body})]})});assert.equal(content(row(h,M1).querySelector('.f-talk-body')).trim(),body,'nothing is stripped on screen');
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/\.f-talk-msg\{[^}]*overflow:clip/,'a chat row clips what draws outside it, without becoming a scroll container');
 assert.match(css,/\.f-talk-wall-msg\{[^}]*overflow:clip/,'so does an answer on the projector, whose name is not inside the clamped text');
 assert.match(css,/\.f-talk-msg\{[^}]*padding:var\(--f-sp-2\) var\(--f-sp-3\)/,'the row keeps room (8 and 12 px) for the 7 px focus ring of the links and buttons inside it');
});

test('a row replaced by a poll or by moderation keeps focus on the same control, not the first one',async()=>{
 let revision=3;const mine=over=>message(M1,{mine:true,authorFull:'Flavia Rojas',...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true},messages:[mine({seq:1})]}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[mine({likeCount:1,seq:4})]),['PUT /api/admin/fiiu/messages/'+M1+'/hidden']:{message:mine({likeCount:1,hidden:true,seq:5})}});
 // The harness has no focus tracking: the test names the focused control and lets the old row answer contains().
 const focusOn=(control)=>{const old=row(h,M1);old.contains=node=>descendants(old).includes(node);h.ctx.document.activeElement=control;};
 focusOn(key(row(h,M1),'talkHide'));revision=4;await h.tickTimers();
 assert.match(content(row(h,M1)),/1 like/,'the row was replaced');assert.equal(key(row(h,M1),'talkHide').focused,true,'Hide keeps focus');assert.notEqual(key(row(h,M1),'talkDelete').focused,true);
 focusOn(key(row(h,M1),'talkHide'));await key(row(h,M1),'talkHide').listeners.click();await flush();
 assert.equal(key(row(h,M1),'talkUnhide').focused,true,'hiding hands focus to Unhide');assert.notEqual(key(row(h,M1),'talkDelete').focused,true);
});

test('an organiser reading a hidden question follows its edits from the changes answers, without reading it again',async()=>{
 let revision=3,body='¿Qué te llevas?';
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>thread({question:{status:'hidden',body},me:{organiser:true}}),
  ['GET '+MESSAGES+'?since=3']:()=>since(revision,[],{status:'hidden',body}),['GET '+MESSAGES+'?since=4']:()=>since(4,[],{status:'hidden',body})});
 const reads=()=>sent(h,'GET','/api/fiiu/questions/'+Q).length;
 await h.tickTimers();await h.tickTimers();assert.equal(sent(h,'GET',/since=3$/).length,2);
 assert.equal(sent(h,'GET','/api/fiiu/pulse').length,0,'the public pulse leaves hidden questions out');
 revision=4;body='¿Qué te llevas de esta mañana?';await h.tickTimers();
 assert.equal(h.root.querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');assert.ok(key(h.root.querySelector('.f-talk-head'),'talkHiddenQuestion'));
 await h.tickTimers();assert.equal(sent(h,'GET',/since=4$/).length,1);assert.equal(reads(),1,'each answer carries the question, so it is never read again');
});

test('an organiser on a hidden question sees it open, with the answers that arrived in the same sync',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'hidden'},me:{organiser:true}}),'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',5,'open']]},
  ['GET '+MESSAGES+'?since=3']:since(5,[message(M3,{body:'Primera',createdAt:'2026-10-21T14:10:00.000Z',authorFull:'Ana Test',hidden:false,seq:5})],{status:'open'})});
 assert.equal(composer(h),null);assert.ok(key(h.root.querySelector('.f-talk-head'),'talkHiddenQuestion'));assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,true);
 await h.tickTimers();
 assert.ok(row(h,M3));assert.ok(composer(h),'the composer appears');assert.equal(key(h.root.querySelector('.f-talk-head'),'talkHiddenQuestion'),undefined);assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,false);
 await h.tickTimers();assert.equal(sent(h,'GET','/api/fiiu/pulse').length,1,'an open question follows the pulse again');assert.equal(sent(h,'GET',/since=/).length,1);
});

test('a question edit that shares a sync with an answer reaches the header, and the question is not read again',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(5,[message(M3,{body:'Nuevo',createdAt:'2026-10-21T14:10:00.000Z',seq:5})],{body:'¿Qué ciudad te llevas de esta mañana?',talk:'Ciudades que cuidan'})});
 const text=composer(h).querySelector('textarea');text.value='borrador';text.focus();
 revision=5;await h.tickTimers();
 assert.ok(row(h,M3));assert.equal(h.root.querySelector('.f-talk-question').textContent,'¿Qué ciudad te llevas de esta mañana?');assert.equal(h.root.querySelector('.f-talk-talk').textContent,'Ciudades que cuidan');
 assert.equal(sent(h,'GET','/api/fiiu/questions/'+Q).length,1,'the answer carried the question');assert.equal(text.value,'borrador');assert.equal(text.focused,true);
});

test('a close that shares a sync with a like closes the chat even under a stale pulse, and a reopen brings the composer back',async()=>{
 let entry=[Q,'day1-am',4,'open'];
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[entry]}),
  ['GET '+MESSAGES+'?since=3']:since(5,[message(M1,{likeCount:1,seq:4})],{status:'closed'}),['GET '+MESSAGES+'?since=5']:since(6,[],{status:'open'})});
 await h.tickTimers();
 assert.equal(composer(h),null);assert.ok(key(h.root,'talkClosed'));assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,true);assert.match(content(row(h,M1)),/1/);
 entry=[Q,'day1-am',5,'closed'];await h.tickTimers();assert.equal(sent(h,'GET',/since=/).length,1,'nothing is newer than the page');
 entry=[Q,'day1-am',6,'open'];await h.tickTimers();
 assert.ok(composer(h));assert.equal(key(h.root,'talkClosed'),undefined);assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,false);
});

const SPANISH={talkPage:'Conversación',talkEmpty:'Todavía no hay mensajes. Sé la primera persona en responder.',talkPlaceholder:'Escribe tu respuesta…',talkSend:'Enviar',talkOrganiser:'Organización FIIU',
 talkClosed:'Esta conversación está cerrada. Puedes seguir leyéndola.',talkSignIn:'Inicia sesión para participar',talkRegister:'Inscríbete en el FIIU para participar',talkNew:'Mensajes nuevos ↓'};
const REQUIRED=['talkPage','talkQuestions','talkEmpty','talkPlaceholder','talkSend','talkSending','talkNotSent','talkRetry','talkAttach','talkRemoveFile','talkUploading','talkFileType','talkFileSize','talkTooManyFiles','talkAllowance','talkCharsLeft',
 'talkLike','talkLikes','talkDelete','talkDeleteConfirm','talkOrganiser','talkClosed','talkUnavailable','talkSignIn','talkSignInHint','talkRegister','talkRegisterHint','talkNew','talkLoadEarlier','talkPaused','talkHide','talkUnhide','talkHidden','talkOpenFull','talkError','talkRate','talkEmptyBlock',
 'talkPresent','talkLatest','talkTop','talkFullscreen','talkScanToJoin','talkHiddenForYou','talkReused','talkNotRegistered'];

test('every chat string has English, Spanish and Portuguese, the Spanish follows the plan, and a language switch relabels the page',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{mine:true,likeCount:3})]})}),strings=h.ctx.window.Fiiu.rows;
 const talk=Object.entries(strings).filter(([name])=>name.startsWith('talk'));
 for(const [name,texts] of talk)assert.ok(Array.isArray(texts)&&texts.length===3&&texts.every(text=>typeof text==='string'&&text.trim()),name);
 assert.deepEqual(REQUIRED.filter(name=>!strings[name]),[]);
 const used=[...readFileSync(new URL('../web/scripts/fiiu-talk.js',import.meta.url),'utf8').matchAll(/'(talk[A-Z]\w*)'/g)].map(match=>match[1]);
 assert.deepEqual([...new Set(used)].filter(name=>!strings[name]),[],'every key the page uses resolves');
 assert.deepEqual(Object.fromEntries(Object.keys(SPANISH).map(name=>[name,strings[name][1]])),SPANISH);
 assert.equal(strings.talkCharsLeft[1].includes('{n}'),true);assert.equal(strings.talkUploading[2].includes('{current}')&&strings.talkUploading[2].includes('{total}'),true);
 const text=composer(h).querySelector('textarea');text.value='x'.repeat(990);text.listeners.input();
 h.lang('es');
 assert.equal(h.ctx.document.title,'NODAL · El poder de lo local');assert.equal(text.placeholder,'Escribe tu respuesta…');assert.equal(h.root.querySelector('.f-talk-log')['aria-label'],'Conversación');
 assert.equal(composer(h).querySelector('.f-talk-left').textContent,'Quedan 10 caracteres');assert.match(content(row(h,M1)),/3 me gusta/);
 h.lang('pt');assert.match(content(row(h,M1)),/3 curtidas/);
});

test('a language switch with an empty composer relabels the placeholder, the file sizes and the log',async()=>{
 const pdf={id:F2,name:'programa.pdf',mime:'application/pdf',size:1258291,width:null,height:null,thumb:false};
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{files:[pdf]})]})});
 const text=composer(h).querySelector('textarea'),size=()=>row(h,M1).querySelector('.f-talk-size').textContent;
 assert.equal(composer(h).querySelector('.f-talk-left').hidden,true,'the counter is not shown yet');assert.equal(size(),'1.2 MB');
 h.lang('pt');
 assert.equal(text.placeholder,'Escreva sua resposta…');assert.equal(size(),'1,2 MB','sizes follow the language’s number format');
 assert.equal(h.root.querySelector('.f-talk-log')['aria-label'],'Conversa');assert.equal(h.ctx.document.title,'NODAL · El poder de lo local');
 assert.equal(composer(h).querySelector('.f-talk-left').hidden,true,'the hidden counter stays hidden');
 h.lang('es');assert.equal(text.placeholder,'Escribe tu respuesta…');
});

// Organiser moderation on the chat page.
test('an organiser hides a message with PUT and unhides it with DELETE; a hidden message stays on the organiser’s screen, greyed with the Hidden chip',async()=>{
 let revision=3;const hide=later();const ana=over=>message(M1,{authorFull:'Ana Test',hidden:false,...over}),bea=over=>message(M2,{author:'Bea R.',authorFull:'Bea Ruiz',hidden:false,createdAt:'2026-10-21T14:07:00.000Z',...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true},messages:[ana({seq:1}),bea({seq:2})]}),
  ['PUT /api/admin/fiiu/messages/'+M1+'/hidden']:()=>hide.promise,['DELETE /api/admin/fiiu/messages/'+M1+'/hidden']:{message:ana({seq:5})},
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(6,[ana({seq:5}),bea({hidden:true,seq:6})]),
  ['DELETE /api/admin/fiiu/messages/'+M2+'/hidden']:{status:404,data:{error:'not found'}}});
 const text=composer(h).querySelector('textarea');text.value='borrador';
 assert.ok(key(row(h,M1),'talkHide'));assert.ok(!classes(row(h,M1)).includes('is-hidden'));assert.equal(key(row(h,M1),'talkHidden'),undefined);
 key(row(h,M1),'talkHide').listeners.click();key(row(h,M1),'talkHide').listeners.click();await flush();
 assert.equal(sent(h,'PUT','/api/admin/fiiu/messages/'+M1+'/hidden').length,1,'a second tap waits for the first');
 hide.resolve({message:ana({hidden:true,seq:4})});await flush();
 assert.ok(classes(row(h,M1)).includes('is-hidden'));assert.ok(key(row(h,M1),'talkHidden'),'the Hidden chip');assert.ok(key(row(h,M1),'talkUnhide'));assert.equal(key(row(h,M1),'talkHide'),undefined);
 assert.match(content(row(h,M1)),/Hola a todas/,'the organiser still reads it');
 await key(row(h,M1),'talkUnhide').listeners.click();await flush();
 assert.equal(sent(h,'DELETE','/api/admin/fiiu/messages/'+M1+'/hidden').length,1);
 assert.ok(!classes(row(h,M1)).includes('is-hidden'));assert.equal(key(row(h,M1),'talkHidden'),undefined);assert.ok(key(row(h,M1),'talkHide'));
 // The server sends organisers full views of hidden messages in since results, so a message hidden from another screen stays here, marked.
 revision=6;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2]);assert.ok(classes(row(h,M2)).includes('is-hidden'));assert.ok(key(row(h,M2),'talkHidden'));assert.ok(key(row(h,M2),'talkUnhide'));
 assert.equal(text.value,'borrador','moderation never touches the draft');
 // A message its author deleted meanwhile is gone: unhiding it removes the row instead of showing an error.
 await key(row(h,M2),'talkUnhide').listeners.click();await flush();
 assert.equal(row(h,M2),undefined);assert.equal(composer(h).querySelector('.f-talk-status').textContent,'');
});

test('a member sees no moderation controls, and a message an organiser hides leaves the member’s screen within one poll',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[{id:M1,seq:4,gone:true}])});
 assert.equal(key(h.root,'talkHide'),undefined);assert.equal(key(h.root,'talkUnhide'),undefined);assert.equal(h.root.querySelectorAll('.f-talk-hide').length,0);
 const text=composer(h).querySelector('textarea');text.value='a medio escribir';text.focus();
 revision=4;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M2]);assert.equal(text.value,'a medio escribir');assert.equal(text.focused,true);
 assert.equal(h.requests.filter(request=>request.path.startsWith('/api/admin/')).length,0);
});

// The review round: likes kept between syncs, authors' hidden messages, replayed sends, upload limits and refusals by code.
test('a sync keeps the liked state the page knows, since changes carry no liked flag',async()=>{
 let revision=3;const bea=over=>message(M2,{author:'Bea R.',createdAt:'2026-10-21T14:07:00.000Z',...over});
 // The first read names what you liked in its liked list, as well as (or instead of) each message's flag.
 const h=await page({['GET /api/fiiu/questions/'+Q]:{...thread({messages:[bare(message(M1,{likeCount:2,seq:1})),bea({likeCount:1,liked:false,seq:2})]}),liked:[M1]},
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['PUT /api/fiiu/messages/'+M2+'/like']:{likeCount:2,liked:true},
  ['GET '+MESSAGES+'?since=3']:since(4,[bare(message(M1,{likeCount:3,seq:4}))]),['GET '+MESSAGES+'?since=4']:since(5,[bare(bea({likeCount:2,seq:5}))])});
 const pressed=id=>row(h,id).querySelector('.f-talk-like')['aria-pressed'],count=id=>row(h,id).querySelector('.f-talk-like-n').textContent;
 assert.equal(pressed(M1),'true','seeded from the liked list');assert.equal(pressed(M2),'false');
 revision=4;await h.tickTimers();assert.equal(pressed(M1),'true','a change without the flag keeps it');assert.equal(count(M1),'3');
 await row(h,M2).querySelector('.f-talk-like').listeners.click();await flush();assert.equal(pressed(M2),'true');
 revision=5;await h.tickTimers();assert.equal(pressed(M2),'true','your like survives the next sync');assert.equal(count(M2),'2');
});

test('your own message hidden by the organisers stays on your screen, greyed with its chip and Delete, and you can delete it',async()=>{
 let revision=3;const mine=over=>message(M1,{mine:true,likeCount:1,seq:1,...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[mine({hidden:true}),message(M2,{author:'Bea R.',createdAt:'2026-10-21T14:07:00.000Z',seq:2})]}),
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[mine({hidden:false,seq:4})]),['GET '+MESSAGES+'?since=4']:since(5,[mine({hidden:true,seq:5})]),
  ['DELETE /api/fiiu/messages/'+M1]:{ok:true}});
 const hidden=row(h,M1);
 assert.ok(classes(hidden).includes('is-hidden'));assert.ok(key(hidden,'talkHiddenForYou'),'the author is told why');assert.equal(key(hidden,'talkHidden'),undefined);
 assert.equal(hidden.querySelector('.f-talk-like'),null);assert.ok(key(hidden,'talkDelete'));assert.equal(key(hidden,'talkUnhide'),undefined,'a participant cannot unhide');
 assert.equal(h.ctx.window.Fiiu.t('talkHiddenForYou'),'Hidden by the organisers');
 revision=4;await h.tickTimers();assert.ok(!classes(row(h,M1)).includes('is-hidden'));assert.equal(key(row(h,M1),'talkHiddenForYou'),undefined);
 revision=5;await h.tickTimers();assert.ok(key(row(h,M1),'talkHiddenForYou'),'hidden again, still on the author’s screen');
 await key(row(h,M1),'talkDelete').listeners.click();await flush();
 assert.equal(sent(h,'DELETE','/api/fiiu/messages/'+M1).length,1);assert.equal(row(h,M1),undefined);
});

test('a Retry answered with the message already removed clears the draft and leaves no row behind',async()=>{
 let posts=0;
 const h=await page({['POST '+MESSAGES]:()=>posts++?{status:200,data:{message:{id:M3,seq:5,gone:true}}}:{status:503,data:{}}});
 const text=composer(h).querySelector('textarea');text.value='Se fue';submit(h);await flush();
 await key(rows(h).find(node=>classes(node).includes('is-failed')),'talkRetry').listeners.click();await flush();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2],'no blank row and no pending or failed copy');
 assert.equal(text.value,'','it was delivered, then removed');assert.equal(composerStatus(h),'');
});

test('a Retry refused because its earlier copy can no longer be finished keeps the row, and the next try is a new message with its files uploaded again',async()=>{
 let posts=0,uploads=0;const answers=[{status:503,data:{}},{status:409,data:{error:'client id already used for another message',code:'client_id_reused'}},{status:201,data:{message:message(M3,{mine:true,body:'Otra vez',createdAt:'2026-10-21T14:20:00.000Z',seq:6})}}];
 const h=await page({'POST /api/fiiu/files':()=>({status:201,data:{file:{id:[F1,F2][uploads++],name:'a.jpg',mime:'image/jpeg',size:1000,width:null,height:null,thumb:false}}}),['POST '+MESSAGES]:()=>answers[posts++]},
  {context:{createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 const text=composer(h).querySelector('textarea'),failed=()=>rows(h).find(node=>classes(node).includes('is-failed'));
 text.value='Otra vez';choose(h,[file('a.jpg','image/jpeg',1000)]);submit(h);await flush();
 await key(failed(),'talkRetry').listeners.click();await flush();
 assert.ok(failed(),'still Not sent, with Retry');assert.match(content(failed()),/Otra vez/,'the row keeps the message');assert.equal(text.value,'');assert.equal(composerStatus(h),'talkReused');
 await key(failed(),'talkRetry').listeners.click();await flush();
 const posted=sent(h,'POST',MESSAGES).map(request=>request.body);
 assert.equal(posted[1].clientId,posted[0].clientId,'a plain Retry repeats the clientId');assert.notEqual(posted[2].clientId,posted[1].clientId,'after the refusal, a new one');
 assert.deepEqual(posted.map(body=>body.fileIds),[[F1],[F1],[F2]],'the earlier copy took its files with it, so they are uploaded again');
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3]);assert.equal(text.value,'');
});

test('uploads get two minutes before they are abandoned, every other request keeps the 20 s limit',async()=>{
 const limits=[];let upload=null;
 const h=await page({'POST /api/fiiu/files':()=>{upload=limits.at(-1);return {status:201,data:{file:{id:F2,name:'programa.pdf',mime:'application/pdf',size:1000,width:null,height:null,thumb:false}}};},
  ['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'',seq:4})}}},{context:{FileReader:Reader,AbortSignal:{timeout:ms=>{limits.push(ms);return {ms};}}}});
 choose(h,[file('programa.pdf','application/pdf',3*1024*1024)]);submit(h);await flush();
 assert.equal(upload,120000);assert.ok(row(h,M3));assert.deepEqual(limits.filter(ms=>ms!==20000),[120000],'only the upload waits longer');assert.ok(limits.length>=3);
});

test('a file name over 120 characters is shortened before upload, keeping its extension and whole characters',async()=>{
 const names=[],drawn=()=>({width:0,height:0,getContext:()=>({set fillStyle(value){},fillRect(){},drawImage(){}}),toBlob(callback,type){callback({type,size:1000,label:'jpeg'});}});
 const answer={'POST /api/fiiu/files':request=>{names.push(request.body.name);return {status:201,data:{file:{id:F1,name:request.body.name,mime:request.body.mime,size:1,width:null,height:null,thumb:false}}};},['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'',seq:4})}}};
 const long='Informe de la mesa de trabajo sobre movilidad urbana y espacio público en Lima Metropolitana, versión revisada por el equipo organizador';
 const raw=await page(answer,{context:{createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 choose(raw,[file(long+'.pdf','application/pdf',1000),file('😀'.repeat(100)+'.png','image/png',1000),file('corto.pdf','application/pdf',10)]);submit(raw);await flush();
 assert.equal(names[0].length,120);assert.ok(names[0].endsWith('.pdf'));assert.ok(names[0].startsWith('Informe de la mesa'));
 assert.equal(names[1],'😀'.repeat(58)+'.png','an emoji is never cut in half');assert.equal(names[2],'corto.pdf','a short name is sent as it is');
 const redrawn=await page(answer,{context:{createImageBitmap:async()=>({width:800,height:600,close(){}}),FileReader:Reader}});
 redrawn.ctx.document.createElement=(make=>tag=>tag==='canvas'?drawn():make(tag))(redrawn.ctx.document.createElement);
 choose(redrawn,[file(long+'.png','image/png',1000)]);submit(redrawn);await flush();
 assert.equal(names[3].length,120);assert.ok(names[3].endsWith('.jpg'),'a redrawn photo is a JPEG');assert.ok(sent(raw,'POST',MESSAGES).length&&sent(redrawn,'POST',MESSAGES).length);
});

test('a failed like shows the row as the server last described it, including a count a sync brought meanwhile',async()=>{
 let revision=3;const put=later();
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{likeCount:4,seq:1}),message(M2,{mine:true,createdAt:'2026-10-21T14:07:00.000Z',seq:2})]}),
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[bare(message(M1,{likeCount:5,seq:4}))]),['PUT /api/fiiu/messages/'+M1+'/like']:()=>put.promise});
 const like=()=>row(h,M1).querySelector('.f-talk-like'),count=()=>like().querySelector('.f-talk-like-n').textContent;
 like().listeners.click();await flush();assert.equal(count(),'5','optimistic');assert.equal(like()['aria-pressed'],'true');
 revision=4;await h.tickTimers();assert.equal(like()['aria-pressed'],'true','the like on its way still shows after the row is replaced');
 put.resolve({status:429,data:{error:'too many requests'}});await flush();
 assert.equal(count(),'5','the count the sync brought, not the 4 seen before the tap');assert.equal(like()['aria-pressed'],'false');assert.equal(composerStatus(h),'talkRate');
});

test('organisers get no Like on a hidden message, which shows its count instead, and reopening the question does not add one',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{organiser:true,canPost:false},messages:[message(M1,{authorFull:'Ana Test',hidden:false,seq:1}),message(M2,{author:'Bea R.',authorFull:'Bea Ruiz',hidden:true,likeCount:2,createdAt:'2026-10-21T14:07:00.000Z',seq:2})]}),
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',4,'open']]},['GET '+MESSAGES+'?since=3']:since(4,[],{status:'open'})});
 assert.equal(row(h,M2).querySelector('.f-talk-like'),null);assert.match(content(row(h,M2)),/2 likes/);assert.ok(key(row(h,M2),'talkUnhide'));assert.ok(key(row(h,M2),'talkHidden'));
 await h.tickTimers();
 assert.ok(composer(h),'reopened');assert.equal(row(h,M1).querySelector('.f-talk-like').disabled,false);assert.equal(row(h,M2).querySelector('.f-talk-like'),null);
});

test('a like on a message removed a moment ago takes the row away without an error, and one refused as closed closes the chat',async()=>{
 const h=await page({['PUT /api/fiiu/messages/'+M1+'/like']:{status:404,data:{error:'message unavailable',code:'message_unavailable'}}});
 await row(h,M1).querySelector('.f-talk-like').listeners.click();await flush();
 assert.equal(row(h,M1),undefined);assert.equal(composer(h).querySelector('.f-talk-status').textContent,'','no error');assert.deepEqual(rows(h).map(node=>node.dataset.id),[M2]);
 const closed=await page({['GET /api/fiiu/questions/'+Q]:closesOnRefusal(),['PUT /api/fiiu/messages/'+M1+'/like']:{status:403,data:{error:'this conversation is closed',code:'question_closed'}}});
 await row(closed,M1).querySelector('.f-talk-like').listeners.click();await flush();
 assert.equal(composer(closed),null);assert.ok(key(closed.root,'talkClosed'));assert.equal(row(closed,M1).querySelector('.f-talk-like').disabled,true);assert.equal(row(closed,M1).querySelector('.f-talk-like')['aria-pressed'],'false');
});

test('refusals of a send say what happened in the person’s language, and only those Retry can fix keep a Retry',async()=>{
 const cases=[
  ['message',{status:429,data:{error:'too many requests'}},'talkRate',true],
  ['message',{status:403,data:{error:'festival registration required',code:'not_registered'}},'talkNotRegistered',false],
  ['message',{status:409,data:{error:'client id already used for another message',code:'client_id_reused'}},'talkReused',true],
  ['file',{status:413,data:{error:'festival upload allowance reached',code:'upload_allowance'}},'talkAllowance',false],
  ['file',{status:400,data:{error:'unsupported file type',code:'file_type'}},'talkFileType',false],
  ['file',{status:413,data:{error:'file exceeds 3 MB',code:'file_size'}},'talkFileSize',false],
  ['file',{status:413,data:{error:'image is too large',code:'image_size'}},'talkImageSize',false],
 ];
 for(const [where,answer,expected,retry] of cases){
  const h=await page({'POST /api/fiiu/files':where==='file'?answer:{status:201,data:{file:{id:F1,name:'a.pdf',mime:'application/pdf',size:1,width:null,height:null,thumb:false}}},['POST '+MESSAGES]:where==='message'?answer:{status:500,data:{}}},{context:{FileReader:Reader}});
  const text=composer(h).querySelector('textarea');text.value='Hola';if(where==='file')choose(h,[file('a.pdf','application/pdf',1000)]);submit(h);await flush();
  // What Retry can fix stays in its row; what it cannot goes back to the composer to be fixed.
  assert.equal(composerStatus(h),expected,expected);assert.equal(text.value,retry?'':'Hola',expected);
  const failed=rows(h).find(node=>classes(node).includes('is-failed'));assert.equal(Boolean(failed),retry,expected+(retry?' keeps Retry':' leaves no row'));if(failed)assert.match(content(failed),/Hola/);
 }
 const h=await page({['POST '+MESSAGES]:{status:403,data:{error:'festival registration required',code:'not_registered'}}});
 composer(h).querySelector('textarea').value='Hola';submit(h);await flush();h.lang('es');
 assert.equal(composer(h).querySelector('.f-talk-status').textContent,'Necesitas una inscripción en el FIIU para participar.');
});

// The projector view (?present=1).
function bits(size,dark){const bytes=Buffer.alloc(Math.ceil(size*size/8));for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(dark(x,y)){const i=y*size+x;bytes[i>>3]|=0x80>>(i&7);}return bytes.toString('base64');}
const QR={size:21,bits:bits(21,(x,y)=>y===0||(x===20&&y===20))},JOIN='https://nodal.example/fiiu-talk.html?q='+Q,QR_PATH='/api/admin/fiiu/questions/'+Q+'/qr';
const M5='10000000-0000-4000-8000-000000000005';
// The projector as an organiser. The first question read waits until the test has given the document what the harness lacks: a class list that records
// the projector class and, unless fullscreen is false, full screen on the root element.
async function projector(routes={},over={},{fullscreen=true,search='?q='+Q+'&present=1',context={}}={}){
 const gate=later(),added=new Set(),read=routes['GET /api/fiiu/questions/'+Q]??(()=>thread({...over,me:{organiser:true,...over.me}}));
 const h=await page({['GET '+QR_PATH]:{url:JOIN,qr:QR},...routes,['GET /api/fiiu/questions/'+Q]:request=>gate.promise.then(()=>typeof read==='function'?read(request):read)},{search,context});
 h.body.classList={add:name=>added.add(name),remove:name=>added.delete(name),toggle(){},contains:name=>added.has(name)};
 if(fullscreen)h.ctx.document.documentElement.requestFullscreen=async function(){h.ctx.document.fullscreenElement=this;await h.fire('fullscreenchange');};
 gate.resolve();await flush();return Object.assign(h,{added});
}
const cards=h=>h.root.querySelectorAll('.f-talk-wall-msg');
const order=h=>cards(h).map(node=>node.dataset.id);
const WALL=[message(M1,{likeCount:5,seq:1,authorFull:'Ana Test',hidden:false}),
 message(M2,{author:'Flavia R.',organiser:true,body:'Bienvenidas',createdAt:'2026-10-21T14:07:00.000Z',likeCount:1,seq:2,authorFull:'Flavia Rojas',hidden:false}),
 message(M3,{author:'Bea R.',body:'Con foto',createdAt:'2026-10-21T14:09:00.000Z',seq:3,authorFull:'Bea Ruiz',hidden:false,files:[{id:F1,name:'foto.jpg',mime:'image/jpeg',size:1000,width:1600,height:1200,thumb:true}]}),
 message(M4,{body:'Fuera de tono',createdAt:'2026-10-21T14:10:00.000Z',seq:4,authorFull:'Otro Nombre',hidden:true})];

test('the projector shows the question large with a join QR and the latest answers, without a composer, likes or moderation, and Most liked reorders them',async()=>{
 const h=await projector({},{messages:WALL});
 assert.equal(sent(h,'GET',QR_PATH).length,1);assert.ok(h.added.has('f-talk-present'),'the page switches to the projector layout');
 const wall=h.root.querySelector('.f-talk-wall');assert.ok(wall);
 const headline=wall.querySelector('.f-talk-wall-question');assert.equal(headline.tagName,'h1');assert.equal(headline.textContent,'¿Qué te llevas de esta mañana?');
 assert.match(content(wall.querySelector('.f-talk-wall-head')),/El poder de lo local/);assert.match(content(wall.querySelector('.f-talk-wall-head')),/¡Bienvenidos al FIIU 11!/);
 const svgs=h.root.querySelectorAll('svg');assert.equal(svgs.length,1);const svg=svgs[0];
 assert.equal(svg.viewBox,'0 0 29 29','a 4-module quiet zone around 21 modules');assert.equal(svg.role,'img');assert.equal(svg['aria-label'],'Scan to join the conversation');
 const paths=svg.querySelectorAll('path');assert.equal(paths.length,1,'the code is one path');assert.equal(paths[0].d,'M4 4h21v1h-21zM24 24h1v1h-1z');
 assert.ok(key(wall,'talkScanToJoin'));
 assert.equal(wall.querySelector('.f-talk-wall-url').textContent,'nodal.example/fiiu-session.html?a=day1-am','under the code, the block address people can type');
 assert.equal(composer(h),null);assert.equal(h.root.querySelectorAll('form').length,0);assert.equal(h.root.querySelectorAll('.f-talk-like').length,0);
 assert.equal(key(h.root,'talkHide'),undefined);assert.equal(key(h.root,'talkUnhide'),undefined);assert.equal(key(h.root,'talkDelete'),undefined);assert.equal(h.root.querySelector('.f-talk-log'),null);
 assert.deepEqual(order(h),[M3,M2,M1],'latest first, and the hidden message is not projected');
 const card=id=>cards(h).find(node=>node.dataset.id===id);
 assert.ok(key(card(M2),'talkOrganiser'));assert.match(content(card(M1)),/5 likes/);assert.match(content(card(M1)),/Hola a todas/);assert.doesNotMatch(content(card(M1)),/Ana Test/,'only the display name');
 const img=card(M3).querySelector('img');assert.equal(img.src,'/api/fiiu/files/'+F1+'?size=thumb');assert.equal(img.alt,'foto.jpg');assert.equal(img.width,1600);
 const latest=key(wall,'talkLatest'),top=key(wall,'talkTop');assert.equal(latest['aria-pressed'],'true');assert.equal(top['aria-pressed'],'false');
 top.listeners.click();assert.deepEqual(order(h),[M1,M2,M3],'most liked first');assert.equal(top['aria-pressed'],'true');assert.equal(latest['aria-pressed'],'false');
 latest.listeners.click();assert.deepEqual(order(h),[M3,M2,M1]);
 assert.equal(sent(h,'GET','/api/fiiu/questions?activityId=day1-am').length,0,'no list of the other questions');
 assert.equal(h.ctx.document.title,'NODAL · Projector view');
});

test('the projector follows the poll: a new answer leads, a removed one leaves, at most 12 show, and closing the question says so',async()=>{
 const many=Array.from({length:14},(_,i)=>message('20000000-0000-4000-8000-'+String(i).padStart(12,'0'),{body:'Respuesta '+i,createdAt:new Date(Date.parse('2026-10-21T14:00:00.000Z')+i*60000).toISOString(),seq:i+1}));
 let revision=14,state='open';
 const h=await projector({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,state]]}),
  ['GET '+MESSAGES+'?since=14']:since(16,[message(M5,{body:'La última',createdAt:'2026-10-21T14:30:00.000Z',likeCount:2,seq:15}),{id:many[13].id,seq:16,gone:true}]),
  ['GET '+MESSAGES+'?since=16']:since(17,[],{status:'closed'})},{messages:many,revision:14,question:{revision:14}});
 assert.equal(order(h).length,12);assert.equal(order(h)[0],many[13].id);assert.equal(order(h)[11],many[2].id);
 const kept=cards(h).find(node=>node.dataset.id===many[12].id);
 revision=16;await h.tickTimers();
 assert.equal(order(h)[0],M5);assert.ok(!order(h).includes(many[13].id));assert.equal(order(h).length,12);assert.equal(order(h)[11],many[2].id,'one arrived and one left');
 assert.equal(cards(h).find(node=>node.dataset.id===many[12].id),kept,'an unchanged answer keeps its element, so its image is not fetched again');
 key(h.root,'talkTop').listeners.click();assert.equal(order(h)[0],M5,'the only liked answer leads Most liked');
 revision=17;state='closed';await h.tickTimers();
 assert.ok(key(h.root.querySelector('.f-talk-wall-head'),'talkClosedChip'));assert.equal(composer(h),null,'closing never brings a composer to the projector');
 const hidden=await projector({['GET '+MESSAGES+'?since=3']:since(3,[],{status:'hidden'})},{question:{status:'hidden'}});
 assert.ok(key(hidden.root.querySelector('.f-talk-wall-head'),'talkHiddenQuestion'),'the organiser sees the room cannot open it yet');
 await hidden.tickTimers();assert.equal(sent(hidden,'GET','/api/fiiu/pulse').length,0,'the pulse leaves hidden questions out');assert.equal(sent(hidden,'GET',MESSAGES+'?since=3').length,1);
});

test('present=1 for a member renders the normal chat and asks for no QR',async()=>{
 const h=await page({},{search:'?q='+Q+'&present=1'});
 assert.ok(composer(h));assert.ok(h.root.querySelector('.f-talk-log'));assert.equal(h.root.querySelector('.f-talk-wall'),null);
 assert.equal(sent(h,'GET',QR_PATH).length,0);assert.equal(h.requests.filter(request=>request.path.startsWith('/api/admin/')).length,0);assert.equal(h.locks.length,0);
 assert.equal(h.ctx.document.title,'NODAL · El poder de lo local');
 const organiser=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true}})});
 assert.ok(composer(organiser),'an organiser without present=1 gets the chat');assert.equal(sent(organiser,'GET',QR_PATH).length,0);
});

test('the projector keeps the screen awake, takes the lock again after the tab returns, and lets it go when the session ends',async()=>{
 let revision=3;
 const h=await projector({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:{status:401,data:{error:'sign in required'}}});
 assert.equal(h.locks.length,1);assert.equal(h.locks[0].type,'screen');
 await h.visible(true);await flush();assert.equal(h.locks.length,1,'a lock still held is not asked for twice');
 h.locks[0].lock.released=true;await h.visible(true);await flush();assert.equal(h.locks.length,2,'the browser let it go while hidden, so it is taken again');
 revision=4;await h.tickTimers();
 assert.ok(key(h.root,'talkSignIn'));assert.equal(h.root.querySelector('.f-talk-wall'),null);assert.equal(h.added.has('f-talk-present'),false,'the page leaves the projector layout');
 assert.equal(h.locks[1].lock.released,true);await h.visible(true);await flush();assert.equal(h.locks.length,2);
});

test('Full screen covers the whole page and its label follows the state; a browser without it shows no button',async()=>{
 const h=await projector(),full=key(h.root,'talkFullscreen');assert.ok(full);
 await full.listeners.click();assert.equal(h.ctx.document.fullscreenElement,h.ctx.document.documentElement);assert.equal(full.dataset.fiiuText,'exitFullScreen');assert.equal(full.textContent,'Exit full screen');
 await full.listeners.click();assert.equal(h.ctx.document.fullscreenElement,null);assert.equal(full.dataset.fiiuText,'talkFullscreen');
 const bare=await projector({},{},{fullscreen:false});assert.equal(key(bare.root,'talkFullscreen'),undefined);assert.ok(bare.root.querySelector('.f-talk-wall'));
});

test('without a QR the projector keeps the question, the address and the answers, and a failed request is tried again a minute later',async()=>{
 const Clock=clock();let up=false;
 const none=await projector({['GET '+QR_PATH]:{url:JOIN,qr:null}},{},{context:{Date:Clock}});
 assert.equal(none.root.querySelectorAll('svg').length,0);assert.equal(key(none.root,'talkScanToJoin'),undefined,'no "scan" without a code');
 assert.equal(none.root.querySelector('.f-talk-wall-url').textContent,'nodal.example/fiiu-session.html?a=day1-am');
 Clock.advance(60000);await none.tickTimers();await flush();assert.equal(sent(none,'GET',QR_PATH).length,1,'a code the server could not draw is not asked for again');
 const Later=clock();
 const down=await projector({['GET '+QR_PATH]:()=>up?{url:JOIN,qr:QR}:{status:503,data:{error:'unavailable'}}},{},{context:{Date:Later}});
 assert.equal(down.root.querySelectorAll('svg').length,0);assert.equal(down.root.querySelector('.f-talk-wall-code').hidden,true);assert.equal(cards(down).length,2);assert.ok(down.root.querySelector('.f-talk-wall-question'));
 up=true;await down.tickTimers();await flush();assert.equal(sent(down,'GET',QR_PATH).length,1,'not before a minute has passed');
 Later.advance(60000);await down.tickTimers();await flush();
 assert.equal(sent(down,'GET',QR_PATH).length,2);assert.equal(down.root.querySelectorAll('svg').length,1);assert.equal(down.root.querySelector('.f-talk-wall-code').hidden,false);
 Later.advance(60000);await down.tickTimers();await flush();assert.equal(sent(down,'GET',QR_PATH).length,2,'a drawn code stays');
 const broken=await projector({['GET '+QR_PATH]:{url:JOIN,qr:{size:21,bits:'AAAA'}}});assert.equal(broken.root.querySelectorAll('svg').length,0,'too few bits draw nothing');
});

test('a language switch relabels the projector',async()=>{
 const h=await projector({},{messages:[message(M1,{likeCount:3})]});
 h.lang('es');
 assert.equal(h.ctx.document.title,'NODAL · Vista de proyección');assert.equal(h.root.querySelector('svg')['aria-label'],'Escanea para unirte a la conversación');
 assert.equal(key(h.root,'talkTop').textContent,'Con más me gusta');assert.equal(key(h.root,'talkScanToJoin').textContent,'Escanea para unirte a la conversación');assert.match(content(cards(h)[0]),/3 me gusta/);
 h.lang('pt');assert.equal(key(h.root,'talkLatest').textContent,'Recentes');assert.equal(key(h.root,'talkFullscreen').textContent,'Tela cheia');
});

test('the projector headline follows a question edit that arrives with answers',async()=>{
 let revision=3;
 const h=await projector({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(5,[message(M3,{body:'Nueva',createdAt:'2026-10-21T14:10:00.000Z',seq:5})],{body:'¿Qué ciudad imaginas?',talk:null})});
 revision=5;await h.tickTimers();
 assert.equal(order(h)[0],M3);assert.equal(h.root.querySelector('.f-talk-wall-question').textContent,'¿Qué ciudad imaginas?');
 assert.equal(h.root.querySelector('.f-talk-wall-head').querySelector('.f-talk-talk'),null,'the talk was taken off');
});

// Round 3: the composer hands each draft to its row, drafts outlive closes and reloads, and the page follows its block.
test('sending empties the composer at once, so a caption typed while a photo uploads is a new text message and the photo is uploaded once',async()=>{
 const upload=later();let n=0;
 const h=await page({'POST /api/fiiu/files':()=>upload.promise,['POST '+MESSAGES]:request=>({status:201,data:{message:message('30000000-0000-4000-8000-00000000000'+n++,{mine:true,body:request.body.body,createdAt:'2026-10-21T14:2'+n+':00.000Z',seq:4+n})}})},
  {context:{createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 const text=composer(h).querySelector('textarea'),photo=file('feria.jpg','image/jpeg',1000);
 choose(h,[photo]);submit(h);await flush();
 assert.equal(text.value,'');assert.equal(chips(h).length,0,'the photo left the composer with its message');assert.equal(composer(h).querySelector('.f-talk-chips').hidden,true);
 assert.equal(rows(h).at(-1).querySelector('.f-talk-state').textContent,'Uploading 1 of 1…');
 text.value='Esta es la feria de mi barrio';text.listeners.input();submit(h);await flush();
 assert.equal(text.value,'');assert.deepEqual(sent(h,'POST',MESSAGES).map(request=>request.body.fileIds),[[]],'the caption goes on its own, without the photo');
 // The very same draft again while it is on its way is already in its row: the composer empties and nothing new is sent.
 choose(h,[photo]);submit(h);await flush();assert.equal(chips(h).length,0);assert.equal(rows(h).filter(node=>node.dataset.pending).length,1);
 // The same photo in another message while its first upload runs waits for that upload instead of sending the bytes twice.
 text.value='Otra vez la foto';choose(h,[photo]);submit(h);await flush();
 upload.resolve({status:201,data:{file:{id:F1,name:'feria.jpg',mime:'image/jpeg',size:1000,width:null,height:null,thumb:false}}});await flush();
 assert.equal(sent(h,'POST','/api/fiiu/files').length,1,'one upload');
 assert.deepEqual(sent(h,'POST',MESSAGES).map(request=>[request.body.body,request.body.fileIds]),[['Esta es la feria de mi barrio',[]],['',[F1]],['Otra vez la foto',[F1]]]);
});

test('a refusal Retry cannot fix puts the draft back in an empty composer; a draft typed meanwhile is never overwritten',async()=>{
 const refuse={status:403,data:{error:'festival registration required',code:'not_registered'}};
 const h=await page({['POST '+MESSAGES]:refuse});
 const text=composer(h).querySelector('textarea');text.value='Hola';submit(h);assert.equal(text.value,'','handed to its row at once');await flush();
 assert.equal(text.value,'Hola');assert.equal(composerStatus(h),'talkNotRegistered');
 const answer=later(),busy=await page({['POST '+MESSAGES]:()=>answer.promise});
 const box=composer(busy).querySelector('textarea');box.value='Primero';submit(busy);await flush();box.value='Otra cosa';
 answer.resolve(refuse);await flush();assert.equal(box.value,'Otra cosa');assert.equal(composerStatus(busy),'talkNotRegistered');
});

// sessionStorage as the page uses it; broken() is a browser that blocks site data, where every call throws.
const memoryStore=(seed={})=>{const items=new Map(Object.entries(seed));return {items,getItem:name=>items.has(name)?items.get(name):null,setItem:(name,value)=>{items.set(name,String(value));},removeItem:name=>{items.delete(name);}};};
const blocked={getItem(){throw new Error('denied');},setItem(){throw new Error('denied');},removeItem(){throw new Error('denied');}};
// The harness tracks no focus: a test names the focused element, and contains() answers for it.
const focusInside=(h,node)=>{h.ctx.document.activeElement=node;for(const box of [h.root,...descendants(h.root)])box.contains=child=>child===box||descendants(box).includes(child);};
const DRAFT_KEY='nodal.talkDraft.viewer-ana.'+Q;

test('a half-typed answer is kept per question for the tab, so a reload or a sign-in round trip brings it back, and sending drops it',async()=>{
 const sessionStorage=memoryStore();
 const h=await page({['POST '+MESSAGES]:{status:201,data:{message:message(M3,{mine:true,body:'Mi borrador',seq:4})}}},{context:{sessionStorage}});
 const text=composer(h).querySelector('textarea');text.value='Mi borrador';text.listeners.input();
 assert.equal(sessionStorage.items.get(DRAFT_KEY),'Mi borrador');
 const again=await page({},{context:{sessionStorage}});
 assert.equal(composer(again).querySelector('textarea').value,'Mi borrador','the reloaded page restores it');
 submit(h);assert.equal(sessionStorage.items.has(DRAFT_KEY),false,'a sent draft is not restored again');
 text.value='   ';text.listeners.input();assert.equal(sessionStorage.items.has(DRAFT_KEY),false,'an empty composer stores nothing');
 // A refusal that puts the draft back stores it again.
 const refused=await page({['POST '+MESSAGES]:{status:403,data:{error:'festival registration required',code:'not_registered'}}},{context:{sessionStorage}});
 const box=composer(refused).querySelector('textarea');box.value='Sin inscripción';submit(refused);await flush();assert.equal(sessionStorage.items.get(DRAFT_KEY),'Sin inscripción');
 const denied=await page({},{context:{sessionStorage:blocked}});const typed=composer(denied).querySelector('textarea');typed.value='Hola';typed.listeners.input();
 assert.equal(typed.value,'Hola','without storage the draft stays on screen');
});

test('a close while someone types keeps the draft readable under the closed note, moves focus to the note, and a reopen gives the composer back with it',async()=>{
 let state='open',revision=3;
 const routes={'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,state]]}),['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'}),['GET '+MESSAGES+'?since=4']:since(5,[],{status:'open'})};
 const h=await page(routes);
 const text=composer(h).querySelector('textarea');text.value='En mi barrio cambiaría el giro';text.listeners.input();focusInside(h,text);
 revision=4;state='closed';await h.tickTimers();
 const dock=h.root.querySelector('.f-talk-dock'),note=key(dock,'talkClosed');
 assert.equal(composer(h),null);assert.equal(note.focused,true,'focus stays in the dock, on the note');assert.equal(note.tabIndex,-1);
 assert.ok(key(dock,'talkDraftKept'));const kept=dock.querySelector('.f-talk-draft-text');assert.equal(kept.value,'En mi barrio cambiaría el giro','the draft can still be read and copied');assert.equal(kept.readOnly,true);
 assert.equal(h.root.querySelector('.f-talk-live').textContent,'','a focused note reads itself, so nothing is said twice');
 focusInside(h,note);revision=5;state='open';await h.tickTimers();
 assert.equal(composer(h).querySelector('textarea'),text);assert.equal(text.value,'En mi barrio cambiaría el giro');assert.equal(text.focused,true,'a reopen hands focus from the note back to the composer');
 // Someone reading the conversation, not typing, hears the close from the status line.
 const reader=await page({...routes,['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'})});revision=4;state='closed';await reader.tickTimers();
 const live=reader.root.querySelector('.f-talk-live');assert.equal(live.textContent,'This conversation is closed. You can still read it.');assert.equal(live.role,'status');
 assert.equal(reader.root.querySelector('.f-talk-draft').hidden,true,'no draft, no draft block');
 // A first load on a closed question announces nothing.
 const closed=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}})});assert.equal(closed.root.querySelector('.f-talk-live').textContent,'');
});

test('a sign-in asked for by a poll takes focus to its heading, and the draft is waiting when the person comes back',async()=>{
 const sessionStorage=memoryStore();let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:{status:401,data:{error:'sign in required'}}},{context:{sessionStorage}});
 const text=composer(h).querySelector('textarea');text.value='Casi termino';text.listeners.input();focusInside(h,text);
 revision=4;await h.tickTimers();
 const heading=key(h.root,'talkSignIn');assert.equal(heading.focused,true);assert.equal(heading.tabIndex,-1);
 const back=await page({},{context:{sessionStorage}});assert.equal(composer(back).querySelector('textarea').value,'Casi termino');
});

test('an empty question says it closed without answers, or for organisers that it is not open yet, and a question’s Hidden chip agrees with pregunta',async()=>{
 const closed=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false},messages:[]})});
 const empty=closed.root.querySelector('.f-talk-empty');assert.equal(empty.hidden,false);assert.equal(empty.dataset.fiiuText,'talkEmptyClosed');
 closed.lang('es');assert.equal(empty.textContent,'Esta pregunta se cerró sin respuestas.');
 let revision=3;
 const live=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[]}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'})});
 assert.equal(live.root.querySelector('.f-talk-empty').dataset.fiiuText,'talkEmpty');revision=4;await live.tickTimers();
 assert.equal(live.root.querySelector('.f-talk-empty').dataset.fiiuText,'talkEmptyClosed','a close re-keys the empty line');
 const hidden=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'hidden'},me:{organiser:true},messages:[]})});
 assert.equal(hidden.root.querySelector('.f-talk-empty').dataset.fiiuText,'talkEmptyHidden');
 const chip=key(hidden.root.querySelector('.f-talk-head'),'talkHiddenQuestion');assert.ok(chip);hidden.lang('es');assert.equal(chip.textContent,'Oculta');
 const block=await page({'GET /api/fiiu/questions?activityId=day1-am':{activity:ACTIVITY,questions:[question(),question({id:Q2,status:'hidden'})]}},{search:'?a=day1-am'});
 assert.ok(key(block.root,'talkHiddenQuestion'));assert.equal(key(block.root,'talkHidden'),undefined,'Oculto stays for messages');
 const wall=await projector({},{question:{status:'closed'},messages:[]});assert.equal(wall.root.querySelector('.f-talk-wall-empty').dataset.fiiuText,'talkEmptyClosed');
});

const note=h=>h.root.querySelector('.f-talk-dock').querySelector('.f-talk-note');
const offline=()=>{throw new Error('offline');};

test('paused updates show in the dock where the reader is, a lost connection is named, and coming back online polls at once',async()=>{
 let up=false;
 const h=await page({'GET /api/fiiu/pulse':()=>up?{questions:[[Q,'day1-am',3,'open']]}:offline(),['POST '+MESSAGES]:offline,['PUT /api/fiiu/messages/'+M1+'/like']:offline});
 await h.tickTimers();
 assert.equal(note(h).dataset.fiiuText,'talkPausedOffline');assert.equal(note(h).role,'status');assert.equal(h.message.textContent,'','not at the top of the page, far above the reader');
 const text=composer(h).querySelector('textarea');text.value='Mensaje sin conexión';submit(h);await flush();
 assert.equal(composerStatus(h),'talkOfflineSend','the send says the connection failed and that Retry will work');assert.ok(rows(h).find(node=>classes(node).includes('is-failed')));
 await row(h,M1).querySelector('.f-talk-like').listeners.click();await flush();assert.equal(composerStatus(h),'talkOffline');
 up=true;const pulses=sent(h,'GET','/api/fiiu/pulse').length;
 await Promise.all((h.windowListeners.online||[]).map(listener=>listener({type:'online'})));
 assert.equal(sent(h,'GET','/api/fiiu/pulse').length,pulses+1,'back online, the page asks at once instead of waiting out the backoff');assert.equal(note(h).textContent,'');
 const down=await page({'GET /api/fiiu/pulse':{status:503,data:{}}});await down.tickTimers();assert.equal(note(down).dataset.fiiuText,'talkPaused','a server outage is not called a lost connection');
 h.lang('es');assert.equal(h.ctx.window.Fiiu.t('talkOfflineSend'),'Sin conexión. Tu mensaje sigue aquí: toca Reintentar cuando vuelvas a tener señal.');
});

test('without a composer, a failed Hide shows its error in the dock, and the next action that works clears it',async()=>{
 let fail=true;const ana=over=>message(M1,{authorFull:'Ana Test',hidden:false,...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{organiser:true,canPost:false},messages:[ana({seq:1})]}),
  ['PUT /api/admin/fiiu/messages/'+M1+'/hidden']:()=>fail?{status:503,data:{}}:{message:ana({hidden:true,seq:4})}});
 await key(row(h,M1),'talkHide').listeners.click();await flush();
 assert.equal(note(h).dataset.fiiuText,'talkError');assert.equal(note(h).textContent,'Something went wrong. Try again.');assert.equal(h.message.textContent,'','not at the top of the page');
 fail=false;await key(row(h,M1),'talkHide').listeners.click();await flush();assert.equal(note(h).textContent,'');assert.ok(classes(row(h,M1)).includes('is-hidden'));
});

test('when the question closes and another on its block opens, the other questions follow the pulse and the closed note leads to the open one',async()=>{
 let pulse=[[Q,'day1-am',3,'open']],list=[question()];
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:list}),['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'})},{search:'?a=day1-am&q='+Q});
 assert.equal(picks(h).length,0);await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,1,'an unchanged block is not read again');
 const fresh=question({id:Q2,body:'¿Y mañana?',createdAt:'2026-10-21T15:00:00.000Z'});
 pulse=[[Q2,'day1-am',1,'open'],[Q,'day1-am',4,'closed'],['cccccccc-cccc-4ccc-8ccc-cccccccccccc','day2-am',7,'open']];list=[fresh,question({status:'closed',revision:4})];
 await h.tickTimers();
 assert.equal(sent(h,'GET',LIST).length,2,'one read for the change');assert.equal(composer(h),null);
 assert.deepEqual(picks(h).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q2,'fiiu-session.html?a=day1-am&q='+Q]);
 const next=key(h.root.querySelector('.f-talk-dock'),'talkNextOpen');assert.equal(next.hidden,false);assert.equal(next.href,'fiiu-session.html?a=day1-am&q='+Q2);
 await h.tickTimers();await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,2,'the same pulse reads nothing more');
 pulse=[[Q2,'day1-am',2,'closed'],[Q,'day1-am',4,'closed']];list=[question({id:Q2,status:'closed'}),question({status:'closed',revision:4})];await h.tickTimers();
 assert.equal(sent(h,'GET',LIST).length,3);assert.equal(next.hidden,true,'no open question, no link');
 h.lang('es');assert.equal(next.textContent,'Responder la pregunta abierta');
});

test('the closed note’s way to the open question opens it in place and keeps the address in step, as a pick in the list does',async()=>{
 const fresh=question({id:Q2,body:'¿Y mañana?',createdAt:'2026-10-21T15:00:00.000Z'});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}}),['GET '+LIST]:{activity:ACTIVITY,questions:[fresh,question({status:'closed'})]},
  ['GET /api/fiiu/questions/'+Q2]:thread({question:{id:Q2,body:'¿Y mañana?'},messages:[]})},{search:'?a=day1-am&q='+Q});
 const next=key(h.root.querySelector('.f-talk-dock'),'talkNextOpen');assert.equal(next.hidden,false);
 tap(next);await flush();assert.equal(next.prevented,true);assert.deepEqual(h.pushed,['/fiiu-session.html?a=day1-am&q='+Q2]);
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Y mañana?');assert.ok(composer(h));assert.equal(picks(h)[0]['aria-current'],'true');
});

test('organisers see hidden questions in the block list, which the public pulse leaves out, without reading the list on every poll',async()=>{
 const draft=question({id:Q2,status:'hidden',body:'Borrador'});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{organiser:true,canPost:false}}),['GET '+LIST]:{activity:ACTIVITY,questions:[question({status:'closed'}),draft]}});
 await h.tickTimers();await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,1);
 assert.equal(key(h.root.querySelector('.f-talk-dock'),'talkNextOpen').hidden,true,'a hidden question is no way forward');
});

test('a session page follows the pulse: an empty session opens its question by itself, and its list picks up a new one without a reload',async()=>{
 let pulse=[],list=[];
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:list})},{search:'?a=day1-am'});
 assert.ok(key(h.root,'talkEmptyBlock'));assert.equal(h.timers.length,1);assert.equal(h.timers[0].delay,8000,'a slow watch of the public pulse');
 await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,1,'nothing changed');
 pulse=[['cccccccc-cccc-4ccc-8ccc-cccccccccccc','day2-am',7,'open']];await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,1,'another block changes nothing here');
 await h.visible(false);pulse=[[Q,'day1-am',3,'open']];list=[question()];const pulses=sent(h,'GET','/api/fiiu/pulse').length;await h.tickTimers();
 assert.equal(sent(h,'GET','/api/fiiu/pulse').length,pulses,'a hidden tab does not watch');
 await h.visible(true);await h.tickTimers();await flush();
 assert.deepEqual(h.replaced,[],'the session address stays');assert.ok(composer(h),'the question opens, as on a first load');
 assert.equal(h.timers[0].cleared,true,'the watch stops');assert.equal(h.timers.filter(timer=>!timer.cleared).length,1,'the chat polls instead');
 const Q3='dddddddd-dddd-4ddd-8ddd-dddddddddddd',older=question({id:Q3,status:'closed',body:'¿Primera?',createdAt:'2026-10-21T13:00:00.000Z'});
 pulse=[[Q,'day1-am',3,'open'],[Q3,'day1-am',2,'closed']];list=[question(),older];
 const many=await page({'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:list})},{search:'?a=day1-am'});
 await many.tickTimers();assert.equal(sent(many,'GET',LIST).length,1);
 pulse=[...pulse,[Q2,'day1-am',1,'open']];list=[...list,question({id:Q2,body:'¿Otra?',createdAt:'2026-10-21T15:00:00.000Z'})];
 await many.tickTimers();await flush();
 assert.deepEqual(picks(many).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q2,'fiiu-session.html?a=day1-am&q='+Q,'fiiu-session.html?a=day1-am&q='+Q3],'the new question joins the list');
 assert.equal(many.message.textContent,'','a refresh shows no loading line');
});

test('a question not open to this viewer keeps watching the pulse and opens by itself, draft and all, once the organisers open it',async()=>{
 const Clock=clock();let reads=0,shown=false,pulse=[];
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>{reads++;return shown?thread():{status:404,data:{error:'not found',code:'question_unavailable'}};},'GET /api/fiiu/pulse':()=>({questions:pulse})},{context:{Date:Clock}});
 assert.ok(key(h.root,'talkUnavailable'));assert.equal(h.timers.length,1);await h.tickTimers();assert.equal(reads,1,'still not in the pulse');
 shown=true;pulse=[[Q,'day1-am',3,'open']];await h.tickTimers();await flush();
 assert.equal(reads,2);assert.ok(composer(h),'opened by itself');assert.equal(h.timers[0].cleared,true);
 // Hidden again while someone types: the same composer comes back with the draft once the question is open again.
 const text=composer(h).querySelector('textarea');text.value='Mi borrador';text.listeners.input();
 shown=false;pulse=[];await h.tickTimers();assert.ok(key(h.root,'talkUnavailable'));
 shown=true;pulse=[[Q,'day1-am',4,'open']];await h.tickTimers();await flush();
 assert.equal(composer(h).querySelector('textarea'),text);assert.equal(text.value,'Mi borrador');
 // The watch ends after two hours.
 shown=false;pulse=[];await h.tickTimers();const watch=h.timers.at(-1);assert.equal(watch.cleared,undefined);
 Clock.advance(2*3600000+1);await h.tickTimers();assert.equal(watch.cleared,true);
});

// Accessibility: focus clear of the dock and never lost, announcements, and row controls that say whose message they act on.
test('the page measures the sticky dock for the stylesheet, so a focused message control is scrolled clear of it',async()=>{
 const observers=[];class ResizeObserver{constructor(callback){this.callback=callback;this.targets=[];this.disconnected=false;observers.push(this);}observe(node){this.targets.push(node);}disconnect(){this.disconnected=true;}}
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:{status:401,data:{error:'sign in required'}}},{context:{ResizeObserver}});
 const box=h.root.querySelector('.f-talk'),dock=box.querySelector('.f-talk-dock'),set={};box.style={setProperty:(name,value)=>{set[name]=value;}};
 assert.equal(observers.length,1);assert.deepEqual(observers[0].targets,[dock]);
 dock.offsetHeight=154;observers[0].callback();assert.equal(set['--f-talk-dock-h'],'154px');
 revision=4;await h.tickTimers();assert.equal(observers[0].disconnected,true,'a page that leaves the chat lets the dock go');
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/\.f-talk-log :is\(a,button,\[tabindex\]\)[^{]*\{scroll-margin-bottom:calc\(var\(--f-talk-dock-h,140px\) \+ 16px\)\}/);
 assert.match(css,/@media\(max-height:480px\)\{[^\n]*\.f-talk-dock:not\(:focus-within\)\{position:static\}/,'on a landscape phone or at high zoom the dock stops covering the chat');
 assert.doesNotMatch(css,/is-hidden[^{]*\.f-talk-body[^{]*\{opacity/,'hidden messages stay readable for the organisers deciding on them');
});

test('deleting a message moves focus to the next message, else the previous one, else the composer, and says it was deleted',async()=>{
 const mine=(id,over)=>message(id,{mine:true,...over});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[mine(M1,{seq:1}),message(M2,{author:'Bea R.',createdAt:'2026-10-21T14:07:00.000Z',seq:2}),mine(M3,{createdAt:'2026-10-21T14:09:00.000Z',seq:3})]}),
  ['DELETE /api/fiiu/messages/'+M1]:{ok:true},['DELETE /api/fiiu/messages/'+M3]:{ok:true}});
 const like=row(h,M2).querySelector('.f-talk-like');
 await key(row(h,M1),'talkDelete').listeners.click();await flush();
 assert.equal(row(h,M1),undefined);assert.equal(like.focused,true,'the next message');assert.equal(h.root.querySelector('.f-talk-live').textContent,'Message deleted');
 like.focused=false;await key(row(h,M3),'talkDelete').listeners.click();await flush();
 assert.equal(like.focused,true,'the last one hands focus back to the previous message');assert.equal(h.root.querySelector('.f-talk-live').textContent,'Message deleted ','the same news is said again');
 const only=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[mine(M1,{seq:1})]}),['DELETE /api/fiiu/messages/'+M1]:{ok:true}});
 await key(row(only,M1),'talkDelete').listeners.click();await flush();assert.equal(composer(only).querySelector('textarea').focused,true,'with no message left, the composer');
});

test('the last page of earlier messages hands focus to the newest of them before its button goes',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({before:'cursor-1'}),['GET '+MESSAGES+'?before=cursor-1']:{messages:[message(M4,{createdAt:'2026-10-21T13:57:00.000Z',seq:0}),message(M3,{createdAt:'2026-10-21T13:58:00.000Z',seq:0})],before:null}});
 const earlier=h.root.querySelector('.f-talk-earlier');await earlier.listeners.click();await flush();
 assert.equal(earlier.hidden,true);assert.equal(row(h,M3).tabIndex,-1);assert.equal(row(h,M3).focused,true);assert.notEqual(row(h,M4).focused,true);
});

test('answers from other people are announced once per poll, your own and a reload are not, and the pill is no longer a live region',async()=>{
 let revision=3;const beto=(id,minute,over)=>message(id,{author:'Beto Q.',createdAt:`2026-10-21T14:${minute}:00.000Z`,...over});
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[beto(M3,10,{seq:4})]),['GET '+MESSAGES+'?since=4']:since(6,[beto(M4,11,{seq:5}),beto(M5,12,{author:'Carla V.',seq:6})]),
  ['GET '+MESSAGES+'?since=6']:since(7,[message('10000000-0000-4000-8000-000000000006',{mine:true,createdAt:'2026-10-21T14:13:00.000Z',seq:7}),beto(M3,10,{likeCount:2,seq:8})].map(view=>({...view,seq:Math.max(view.seq,7)})))});
 const live=h.root.querySelector('.f-talk-live'),pill=h.root.querySelector('.f-talk-new');
 assert.equal(pill['aria-live'],undefined);assert.equal(live.textContent,'','the first load says nothing');
 revision=4;await h.tickTimers();assert.equal(live.textContent,'1 new answer from Beto Q.');
 revision=6;await h.tickTimers();assert.equal(live.textContent,'2 new answers');
 revision=7;await h.tickTimers();assert.equal(live.textContent,'2 new answers','your own message and a like say nothing');
 h.lang('es');assert.equal(h.ctx.window.Fiiu.t('talkNewOne'),'1 respuesta nueva de {author}');
});

test('like, delete and hide buttons are described by their message’s author and time',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true},messages:[message(M1,{authorFull:'Ana Test',hidden:false,seq:1}),message(M2,{mine:true,authorFull:'Flavia Rojas',hidden:false,createdAt:'2026-10-21T14:07:00.000Z',seq:2})]})});
 const meta=row(h,M1).querySelector('.f-talk-meta');assert.equal(meta.id,'f-talk-m-'+M1);
 assert.equal(row(h,M1).querySelector('.f-talk-like')['aria-describedby'],meta.id);assert.equal(key(row(h,M1),'talkHide')['aria-describedby'],meta.id);
 assert.equal(key(row(h,M2),'talkDelete')['aria-describedby'],'f-talk-m-'+M2);
});

test('following the chat stops where the conversation ends, so the footer stays below the docked composer',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[message(M3,{seq:4,createdAt:'2026-10-21T14:10:00.000Z'})]),
  ['GET '+MESSAGES+'?since=4']:since(5,[message(M4,{seq:5,createdAt:'2026-10-21T14:11:00.000Z'})])});
 // The document is 3000 px tall on an 800 px screen; the conversation (its dock included) ends at 2700, above the shell's padding and the footer.
 const scroller={scrollHeight:3000,scrollTop:1850,clientHeight:800};h.ctx.document.scrollingElement=scroller;
 h.root.querySelector('.f-talk').getBoundingClientRect=()=>({bottom:2700-scroller.scrollTop});const pill=h.root.querySelector('.f-talk-new');
 revision=4;await h.tickTimers();assert.equal(scroller.scrollTop,1900,'the dock’s bottom on the screen’s bottom, not the end of the document');assert.equal(pill.hidden,true);
 scroller.scrollTop=2200;revision=5;await h.tickTimers();assert.equal(pill.hidden,true,'a reader who scrolled on to the footer still counts as following');
});

// The projector: whole answers only, and a code that says what scanning gives.
const answers=n=>Array.from({length:n},(_,i)=>message('40000000-0000-4000-8000-'+String(i).padStart(12,'0'),{body:'Respuesta '+i,createdAt:new Date(Date.parse('2026-10-21T14:00:00.000Z')+i*60000).toISOString(),seq:i+1}));
// Lays the cards out as a 3-column grid whose rows start at 600 px and are 200 px apart, each 180 px tall, on a screen innerHeight tall.
function lay(h,innerHeight){h.ctx.window.innerHeight=innerHeight;cards(h).forEach((card,i)=>{const top=600+200*Math.floor(i/3);card.getBoundingClientRect=()=>({top,bottom:top+180});});}

test('the projector shows only whole answers, leaving out every row that would cross the screen’s bottom edge, and fits again on resize and full screen',async()=>{
 let revision=6;
 const h=await projector({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=6']:since(7,[message(M5,{body:'Nueva',createdAt:'2026-10-21T15:00:00.000Z',seq:7})])},{messages:answers(6),revision:6,question:{revision:6}});
 const shown=()=>cards(h).filter(card=>!card.hidden).length;
 lay(h,1080);await Promise.all(h.windowListeners.resize.map(listener=>listener({type:'resize'})));
 assert.equal(shown(),6,'two rows end at 980, within 1080');
 lay(h,900);await Promise.all(h.windowListeners.resize.map(listener=>listener({type:'resize'})));
 assert.equal(shown(),3,'the second row would end at 980, past 900: it goes whole');assert.deepEqual(cards(h).map(card=>card.hidden),[false,false,false,true,true,true]);
 lay(h,1080);await h.fire('fullscreenchange');assert.equal(shown(),6,'full screen gives the room more height');
 // A new answer redraws the wall, and every card is measured again.
 revision=7;h.ctx.window.innerHeight=900;const old=h.root.querySelector('.f-talk-wall-feed').replaceChildren;
 h.root.querySelector('.f-talk-wall-feed').replaceChildren=function(...nodes){old.apply(this,nodes);lay(h,900);};
 await h.tickTimers();assert.equal(cards(h).length,7);assert.equal(shown(),3);assert.equal(order(h)[0],M5);
 // A screen too short even for one row keeps the first row rather than an empty wall; the narrow, scrolling layout keeps every answer.
 lay(h,500);await h.fire('fullscreenchange');assert.equal(shown(),3);
 h.ctx.window.matchMedia=query=>({matches:query==='(max-width:900px)'});lay(h,900);await h.fire('fullscreenchange');assert.equal(shown(),7);
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/\.f-talk-wall\{[^}]*font-size:clamp\(1\.1rem,\.4rem \+ \.6vw \+ \.8vh,1\.75rem\)/,'answer text grows with the screen’s height too, for 4:3 projectors');
 assert.match(css,/\.f-talk-wall-url\{[^}]*font-size:max\(1rem,\.9em\);[^}]*color:var\(--f-ink\)/,'the address can be typed from the back rows');
});

test('the projector’s code invites joining an open question and reading a closed one, and a hidden question shows no code, nor the question, until it opens',async()=>{
 let revision=3,state='open';
 const h=await projector({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,state]]}),['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'})},{messages:[]});
 const code=()=>h.root.querySelector('.f-talk-wall-code');
 assert.ok(key(code(),'talkScanToJoin'));assert.equal(h.root.querySelector('.f-talk-wall-empty').dataset.fiiuText,'talkEmpty');
 revision=4;state='closed';await h.tickTimers();
 assert.ok(key(code(),'talkScanToRead'),'a closed question can still be read');assert.equal(key(code(),'talkScanToJoin'),undefined);
 assert.equal(h.root.querySelector('svg')['aria-label'],'Scan to read the conversation');assert.equal(h.root.querySelector('.f-talk-wall-empty').dataset.fiiuText,'talkEmptyClosed');
 h.lang('es');assert.equal(key(code(),'talkScanToRead').textContent,'Escanea para leer la conversación');assert.equal(h.root.querySelector('svg')['aria-label'],'Escanea para leer la conversación');
 const hidden=await projector({['GET '+MESSAGES+'?since=3']:since(3,[],{status:'hidden'})},{question:{status:'hidden'}});
 const box=hidden.root.querySelector('.f-talk-wall-code');
 assert.equal(hidden.root.querySelectorAll('svg').length,0,'no code to scan yet');assert.equal(box.querySelector('.f-talk-wall-url'),null);assert.equal(box.hidden,true);
 assert.equal(hidden.root.querySelector('.f-talk-wall-question').dataset.fiiuText,'talkWallUnavailable','a prepared question is not shown to the room before it opens');
 const opening=await projector({['GET '+MESSAGES+'?since=3']:since(4,[],{status:'open'})},{question:{status:'hidden'}});
 await opening.tickTimers();assert.equal(opening.root.querySelectorAll('svg').length,1,'the code appears once it opens');assert.ok(key(opening.root,'talkScanToJoin'));
 assert.equal(opening.root.querySelector('.f-talk-wall-url').textContent,'nodal.example/fiiu-session.html?a=day1-am');
});

// Following the chat when its own rows and dock grow, and keeping what a page that redraws itself holds.
// The reader scrolls to top: the page hears it as a browser would tell it.
const scrollTo=(h,scroller,top)=>{scroller.scrollTop=top;return Promise.all((h.windowListeners.scroll||[]).map(listener=>listener({type:'scroll'})));};
const follow=(h,extra)=>{
 // The document is 3000 px tall on an 800 px screen; the conversation (its dock included) ends at 2700 plus whatever extra() has grown since.
 const scroller={scrollHeight:3000,scrollTop:1900,clientHeight:800};h.ctx.document.scrollingElement=scroller;
 h.root.querySelector('.f-talk').getBoundingClientRect=()=>({bottom:2700+extra()-scroller.scrollTop});return scroller;
};

test('a send that fails while the reader follows the chat keeps its row and Retry in view above the dock, and a reader higher up stays',async()=>{
 const answer=later();
 const h=await page({['POST '+MESSAGES]:()=>answer.promise});
 // A failed row is 46 px taller than a sending one (its Retry), and the composer's status line adds 24 px to the dock.
 const failed=()=>rows(h).some(node=>classes(node).includes('is-failed')),scroller=follow(h,()=>failed()?46+(composerStatus(h)?24:0):0);
 composer(h).querySelector('textarea').value='Sin señal';submit(h);await flush();assert.equal(scroller.scrollTop,1900);
 answer.resolve({status:503,data:{}});await flush();
 assert.ok(failed());assert.equal(scroller.scrollTop,1970,'the conversation’s end, failed row and status line included, on the screen’s bottom');
 const other=later(),up=await page({['POST '+MESSAGES]:()=>other.promise});
 const away=follow(up,()=>rows(up).some(node=>classes(node).includes('is-failed'))?70:0);
 composer(up).querySelector('textarea').value='Sin señal';submit(up);await flush();await scrollTo(up,away,1000);
 other.resolve({status:503,data:{}});await flush();assert.equal(away.scrollTop,1000,'someone reading earlier messages is not moved');
 // Someone who sends while reading earlier messages is taken to the end smoothly: a failure that arrives on the way still lands at the new end.
 const third=later(),slow=await page({['POST '+MESSAGES]:()=>third.promise});
 const glide={scrollHeight:3000,clientHeight:800,at:1900,target:null,get scrollTop(){return this.at;},set scrollTop(top){this.target=top;}};slow.ctx.document.scrollingElement=glide;
 slow.root.querySelector('.f-talk').getBoundingClientRect=()=>({bottom:2700+(rows(slow).some(node=>classes(node).includes('is-failed'))?70:0)-glide.at});
 const heard=()=>Promise.all(slow.windowListeners.scroll.map(listener=>listener({type:'scroll'})));await heard();glide.at=1000;await heard();
 composer(slow).querySelector('textarea').value='Sin señal';submit(slow);await flush();assert.equal(glide.target,1900,'the send heads for the end');
 third.resolve({status:503,data:{}});await flush();assert.equal(glide.target,1970,'still on its way there: the new end');
});

test('a dock that grows (a paused line, a status, a longer draft) keeps a reader at the end following, and moves nobody else',async()=>{
 const observers=[];class ResizeObserver{constructor(callback){this.callback=callback;observers.push(this);}observe(){}disconnect(){}}
 const h=await page({},{context:{ResizeObserver}});
 const box=h.root.querySelector('.f-talk'),dock=box.querySelector('.f-talk-dock');box.style={setProperty(){}};
 let extra=0;const scroller=follow(h,()=>extra),resize=height=>{extra+=height-dock.offsetHeight;dock.offsetHeight=height;observers[0].callback();};dock.offsetHeight=120;
 resize(120);assert.equal(scroller.scrollTop,1900,'the first measure moves nothing');
 resize(160);assert.equal(scroller.scrollTop,1940,'40 px more dock, 40 px further down');
 resize(120);assert.equal(scroller.scrollTop,1940,'a shrinking dock moves nothing');
 await scrollTo(h,scroller,1000);resize(200);assert.equal(scroller.scrollTop,1000,'a reader higher up stays');
 await scrollTo(h,scroller,2300);resize(240);assert.equal(scroller.scrollTop,2300,'a reader on the footer, past the end, stays');
});

test('a block list that failed to load with the question is read on the next poll, then only when the block changes',async()=>{
 let fail=true;const other=question({id:Q2,body:'¿Y mañana?',createdAt:'2026-10-21T15:00:00.000Z'});
 const h=await page({'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',3,'open'],[Q2,'day1-am',1,'open']]},['GET '+LIST]:()=>fail?offline():{activity:ACTIVITY,questions:[question(),other]}});
 assert.equal(picks(h).length,0);assert.equal(sent(h,'GET',LIST).length,1);
 await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,2,'asked again while the list is unknown');assert.equal(picks(h).length,0);
 fail=false;await h.tickTimers();
 assert.deepEqual(picks(h).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q2,'fiiu-session.html?a=day1-am&q='+Q]);
 await h.tickTimers();await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,3,'known now: the same pulse reads nothing more');
});

test('a page that opens or redraws itself keeps focus that was on it: the composer or closed note of a question that opened, the same link in a block’s list, else the heading',async()=>{
 let shown=false,pulse=[];
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>shown?thread():{status:404,data:{error:'not found',code:'question_unavailable'}},'GET /api/fiiu/pulse':()=>({questions:pulse})});
 focusInside(h,key(h.root,'talkUnavailable'));shown=true;pulse=[[Q,'day1-am',3,'open']];await h.tickTimers();await flush();
 assert.equal(composer(h).querySelector('textarea').focused,true,'the question that opened takes focus to its composer');
 shown=false;pulse=[];const reader=await page({['GET /api/fiiu/questions/'+Q]:()=>shown?thread({question:{status:'closed'},me:{canPost:false}}):{status:404,data:{}},'GET /api/fiiu/pulse':()=>({questions:pulse})});
 focusInside(reader,key(reader.root,'talkUnavailable'));shown=true;pulse=[[Q,'day1-am',3,'closed']];await reader.tickTimers();await flush();
 assert.equal(key(reader.root.querySelector('.f-talk-dock'),'talkClosed').focused,true,'a closed one, to the note that says so');
 // Nobody focused on the page: nothing is moved.
 shown=false;pulse=[];const away=await page({['GET /api/fiiu/questions/'+Q]:()=>shown?thread():{status:404,data:{}},'GET /api/fiiu/pulse':()=>({questions:pulse})});
 shown=true;pulse=[[Q,'day1-am',3,'open']];await away.tickTimers();await flush();assert.notEqual(composer(away).querySelector('textarea').focused,true);
 // A session's list redrawn by the pulse keeps focus on the same question, or gives it to the list's heading when that question has gone.
 const Q3='dddddddd-dddd-4ddd-8ddd-dddddddddddd';let list=[question(),question({id:Q3,status:'closed',body:'¿Primera?',createdAt:'2026-10-21T13:00:00.000Z'})];
 pulse=[[Q,'day1-am',3,'open'],[Q3,'day1-am',2,'closed']];
 const block=await page({'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:list})},{search:'?a=day1-am'});
 focusInside(block,picks(block).find(a=>a.href==='fiiu-session.html?a=day1-am&q='+Q3));
 pulse=[...pulse,[Q2,'day1-am',1,'open']];list=[...list,question({id:Q2,body:'¿Otra?',createdAt:'2026-10-21T15:00:00.000Z'})];await block.tickTimers();await flush();
 const same=picks(block).find(a=>a.href==='fiiu-session.html?a=day1-am&q='+Q3);assert.equal(same.focused,true,'the same question, in the new list');
 focusInside(block,same);pulse=pulse.filter(item=>item[0]!==Q3);list=list.filter(q=>q.id!==Q3);await block.tickTimers();await flush();
 assert.equal(key(block.root,'talkQuestions').focused,true,'its question gone, the list’s heading');
});

const UNSENT_KEY='nodal.talkUnsent.viewer-ana.'+Q;

test('a message not confirmed by the server survives a reload as not sent, and Retry is still the same message; a confirmed or refused one is forgotten',async()=>{
 const sessionStorage=memoryStore();
 const h=await page({['POST '+MESSAGES]:offline},{context:{sessionStorage}});
 const text=composer(h).querySelector('textarea');text.value='Sin señal en el auditorio';text.listeners.input();submit(h);await flush();
 assert.equal(sessionStorage.items.has(DRAFT_KEY),false,'the composer is empty');assert.deepEqual(JSON.parse(sessionStorage.items.get(UNSENT_KEY)),[{clientId:CLIENT,body:'Sin señal en el auditorio'}]);
 // The reloaded page would give a new draft another clientId.
 const back=await page({['POST '+MESSAGES]:request=>({status:200,data:{message:message(M3,{mine:true,body:request.body.body,createdAt:'2026-10-21T14:20:00.000Z',seq:4})}})},{context:{sessionStorage,crypto:{randomUUID:()=>'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}}});
 const failed=rows(back).at(-1);assert.ok(classes(failed).includes('is-failed'),'the reloaded page shows it as not sent');assert.equal(content(failed.querySelector('.f-talk-body')).trim(),'Sin señal en el auditorio');
 assert.equal(composer(back).querySelector('textarea').value,'','not in the composer, so it cannot go twice');
 await key(failed,'talkRetry').listeners.click();await flush();
 assert.deepEqual(sent(back,'POST',MESSAGES).map(request=>request.body.clientId),[CLIENT],'the same clientId: a copy the server already has comes back, not a second one');
 assert.deepEqual(rows(back).map(node=>node.dataset.id),[M1,M2,M3]);assert.equal(sessionStorage.items.has(UNSENT_KEY),false);
 // A photo cannot come back after a reload, so a message with one is not kept; a refusal Retry cannot fix goes back to the composer instead.
 const photo=await page({['POST '+MESSAGES]:offline,'POST /api/fiiu/files':offline},{context:{sessionStorage}});
 choose(photo,[{name:'feria.pdf',type:'application/pdf',size:1000,lastModified:1}]);submit(photo);await flush();assert.equal(sessionStorage.items.has(UNSENT_KEY),false);
 const refused=await page({['POST '+MESSAGES]:{status:403,data:{error:'festival registration required',code:'not_registered'}}},{context:{sessionStorage}});
 const box=composer(refused).querySelector('textarea');box.value='Sin inscripción';submit(refused);await flush();
 assert.equal(sessionStorage.items.has(UNSENT_KEY),false);assert.equal(sessionStorage.items.get(DRAFT_KEY),'Sin inscripción');
 const denied=await page({['POST '+MESSAGES]:offline},{context:{sessionStorage:blocked}});composer(denied).querySelector('textarea').value='Hola';submit(denied);await flush();
 assert.ok(classes(rows(denied).at(-1)).includes('is-failed'),'without storage the row still shows');
});

test('a draft kept under a closed question can be discarded, so the dock shrinks back and the draft does not return',async()=>{
 const sessionStorage=memoryStore({[DRAFT_KEY]:'Lo que quería decir'});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}})},{context:{sessionStorage}});
 const draft=h.root.querySelector('.f-talk-draft');assert.equal(draft.hidden,false);
 const discard=key(draft,'talkDiscardDraft');assert.ok(discard);focusInside(h,discard);
 await discard.listeners.click();
 assert.equal(draft.hidden,true);assert.equal(sessionStorage.items.has(DRAFT_KEY),false);assert.equal(key(h.root,'talkClosed').focused,true,'focus goes to the closed note');
 const again=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}})},{context:{sessionStorage}});
 assert.equal(again.root.querySelector('.f-talk-draft').hidden,true,'opening the question again shows no draft');
 h.lang('es');assert.equal(discard.textContent,'Descartar');
});

// Review of round 3: the unsent store must belong to one person, a restored row must survive a closed question, and a refusal must not lose text.
test('drafts and unsent messages belong to the person who wrote them: the next account on the same tab gets neither',async()=>{
 const sessionStorage=memoryStore();
 const ana=await page({['POST '+MESSAGES]:offline},{context:{sessionStorage}});
 const text=composer(ana).querySelector('textarea');text.value='Ana privada';submit(ana);await flush();
 text.value='Borrador de Ana';text.listeners.input();
 const beto=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{draftKey:'viewer-beto'}}),['POST '+MESSAGES]:offline},{context:{sessionStorage}});
 assert.equal(composer(beto).querySelector('textarea').value,'','Ana’s draft is not in Beto’s composer');
 assert.equal(rows(beto).some(node=>classes(node).includes('is-failed')),false,'nor her unsent message in his chat');
 const back=await page({},{context:{sessionStorage}});
 assert.equal(composer(back).querySelector('textarea').value,'Borrador de Ana','Ana gets both back');assert.ok(classes(rows(back).at(-1)).includes('is-failed'));
 // A read without a key keeps nothing in the tab rather than sharing one slot between people.
 const keyless=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{draftKey:undefined}})},{context:{sessionStorage}});
 const box=composer(keyless).querySelector('textarea');assert.equal(box.value,'');box.value='Sin dueño';box.listeners.input();
 assert.deepEqual([...sessionStorage.items.keys()].filter(name=>!name.includes('viewer-ana')),[]);
});

test('Retry on an unsent message restored under a question that has closed says so in the dock, and Discard lets it go for good',async()=>{
 const sessionStorage=memoryStore({[UNSENT_KEY]:JSON.stringify([{clientId:CLIENT,body:'Escrito sin señal'}])});
 const routes={['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}}),['POST '+MESSAGES]:{status:409,data:{error:'question closed',code:'question_closed'}}};
 const h=await page(routes,{context:{sessionStorage}});
 assert.equal(composer(h),null);const restored=rows(h).at(-1);assert.ok(classes(restored).includes('is-failed'));
 await key(restored,'talkRetry').listeners.click();await flush();// it used to throw here, with no composer to report to
 const after=rows(h).at(-1);assert.ok(classes(after).includes('is-failed'),'back to not sent, not stuck on Sending…');assert.ok(key(after,'talkRetry'));
 assert.equal(h.root.querySelector('.f-talk-note').dataset.fiiuText,'talkClosed','the dock says why');
 await key(after,'talkDiscardDraft').listeners.click();
 assert.equal(rows(h).some(node=>node.dataset.pending),false);assert.equal(sessionStorage.items.has(UNSENT_KEY),false);
 const again=await page(routes,{context:{sessionStorage}});assert.equal(rows(again).some(node=>node.dataset.pending),false,'it does not come back');
});

test('a refused message is kept as a failed row with its text when something new was typed meanwhile, instead of being dropped',async()=>{
 const reply=later();
 const h=await page({['POST '+MESSAGES]:()=>reply.promise});
 const text=composer(h).querySelector('textarea');text.value='Primera idea';submit(h);
 text.value='Segunda idea a medio escribir';text.listeners.input();
 reply.resolve({status:403,data:{error:'festival registration required',code:'not_registered'}});await flush();
 assert.equal(text.value,'Segunda idea a medio escribir','what is being typed stays');
 const kept=rows(h).at(-1);assert.ok(classes(kept).includes('is-failed'));assert.equal(content(kept.querySelector('.f-talk-body')).trim(),'Primera idea');
 await key(kept,'talkDiscardDraft').listeners.click();assert.equal(rows(h).some(node=>node.dataset.pending),false);
});

// The festival-wide General space, as the server describes it (lane B): a pseudo-block with no date, time or venue.
const GENERAL={id:'general',period:'general',title:'FIIU General',date:null,time:'',venue:'',sessions:[],registration:'general-space'};
const GENERAL_LIST='/api/fiiu/questions?activityId=general';
const generalThread=(over={})=>({...thread({...over,question:{activityId:'general',talk:null,...over.question}}),activity:GENERAL});

test('?a=general lists the festival-wide questions under “FIIU General”, with no date line',async()=>{
 const h=await page({['GET '+GENERAL_LIST]:{activity:GENERAL,questions:[question({activityId:'general',talk:null}),question({id:Q2,activityId:'general',talk:null,body:'¿Qué ciudad sueñas?',status:'closed',createdAt:'2026-10-21T12:00:00.000Z'})]},['GET /api/fiiu/questions/'+Q]:generalThread()},{search:'?a=general'});
 const head=sessionHead(h),title=head.querySelector('h1');
 assert.equal(title.dataset.fiiuText,'talkGeneralTitle');assert.equal(title.textContent,'FIIU General');assert.equal(head.querySelector('.f-talk-when'),null,'no date, time or venue line');
 assert.ok(key(h.root,'talkQuestionsGeneral'));assert.equal(key(h.root,'talkQuestions'),undefined);
 assert.deepEqual(picks(h).map(a=>a.href),['fiiu-session.html?a=general&q='+Q,'fiiu-session.html?a=general&q='+Q2]);
 h.lang('es');assert.equal(title.textContent,'FIIU General');h.lang('pt');assert.equal(title.textContent,'FIIU Geral');assert.equal(h.ctx.document.title,'NODAL · FIIU Geral');
 const none=await page({['GET '+GENERAL_LIST]:{activity:GENERAL,questions:[]}},{search:'?a=general'});assert.ok(key(none.root,'talkEmptyGeneral'));assert.equal(none.root.querySelector('.f-talk-when'),null);
});

test('a General question opens under “FIIU General”, with the festival-wide list',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:generalThread(),['GET '+GENERAL_LIST]:{activity:GENERAL,questions:[question({activityId:'general',talk:null}),question({id:Q2,activityId:'general',talk:null,body:'¿Qué ciudad sueñas?'})]},'GET /api/fiiu/pulse':{questions:[[Q,'general',3,'open'],[Q2,'general',1,'open']]}});
 assert.deepEqual(h.replaced,['/fiiu-session.html?a=general&q='+Q]);
 const head=sessionHead(h);assert.equal(head.querySelector('h1').textContent,'FIIU General');assert.equal(head.querySelector('.f-talk-when'),null);assert.equal(qa(h).querySelector('.f-talk-talk'),null);
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');assert.ok(composer(h),'people take part as on a block');
 assert.ok(key(qa(h),'talkQuestionsGeneral'));assert.equal(key(qa(h),'talkQuestions'),undefined);assert.deepEqual(picks(h).map(a=>a.href),['fiiu-session.html?a=general&q='+Q,'fiiu-session.html?a=general&q='+Q2]);
});

test('the projector works for a General question: “FIIU General” over the question, with the General address under the code',async()=>{
 const h=await projector({['GET /api/fiiu/questions/'+Q]:()=>({...generalThread({messages:WALL}),me:{organiser:true,canPost:true,draftKey:'viewer-ana'}})});
 const wall=h.root.querySelector('.f-talk-wall'),head=wall.querySelector('.f-talk-wall-head');
 assert.equal(key(head,'talkGeneralTitle').textContent,'FIIU General');assert.equal(head.querySelector('.f-talk-when'),null);
 assert.equal(head.querySelector('.f-talk-wall-question').textContent,'¿Qué te llevas de esta mañana?');assert.deepEqual(order(h),[M3,M2,M1]);
 assert.equal(wall.querySelector('.f-talk-wall-url').textContent,'nodal.example/fiiu-session.html?a=general');
});

// Rating questions (kind 'rating'): ten counts, index 0 = score 1. BEFORE is 41 people (average 7.6); AFTER adds an 8 (42 people, average 7.6).
const BEFORE=[0,0,1,2,2,4,8,11,7,6],AFTER=[0,0,1,2,2,4,8,12,7,6];
const RATING='/api/fiiu/questions/'+Q+'/rating';
const rated=(over={})=>thread({...over,question:{kind:'rating',ratingCounts:BEFORE,...over.question},me:{score:null,...over.me}});
const scale=h=>h.root.querySelector('.f-talk-scale').querySelectorAll('button');
const results=h=>h.root.querySelector('.f-talk-rate-results');
const checked=h=>scale(h).map(b=>b['aria-checked']==='true');
const only=n=>[...Array(10)].map((_,i)=>i===n-1);

test('a rating question shows a 1–10 radiogroup under the question with “1 = lowest, 10 = highest”, and no results before the person rates',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:rated()});
 const head=h.root.querySelector('.f-talk-head'),box=h.root.querySelector('.f-talk-rate'),group=box.querySelector('.f-talk-scale'),buttons=scale(h);
 assert.equal(head.children[head.children.indexOf(head.querySelector('.f-talk-question'))+1],box,'right under the question');
 assert.equal(group.role,'radiogroup');assert.deepEqual(buttons.map(b=>b.textContent),['1','2','3','4','5','6','7','8','9','10']);
 for(const b of buttons){assert.equal(b.tagName,'button');assert.equal(b.type,'button');assert.equal(b.role,'radio');assert.equal(b['aria-checked'],'false');assert.equal(b.disabled,false);}
 const label=key(box,'talkScoreLabel'),hint=key(box,'talkScoreScale');assert.equal(group['aria-labelledby'],label.id);assert.equal(group['aria-describedby'],hint.id);assert.equal(hint.textContent,'1 = lowest, 10 = highest');
 assert.deepEqual(buttons.map(b=>b.tabIndex),[0,-1,-1,-1,-1,-1,-1,-1,-1,-1],'one tab stop');
 assert.equal(results(h),null,'no average or bars before rating, though the totals came with the question');assert.doesNotMatch(content(h.root),/7\.6|Average/);
 assert.ok(composer(h),'the chat below works as on any question');
 h.lang('es');assert.equal(hint.textContent,'1 = más bajo, 10 = más alto');assert.equal(label.textContent,'Tu valoración');
 const chat=await page();assert.equal(chat.root.querySelector('.f-talk-rate'),null,'a conversation question has no scale');
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/\.f-talk-scale\{[^}]*grid-template-columns:repeat\(5,minmax\(44px,1fr\)\)/,'two rows of five on a phone');
 assert.match(css,/@media\(min-width:600px\)\{\.f-talk-scale\{grid-template-columns:repeat\(10,minmax\(44px,1fr\)\)\}\}/,'one row on wide screens');
 assert.match(css,/\.f-shell \.f-talk-score\{[^}]*min-width:44px;min-height:44px/,'44 px targets');
});

test('tapping 8 marks it at once and saves it; the answer’s totals replace the shown ones and the results appear, with a text alternative',async()=>{
 const reply=later(),h=await page({['GET /api/fiiu/questions/'+Q]:rated(),['PUT '+RATING]:()=>reply.promise});
 scale(h)[7].listeners.click();
 assert.deepEqual(checked(h),only(8));assert.equal(scale(h)[7].tabIndex,0);assert.deepEqual(sent(h,'PUT',RATING).map(request=>request.body),[{score:8}]);
 assert.equal(results(h),null,'the results wait for the answer');
 reply.resolve({score:8,ratingCounts:AFTER,revision:4});await flush();
 const box=results(h);assert.match(content(box),/Your rating: 8/);assert.match(content(box),/Average 7\.6 from 42 people/);
 const strip=box.querySelector('.f-talk-bars'),bars=strip.querySelectorAll('.f-talk-bar');assert.equal(strip['aria-hidden'],'true');assert.equal(bars.length,10);
 assert.deepEqual(bars.map(bar=>bar.dataset.count),AFTER.map(String));assert.equal(bars[7].dataset.share,'1');assert.equal(bars[0].dataset.share,'0');
 const alt=box.querySelector('.f-talk-rate-alt');assert.ok(classes(alt).includes('f-sr-only'));
 assert.equal(alt.textContent,'6 people chose 10, 7 people chose 9, 12 people chose 8, 8 people chose 7, 4 people chose 6, 2 people chose 5, 2 people chose 4, 1 person chose 3','scores nobody chose are left out');
 h.lang('es');assert.match(content(results(h)),/Tu valoración: 8/);assert.match(content(results(h)),/Promedio 7\.6 de 42 personas/);assert.match(results(h).querySelector('.f-talk-rate-alt').textContent,/^6 personas eligieron 10, /);
 h.lang('pt');assert.match(content(results(h)),/Média 7,6 de 42 pessoas/);
 assert.equal(h.root.querySelector('.f-talk-rate').querySelector('.f-talk-status').textContent,'');
});

test('a failed rating puts the previous choice back and says why; taps while one is saving send only the latest; a close refused by the server closes the scale',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:rated({me:{score:5}}),['PUT '+RATING]:{status:503,data:{error:'unavailable'}}});
 assert.deepEqual(checked(h),only(5));assert.match(content(results(h)),/Your rating: 5/);
 scale(h)[7].listeners.click();assert.deepEqual(checked(h),only(8));await flush();
 assert.deepEqual(checked(h),only(5),'the previous choice is back');assert.equal(scale(h)[4].tabIndex,0);assert.match(content(results(h)),/Your rating: 5/);
 const note=h.root.querySelector('.f-talk-rate').querySelector('.f-talk-status');assert.equal(note.dataset.fiiuText,'talkError');
 const replies=[later(),later()];let n=0;const queue=await page({['GET /api/fiiu/questions/'+Q]:rated(),['PUT '+RATING]:()=>replies[n++].promise});
 scale(queue)[2].listeners.click();scale(queue)[5].listeners.click();scale(queue)[8].listeners.click();
 assert.equal(sent(queue,'PUT',RATING).length,1,'one request at a time');assert.deepEqual(checked(queue),only(9),'the latest tap shows at once');
 replies[0].resolve({score:3,ratingCounts:[0,0,1,0,0,0,0,0,0,0],revision:4});await flush();
 assert.deepEqual(sent(queue,'PUT',RATING).map(request=>request.body.score),[3,9],'the 6 in between is never sent');assert.deepEqual(checked(queue),only(9));
 replies[1].resolve({score:9,ratingCounts:[0,0,0,0,0,0,0,0,1,0],revision:5});await flush();
 assert.match(content(results(queue)),/Your rating: 9/);assert.match(content(results(queue)),/Average 9\.0 from 1 person/);assert.equal(sent(queue,'PUT',RATING).length,2);
 // The same number again saves nothing.
 scale(queue)[8].listeners.click();await flush();assert.equal(sent(queue,'PUT',RATING).length,2);
 let reads=0;const closing=await page({['GET /api/fiiu/questions/'+Q]:()=>reads++?rated({question:{status:'closed',revision:4},me:{canPost:false}}):rated(),['PUT '+RATING]:{status:409,data:{error:'question closed',code:'question_closed'}}});
 scale(closing)[0].listeners.click();await flush();
 assert.ok(scale(closing).every(b=>b.disabled));assert.deepEqual(checked(closing),Array(10).fill(false),'nothing was saved');assert.equal(closing.root.querySelector('.f-talk-rate').querySelector('.f-talk-status').dataset.fiiuText,'talkClosed');
 const busy=await page({['GET /api/fiiu/questions/'+Q]:rated(),['PUT '+RATING]:{status:429,data:{error:'too many requests'}}});scale(busy)[0].listeners.click();await flush();
 assert.equal(busy.root.querySelector('.f-talk-rate').querySelector('.f-talk-status').dataset.fiiuText,'talkScoreTooFast');
});

test('a full read with the person’s score shows the results at once, and live totals update them without redrawing the chat or the scale',async()=>{
 const NEWER=[...BEFORE];NEWER[9]+=1;
 const routes=score=>({['GET /api/fiiu/questions/'+Q]:rated({me:{score}}),'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',5,'open']]},['GET '+MESSAGES+'?since=3']:since(5,[],{kind:'rating',ratingCounts:NEWER})});
 const h=await page(routes(7));
 assert.deepEqual(checked(h),only(7));assert.match(content(results(h)),/Your rating: 7/);assert.match(content(results(h)),/Average 7\.6 from 41 people/);
 const log=h.root.querySelector('.f-talk-log'),first=row(h,M1),button=scale(h)[0],text=composer(h).querySelector('textarea');text.value='a medio escribir';
 await h.tickTimers();
 assert.match(content(results(h)),/Average 7\.7 from 42 people/);assert.equal(results(h).querySelectorAll('.f-talk-bar')[9].dataset.count,'7');
 assert.equal(h.root.querySelector('.f-talk-log'),log);assert.equal(row(h,M1),first);assert.equal(scale(h)[0],button);assert.equal(composer(h).querySelector('textarea').value,'a medio escribir');
 const fresh=await page(routes(null));await fresh.tickTimers();assert.equal(results(fresh),null,'someone who has not rated still sees no totals');
});

test('a rating’s own answer older than the live totals on screen keeps the newer totals, which the next poll would not bring back',async()=>{
 // The PUT commits at revision 5, someone else rates a 10 at 6, and the poll that read 6 answers first.
 const NEWER=[...AFTER];NEWER[9]+=1;const reply=later();let pulse=3;
 const h=await page({['GET /api/fiiu/questions/'+Q]:rated({me:{score:5}}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',pulse,'open']]}),['GET '+MESSAGES+'?since=3']:since(6,[],{kind:'rating',ratingCounts:NEWER}),['PUT '+RATING]:()=>reply.promise});
 scale(h)[7].listeners.click();pulse=6;await h.tickTimers();assert.match(content(results(h)),/Average 7\.7 from 43 people/);
 reply.resolve({score:8,ratingCounts:AFTER,revision:5});await flush();
 assert.match(content(results(h)),/Your rating: 8/,'the saved score still shows');assert.match(content(results(h)),/Average 7\.7 from 43 people/,'the older totals do not come back');
 assert.deepEqual(results(h).querySelectorAll('.f-talk-bar').map(bar=>bar.dataset.count),NEWER.map(String));
});

test('a closed rating question disables the scale and shows the results only to people who rated and to organisers',async()=>{
 const closed=me=>rated({question:{status:'closed'},me:{canPost:false,...me}});
 const voter=await page({['GET /api/fiiu/questions/'+Q]:closed({score:4})});assert.ok(scale(voter).every(b=>b.disabled));assert.deepEqual(checked(voter),only(4));assert.match(content(results(voter)),/Your rating: 4/);
 assert.ok(key(voter.root,'talkClosed'),'the chat below is closed as on any question');
 const other=await page({['GET /api/fiiu/questions/'+Q]:closed({score:null})});assert.ok(scale(other).every(b=>b.disabled));assert.equal(results(other),null);
 const organiser=await page({['GET /api/fiiu/questions/'+Q]:closed({score:null,organiser:true})});assert.match(content(results(organiser)),/Average 7\.6 from 41 people/);assert.doesNotMatch(content(results(organiser)),/Your rating/);
 const empty=await page({['GET /api/fiiu/questions/'+Q]:rated({question:{status:'closed',ratingCounts:[0,0,0,0,0,0,0,0,0,0]},me:{canPost:false,organiser:true}})});assert.match(content(results(empty)),/No ratings yet/);assert.equal(results(empty).querySelector('.f-talk-bars'),null);
 // A close that arrives with the live updates disables the same buttons in place.
 const live=await page({['GET /api/fiiu/questions/'+Q]:rated(),'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',4,'closed']]},['GET '+MESSAGES+'?since=3']:since(4,[],{kind:'rating',ratingCounts:BEFORE,status:'closed'})});
 const buttons=scale(live);await live.tickTimers();assert.equal(scale(live)[0],buttons[0]);assert.ok(buttons.every(b=>b.disabled));assert.equal(results(live),null);
});

test('arrow keys move between the numbers inside the scale without saving, and Enter or Space (the buttons’ own activation) choose',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:rated({me:{score:5}}),['PUT '+RATING]:{score:6,ratingCounts:AFTER,revision:4}}),buttons=scale(h);
 assert.deepEqual(buttons.map(b=>b.tabIndex),[-1,-1,-1,-1,0,-1,-1,-1,-1,-1],'the chosen number is the tab stop');
 const press=(b,name)=>{let prevented=false;b.listeners.keydown({key:name,preventDefault(){prevented=true;}});return prevented;};
 assert.equal(press(buttons[4],'ArrowRight'),true);assert.equal(buttons[5].focused,true);assert.equal(buttons[5].tabIndex,0);assert.equal(buttons[4].tabIndex,-1);
 press(buttons[5],'ArrowDown');assert.equal(buttons[6].focused,true);press(buttons[6],'ArrowLeft');assert.equal(buttons[5].tabIndex,0);press(buttons[5],'ArrowUp');assert.equal(buttons[4].tabIndex,0);
 press(buttons[0],'ArrowLeft');assert.equal(buttons[9].focused,true,'it wraps');press(buttons[9],'ArrowRight');assert.equal(buttons[0].tabIndex,0);
 press(buttons[3],'End');assert.equal(buttons[9].tabIndex,0);press(buttons[9],'Home');assert.equal(buttons[0].tabIndex,0);
 assert.equal(sent(h,'PUT',RATING).length,0,'moving does not save');assert.deepEqual(checked(h),only(5));
 assert.equal(press(buttons[5],'Enter'),false,'Enter and Space are left to the button, which clicks');assert.equal(press(buttons[5],' '),false);assert.equal(press(buttons[5],'toString'),false);
 buttons[5].listeners.click();await flush();assert.deepEqual(sent(h,'PUT',RATING).map(request=>request.body),[{score:6}]);assert.deepEqual(checked(h),only(6));
});

test('the projector shows a rating question’s live average in large type, its bars and its count, and no scale',async()=>{
 const h=await projector({'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',5,'open']]},['GET '+MESSAGES+'?since=3']:since(5,[],{kind:'rating',ratingCounts:AFTER})},{question:{kind:'rating',ratingCounts:BEFORE},messages:[]});
 const box=()=>h.root.querySelector('.f-talk-wall-rating');assert.equal(box().querySelector('.f-talk-wall-average').textContent,'7.6');assert.match(content(box()),/41 people/);
 assert.equal(box().querySelectorAll('.f-talk-bar').length,10);assert.equal(h.root.querySelector('.f-talk-scale'),null,'the room sees the results, not the scale');
 assert.ok(h.root.querySelector('.f-talk-wall-head').querySelectorAll('div').includes(box()),'under the question');
 await h.tickTimers();assert.match(content(box()),/42 people/);
 h.lang('es');assert.match(content(box()),/42 personas/);assert.ok(key(box(),'talkScoreAverageLabel'));
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');assert.match(css,/\.f-talk-wall-average\{[^}]*font-size:/);
});

test('a block’s question list marks rating questions',async()=>{
 const h=await page({'GET /api/fiiu/questions?activityId=day1-am':{activity:ACTIVITY,questions:[question({kind:'rating',ratingCounts:BEFORE}),question({id:Q2,kind:'chat',body:'Otra'})]}},{search:'?a=day1-am'});
 const picks=h.root.querySelectorAll('.f-talk-pick');assert.equal(picks.length,2);assert.ok(key(picks[0],'talkScoreChip'));assert.equal(key(picks[1],'talkScoreChip'),undefined);
 h.lang('es');assert.equal(key(picks[0],'talkScoreChip').textContent,'Valoración 1–10');
});

test('a number focused when the question closes hands focus to the scale’s label, so a keyboard user is not left on a disabled button',async()=>{
 const closes={'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',4,'closed']]},['GET '+MESSAGES+'?since=3']:since(4,[],{kind:'rating',ratingCounts:BEFORE,status:'closed'})};
 const live=await page({['GET /api/fiiu/questions/'+Q]:rated(),...closes}),label=key(live.root.querySelector('.f-talk-rate'),'talkScoreLabel');
 focusInside(live,scale(live)[3]);await live.tickTimers();
 assert.ok(scale(live).every(b=>b.disabled));assert.equal(label.tabIndex,-1);assert.equal(label.focused,true,'focus lands on the label, which can hold it');
 assert.equal(live.root.querySelector('.f-talk-live').textContent,'This conversation is closed. You can still read it.','the status line says why');
 // A close refused by the server after a tap does the same.
 let reads=0;const refused=await page({['GET /api/fiiu/questions/'+Q]:()=>reads++?rated({question:{status:'closed',revision:4},me:{canPost:false}}):rated(),['PUT '+RATING]:{status:409,data:{error:'question closed',code:'question_closed'}}});
 const tapped=scale(refused)[7];focusInside(refused,tapped);tapped.listeners.click();await flush();
 assert.ok(scale(refused).every(b=>b.disabled));assert.equal(key(refused.root.querySelector('.f-talk-rate'),'talkScoreLabel').focused,true);
 // Focus elsewhere on the page is left alone.
 const away=await page({['GET /api/fiiu/questions/'+Q]:rated(),...closes}),text=composer(away).querySelector('textarea');focusInside(away,text);await away.tickTimers();
 assert.notEqual(key(away.root.querySelector('.f-talk-rate'),'talkScoreLabel').focused,true);
});

test('the results line reads as two phrases in copied and spoken text, and stacks them on a phone instead of leaving a dangling dot',async()=>{
 const h=await page({['GET /api/fiiu/questions/'+Q]:rated({me:{score:8},question:{ratingCounts:AFTER}})});
 const line=results(h).querySelector('.f-talk-rate-line');assert.equal(line.children.map(node=>node.textContent).join(''),'Your rating: 8 Average 7.6 from 42 people');
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/\.f-page \.f-talk-rate-line\{display:grid;/,'one phrase per line on a phone');
 assert.match(css,/@media\(min-width:600px\)\{\.f-page \.f-talk-rate-line\{display:flex;[^}]*\}\.f-talk-rate-line>:not\(:last-child\)::after\{content:"·";/,'the dot only where the phrases share a line');
 assert.doesNotMatch(css.replace(/@media\(min-width:600px\)\{\.f-page \.f-talk-rate-line[^@]*/,''),/f-talk-rate-line>[^{]*::after/,'no dot outside the wide layout');
});

test('chat messages use the shared linkify of fiiu-ui.js, so the URL rule lives in one place',()=>{
 const talk=readFileSync(new URL('../web/scripts/fiiu-talk.js',import.meta.url),'utf8');
 assert.doesNotMatch(talk,/https\?:\\\/\\\//,'no URL pattern of its own');assert.match(talk,/Fiiu\.linkify\(|\blinkify\b[^;]*=window\.Fiiu|,linkify[,}]/);
});

// The session page (fiiu-session.html): the session's details and the person's status at the top, its questions and the chat below.
const PROGRAMME={event:{id:'fiiu-2026',title:'FIIU Fest 11',startsOn:'2026-10-20',endsOn:'2026-10-25',activities:[
 {...ACTIVITY,title:'El poder de lo local, editado',description:'Una mañana sobre ciudadanía activa. Más en https://example.org/barrio',sessions:[['09:00–10:00','¡Bienvenidos al FIIU 11!'],['10:00–11:00','Ciudadanía activa']]},
 {id:'day0-lab',date:'2026-10-20',period:'lab',registration:'application',title:'Gestión urbana en acción',time:'',venue:'',sessions:[]},
 {id:'day2-am',date:'2026-10-22',period:'morning',registration:'general',title:'Cuidar y transformar la ciudad',time:'09:00–13:00',venue:'Auditorio NOS PUCP',sessions:[]},
 {id:'closing-party',date:'2026-10-25',period:'party',registration:'social',title:'¡Fiesta de cierre!',time:'17:00',venue:'La Vermut Bar, Barranco',sessions:[]}]},config:{registrationOpen:true}};
const programme=(config={})=>({...PROGRAMME,config:{...PROGRAMME.config,...config}});
const mine=(over={})=>({user:{id:'u-ana',name:'Ana María',email:'ana@example.org'},registration:{id:'r1',version:1,answers:{activities:['day1-am'],externalActivities:[],applyLab:false},labStatus:'none'},attendance:[{activityId:'day1-am',createdAt:'2026-10-21T14:12:00.000Z'}],isAdmin:false,...over});
const SESSION_ROUTES={'GET /api/fiiu?kind=news':PROGRAMME,'GET /api/fiiu/registration':mine()};

test('a session page shows the session from the programme as organisers edited it: the festival and its date, the title, time, venue, description and talks',async()=>{
 const h=await page(SESSION_ROUTES,{search:'?a=day1-am'});
 const head=sessionHead(h);assert.ok(head,'the session header');assert.equal(head.tagName,'header');
 const kicker=head.querySelector('.f-talk-kicker');assert.match(content(kicker),/FIIU Fest 11/);assert.equal(kicker.querySelector('[data-fiiu-date]').dataset.fiiuDate,'2026-10-21');assert.equal(kicker.querySelector('[data-fiiu-date]').dataset.fiiuDateStyle,undefined,'the long weekday and date');
 assert.equal(head.querySelector('h1').textContent,'El poder de lo local, editado','the merged programme wins over the conversation’s copy');
 const when=head.querySelector('.f-talk-when');assert.match(content(when),/09:00–13:00/);assert.match(content(when),/Auditorio MALI/);
 const about=head.querySelector('.f-talk-desc');assert.match(content(about),/ciudadanía activa/);assert.deepEqual(links(about).map(a=>a.href),['https://example.org/barrio']);
 const fold=head.querySelector('.f-talk-talks'),talks=fold.querySelectorAll('li');assert.equal(talks.length,2);assert.match(content(talks[1]),/10:00–11:00/);assert.match(content(talks[1]),/Ciudadanía activa/);
 assert.equal(fold.tagName,'details');assert.match(content(fold.querySelector('summary')),/2\s+sessions/,'counted as the programme counts them');assert.equal(fold.open,true,'open on a wide screen');
 assert.equal(h.ctx.document.title,'NODAL · El poder de lo local, editado');
 assert.ok(descendants(qa(h)).includes(composer(h)),'the chat sits below the header, in the questions area');
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');
 // Without the programme the conversation’s own copy of the session stands in.
 const bare=await page({},{search:'?a=day1-am'});assert.equal(sessionHead(bare).querySelector('h1').textContent,'El poder de lo local');assert.equal(sessionHead(bare).querySelector('.f-talk-desc'),null);
 // On a phone the talks fold under their count, so the question still shows on the first screen; a fold the person opened stays open through a redraw.
 const phone=await page({...SESSION_ROUTES,'GET /api/fiiu?kind=news':()=>new Promise(resolve=>setImmediate(()=>resolve(PROGRAMME)))},{search:'?a=day1-am',context:{matchMedia:query=>({matches:query==='(max-width:599px)'})}});
 await flush();const folded=sessionHead(phone).querySelector('.f-talk-talks');assert.equal(folded.open,false);
 // A start time alone reads “From 17:00”.
 const party=await page({...SESSION_ROUTES,'GET /api/fiiu/questions?activityId=closing-party':{activity:{...PROGRAMME.event.activities[3]},questions:[]}},{search:'?a=closing-party'});
 assert.equal(sessionHead(party).querySelector('[data-fiiu-time]').dataset.fiiuTime,'17:00');
});

test('a signed-in person sees their status for the session: in their registration, checked in with the time, and the session badge',async()=>{
 const h=await page(SESSION_ROUTES,{search:'?a=day1-am'});
 const box=sessionHead(h).querySelector('.f-talk-mine');assert.ok(box);
 assert.ok(key(box,'talkInPlan'));assert.ok(key(box,'talkCheckedIn'));assert.match(content(box),/09:12/,'the Lima time of the check-in');assert.ok(key(box,'talkBadgeEarned'));
 assert.equal(key(box,'addToRegistration'),undefined);assert.equal(key(box,'talkCheckinHint'),undefined);
 // In the plan and not checked in yet: how to check in, and the badge still to earn.
 const planned=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':mine({attendance:[]})},{search:'?a=day1-am'}),waiting=sessionHead(planned).querySelector('.f-talk-mine');
 assert.ok(key(waiting,'talkCheckinHint'));assert.ok(key(waiting,'talkBadgeLocked'));assert.equal(key(waiting,'talkCheckedIn'),undefined);
 // Not in the plan: a way to add it while registration is open, nothing to check in to, and no badge row.
 const other=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':mine({registration:{id:'r1',version:1,answers:{activities:['day2-am'],externalActivities:[]},labStatus:'none'},attendance:[]})},{search:'?a=day1-am'});
 const outside=sessionHead(other).querySelector('.f-talk-mine');assert.ok(key(outside,'talkNotInPlan'));assert.equal(key(outside,'addToRegistration').href,'fiiu.html#add-day1-am');
 assert.equal(key(outside,'talkCheckinHint'),undefined);assert.equal(key(outside,'talkBadgeLocked'),undefined);
 const closed=await page({...SESSION_ROUTES,'GET /api/fiiu?kind=news':programme({registrationOpen:false}),'GET /api/fiiu/registration':mine({registration:{id:'r1',version:1,answers:{activities:[],externalActivities:[]},labStatus:'none'},attendance:[]})},{search:'?a=day1-am'});
 assert.equal(key(sessionHead(closed),'addToRegistration'),undefined,'no way to add it once registration closes');
 // The laboratory names the application's state; an organiser without a registration gets no status.
 const lab=await page({...SESSION_ROUTES,'GET /api/fiiu/questions?activityId=day0-lab':{activity:PROGRAMME.event.activities[1],questions:[]},'GET /api/fiiu/registration':mine({registration:{id:'r1',version:1,answers:{activities:[],externalActivities:[],applyLab:true},labStatus:'pending'},attendance:[]})},{search:'?a=day0-lab'});
 assert.ok(key(sessionHead(lab),'pendingShort'));
 const organiser=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true}}),'GET /api/fiiu/registration':mine({registration:null,attendance:[],isAdmin:true})},{search:'?a=day1-am'});
 assert.equal(sessionHead(organiser).querySelector('.f-talk-mine')?.children.length||0,0);
 h.lang('es');assert.equal(key(box,'talkCheckinHint')?.textContent,undefined);assert.equal(h.ctx.window.Fiiu.t('talkCheckinHint'),'Registra tu asistencia con el QR en la sala');
});

// Eve audit #21: one scan at a conference block's door checks a registered person in and adds the block to their registration (while registration
// is open), so the session page says that first, and keeps the form as the second way.
test('a conference block outside the plan says that scanning the code at the door checks the person in and adds it, before Add to my registration',async()=>{
 const elsewhere=mine({registration:{id:'r1',version:1,answers:{activities:['day2-am'],externalActivities:[]},labStatus:'none'},attendance:[]});
 const h=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':elsewhere},{search:'?a=day1-am'}),box=sessionHead(h).querySelector('.f-talk-mine');
 const hint=key(box,'talkCheckinAdds'),add=key(box,'addToRegistration');assert.ok(key(box,'talkNotInPlan'));assert.ok(hint);assert.equal(add.href,'fiiu.html#add-day1-am');
 assert.ok(box.children.indexOf(hint)<box.children.indexOf(add),'the scan comes first, the form second');assert.equal(key(box,'talkCheckinHint'),undefined);
 assert.equal(hint.textContent,'Scan the QR code at the door to check in: this block is added to your registration.');
 h.lang('es');assert.equal(hint.textContent,'Escanea el QR en la puerta para registrar tu asistencia: el bloque se añadirá a tu inscripción.');
 h.lang('pt');assert.equal(hint.textContent,'Escaneie o QR na porta para registrar sua presença: o bloco será adicionado à sua inscrição.');
 // Registration closed: a scan no longer adds a block, so neither way is offered.
 const closed=await page({...SESSION_ROUTES,'GET /api/fiiu?kind=news':programme({registrationOpen:false}),'GET /api/fiiu/registration':elsewhere},{search:'?a=day1-am'});
 assert.equal(key(sessionHead(closed),'talkCheckinAdds'),undefined);assert.equal(key(sessionHead(closed),'addToRegistration'),undefined);
 // Check-in closed for the block: no scan to promise, the form stays.
 const late=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':elsewhere},{search:'?a=day1-am',context:{Date:clock('2026-10-24T18:00:00-05:00')}});
 assert.equal(key(sessionHead(late),'talkCheckinAdds'),undefined);assert.ok(key(sessionHead(late),'addToRegistration'));
 // The closing party takes no check-in: only the form.
 const party=await page({...SESSION_ROUTES,'GET /api/fiiu/questions?activityId=closing-party':{activity:{...PROGRAMME.event.activities[3]},questions:[]},'GET /api/fiiu/registration':elsewhere},{search:'?a=closing-party'});
 assert.equal(key(sessionHead(party),'talkCheckinAdds'),undefined);assert.ok(key(sessionHead(party),'addToRegistration'));
});

test('the session’s questions are listed open first with their type, status and answer count; the selected one opens its chat in place, another swaps it and Back returns',async()=>{
 const closedQ=question({id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null,kind:'rating',messageCount:7,createdAt:'2026-10-21T13:00:00.000Z'});
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[closedQ,question()]},['GET /api/fiiu/questions/'+Q2]:thread({question:{id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null},me:{canPost:false},messages:[message(M3,{body:'Respuesta cerrada'})]})},{search:'?a=day1-am'});
 const list=picks(h);assert.equal(list.length,2);
 assert.deepEqual(list.map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q,'fiiu-session.html?a=day1-am&q='+Q2],'open first, as links that work in a new tab');
 assert.equal(list[0]['aria-current'],'true','the most recent open question is selected');assert.equal(list[1]['aria-current'],undefined);
 assert.ok(key(list[0],'talkKindChat'));assert.ok(key(list[0],'talkOpenChip'));assert.match(content(list[0]),/2 answers/);
 assert.ok(key(list[1],'talkScoreChip'));assert.ok(key(list[1],'talkClosedChip'));assert.match(content(list[1]),/7 answers/);
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');assert.equal(h.replaced.length,0,'a session address stays as it is');
 tap(list[1]);await flush();
 assert.equal(list[1].prevented,true);assert.deepEqual(h.pushed,['/fiiu-session.html?a=day1-am&q='+Q2]);
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Primera pregunta?');assert.deepEqual(rows(h).map(node=>node.dataset.id),[M3]);assert.equal(composer(h),null,'closed');
 assert.equal(picks(h)[1]['aria-current'],'true');assert.equal(picks(h)[0]['aria-current'],undefined);assert.ok(sessionHead(h),'the header stays');
 await h.back();await flush();
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?','Back returns to the previous question');assert.ok(composer(h));assert.equal(picks(h)[0]['aria-current'],'true');
 assert.equal(h.timers.filter(timer=>!timer.cleared).length,1,'one poll, whatever the switches');
 // A single question needs no list; none says so and watches for one.
 const one=await page(SESSION_ROUTES,{search:'?a=day1-am'});assert.equal(picks(one).length,0);assert.ok(composer(one));
 const none=await page({...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[]}},{search:'?a=day1-am'});assert.ok(key(qa(none),'talkEmptyBlock'));assert.ok(sessionHead(none).querySelector('h1'));
 assert.deepEqual(none.timers.map(timer=>timer.delay),[8000]);
});

test('a ?q= address alone opens its question and replaces the address with its session, and an activity in capitals is read in lower case',async()=>{
 const h=await page(SESSION_ROUTES);
 assert.deepEqual(h.replaced,['/fiiu-session.html?a=day1-am&q='+Q]);assert.equal(sessionHead(h).querySelector('h1').textContent,'El poder de lo local, editado');assert.ok(composer(h));
 assert.equal(sent(h,'GET','/api/fiiu/questions/'+Q).length,1,'the question is read once');
 const upper=await page(SESSION_ROUTES,{search:'?a=Day1-AM'});assert.ok(composer(upper));assert.equal(sent(upper,'GET',LIST).length,1);
});

test('General shows a short description of the festival-wide space instead of session details',async()=>{
 const h=await page({...SESSION_ROUTES,['GET '+GENERAL_LIST]:{activity:GENERAL,questions:[question({activityId:'general',talk:null})]},['GET /api/fiiu/questions/'+Q]:generalThread()},{search:'?a=general'});
 const head=sessionHead(h);assert.equal(head.querySelector('h1').dataset.fiiuText,'talkGeneralTitle');assert.ok(key(head,'talkGeneralAbout'));
 assert.equal(head.querySelector('.f-talk-when'),null);assert.equal(head.querySelector('.f-talk-mine')?.children.length||0,0,'no session status for the whole festival');
 h.lang('es');assert.equal(key(head,'talkGeneralAbout').textContent,h.ctx.window.Fiiu.rows.talkGeneralAbout[1]);
});

test('a guest sees the session and, in the questions area, a sign-in that comes back to the same address',async()=>{
 const h=await page({'GET /api/fiiu?kind=news':PROGRAMME,['GET '+LIST]:{status:401,data:{error:'sign in required'}}},{search:'?a=day1-am'});
 assert.equal(sessionHead(h).querySelector('h1').textContent,'El poder de lo local, editado');
 const box=qa(h);assert.ok(key(box,'talkSignIn'));assert.equal(links(box).find(a=>a.href.startsWith('login.html')).href,'login.html?next='+encodeURIComponent('/fiiu-session.html?a=day1-am'));
 assert.equal(sent(h,'GET','/api/fiiu/registration').length,0,'a guest’s status is not asked for');assert.equal(h.timers.length,0);
});

test('someone signed in without a registration is told how to register, whether registration is open, with which account, and can switch accounts',async()=>{
 const refusal={status:403,data:{error:'festival registration required',code:'not_registered'}},carla=mine({user:{id:'u-carla',name:'Carla',email:'carla@example.org'},registration:null,attendance:[]});
 const h=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':carla,['GET '+LIST]:refusal,'POST /api/auth/logout':{ok:true}},{search:'?a=day1-am'});
 const box=qa(h);assert.ok(key(box,'talkRegister'));assert.ok(key(box,'talkAccount'));assert.match(content(box),/carla@example\.org/);
 assert.ok(key(box,'talkRegisterHint'));assert.match(h.ctx.window.Fiiu.t('talkRegisterHint'),/5 minutes/,'the form takes about 5 minutes, as it says');
 assert.equal(key(box,'register').href,'fiiu.html#add-day1-am','the registration opens with this session ticked');assert.ok(key(box,'talkOtherAccountHint'));
 await key(box,'talkOtherAccount').listeners.click();await flush();
 assert.equal(sent(h,'POST','/api/auth/logout').length,1);assert.deepEqual(h.assigned,['/login.html?next='+encodeURIComponent('/fiiu-session.html?a=day1-am')]);
 const closed=await page({...SESSION_ROUTES,'GET /api/fiiu?kind=news':programme({registrationOpen:false}),'GET /api/fiiu/registration':carla,['GET '+LIST]:refusal},{search:'?a=day1-am'});
 assert.ok(key(qa(closed),'talkRegisterClosed'));assert.equal(key(qa(closed),'register'),undefined,'no promise registration cannot keep');assert.equal(key(qa(closed),'talkRegisterHint'),undefined);
 // Registered meanwhile (in another tab, or Back from the form): coming back to the tab opens the conversation.
 // The status under the header reads the new registration too, not the one remembered from before it existed.
 let registered=false;const routes={...SESSION_ROUTES,'GET /api/fiiu/registration':()=>registered?mine({user:carla.user,attendance:[]}):carla,['GET '+LIST]:()=>registered?{activity:ACTIVITY,questions:[question()]}:refusal};
 const later=await page(routes,{search:'?a=day1-am'});
 registered=true;await later.visible(false);await later.visible(true);await flush();assert.ok(composer(later),'the chat opens once the registration exists');
 assert.ok(key(sessionHead(later).querySelector('.f-talk-mine'),'talkInPlan'),'in the registration, as saved');
 registered=false;const restored=await page(routes,{search:'?a=day1-am'});registered=true;
 await Promise.all((restored.windowListeners.pageshow||[]).map(listener=>listener({type:'pageshow',persisted:true})));await flush();
 assert.ok(composer(restored),'Back from the form, out of the page cache');assert.ok(key(sessionHead(restored).querySelector('.f-talk-mine'),'talkInPlan'));
});

test('a session only prompts for registration when the programme confirms it is open',async()=>{
 const refusal={status:403,data:{code:'not_registered'}};
 for(const data of [{status:503,data:{}},{...PROGRAMME,config:{}},programme({registrationOpen:false})]){
  const h=await page({'GET /api/fiiu?kind=news':data,'GET /api/fiiu/registration':mine({registration:null,attendance:[]}),['GET '+LIST]:refusal},{search:'?a=day1-am'});
  const box=qa(h);
  for(const name of ['register','talkRegister','talkRegisterHint'])assert.equal(key(box,name),undefined,name);
  assert.equal(Boolean(key(box,'talkRegisterClosed')),data.config?.registrationOpen===false);
  assert.ok(key(box,'talkOtherAccount'));
  for(const lang of ['en','es','pt']){
   h.lang(lang);assert.doesNotMatch(content(box),/Register for FIIU|Inscríbete|Inscreva-se|5 minut/i);
  }
 }
});

test('after the festival someone without a registration is told it ended, with the organisers’ address and no desk',async()=>{
 const refusal={status:403,data:{error:'festival registration required',code:'not_registered'}},carla=mine({user:{id:'u-carla',name:'Carla',email:'carla@example.org'},registration:null,attendance:[]});
 const ended={...programme({registrationOpen:false}),event:{...PROGRAMME.event,contact:'fiiu@ocupatucalle.com'}},routes={...SESSION_ROUTES,'GET /api/fiiu?kind=news':ended,'GET /api/fiiu/registration':carla,['GET '+LIST]:refusal};
 const h=await page(routes,{search:'?a=day1-am',context:{Date:clock('2026-10-29T10:00:00-05:00')}}),box=qa(h),line=box.querySelector('.f-contact-line');
 assert.equal(key(box,'talkRegisterClosed'),undefined);assert.equal(key(box,'register'),undefined);assert.ok(key(box,'talkOtherAccount'),'another account is still offered');
 // The heading no longer asks them to register: it says the festival's conversations have ended.
 assert.equal(key(box,'talkRegister'),undefined);assert.ok(key(box,'talkRegisterEnded'));
 assert.equal(line.dataset.fiiuContact,'talkRegisterOver');assert.equal(line.querySelector('a').href,'mailto:fiiu@ocupatucalle.com');
 for(const [lang,words] of [['en',/FIIU Fest 11 ended on 25 October.*write to fiiu@ocupatucalle\.com/],['es',/el FIIU Fest 11 terminó el 25 de octubre.*escribe a fiiu@ocupatucalle\.com/],['pt',/o FIIU Fest 11 terminou em 25 de outubro.*escreva para fiiu@ocupatucalle\.com/]]){
  h.lang(lang);assert.match(content(line).replace(/\s+/g,' '),words,lang);assert.doesNotMatch(content(box),/desk|mostrador|balcão/i,lang);
 }
 // On 24 October, the festival's last days, the desk is still there.
 const during=await page(routes,{search:'?a=day1-am',context:{Date:clock('2026-10-24T10:00:00-05:00')}});
 assert.ok(key(qa(during),'talkRegisterClosed'));assert.equal(qa(during).querySelector('.f-contact-line'),null);assert.equal(key(qa(during),'talkRegister'),undefined);
});

test('arriving shows the header and the question first, not the end of the chat, with a control that goes to the latest answers',async()=>{
 const gate=later();
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:()=>gate.promise.then(()=>({activity:ACTIVITY,questions:[question()]}))},{search:'?a=day1-am'});
 const scroller={scrollHeight:3000,scrollTop:0,clientHeight:800};h.ctx.document.scrollingElement=scroller;gate.resolve();await flush();
 assert.ok(composer(h));assert.equal(scroller.scrollTop,0,'the page stays at the top, with the session and the question');
 const jump=key(qa(h),'talkJumpLatest');assert.ok(jump);assert.equal(jump.hidden,false);
 await jump.listeners.click();assert.equal(scroller.scrollTop,3000,'the control goes to the end of the conversation');
 const empty=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q]:thread({messages:[]})},{search:'?a=day1-am'});assert.equal(key(qa(empty),'talkJumpLatest').hidden,true,'nothing to jump to');
 h.lang('es');assert.equal(jump.textContent,'Ver las últimas respuestas ↓');
});

test('fiiu-session.html loads the conversation page’s assets under its own title, resizes for the phone keyboard, and is served and kept out of caches like it',()=>{
 const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8'),html=read('web/pages/fiiu-session.html'),talk=read('web/pages/fiiu-talk.html');
 const assets=page=>[...page.matchAll(/(?:src|href)="([^"]+\.(?:js|css)\?v=[^"]+)"/g)].map(match=>match[1]);
 assert.deepEqual(assets(html),assets(talk),'the same scripts and styles, in the same order');
 assert.match(html,/<title>NODAL · Sesión<\/title>/);assert.match(html,/<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">/);
 assert.match(html,/<body class="f-page" data-page="fiiu-session">/);assert.match(html,/id="fiiuTalkRoot"/);assert.match(html,/id="fiiuStatus"/);
 const list=(source,name)=>source.match(new RegExp(`const ${name} = (?:new Set\\()?\\[([^\\]]*)\\]`))?.[1]||'';
 assert.ok(list(read('server/server.js'),'STATIC_PAGES').includes("'fiiu-session.html'"),'served by the server');assert.ok(list(read('scripts/build-static.js'),'SERVER_PAGES').includes("'fiiu-session.html'"),'never copied to the CDN');
 const vercel=JSON.parse(read('vercel.json')),headers=Object.fromEntries(vercel.headers.filter(r=>new RegExp(`^${r.source}$`).test('/fiiu-session.html')).flatMap(r=>r.headers.map(({key,value})=>[key,value])));
 assert.equal(headers['Cache-Control'],'no-store');assert.match(headers['X-Robots-Tag']||'',/noindex/);
 const css=read('web/styles/fiiu-talk.css');assert.match(css,/data-page="fiiu-session"/,'the conversation layout applies to the session page');
});

// Audit fixes (chat-audit-findings.json, by finding number). The server returns clientId on the viewer's own messages only (lane A's contract).
test('#0/#6: a send that reached the server but lost its answer shows once, when the poll brings it back with its clientId, and the error goes',async()=>{
 const sessionStorage=memoryStore();let revision=3;
 const mine=message(M3,{mine:true,clientId:CLIENT,body:'Respuesta perdida de Dora',createdAt:'2026-10-21T14:20:00.000Z',seq:4});
 const h=await page({['POST '+MESSAGES]:offline,'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[mine])},{context:{sessionStorage}});
 composer(h).querySelector('textarea').value='Respuesta perdida de Dora';submit(h);await flush();
 assert.ok(rows(h).some(node=>classes(node).includes('is-failed')));assert.equal(composerStatus(h),'talkOfflineSend');assert.ok(sessionStorage.items.has(UNSENT_KEY));
 revision=4;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3],'one row: the real one, no “Not sent” copy');assert.equal(rows(h).some(node=>node.dataset.pending),false);
 assert.equal(sessionStorage.items.has(UNSENT_KEY),false,'nothing left to restore after a reload');assert.equal(composerStatus(h),'','the false “no connection” goes too');
 // Someone else's message (no clientId reaches anyone else) never takes a failed row away.
 const other=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1),message(M3,{clientId:undefined,body:'Sin señal',seq:4})]})},{context:{sessionStorage:memoryStore({[UNSENT_KEY]:JSON.stringify([{clientId:CLIENT,body:'Sin señal'}])})}});
 assert.ok(rows(other).some(node=>classes(node).includes('is-failed')));
});

test('#0: a message still sending whose real row arrives first loses its pending row at once, and a lost answer afterwards draws no failed copy',async()=>{
 const sessionStorage=memoryStore(),gate=later();let revision=3;
 const h=await page({['POST '+MESSAGES]:()=>gate.promise.then(offline),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[message(M3,{mine:true,clientId:CLIENT,body:'Llega antes',createdAt:'2026-10-21T14:20:00.000Z',seq:4})])},{context:{sessionStorage}});
 composer(h).querySelector('textarea').value='Llega antes';submit(h);await flush();assert.ok(rows(h).some(node=>node.dataset.pending));
 revision=4;await h.tickTimers();assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3]);assert.equal(rows(h).some(node=>node.dataset.pending),false);
 gate.resolve();await flush();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3],'no “Not sent” row');assert.equal(sessionStorage.items.has(UNSENT_KEY),false);assert.equal(composerStatus(h),'');
});

test('#18: a page left while a message was sending, whose server copy is already in the conversation, does not bring it back as not sent',async()=>{
 const sessionStorage=memoryStore({[UNSENT_KEY]:JSON.stringify([{clientId:CLIENT,body:'Mensaje enviado justo antes de volver atrás'}])});
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1),message(M3,{mine:true,clientId:CLIENT,body:'Mensaje enviado justo antes de volver atrás',seq:4})]})},{context:{sessionStorage}});
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M3]);assert.equal(rows(h).some(node=>node.dataset.pending),false);assert.equal(sessionStorage.items.has(UNSENT_KEY),false);
});

test('#1: a reader at the end stays there when the keyboard or a rotation resizes the screen, and new answers then follow; a reader higher up is not moved',async()=>{
 let revision=3;
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[message(M3,{seq:4,createdAt:'2026-10-21T14:10:00.000Z'})])});
 const scroller=follow(h,()=>0),fire=type=>Promise.all((h.windowListeners[type]||[]).map(listener=>listener({type}))),pill=h.root.querySelector('.f-talk-new');
 await scrollTo(h,scroller,1900);
 // The keyboard opens in a browser that resizes the page: 300 px less screen, so the conversation's end is 300 px further down.
 scroller.clientHeight=500;await fire('resize');assert.equal(scroller.scrollTop,2200,'the newest message stays above the composer');
 revision=4;await h.tickTimers();assert.equal(pill.hidden,true,'a new answer follows instead of raising the pill');
 // A rotation back and forth.
 scroller.clientHeight=360;await fire('orientationchange');assert.equal(scroller.scrollTop,2340);scroller.clientHeight=800;await fire('resize');assert.equal(scroller.scrollTop,1900);
 // Someone a little above the end (within reach of following, not at it) who scrolls up while a toolbar changes height is left where they are.
 await scrollTo(h,scroller,1850);scroller.clientHeight=760;await fire('resize');assert.equal(scroller.scrollTop,1850);
 await scrollTo(h,scroller,900);scroller.clientHeight=500;await fire('resize');assert.equal(scroller.scrollTop,900,'a reader higher up stays');
});

test('#2: a failed like’s error under the composer goes once a later like works, and a draft’s own problem stays',async()=>{
 let fail=true;
 const h=await page({['PUT /api/fiiu/messages/'+M1+'/like']:()=>fail?offline():{likeCount:1,liked:true},['PUT /api/fiiu/messages/'+M2+'/like']:{likeCount:1,liked:true}});
 await row(h,M1).querySelector('.f-talk-like').listeners.click();await flush();assert.equal(composerStatus(h),'talkOffline');
 await row(h,M2).querySelector('.f-talk-like').listeners.click();await flush();
 assert.equal(row(h,M2).querySelector('.f-talk-like')['aria-pressed'],'true');assert.equal(composerStatus(h),'','the false “no connection” line goes');
 // An over-long draft keeps its warning through a like: it is about the draft, which has not changed.
 const text=composer(h).querySelector('textarea');text.value='x'.repeat(1001);submit(h);await flush();assert.equal(composerStatus(h),'talkTooLong');
 fail=false;await row(h,M1).querySelector('.f-talk-like').listeners.click();await flush();assert.equal(composerStatus(h),'talkTooLong');
});

test('#3: a failed message with a photo keeps its text through a reload, as a not-sent row that asks for the file again and puts the text back to send',async()=>{
 const sessionStorage=memoryStore(),text='Una respuesta larga que escribí con cuidado sobre el taller de movilidad';
 const first=await page({'POST /api/fiiu/files':offline,['POST '+MESSAGES]:offline},{context:{sessionStorage,createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader}});
 composer(first).querySelector('textarea').value=text;choose(first,[file('foto.jpg','image/jpeg',1000)]);submit(first);await flush();
 assert.ok(rows(first).some(node=>classes(node).includes('is-failed')));
 assert.deepEqual(JSON.parse(sessionStorage.items.get(UNSENT_KEY)),[{clientId:CLIENT,body:text,files:['foto.jpg']}],'the text is kept, with the file’s name');
 // The phone drops the tab while the person checks the camera, and the page loads again.
 const back=await page({},{context:{sessionStorage}});
 const kept=rows(back).find(node=>classes(node).includes('is-failed'));assert.ok(kept,'the message comes back as not sent');
 assert.match(content(kept),/taller de movilidad/);assert.match(content(kept),/foto\.jpg/);assert.ok(key(kept,'talkFilesLost'));assert.equal(key(kept,'talkRetry'),undefined,'nothing to resend without its file');
 const box=composer(back).querySelector('textarea');box.value='otra cosa';await key(kept,'talkToComposer').listeners.click();
 assert.equal(composerStatus(back),'talkFinishFirst','what is being typed is never overwritten');assert.ok(rows(back).includes(kept));
 box.value='';await key(kept,'talkToComposer').listeners.click();
 assert.equal(box.value,text,'the text goes back to the composer, to attach the photo again');assert.equal(rows(back).some(node=>node.dataset.pending),false);
 assert.equal(sessionStorage.items.has(UNSENT_KEY),false);assert.equal(sessionStorage.items.get(DRAFT_KEY),text,'and is kept as the draft');assert.equal(composerStatus(back),'talkReattachHint');
 // A photo with no text has nothing to keep; a closed question keeps the text readable with Discard only.
 const closed=await page({['GET /api/fiiu/questions/'+Q]:thread({question:{status:'closed'},me:{canPost:false}})},{context:{sessionStorage:memoryStore({[UNSENT_KEY]:JSON.stringify([{clientId:CLIENT,body:text,files:['foto.jpg']}])})}});
 const row3=rows(closed).find(node=>classes(node).includes('is-failed'));assert.match(content(row3),/taller de movilidad/);assert.equal(key(row3,'talkToComposer'),undefined);assert.ok(key(row3,'talkDiscardDraft'));
 closed.lang('es');assert.equal(key(row3,'talkFilesLost').textContent,'No enviado: adjunta el archivo de nuevo');
});

test('#4: tapping Send, Attach, Remove or a failed row’s buttons while typing keeps focus (and the phone keyboard) in the text box; keyboard users keep theirs',async()=>{
 const h=await page({['POST '+MESSAGES]:offline});
 const c=composer(h),text=c.querySelector('textarea'),send=c.querySelector('.f-talk-send');let prevented=0;
 const press=(node,type)=>node.listeners[type]?.({preventDefault(){prevented++;}});
 h.ctx.document.activeElement=text;
 press(send,'pointerdown');press(send,'mousedown');assert.equal(prevented,2,'the button does not take focus from the text box');
 press(key(c,'talkAttach'),'pointerdown');assert.equal(prevented,3);
 // Someone who tabbed to Send keeps focus on it.
 h.ctx.document.activeElement=send;press(send,'pointerdown');assert.equal(prevented,3);
 // Removing a chip by tap leaves focus where it was; by keyboard (no pointer) focus moves to the text box, since the button goes.
 h.ctx.document.activeElement=text;choose(h,[file('a.pdf','application/pdf',10),file('b.pdf','application/pdf',10)]);
 const remove=()=>key(chips(h)[0],'talkRemoveFile');press(remove(),'pointerdown');assert.equal(prevented,4);
 text.focused=false;remove().listeners.click({detail:1});assert.equal(text.focused,false,'a tap never opens the keyboard by itself');
 remove().listeners.click({detail:0});assert.equal(text.focused,true);
 // A failed row's Discard: a tap does not focus the text box, a keyboard press does.
 text.value='Sin señal';submit(h);await flush();const failed=()=>rows(h).find(node=>classes(node).includes('is-failed'));
 press(key(failed(),'talkRetry'),'pointerdown');assert.equal(prevented,5);
 text.focused=false;await key(failed(),'talkDiscardDraft').listeners.click({detail:1});assert.equal(failed(),undefined);assert.equal(text.focused,false);
 text.value='Otra vez';submit(h);await flush();const discard=key(failed(),'talkDiscardDraft');focusInside(h,discard);text.focused=false;
 await discard.listeners.click({detail:0});assert.equal(text.focused,true,'focus that was in the removed row goes to the text box');
});

test('#7: after more than 200 changes the chat is rebuilt; a reader who was following goes to the new end, anyone else gets the pill and hears how many are new',async()=>{
 const newer=[3,4,5].map(i=>message('50000000-0000-4000-8000-00000000000'+i,{author:'Beto Q.',body:'Mientras no mirabas '+i,createdAt:`2026-10-21T14:2${i}:00.000Z`,seq:200+i}));
 const routes=()=>{let loads=0;return {['GET /api/fiiu/questions/'+Q]:()=>loads++?thread({revision:250,messages:[message(M1),message(M2,{author:'Flavia R.',createdAt:'2026-10-21T14:07:00.000Z',seq:2}),...newer]}):thread(),
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',250,'open']]},['GET '+MESSAGES+'?since=3']:{reset:true,revision:250}};};
 // Each row is 100 px: three more rows move the conversation's end 300 px down.
 const h=await page(routes()),scroller=follow(h,()=>(rows(h).length-2)*100);await scrollTo(h,scroller,1900);
 await h.visible(false);await h.visible(true);await flush();
 assert.equal(rows(h).length,5);assert.equal(scroller.scrollTop,2200,'still at the end, the newest answers in view');assert.equal(h.root.querySelector('.f-talk-new').hidden,true);
 const up=await page(routes()),away=follow(up,()=>(rows(up).length-2)*100);await scrollTo(up,away,1900);await scrollTo(up,away,900);
 await up.visible(false);await up.visible(true);await flush();
 assert.equal(rows(up).length,5);assert.equal(away.scrollTop,900,'a reader higher up stays where they were');
 assert.equal(up.root.querySelector('.f-talk-new').hidden,false,'the pill says there is more below');assert.equal(up.root.querySelector('.f-talk-live').textContent,'3 new answers');
});

test('#8/#17: a session that ended meanwhile turns Send, Like, Rate, Delete and Load earlier into the sign-in, back to this address, keeping what was typed',async()=>{
 const sessionStorage=memoryStore(),refusal={status:401,data:{error:'sign in required'}},next='login.html?next='+encodeURIComponent('/fiiu-session.html?a=day1-am&q='+Q);
 const signIn=h=>{const box=qa(h);assert.ok(key(box,'talkSignIn'),'the sign-in, not “sign in again” with no way to');assert.equal(links(box).find(a=>a.href.startsWith('login.html'))?.href,next);assert.ok(sessionHead(h).querySelector('h1'),'the session stays above');};
 const send=await page({['POST '+MESSAGES]:refusal},{context:{sessionStorage}});
 composer(send).querySelector('textarea').value='Mi idea: talleres de bicicleta';submit(send);await flush();signIn(send);
 assert.deepEqual(JSON.parse(sessionStorage.items.get(UNSENT_KEY)),[{clientId:CLIENT,body:'Mi idea: talleres de bicicleta'}],'kept for after the sign-in');
 const back=await page({},{context:{sessionStorage}});assert.ok(key(rows(back).find(node=>classes(node).includes('is-failed')),'talkRetry'),'back from the sign-in, the message waits with Retry');
 const like=await page({['PUT /api/fiiu/messages/'+M1+'/like']:refusal},{context:{sessionStorage}});const draft=composer(like).querySelector('textarea');draft.value='a medio escribir';
 await row(like,M1).querySelector('.f-talk-like').listeners.click();await flush();signIn(like);assert.equal(sessionStorage.items.get(DRAFT_KEY),'a medio escribir','the draft is kept');
 const rating=await page({['GET /api/fiiu/questions/'+Q]:rated(),['PUT '+RATING]:refusal});scale(rating)[7].listeners.click();await flush();signIn(rating);
 const erase=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{mine:true})]}),['DELETE /api/fiiu/messages/'+M1]:refusal});await key(row(erase,M1),'talkDelete').listeners.click();await flush();signIn(erase);
 const earlier=await page({['GET /api/fiiu/questions/'+Q]:thread({before:'cursor-1'}),['GET '+MESSAGES+'?before=cursor-1']:refusal});await earlier.root.querySelector('.f-talk-earlier').listeners.click();await flush();signIn(earlier);
 const hide=await page({['GET /api/fiiu/questions/'+Q]:thread({me:{organiser:true}}),['PUT /api/admin/fiiu/messages/'+M1+'/hidden']:refusal});await key(row(hide,M1),'talkHide').listeners.click();await flush();signIn(hide);
 assert.equal(send.timers.filter(timer=>!timer.cleared).length,0,'polling stops until the person is back');
});

test('#9/#14: a message put back in the middle of the list (an organiser unhides it) is placed quietly; only answers newer than the newest shown count as new',async()=>{
 let revision=3;const at=minute=>`2026-10-21T14:${minute}:00.000Z`;
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{createdAt:at('05')}),message(M2,{createdAt:at('07'),seq:2}),message(M4,{createdAt:at(11),seq:3})]}),
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[message(M3,{author:'Beto Q.',body:'Respuesta número 121',createdAt:at('09'),seq:4})]),
  ['GET '+MESSAGES+'?since=4']:since(5,[message(M5,{author:'Carla V.',body:'Nueva de verdad',createdAt:at(15),seq:5})])});
 const scroller={scrollHeight:3000,scrollTop:0,clientHeight:800};h.ctx.document.scrollingElement=scroller;await scrollTo(h,scroller,1900);await scrollTo(h,scroller,300);
 const pill=h.root.querySelector('.f-talk-new'),live=h.root.querySelector('.f-talk-live');
 revision=4;await h.tickTimers();
 assert.deepEqual(rows(h).map(node=>node.dataset.id),[M1,M2,M3,M4],'back in its place');assert.equal(pill.hidden,true,'no pill pointing at nothing new');assert.equal(live.textContent,'','and nothing announced');
 assert.equal(scroller.scrollTop,300);
 revision=5;await h.tickTimers();assert.equal(pill.hidden,false,'a really new answer still raises the pill');assert.equal(live.textContent,'1 new answer from Carla V.');
});

test('#10: a like whose answer arrives after a sync that already counted it neither counts it twice nor puts back an older count',async()=>{
 const put=later();let revision=3;
 const h=await page({['GET /api/fiiu/questions/'+Q]:thread({messages:[message(M1,{author:'Beto Q.',body:'En San Martín de Porres…',likeCount:0,seq:1}),message(M2,{mine:true,createdAt:'2026-10-21T14:07:00.000Z',seq:2})]}),
  'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['PUT /api/fiiu/messages/'+M1+'/like']:()=>put.promise,
  // The poll reads Ana's like and Eva's (2 likes at seq 7) and a newer answer (seq 9). Asked again from that row's seq, the server says the same.
  ['GET '+MESSAGES+'?since=3']:since(9,[bare(message(M1,{author:'Beto Q.',likeCount:2,seq:7})),bare(message(M3,{body:'Otra',createdAt:'2026-10-21T14:09:00.000Z',seq:9}))]),
  ['GET '+MESSAGES+'?since=7']:since(9,[bare(message(M3,{body:'Otra',createdAt:'2026-10-21T14:09:00.000Z',seq:9}))])});
 const like=()=>row(h,M1).querySelector('.f-talk-like'),count=()=>like().querySelector('.f-talk-like-n').textContent;
 like().listeners.click();await flush();assert.equal(count(),'1','at once');assert.equal(like()['aria-pressed'],'true');
 revision=9;await h.tickTimers();assert.equal(count(),'2','the synced count already holds this like: not 3');assert.equal(like()['aria-pressed'],'true');
 // The like's own answer, older than that sync (Eva's like came after it), lands now.
 put.resolve({likeCount:1,liked:true});await flush();assert.equal(count(),'2','the older count does not overwrite the newer one');assert.equal(like()['aria-pressed'],'true');
 // The check starts from the synced row, which any later state of the message (the like's own change too) is newer than: not from the tap, which on an
 // old message in a busy question is hundreds of changes back.
 await h.tickTimers();assert.equal(sent(h,'GET',MESSAGES+'?since=7').length,1,'and the page checks again from the synced row');assert.equal(sent(h,'GET',MESSAGES+'?since=1').length,0);assert.equal(count(),'2');
});

test('#19: a page waiting for a question whose watch ran out after two hours looks again when the tab comes back, or the connection does',async()=>{
 const Clock=clock(),DAY3={...ACTIVITY,id:'day3-am',date:'2026-10-23'};let pulse=[],list=[];
 const routes={'GET /api/fiiu/pulse':()=>({questions:pulse}),'GET /api/fiiu/questions?activityId=day3-am':()=>({activity:DAY3,questions:list}),['GET /api/fiiu/questions/'+Q]:thread({question:{activityId:'day3-am'}})};
 const h=await page(routes,{search:'?a=day3-am',context:{Date:Clock}});
 assert.ok(key(qa(h),'talkEmptyBlock'));const watch=h.timers.at(-1);
 Clock.advance(2*3600000+60000);await h.tickTimers();assert.equal(watch.cleared,true,'the watch ran out, the tab pocketed');
 pulse=[[Q,'day3-am',1,'open']];list=[question({activityId:'day3-am'})];
 await h.visible(false);await h.visible(true);await flush();
 assert.ok(composer(h),'back in the tab, the page looks again at once and opens the question that opened meanwhile');
 // The same for a question not open yet, and for a connection that comes back.
 let shown=false;pulse=[];
 const q=await page({['GET /api/fiiu/questions/'+Q]:()=>shown?thread():{status:404,data:{error:'not found',code:'question_unavailable'}},'GET /api/fiiu/pulse':()=>({questions:pulse})},{context:{Date:Clock}});
 assert.ok(key(q.root,'talkUnavailable'));assert.ok(key(q.root,'talkUnavailableHint'),'it says the conversation opens here by itself');Clock.advance(2*3600000+60000);await q.tickTimers();assert.equal(q.timers.at(-1).cleared,true);
 shown=true;pulse=[[Q,'day1-am',3,'open']];await Promise.all((q.windowListeners.online||[]).map(listener=>listener({type:'online'})));await flush();
 assert.ok(composer(q),'the question opens');
});

// The projector's fixes. GET …/top is lane A's: the most liked visible answers of the whole question, organisers only.
const TOP='/api/fiiu/questions/'+Q+'/top?limit=12';
test('#5/#12: “Most liked” on the projector ranks the whole question, from the server’s most liked answers, read again as the conversation moves',async()=>{
 const early=message('60000000-0000-4000-8000-000000000005',{author:'Ana T.',body:'Respuesta 5',createdAt:'2026-10-21T13:00:00.000Z',likeCount:7,seq:5,authorFull:'Ana Test',hidden:false});
 let revision=3,reads=0;const slow=later();
 const h=await projector({['GET '+TOP]:()=>{const n=reads++;return n===1?slow.promise:{messages:n?[WALL[0]]:[early,WALL[0]]};},'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[message(M5,{body:'Nueva',createdAt:'2026-10-21T14:30:00.000Z',seq:4,authorFull:'X',hidden:false})]),
  ['GET '+MESSAGES+'?since=4']:since(5,[{id:early.id,seq:5,gone:true}])},{messages:WALL});
 assert.equal(sent(h,'GET',TOP).length,1,'read with the question');
 key(h.root,'talkTop').listeners.click();assert.deepEqual(order(h).slice(0,3),[early.id,M1,M2],'the most liked answer leads, though it is older than the first page');
 key(h.root,'talkLatest').listeners.click();assert.equal(order(h)[0],M3,'Latest is unchanged');
 revision=4;await h.tickTimers();assert.equal(sent(h,'GET',TOP).length,2,'read again when the conversation moves');
 // The answer is deleted; a slow earlier read that still lists it lands after that: it does not come back.
 revision=5;await h.tickTimers();assert.equal(sent(h,'GET',TOP).length,3);slow.resolve({messages:[early]});await flush();
 key(h.root,'talkTop').listeners.click();assert.ok(!order(h).includes(early.id),'a deleted answer does not come back from an older read');
 // Participants never ask for it.
 const member=await page({},{search:'?q='+Q+'&present=1'});assert.equal(sent(member,'GET',TOP).length,0);
});

test('#11: hiding a question takes it off the projector: no question, no answers and no code, only that it is not available, until it opens again',async()=>{
 let state='open',revision=3;
 const h=await projector({['GET /api/fiiu/questions/'+Q]:()=>thread({question:{status:state},messages:WALL,me:{organiser:true}}),['GET '+TOP]:{messages:[]},
  'GET /api/fiiu/pulse':()=>({questions:state==='hidden'?[]:[[Q,'day1-am',revision,state]]}),['GET '+MESSAGES+'?since=3']:()=>since(4,[],{status:state})});
 const wall=()=>h.root.querySelector('.f-talk-wall'),head=()=>wall().querySelector('.f-talk-wall-head');
 assert.equal(cards(h).length,3);assert.match(content(head()),/¿Qué te llevas de esta mañana\?/);
 state='hidden';await h.tickTimers();
 assert.equal(head().querySelector('h1').dataset.fiiuText,'talkWallUnavailable');assert.doesNotMatch(content(wall()),/¿Qué te llevas de esta mañana\?/,'the question leaves the room’s screen');
 assert.equal(cards(h).length,0,'and every answer');assert.equal(wall().querySelector('.f-talk-wall-code').hidden,true,'no code to scan');assert.equal(wall().querySelector('.f-talk-wall-empty').hidden,true);
 assert.ok(key(head(),'talkHiddenQuestion'),'the organiser sees why');assert.match(content(head()),/El poder de lo local/);
 h.lang('es');assert.equal(head().querySelector('h1').textContent,'Esta pregunta no está disponible');h.lang('en');
 state='open';await h.tickTimers();
 assert.match(content(head()),/¿Qué te llevas de esta mañana\?/,'back once it opens');assert.equal(cards(h).length,3);assert.equal(wall().querySelector('.f-talk-wall-code').hidden,false);
});

test('a programme read that failed is asked again by the next session shown, so the organisers’ edits still reach the header',async()=>{
 let reads=0;const DAY2={...ACTIVITY,id:'day2-am',title:'Cuidar y transformar la ciudad',date:'2026-10-22'};
 const h=await page({'GET /api/fiiu?kind=news':()=>reads++?PROGRAMME:{status:503,data:{}},'GET /api/fiiu/questions?activityId=day2-am':{activity:DAY2,questions:[]}},{search:'?a=day1-am'});
 assert.equal(sessionHead(h).querySelector('h1').textContent,'El poder de lo local','the conversation’s copy stands in');
 h.ctx.location.search='?a=day2-am';await Promise.all(h.windowListeners.popstate.map(listener=>listener({type:'popstate'})));await flush();
 assert.equal(reads,2);assert.equal(sessionHead(h).querySelector('h1').textContent,'Cuidar y transformar la ciudad');assert.equal(h.ctx.document.title,'NODAL · Cuidar y transformar la ciudad');
});

// The session page around its questions: one hidden while it is shown, one the viewer cannot read yet, one under another session's address, and what the
// list and the composer keep across them.
const UNAVAILABLE={status:404,data:{error:'not found',code:'question_unavailable'}};
const live=h=>h.timers.filter(timer=>!timer.cleared).map(timer=>timer.delay);
test('on a session address, a question hidden while shown leaves the list, and the chat comes back by itself once the pulse lists it again',async()=>{
 let shown=true,pulse=[[Q,'day1-am',3,'open']];
 const h=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q]:()=>shown?thread():UNAVAILABLE,'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:shown?[question()]:[]})},{search:'?a=day1-am'});
 assert.ok(composer(h));
 shown=false;pulse=[];await h.tickTimers();
 assert.ok(key(qa(h),'talkUnavailable'));assert.ok(key(qa(h),'talkUnavailableHint'),'it says the conversation comes back here by itself');assert.ok(sessionHead(h).querySelector('h1'));
 assert.deepEqual(live(h),[8000],'the session’s part of the public pulse is watched, slowly');
 const lists=sent(h,'GET',LIST).length;await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,lists,'nothing moved, nothing is read');
 shown=true;pulse=[[Q,'day1-am',4,'open']];await h.tickTimers();await flush();
 assert.ok(composer(h),'the chat comes back by itself');assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');
 assert.deepEqual(h.replaced,[],'the session address stays');assert.deepEqual(live(h),[4000],'the chat polls again');
 // With other questions on the session, the hidden one leaves the list, which still leads to the others; one opening meanwhile reads the session again.
 const Q3='dddddddd-dddd-4ddd-8ddd-dddddddddddd',older=question({id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null,createdAt:'2026-10-21T13:00:00.000Z'});
 let hidden=false,list=[question(),older];pulse=[[Q,'day1-am',3,'open'],[Q2,'day1-am',2,'closed']];
 const many=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q]:()=>hidden?UNAVAILABLE:thread(),'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:list}),
  ['GET /api/fiiu/questions/'+Q3]:thread({question:{id:Q3,body:'¿Y ahora?',talk:null,createdAt:'2026-10-21T15:00:00.000Z'},messages:[]})},{search:'?a=day1-am'});
 assert.equal(picks(many).length,2);
 hidden=true;list=[older];pulse=[[Q2,'day1-am',2,'closed']];await many.tickTimers();
 assert.ok(key(qa(many),'talkUnavailable'));assert.deepEqual(picks(many).map(a=>a.href),['fiiu-session.html?a=day1-am&q='+Q2],'no longer listed as open; the other question is still there');
 list=[question({id:Q3,body:'¿Y ahora?',talk:null,createdAt:'2026-10-21T15:00:00.000Z'}),older];pulse=[[Q3,'day1-am',1,'open'],[Q2,'day1-am',2,'closed']];await many.tickTimers();await flush();
 assert.equal(qa(many).querySelector('.f-talk-question').textContent,'¿Y ahora?','the session’s open question opens');assert.ok(composer(many));
});

test('a ?q= address alone, opened by a guest or by someone without a registration, shows its session above the way to take part',async()=>{
 const signedOut={status:401,data:{error:'sign in required'}};
 const guest=await page({'GET /api/fiiu?kind=news':PROGRAMME,['GET /api/fiiu/questions/'+Q]:signedOut,['GET '+LIST]:signedOut});
 assert.deepEqual(guest.replaced,['/fiiu-session.html?a=day1-am&q='+Q],'the public pulse names its session');
 assert.equal(sessionHead(guest).querySelector('h1').textContent,'El poder de lo local, editado');
 const box=qa(guest);assert.equal(box.querySelector('h2').dataset.fiiuText,'talkSignIn','the sign-in sits in the questions area');
 assert.equal(links(box).find(a=>a.href.startsWith('login.html')).href,'login.html?next='+encodeURIComponent('/fiiu-session.html?a=day1-am&q='+Q));assert.equal(guest.timers.length,0);
 assert.equal(sent(guest,'GET','/api/fiiu/questions/'+Q).length,1,'the refusal is not asked for twice');
 const refusal={status:403,data:{error:'festival registration required',code:'not_registered'}},carla=mine({user:{id:'u-carla',name:'Carla',email:'carla@example.org'},registration:null,attendance:[]});
 const outsider=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':carla,['GET /api/fiiu/questions/'+Q]:refusal,['GET '+LIST]:refusal});
 assert.equal(sessionHead(outsider).querySelector('h1').textContent,'El poder de lo local, editado');assert.ok(key(qa(outsider),'talkRegister'));
 assert.equal(key(qa(outsider),'register').href,'fiiu.html#add-day1-am','the registration opens with this session ticked');assert.equal(sent(outsider,'GET','/api/fiiu/questions/'+Q).length,1);
 // A question the pulse does not list (hidden, or unknown) keeps the plain state, and the projector's address keeps its own way back after signing in.
 const unlisted=await page({['GET /api/fiiu/questions/'+Q]:signedOut,'GET /api/fiiu/pulse':{questions:[]}});
 assert.equal(sessionHead(unlisted),null);assert.ok(key(unlisted.root,'talkSignIn'));assert.deepEqual(unlisted.replaced,[]);
 const wall=await page({['GET /api/fiiu/questions/'+Q]:signedOut},{search:'?q='+Q+'&present=1'});
 assert.equal(sessionHead(wall),null);assert.equal(links(wall.root).find(a=>a.href.startsWith('login.html')).href,'login.html?next='+encodeURIComponent('/fiiu-session.html?q='+Q+'&present=1'));
});

test('a draft stays with its question when that question becomes unavailable: the next question picked starts empty, and the draft is back on return',async()=>{
 const other=question({id:Q2,body:'¿Nomina a alguien?',talk:null,createdAt:'2026-10-21T13:00:00.000Z'});
 let hidden=false,pulse=[[Q,'day1-am',3,'open'],[Q2,'day1-am',3,'open']];
 const h=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q]:()=>hidden?UNAVAILABLE:thread(),'GET /api/fiiu/pulse':()=>({questions:pulse}),['GET '+LIST]:()=>({activity:ACTIVITY,questions:hidden?[other]:[question(),other]}),
  ['GET /api/fiiu/questions/'+Q2]:thread({question:{id:Q2,body:'¿Nomina a alguien?',talk:null},messages:[]})},{search:'?a=day1-am'});
 const text=composer(h).querySelector('textarea');text.value='Respuesta para la valoración';text.listeners.input();
 hidden=true;pulse=[[Q2,'day1-am',3,'open']];await h.tickTimers();assert.ok(key(qa(h),'talkUnavailable'));
 tap(picks(h).find(a=>a.dataset.qid===Q2));await flush();
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Nomina a alguien?');assert.equal(text.value,'','what was typed for the hidden question does not follow to this one');
 hidden=false;pulse=[[Q,'day1-am',4,'open'],[Q2,'day1-am',3,'open']];await h.tickTimers();await flush();
 tap(picks(h).find(a=>a.dataset.qid===Q));await flush();
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');assert.equal(text.value,'Respuesta para la valoración','the draft is back with its question');
});

test('the list’s answer count for the question shown follows the chat, from the count every live update carries',async()=>{
 let revision=3;const older=question({id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null,messageCount:7,createdAt:'2026-10-21T13:00:00.000Z'});
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[question(),older]},'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open'],[Q2,'day1-am',2,'closed']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[bare(message(M3,{seq:4,createdAt:'2026-10-21T14:09:00.000Z'}))],{messageCount:3})},{search:'?a=day1-am'});
 const count=()=>picks(h)[0].querySelector('.f-talk-pick-n');assert.equal(count().textContent,'2 answers');
 revision=4;await h.tickTimers();assert.equal(count().textContent,'3 answers');assert.equal(picks(h)[1].querySelector('.f-talk-pick-n').textContent,'7 answers','the others stay as listed');
 assert.equal(sent(h,'GET',LIST).length,1,'no extra read');h.lang('es');assert.equal(count().textContent,'3 respuestas');
});

test('the list’s status and order for the question shown follow a close or a reopen by the organisers, as the dock does',async()=>{
 let revision=3,state='open';const newer=question({id:Q2,status:'closed',body:'¿Segunda pregunta?',talk:null,revision:2,createdAt:'2026-10-21T15:00:00.000Z'});
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[question(),newer]},'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,state],[Q2,'day1-am',2,'closed']]}),
  ['GET '+MESSAGES+'?since=3']:since(4,[],{status:'closed'}),['GET '+MESSAGES+'?since=4']:since(5,[],{status:'open'})},{search:'?a=day1-am&q='+Q});
 const chip=qid=>picks(h).find(a=>a.dataset.qid===qid).querySelector('.f-talk-state-chip').dataset.fiiuText,order=()=>picks(h).map(a=>a.dataset.qid);
 assert.deepEqual(order(),[Q,Q2]);assert.equal(chip(Q),'talkOpenChip');
 revision=4;state='closed';await h.tickTimers();
 assert.equal(composer(h),null,'the dock closes');assert.equal(chip(Q),'talkClosedChip','the list agrees with the dock');assert.deepEqual(order(),[Q2,Q],'no longer listed as open first');
 assert.equal(picks(h).find(a=>a.dataset.qid===Q)['aria-current'],'true','it is still the one shown');
 revision=5;state='open';await h.tickTimers();
 assert.ok(composer(h));assert.equal(chip(Q),'talkOpenChip');assert.deepEqual(order(),[Q,Q2]);assert.equal(sent(h,'GET',LIST).length,1,'the list is not read again for the question shown');
});

test('a question the organisers hide while it is on screen is marked hidden in the session list too, not left open',async()=>{
 let hidden=false;const newer=question({id:Q2,status:'open',body:'¿Segunda pregunta?',talk:null,revision:2,createdAt:'2026-10-21T15:00:00.000Z'});
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[question(),newer]},
  'GET /api/fiiu/pulse':()=>({questions:hidden?[[Q2,'day1-am',2,'open']]:[[Q,'day1-am',3,'open'],[Q2,'day1-am',2,'open']]}),
  ['GET /api/fiiu/questions/'+Q]:()=>thread({question:question(hidden?{status:'hidden',revision:4}:{}),messages:[]})},{search:'?a=day1-am&q='+Q});
 const chip=qid=>picks(h).find(a=>a.dataset.qid===qid).querySelector('.f-talk-state-chip').dataset.fiiuText,order=()=>picks(h).map(a=>a.dataset.qid);
 assert.equal(chip(Q),'talkOpenChip');
 // The pulse leaves a hidden question out, so the page reads it again and shows it hidden.
 hidden=true;await h.tickTimers();
 assert.equal(chip(Q),'talkHiddenQuestion','the list agrees with the header');assert.deepEqual(order(),[Q2,Q],'no longer listed as open first');
});

test('a question asked for under another session’s address opens under its own session, and the address follows',async()=>{
 const DAY2=PROGRAMME.event.activities[2],moved={id:Q2,activityId:'day2-am',body:'¿Qué cuidas en tu barrio?',talk:null};
 const h=await page({...SESSION_ROUTES,['GET /api/fiiu/questions/'+Q2]:thread({question:moved,messages:[]}),'GET /api/fiiu/questions?activityId=day2-am':{activity:DAY2,questions:[question(moved)]},
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',3,'open'],[Q2,'day2-am',3,'open']]}},{search:'?a=day1-am&q='+Q2});
 assert.deepEqual(h.replaced,['/fiiu-session.html?a=day2-am&q='+Q2]);
 assert.equal(sessionHead(h).querySelector('h1').textContent,'Cuidar y transformar la ciudad');assert.equal(h.ctx.document.title,'NODAL · Cuidar y transformar la ciudad');
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué cuidas en tu barrio?');assert.equal(picks(h).length,0,'day2-am’s one question: no day1-am list');
 await h.tickTimers();assert.equal(sessionHead(h).querySelector('h1').textContent,'Cuidar y transformar la ciudad','the polls keep it');assert.equal(picks(h).length,0);
});

// Review fixes on the session page and the chat (sl-review-findings.json).
test('the session status says to check in with the room’s QR only while check-in is open; once it closed it says so, and promises no badge a scan can no longer earn',async()=>{
 // Three days after day1-am (21 Oct 09:00–13:00, check-in until 13:30 Lima).
 const after={Date:clock('2026-10-24T18:00:00-05:00')},waiting=mine({attendance:[]});
 const h=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':waiting},{search:'?a=day1-am',context:after}),box=sessionHead(h).querySelector('.f-talk-mine');
 assert.ok(key(box,'talkInPlan'));assert.equal(key(box,'talkCheckinHint'),undefined,'no QR to scan once check-in closed');
 assert.ok(key(box,'checkinClosedAt'),'it says check-in closed, and when');assert.match(content(box),/13:30/);
 assert.equal(key(box,'talkBadgeLocked'),undefined,'no badge left to earn by a scan');
 h.lang('es');assert.equal(key(box,'checkinClosedAt').textContent,'El registro cerró a las');
 // Before the session's day check-in is already open (a block takes check-ins on any earlier day): the hint stays.
 const early=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':waiting},{search:'?a=day1-am',context:{Date:clock('2026-10-19T12:00:00-05:00')}});
 const ahead=sessionHead(early).querySelector('.f-talk-mine');assert.ok(key(ahead,'talkCheckinHint'));assert.ok(key(ahead,'talkBadgeLocked'));assert.equal(key(ahead,'checkinClosedAt'),undefined);
 // Checked in: the time and the badge stay after the close.
 const done=await page(SESSION_ROUTES,{search:'?a=day1-am',context:after}),kept=sessionHead(done).querySelector('.f-talk-mine');
 assert.ok(key(kept,'talkCheckedIn'));assert.ok(key(kept,'talkBadgeEarned'));assert.equal(key(kept,'checkinClosedAt'),undefined);
 // The accepted laboratory, untimed, closes at the end of its day.
 const lab=await page({...SESSION_ROUTES,'GET /api/fiiu/questions?activityId=day0-lab':{activity:PROGRAMME.event.activities[1],questions:[]},'GET /api/fiiu/registration':mine({registration:{id:'r1',version:1,answers:{activities:[],externalActivities:[],applyLab:true},labStatus:'accepted'},attendance:[]})},{search:'?a=day0-lab',context:after});
 const labBox=sessionHead(lab).querySelector('.f-talk-mine');assert.equal(key(labBox,'talkCheckinHint'),undefined);assert.ok(key(labBox,'checkinClosedAllDay'));
});

test('the other questions’ answer counts in the list follow the pulse: read again once one of them moves, at most every 30 s, and repainted in place',async()=>{
 const Clock=clock();let rev=2,count=7;
 const other=()=>question({id:Q2,body:'¿Y la otra?',talk:null,revision:rev,messageCount:count,createdAt:'2026-10-21T13:00:00.000Z'});
 const h=await page({...SESSION_ROUTES,['GET '+LIST]:()=>({activity:ACTIVITY,questions:[question(),other()]}),'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',3,'open'],[Q2,'day1-am',rev,'open']]})},{search:'?a=day1-am',context:{Date:Clock}});
 const pick=()=>picks(h).find(a=>a.dataset.qid===Q2),first=pick(),n=()=>pick().querySelector('.f-talk-pick-n').textContent;
 assert.equal(n(),'7 answers');await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,1,'nothing moved, nothing is read');
 rev=6;count=11;await h.tickTimers();
 assert.equal(n(),'11 answers','the busy question’s count catches up');assert.equal(sent(h,'GET',LIST).length,2);
 assert.equal(pick(),first,'repainted in place: the same link, so focus on it stays');
 rev=8;count=12;await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,2,'not again within 30 s');assert.equal(n(),'11 answers');
 Clock.advance(30000);await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,3);assert.equal(n(),'12 answers');
 Clock.advance(30000);await h.tickTimers();assert.equal(sent(h,'GET',LIST).length,3,'caught up: nothing more to read');
 h.lang('es');assert.equal(n(),'12 respuestas');
});

test('#19: a page waiting for a question whose two hours ran out while the phone was locked looks again as soon as it is unlocked',async()=>{
 const Clock=clock(),DAY3={...ACTIVITY,id:'day3-am',date:'2026-10-23'};let pulse=[],list=[];
 const h=await page({'GET /api/fiiu/pulse':()=>({questions:pulse}),'GET /api/fiiu/questions?activityId=day3-am':()=>({activity:DAY3,questions:list}),['GET /api/fiiu/questions/'+Q]:thread({question:{activityId:'day3-am'}})},{search:'?a=day3-am',context:{Date:Clock}});
 assert.ok(key(qa(h),'talkEmptyBlock'));
 // Locked: the watch's rounds ask nothing while the two hours run out.
 await h.visible(false);Clock.advance(2*3600000+60000);await h.tickTimers();assert.equal(sent(h,'GET','/api/fiiu/pulse').length,0);
 pulse=[[Q,'day3-am',1,'open']];list=[question({activityId:'day3-am'})];
 await h.visible(true);await flush();
 assert.ok(composer(h),'unlocked, the page looks again at once and opens the question that opened meanwhile');
});

test('a keyboard that shrinks a portrait phone’s screen leaves the composer docked where it was; only a short screen nobody is typing on rests the dock at the end',()=>{
 const css=readFileSync(new URL('../web/styles/fiiu-talk.css',import.meta.url),'utf8');
 assert.match(css,/@media\(max-height:480px\)\{\.f-page \.f-talk-dock:not\(:focus-within\)\{position:static\}/,'a short screen still rests the dock, but not while someone types in it');
 assert.doesNotMatch(css,/\.f-talk-dock\{position:static\}/,'a phone keyboard alone never lets the dock go');
 assert.match(css,/\.f-shell \.f-talk-dock:not\(:focus-within\)>\.f-talk-new\{position:fixed;/,'the pill floats on its own only while the dock rests');
});

test('a message stored without its photo (its attach step failed after the insert) stays not sent with Retry, which attaches the photo; it never shows as delivered',async()=>{
 const sessionStorage=memoryStore(),body='Mi propuesta con plano adjunto',photo={id:F1,name:'plano.jpg',mime:'image/jpeg',size:1000};let revision=3,posts=0;
 const textOnly=message(M3,{mine:true,clientId:CLIENT,body,files:[],createdAt:'2026-10-21T14:20:00.000Z',seq:4});
 const routes=post=>({'POST /api/fiiu/files':{status:201,data:{file:{id:F1}}},['POST '+MESSAGES]:post,'GET /api/fiiu/pulse':()=>({questions:[[Q,'day1-am',revision,'open']]}),['GET '+MESSAGES+'?since=3']:since(4,[textOnly])});
 const context={sessionStorage,createImageBitmap:async()=>{throw new Error('x');},FileReader:Reader};
 const h=await page(routes(()=>posts++?{status:200,data:{message:{...textOnly,files:[photo],seq:5}}}:{status:500,data:{}}),{context});
 const failed=node=>rows(node).find(item=>classes(item).includes('is-failed'));
 composer(h).querySelector('textarea').value=body;choose(h,[file('plano.jpg','image/jpeg',1000)]);submit(h);await flush();assert.ok(failed(h));
 revision=4;await h.tickTimers();assert.ok(row(h,M3),'the copy the server kept shows');
 assert.ok(failed(h),'its photo is still not sent');assert.ok(key(failed(h),'talkRetry'));assert.match(content(failed(h)),/plano\.jpg/);
 assert.ok(sessionStorage.items.has(UNSENT_KEY));assert.equal(composerStatus(h),'talkError','and the error stays');
 await key(failed(h),'talkRetry').listeners.click();await flush();
 assert.deepEqual(sent(h,'POST',MESSAGES).map(request=>request.body),[{clientId:CLIENT,body,fileIds:[F1]},{clientId:CLIENT,body,fileIds:[F1]}],'Retry is the same message with its photo');
 assert.equal(sent(h,'POST','/api/fiiu/files').length,1,'uploaded once');assert.equal(failed(h),undefined);assert.equal(row(h,M3).querySelectorAll('img').length,1,'the photo is attached');
 // Still sending when the file-less copy arrives: the row waits for the answer, and a failure keeps Retry.
 const gate=later();revision=3;
 const slow=await page(routes(()=>gate.promise.then(()=>({status:500,data:{}}))),{context:{...context,sessionStorage:memoryStore()}});
 composer(slow).querySelector('textarea').value=body;choose(slow,[file('plano.jpg','image/jpeg',1000)]);submit(slow);await flush();
 revision=4;await slow.tickTimers();assert.ok(rows(slow).some(node=>node.dataset.pending),'still on its way with its photo');
 gate.resolve();await flush();assert.ok(key(failed(slow),'talkRetry'),'the failure keeps Retry');
 // The same photo chosen twice is one upload and one file on the server (it drops the repeated id), so the copy that carries it is the whole message.
 revision=3;const store=memoryStore(),withPhoto=message(M3,{mine:true,clientId:CLIENT,body,files:[photo],createdAt:'2026-10-21T14:20:00.000Z',seq:4});
 const twice=await page({...routes(()=>({status:500,data:{}})),['GET '+MESSAGES+'?since=3']:since(4,[withPhoto])},{context:{...context,sessionStorage:store}});
 composer(twice).querySelector('textarea').value=body;choose(twice,[file('plano.jpg','image/jpeg',1000)]);choose(twice,[file('plano.jpg','image/jpeg',1000)]);submit(twice);await flush();
 assert.ok(failed(twice));assert.equal(sent(twice,'POST','/api/fiiu/files').length,1,'one upload for the photo chosen twice');
 revision=4;await twice.tickTimers();assert.ok(row(twice,M3),'the delivered copy shows');
 assert.equal(failed(twice),undefined,'and settles the attempt');assert.equal(store.items.has(UNSENT_KEY),false,'which is no longer kept as unsent');
});

test('#17: swapping to another question from deep in a long chat shows the new question, not the middle of its conversation; a swap from the top moves nothing',async()=>{
 const closedQ=question({id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null,createdAt:'2026-10-21T13:00:00.000Z'});
 const routes={...SESSION_ROUTES,['GET '+LIST]:{activity:ACTIVITY,questions:[closedQ,question()]},['GET /api/fiiu/questions/'+Q2]:thread({question:{id:Q2,status:'closed',body:'¿Primera pregunta?',talk:null},me:{canPost:false},messages:[message(M3,{body:'Respuesta cerrada'})]})};
 const h=await page(routes,{search:'?a=day1-am&q='+Q2});
 assert.equal(h.root.querySelector('.f-talk-head').scrolls,undefined,'arriving leaves the page at the top');
 // At the end of the closed chat, its question 12,000 px above the screen.
 const scroller={scrollHeight:13000,scrollTop:12000,clientHeight:800};h.ctx.document.scrollingElement=scroller;h.root.querySelector('.f-talk-head').getBoundingClientRect=()=>({top:-11300,bottom:-11000});
 tap(key(qa(h),'talkNextOpen'));await flush();
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Qué te llevas de esta mañana?');
 assert.equal(JSON.stringify(h.root.querySelector('.f-talk-head').scrolls),JSON.stringify([{block:'start',behavior:'instant'}]),'the new question is brought into view, at once');
 // A pick made at the top, with the question on screen, leaves the page where it is.
 h.root.querySelector('.f-talk-head').getBoundingClientRect=()=>({top:420,bottom:700});scroller.scrollTop=0;
 tap(picks(h).find(a=>a.dataset.qid===Q2));await flush();
 assert.equal(qa(h).querySelector('.f-talk-question').textContent,'¿Primera pregunta?');assert.equal(h.root.querySelector('.f-talk-head').scrolls,undefined);
});

test('#1: a reader past the end, on the footer, stays there when the toolbar hides and the screen grows; a reader at the end still follows it',async()=>{
 const h=await page(),scroller=follow(h,()=>0),fire=type=>Promise.all((h.windowListeners[type]||[]).map(listener=>listener({type})));
 // The conversation ends at 1900 on an 800 px screen; the footer below it takes the page to 2200.
 await scrollTo(h,scroller,2200);scroller.clientHeight=856;await fire('resize');assert.equal(scroller.scrollTop,2200,'the footer stays on screen');
 scroller.clientHeight=800;await scrollTo(h,scroller,1900);scroller.clientHeight=856;await fire('resize');assert.equal(scroller.scrollTop,1844,'at the end, the end is kept');
});

test('the links that leave a session for the registration remember its address, question included, for the way back after registering',async()=>{
 const refusal={status:403,data:{error:'festival registration required',code:'not_registered'}},carla=mine({user:{id:'u-carla',name:'Carla',email:'carla@example.org'},registration:null,attendance:[]});
 // General has no programme entry to tick: Inscríbete opens the form, and the way back is still kept.
 const store=memoryStore(),general=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':carla,['GET '+GENERAL_LIST]:refusal,['GET /api/fiiu/questions/'+Q]:refusal,'POST /api/auth/logout':{ok:true}},{search:'?a=general&q='+Q,context:{sessionStorage:store}});
 const register=key(qa(general),'register');assert.equal(register.href,'fiiu.html#registration');assert.equal(store.items.has('nodal.fiiuReturn'),false,'nothing kept before a link is followed');
 register.listeners.click({button:0});assert.equal(store.items.get('nodal.fiiuReturn'),'/fiiu-session.html?a=general&q='+Q);
 // Using another account goes through the sign-in and back: kept too.
 store.items.clear();await key(qa(general),'talkOtherAccount').listeners.click();await flush();assert.equal(store.items.get('nodal.fiiuReturn'),'/fiiu-session.html?a=general&q='+Q);
 // "Add to my registration" under the header of a session not in the plan.
 const added=memoryStore(),other=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':mine({registration:{id:'r1',version:1,answers:{activities:['day2-am'],externalActivities:[]},labStatus:'none'},attendance:[]})},{search:'?a=day1-am&q='+Q,context:{sessionStorage:added}});
 key(sessionHead(other),'addToRegistration').listeners.click({button:0});assert.equal(added.items.get('nodal.fiiuReturn'),'/fiiu-session.html?a=day1-am&q='+Q);
 // Storage blocked: the link still goes, without a way back.
 const blocked={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');},removeItem(){throw new Error('blocked');}};
 const locked=await page({...SESSION_ROUTES,'GET /api/fiiu/registration':carla,['GET '+LIST]:refusal},{search:'?a=day1-am',context:{sessionStorage:blocked}});
 assert.doesNotThrow(()=>key(qa(locked),'register').listeners.click({button:0}));
});

test('#7: after a rebuild whose newest page holds only part of what arrived, the announcement counts every new answer, not just the page',async()=>{
 const newer=[0,1,2,3,4].map(i=>message('50000000-0000-4000-8000-00000000001'+i,{author:'Beto Q.',body:'Mientras no mirabas '+i,createdAt:`2026-10-21T15:1${i}:00.000Z`,seq:300+i}));
 let loads=0;
 const h=await page({['GET /api/fiiu/questions/'+Q]:()=>loads++?thread({revision:400,before:'cursor-1',question:{messageCount:212,revision:400},messages:newer}):thread(),
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',400,'open']]},['GET '+MESSAGES+'?since=3']:{reset:true,revision:400}});
 const away=follow(h,()=>0);await scrollTo(h,away,1900);await scrollTo(h,away,900);
 await h.visible(false);await h.visible(true);await flush();
 assert.equal(rows(h).length,5);assert.equal(h.root.querySelector('.f-talk-new').hidden,false);
 assert.equal(h.root.querySelector('.f-talk-live').textContent,'210 new answers','210 arrived, though the page loaded 5');
 // A rebuild whose page reaches back to what the reader had counts the rows themselves.
 let again=0;const whole=await page({['GET /api/fiiu/questions/'+Q]:()=>again++?thread({revision:400,before:'cursor-1',question:{messageCount:9,revision:400},messages:[message(M2,{seq:2,createdAt:'2026-10-21T14:07:00.000Z'}),...newer.slice(0,3)]}):thread(),
  'GET /api/fiiu/pulse':{questions:[[Q,'day1-am',400,'open']]},['GET '+MESSAGES+'?since=3']:{reset:true,revision:400}});
 const up=follow(whole,()=>0);await scrollTo(whole,up,1900);await scrollTo(whole,up,900);await whole.visible(false);await whole.visible(true);await flush();
 assert.equal(whole.root.querySelector('.f-talk-live').textContent,'3 new answers');
});
