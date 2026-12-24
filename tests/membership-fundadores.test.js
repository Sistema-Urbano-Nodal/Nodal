import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createApp as createProductionApp, publicBillingConfig, staticSourcePath } from '../server/server.js';
import { createDatabase, createUser, deleteUserById } from '../server/db.js';
import { createSession } from '../server/auth.js';
import { createRepository } from '../server/repository.js';
import { createSupabaseRepository } from '../server/supabase.js';
import { FIIU_COURSE_PERK } from '../server/course-perks.js';
import { FUNDADORES_2027 } from '../server/membership-offer.js';
import { createFounderAdmissions, hashInvitation } from '../server/founder-admissions.js';
import { createTrainingStore } from '../server/training-store.js';

/* The Founder Membership 2027 (docs/superpowers/specs/2026-12-01-nodal-fundadores-design.md). Every app here gets its own
   billing settings and clock: Vercel runs the suite with the production environment, and on any date. */
const ROOT = path.resolve(import.meta.dirname, '..');
const ONCE = 'https://link.mercadopago.com.pe/nodal-fundadores';
const TWICE = 'https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id=2c938084fundadores';
const ENABLED = { MERCADOPAGO_CHECKOUT_ENABLED: 'true' };
const ENABLED_WITH_CONTACT = { ...ENABLED, MEMBERSHIP_CONTACT_EMAIL: 'membresias@nodal.example', MEMBERSHIP_COMPLAINTS_URL: 'https://reclamos.example/nodal' };
const OPEN = { MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE, ...ENABLED_WITH_CONTACT };
const BEFORE = Date.parse('2026-12-01T15:00:00.000Z');
const STARTS = Date.parse('2026-12-01T05:00:00.000Z');
const ENDS = Date.parse('2027-01-12T05:00:00.000Z');
const VERSION = 'FUNDADORES-2027-v2';
const OFFER = {
  name: 'Membresía Fundador 2027', version: VERSION, effectiveFrom: '2026-12-01', endsAt: '2027-01-12T05:00:00.000Z',
  earlyAccessUntil: '2027-02-28', membershipFrom: '2027-03-01', membershipTo: '2028-02-29', renewalFrom: '2028-03-01',
  seller: { name: 'Sistema Urbano', ruc: '20605878815', address: 'Calle General Varela 154 A, Miraflores' },
};
const OPTION_ONCE = { id: 'once', amount: 'S/ 499' };
const OPTION_TWICE = { id: 'installments', amount: 'S/ 550', each: 'S/ 275', count: 2, monthsApart: 2 };
const CONTACT_VIEW = { email: 'membresias@nodal.example', complaintsUrl: 'https://reclamos.example/nodal' };
const closed = (state, contact = null) => ({ checkout: false, state, offer: OFFER, options: [], contact });

const accounts = new Map();
function memberCookie(t, db, user) {
  const cookie = createSession(db, user.id).cookie.split(';')[0];
  accounts.set(cookie, user.id);
  t.after(() => accounts.delete(cookie));
  return cookie;
}
function seedAdmission(db,user) {
  db.prepare("INSERT INTO founder_admissions(id,email,status,claimed_by,created_at) VALUES(?,?,'approved',?,?)").run(user.id,user.email,user.id,new Date(BEFORE).toISOString());
}
async function boot(t, { billingEnv = OPEN, now = () => BEFORE, pilotMode = false, admitted = true, verifiedMembershipEmail, ...options } = {}) {
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const repository=createRepository({db});
  if (verifiedMembershipEmail) repository.verifiedMembershipEmail=verifiedMembershipEmail;
  const server = createProductionApp({ db, repository, billingEnv, now, pilotMode, enrollmentOpen: true, citySearch: { search: async () => ({ cities: [] }) }, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const member = (fullName = 'Ana Fundadora', email = 'ana@example.test', role = 'member') => {
    const user = createUser(db, { fullName, email, passwordHash: 'unused', role });
    if (admitted) seedAdmission(db,user);
    return { user, cookie: memberCookie(t, db, user) };
  };
  return { db, base, member, repository };
}
const valid = (option = 'once') => ({ option, version: VERSION, accept: { terms: true, payment: true, renewal: true } });
const accept = (base, cookie, body, headers = {}) => fetch(`${base}/api/membership/acceptances`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers },
  body: JSON.stringify({ expectedAccountId: accounts.get(cookie), ...body }),
});
const rows = (db) => db.prepare('SELECT * FROM membership_acceptances ORDER BY accepted_at ASC, rowid ASC').all().map((row) => ({ ...row }));

test('paused enrollment redirects old checkout links before sign-in and discards provider and application details', async t => {
  const {base, member} = await boot(t, {enrollmentOpen: false});
  const {cookie} = member();
  for (const [path, method, headers, location] of [
    ['/payments.html?apply=1&lang=pt&access_token=secret', 'GET', {}, '/fundadores.html?lang=pt#'],
    ['/pay%6Dents.html?lang=es&status=approved', 'HEAD', {Cookie: cookie}, '/fundadores.html?lang=es#'],
    ['/payments.html?checkout=success&lang=other', 'GET', {Cookie: cookie}, '/fundadores.html#'],
  ]) {
    const response = await fetch(base + path, {method, headers, redirect: 'manual'});
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), location);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

test('paused enrollment overrides configured sales and preserves existing invitations, memberships and records', async t => {
  const {base, db, member, repository} = await boot(t, {enrollmentOpen: false, admitted: false});
  const applicant = member();
  const invited = member('Invited', 'invited@example.test');
  const eligible = member('Eligible', 'eligible@example.test');
  const founder = member('Founder', 'founder@example.test');
  const pending = member('Pending', 'pending@example.test');
  const staff = member('Organizer', 'staff@example.test', 'admin');
  const code = 'A'.repeat(32);
  await repository.admissions.invite(invited.user.email, hashInvitation(code), new Date(BEFORE).toISOString());
  await repository.admissions.apply(pending.user.id, pending.user.email, 'Existing application', new Date(BEFORE).toISOString());
  seedAdmission(db, eligible.user);
  seedAdmission(db, founder.user);
  await createTrainingStore({db}).setMemberTerm(founder.user.id, 'active', BEFORE, VERSION);
  const admission = async ({cookie}, body) => fetch(base + '/api/membership/admission', {
    method: body ? 'POST' : 'GET', headers: {Cookie: cookie, Origin: base, 'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  const config = await fetch(base + '/api/billing/config');
  assert.deepEqual(await config.json(), {checkout: false, state: 'soon', paused: true, offer: null, options: [], contact: null});
  assert.equal((await (await admission(applicant)).json()).open, false);
  assert.deepEqual(await (await admission(founder)).json(), {open: false, eligible: false, activeMembership: true, application: null});
  for (const response of [
    await admission(applicant, {action: 'apply', reason: 'Urban planning'}),
    await admission(invited, {action: 'verify', code}),
    await accept(base, eligible.cookie, valid()),
    await accept(base, eligible.cookie, valid('installments')),
  ]) {
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {code: 'membership_unavailable'});
  }
  assert.equal(await repository.admissions.application(applicant.user.id), undefined);
  assert.equal(db.prepare('SELECT code_hash FROM founder_admissions WHERE email=?').get(invited.user.email).code_hash, hashInvitation(code));
  assert.deepEqual(rows(db), []);
  const desk = await fetch(base + '/api/admin/membership/admissions', {headers: {Cookie: staff.cookie}});
  assert.equal(desk.status, 200);
  assert.deepEqual((await desk.json()).applications.map(row => row.email), [pending.user.email]);
});

test('Founder admission binds a reviewed application or a one-time invitation to the account before checkout', async t => {
  let at=BEFORE;
  const verified=new Map();
  const {db,base,member}=await boot(t,{admitted:false,now:()=>at,verifiedMembershipEmail:id=>verified.get(id) ?? null});
  const ana=member(), guest=member('Guest','guest@example.test'), third=member('Third','third@example.test');
  const staff=member('Organizer','staff@example.test','admin');
  const route='/api/membership/admission', desk='/api/admin/membership/admissions';
  const call=async(path,who,body,origin=base)=>{
    if (body && path === '/api/membership/acceptances') body = { expectedAccountId: who.user.id, ...body };
    const res=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,...(who?{Cookie:who.cookie}:{}),'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
    return [res.status,await res.json()];
  };
  assert.equal((await call(route,null))[0],401);
  assert.equal((await call(desk,ana))[0],403);
  assert.equal((await call(route,ana,{action:'apply',reason:'Urban mobility'},'https://wrong.example'))[0],403);
  assert.equal((await call('/api/membership/acceptances',ana,valid()))[0],403);
  assert.equal(rows(db).length,0);
  assert.deepEqual(await call(route,ana),[200,{open:true,eligible:false,application:null}]);
  assert.deepEqual(await call(route,ana,{action:'apply',reason:'  Urban mobility  ',email:guest.user.email}),[200,{status:'pending'}]);
  assert.deepEqual(await call(route,ana,{action:'apply',reason:'Second submission'}),[200,{status:'pending'}]);
  const [application]=(await call(desk,staff))[1].applications;
  assert.equal(application.email,ana.user.email);
  assert.equal(application.reason,'Urban mobility');
  const [,approval]=await call(desk,staff,{action:'approve',id:application.id});
  assert.match(approval.code,/^[A-F0-9]{32}$/);
  assert.equal(db.prepare('SELECT length(code_hash) AS n FROM founder_admissions').get().n,64);
  assert.deepEqual(await call(route,ana),[200,{open:true,eligible:false,application:'approved'}]);
  assert.equal((await call(desk,staff,{action:'decline',id:application.id}))[0],409);
  assert.equal((await call(route,ana,{action:'verify',email:ana.user.email}))[0],403,'the address supplied in the request cannot verify itself');
  verified.set(ana.user.id,ana.user.email);
  assert.deepEqual(await call(route,ana,{action:'verify'}),[200,{eligible:true}]);
  assert.equal(db.prepare('SELECT code_hash FROM founder_admissions WHERE id=?').get(application.id).code_hash,null);
  assert.equal((await call(route,guest,{action:'verify',code:approval.code}))[0],403);
  assert.equal((await call('/api/membership/acceptances',ana,{...valid(),version:'FUNDADORES-2027-v1'}))[0],409);
  const [accepted,receipt]=await call('/api/membership/acceptances',ana,valid());
  assert.equal(accepted,201);assert.equal(receipt.url,ONCE);
  assert.equal(rows(db)[0].terms_version,VERSION);
  assert.equal(db.prepare('SELECT founder_since FROM users WHERE id=?').get(ana.user.id).founder_since,null);
  const [,invite]=await call(desk,staff,{action:'invite',email:'invited@example.test'});
  assert.match(invite.code,/^[A-F0-9]{32}$/);
  const verify=who=>call(route,who,{action:'verify',code:invite.code.toLowerCase()});
  const race=await Promise.all([verify(guest),verify(third)]);
  assert.deepEqual(race.map(([status])=>status).sort(),[200,403]);
  const [winner,loser]=race[0][0]===200?[guest,third]:[third,guest];
  assert.deepEqual(await verify(winner),[200,{eligible:true}]);
  assert.equal((await verify(loser))[0],403);
  assert.deepEqual(await call(route,loser,{action:'apply',reason:'Learning network'}),[200,{status:'pending'}]);
  const waiting=(await call(desk,staff))[1].applications[0];
  assert.deepEqual(await call(desk,staff,{action:'decline',id:waiting.id}),[200,{status:'declined'}]);
  assert.equal((await call(route,loser))[1].application,'declined');
  assert.equal((await call(route,loser,{action:'apply',reason:'Again'}))[1].status,'declined');
  at=ENDS;
  assert.equal((await call(route,ana))[1].open,false);
  assert.equal((await call(desk,staff,{action:'invite',email:'late@example.test'}))[0],410);
});

test('an active 2027 term prevents another checkout including after the offer closes and for legacy members without an invitation', async t => {
  let at = BEFORE;
  const {db, base, member, repository} = await boot(t, {admitted:false, now:() => at});
  const legacy = member('Legacy Founder', 'legacy@example.test');
  const current = member('Invited Founder', 'invited@example.test');
  seedAdmission(db, current.user);
  const training = createTrainingStore({db});
  const admission = async cookie => {
    const response = await fetch(base + '/api/membership/admission', {headers:{Cookie:cookie}});
    assert.equal(response.status, 200);
    return response.json();
  };

  await repository.grantFounder(current.user.id, new Date(at).toISOString());
  assert.deepEqual(await admission(current.cookie), {open:true, eligible:true, application:null});
  const first = await accept(base, current.cookie, valid());
  assert.equal(first.status, 201, 'a badge alone permits checkout');
  assert.deepEqual(await admission(current.cookie), {open:true, eligible:true, application:null}, 'accepting terms is not active membership');
  const original = rows(db);
  await training.setMemberTerm(legacy.user.id, 'active', at, 'FUNDADORES-2027-v1');
  await training.setMemberTerm(current.user.id, 'active', at, VERSION);
  for (const instant of [BEFORE, ENDS]) {
    at = instant;
    for (const {cookie} of [legacy, current]) {
      assert.deepEqual(await admission(cookie), {open:at < ENDS, eligible:false, activeMembership:true, application:null});
      for (const option of ['once', 'installments']) {
        const answer = await accept(base, cookie, valid(option));
        assert.equal(answer.status, 409);
        assert.deepEqual(await answer.json(), {code:'membership_active'});
      }
    }
  }
  assert.deepEqual(rows(db), original, 'the existing consent remains intact and no new acceptance was recorded');
});

test('member admission and checkout remain unavailable when the reconciled term cannot be read', async t => {
  const failing = {getTerm:async () => { throw Object.assign(new Error('term lookup failed'), {status:404}); }};
  for (const trainingStore of [failing, null]) {
    const {db, base, member} = await boot(t, {trainingStore});
    const {cookie} = member();
    const admission = await fetch(base + '/api/membership/admission', {headers:{Cookie:cookie}});
    assert.equal(admission.status, 503);
    assert.deepEqual(await admission.json(), {code:'admission_unavailable'});
    const purchase = await accept(base, cookie, valid());
    assert.equal(purchase.status, 503);
    assert.deepEqual(await purchase.json(), {code:'membership_unavailable'});
    assert.deepEqual(rows(db), []);
  }
});

test('the desk re-invites an unclaimed email: a decline is undone and a lost code replaced, a claimed invitation stays as it is', async t => {
  const verified=new Map();
  const {db,base,member}=await boot(t,{admitted:false,verifiedMembershipEmail:id=>verified.get(id) ?? null});
  const ana=member(), guest=member('Guest','guest@example.test'), third=member('Third','third@example.test');
  const staff=member('Organizer','staff@example.test','admin');
  const route='/api/membership/admission', desk='/api/admin/membership/admissions';
  const call=async(path,who,body)=>{
    const res=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:base,Cookie:who.cookie,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return [res.status,await res.json()];
  };
  await call(route,ana,{action:'apply',reason:'Urban mobility'});
  const [application]=(await call(desk,staff))[1].applications;
  assert.deepEqual(await call(desk,staff,{action:'decline',id:application.id}),[200,{status:'declined'}]);
  const [status,undo]=await call(desk,staff,{action:'invite',email:' ANA@example.test '});
  assert.equal(status,200);assert.deepEqual(Object.keys(undo).sort(),['code','email','status']);
  assert.equal(undo.status,'approved');assert.equal(undo.email,ana.user.email);assert.match(undo.code,/^[A-F0-9]{32}$/);
  assert.deepEqual(await call(route,ana),[200,{open:true,eligible:false,application:'approved'}]);
  assert.equal((await call(route,guest,{action:'verify',code:undo.code}))[0],403,'the applicant\'s code is still theirs alone');
  verified.set(ana.user.id,ana.user.email);
  assert.deepEqual(await call(route,ana,{action:'verify'}),[200,{eligible:true}]);
  const [,lost]=await call(desk,staff,{action:'invite',email:'lost@example.test'});
  const [again,replaced]=await call(desk,staff,{action:'invite',email:'lost@example.test'});
  assert.equal(again,200);assert.equal(replaced.status,'approved');assert.notEqual(replaced.code,lost.code);
  assert.equal((await call(route,guest,{action:'verify',code:lost.code}))[0],403,'the lost code stops working');
  assert.deepEqual(await call(route,guest,{action:'verify',code:replaced.code}),[200,{eligible:true}]);
  for (const email of ['lost@example.test',ana.user.email]) {
    const before=db.prepare('SELECT status,code_hash,claimed_by FROM founder_admissions WHERE email=?').get(email);
    assert.deepEqual(await call(desk,staff,{action:'invite',email}),[409,{code:'admission_conflict'}],email);
    assert.deepEqual(db.prepare('SELECT status,code_hash,claimed_by FROM founder_admissions WHERE email=?').get(email),before,email);
  }
  assert.equal((await call(route,third,{action:'verify',code:replaced.code}))[0],403);
});

/* A PostgREST stand-in for founder_admissions: the UNIQUE columns, eq/is.null filters and the or() the claim sends. */
function admissionsPostgrest() {
  const rows=[], patches=[], unique=['id','email','applicant_id','claimed_by','code_hash'];
  const leaf=(row,key,expr)=>expr==='is.null'?row[key]==null:expr.startsWith('eq.')?row[key]!=null&&String(row[key])===expr.slice(3):assert.fail('unsupported '+expr);
  const matches=(row,query)=>Object.entries(query).every(([key,expr])=>['select','order','limit'].includes(key)||
    (key==='or'?expr.slice(1,-1).split(',').some(part=>{const [k,...e]=part.split('.');return leaf(row,k,e.join('.'));}):leaf(row,key,expr)));
  const clash=(row,others)=>unique.some(key=>row[key]!=null&&others.some(other=>other[key]===row[key]));
  const pick=(row,select)=>Object.fromEntries(select.split(',').map(key=>[key,row[key] ?? null]));
  const duplicate=()=>Object.assign(Error('duplicate key value violates unique constraint'),{code:'23505'});
  return {rows,patches,admin:{async rest(table,{method='GET',query={},body}={}) {
    assert.equal(table,'founder_admissions');
    if (method==='GET') return rows.filter(row=>matches(row,query)).slice(0,query.limit ?? Infinity).map(row=>pick(row,query.select));
    if (method==='POST') { if (clash(body,rows)) throw duplicate(); rows.push({...body}); return [pick(body,query.select)]; }
    assert.equal(method,'PATCH');patches.push({query,body});
    const hit=rows.filter(row=>matches(row,query));
    for (const row of hit) { const next={...row,...body}; if (clash(next,rows.filter(other=>other!==row))) throw duplicate(); Object.assign(row,next); }
    return hit.map(row=>pick(row,query.select));
  }}};
}
test('re-inviting works the same on SQLite and through PostgREST: only an unclaimed row is re-issued, with the new code alone', async t => {
  const db=createDatabase({filename:':memory:'});t.after(()=>db.close());
  const user=createUser(db,{fullName:'Ana',email:'ana@example.test',passwordHash:'unused'}), other=createUser(db,{fullName:'Bea',email:'bea@example.test',passwordHash:'unused'});
  const fake=admissionsPostgrest();
  for (const store of [createFounderAdmissions({db}),createFounderAdmissions({admin:fake.admin})]) {
    const at='2026-12-02T15:00:00.000Z';
    const applied=await store.apply(user.id,'ana@example.test','Urban mobility',at);
    assert.equal((await store.review(applied.id,'declined',null)).status,'declined');
    const undone=await store.invite('ana@example.test',hashInvitation('A'.repeat(32)),at);
    assert.equal(undone.status,'approved');assert.equal(undone.email,'ana@example.test');
    assert.equal((await store.application(user.id)).status,'approved');
    const first=await store.invite('lost@example.test',hashInvitation('B'.repeat(32)),at);
    const second=await store.invite('lost@example.test',hashInvitation('C'.repeat(32)),at);
    assert.equal(second.id,first.id);assert.equal(second.status,'approved');
    assert.equal(await store.claim(other.id,{codeHash:hashInvitation('B'.repeat(32))}),false,'the replaced code is refused');
    assert.equal(await store.claim(other.id,{codeHash:hashInvitation('C'.repeat(32))}),true);
    assert.ok(!await store.invite('lost@example.test',hashInvitation('D'.repeat(32)),at),'a claimed invitation is not re-issued');
    assert.equal((await store.claimed(other.id)).email,'lost@example.test');
    assert.equal(await store.claim(user.id,{verifiedEmail:'ana@example.test'}),true);
  }
  assert.equal(fake.rows.find(row=>row.email==='lost@example.test').code_hash,null);
  // One conditional PATCH, so a claim landing between the desk's two requests is never overwritten.
  const reissues=fake.patches.filter(({query,body})=>query.email&&!('claimed_by' in body));
  assert.equal(reissues.length,3);
  for (const {query,body} of reissues) {assert.equal(query.claimed_by,'is.null');assert.deepEqual(Object.keys(body).sort(),['code_hash','status']);}
});
test('the offer in code is the terms version FUNDADORES-2027-v2, frozen', () => {
  assert.equal(FUNDADORES_2027.version, VERSION);
  assert.equal(FUNDADORES_2027.endsAt, '2027-01-12T05:00:00.000Z', '11 Jan 2027, 23:59:59 in Lima is the last moment');
  assert.equal(FUNDADORES_2027.effectiveFromAt, `${FUNDADORES_2027.effectiveFrom}T05:00:00.000Z`, '00:00 in Lima on the day the terms take effect');
  assert.deepEqual(FUNDADORES_2027.options, { once: { amount: 'S/ 499' }, installments: { each: 'S/ 275', total: 'S/ 550', count: 2, monthsApart: 2 } });
  assert.deepEqual(FUNDADORES_2027.seller, OFFER.seller);
  for (const value of [FUNDADORES_2027, FUNDADORES_2027.options, FUNDADORES_2027.options.once, FUNDADORES_2027.options.installments, FUNDADORES_2027.seller]) assert.ok(Object.isFrozen(value));
});

test('billing config is open, with the offer and both options but never a link, only before endsAt with both links and the contact set', async (t) => {
  const open = { checkout: true, state: 'open', offer: OFFER, options: [OPTION_ONCE, OPTION_TWICE], contact: CONTACT_VIEW };
  assert.deepEqual(publicBillingConfig(OPEN, BEFORE), open);
  assert.deepEqual(publicBillingConfig(OPEN, ENDS - 1), open, 'the last millisecond of 31 Dec 2026 in Lima');
  for (const pilotMode of [true, false]) {
    const { base } = await boot(t, { pilotMode });
    const res = await fetch(`${base}/api/billing/config`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), open, `pilot ${pilotMode}`);
    assert.doesNotMatch(text, /mercadopago\.com\.pe|preapproval_plan_id|"url"/, 'the links come only from an acceptance');
  }
  // Either option alone is offered by itself, with its own amounts.
  assert.deepEqual(publicBillingConfig({ MERCADOPAGO_LINK_ANNUAL: ONCE, ...ENABLED_WITH_CONTACT }, BEFORE).options, [OPTION_ONCE]);
  const twice = publicBillingConfig({ MERCADOPAGO_LINK_INSTALLMENTS: TWICE, ...ENABLED_WITH_CONTACT }, BEFORE);
  assert.deepEqual([twice.state, twice.options], ['open', [OPTION_TWICE]]);
  // The amounts come from the terms version: the old price labels change nothing.
  assert.deepEqual(publicBillingConfig({ ...OPEN, SUBSCRIPTION_PRICE_ANNUAL_LABEL: 'S/ 240', SUBSCRIPTION_PRICE_INSTALLMENTS_LABEL: '2 × S/ 120', SUBSCRIPTION_ANNUAL_PERIOD: '/ year' }, BEFORE), open);
});

test('checkout remains paused with both links configured until explicitly enabled', async (t) => {
  const billingEnv = { ...OPEN };
  delete billingEnv.MERCADOPAGO_CHECKOUT_ENABLED;
  const { db, base, member } = await boot(t, { billingEnv, pilotMode: true });
  const { cookie } = member();
  for (const value of [undefined, 'false', '1', 'TRUE']) {
    if (value !== undefined) billingEnv.MERCADOPAGO_CHECKOUT_ENABLED = value;
    const res = await fetch(base + '/api/billing/config');
    assert.deepEqual(await res.json(), { ...closed('soon', CONTACT_VIEW), paused: true });
    for (const option of ['once', 'installments']) {
      const denied = await accept(base, cookie, valid(option));
      assert.equal(denied.status, 503);
      assert.deepEqual(await denied.json(), { code: 'membership_unavailable' });
    }
    assert.deepEqual(rows(db), []);
  }
  const page = await fetch(base + '/payments.html', { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="payClosed"/);
  billingEnv.MERCADOPAGO_CHECKOUT_ENABLED = 'true';
  for (const [option, url] of [['once', ONCE], ['installments', TWICE]]) {
    const allowed = await accept(base, cookie, valid(option));
    assert.equal(allowed.status, 201);
    assert.equal((await allowed.json()).url, url);
  }
});

test('billing config stays "soon" until an option and the contact email are set; the Libro de Reclamaciones link is optional', () => {
  assert.deepEqual(publicBillingConfig(ENABLED, BEFORE), closed('soon'), 'nothing configured');
  assert.deepEqual(publicBillingConfig({ ...ENABLED, MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE }, BEFORE), closed('soon'), 'links without a contact');
  // 21 Oct 2026, the user's decision: sales open with the contact email alone until Sistema Urbano's book exists.
  const withoutBook = publicBillingConfig({ ...OPEN, MEMBERSHIP_COMPLAINTS_URL: '' }, BEFORE);
  assert.equal(withoutBook.state, 'open', 'no complaints book yet');assert.equal(withoutBook.checkout, true);
  assert.deepEqual(withoutBook.contact, { email: CONTACT_VIEW.email, complaintsUrl: null });
  assert.deepEqual(publicBillingConfig({ ...OPEN, MEMBERSHIP_CONTACT_EMAIL: '  ' }, BEFORE), closed('soon',{...CONTACT_VIEW,email:null}), 'no contact email');
  assert.deepEqual(publicBillingConfig(ENABLED_WITH_CONTACT, BEFORE), closed('soon', CONTACT_VIEW), 'a contact without links');
  assert.deepEqual(publicBillingConfig({ ...ENABLED_WITH_CONTACT, MERCADOPAGO_LINK_ANNUAL: 'https://evil.example/pay', MERCADOPAGO_LINK_INSTALLMENTS: 'http://link.mercadopago.com.pe/x' }, BEFORE), closed('soon', CONTACT_VIEW), 'only bad links');
  // The default clock is the real one.
  assert.equal(publicBillingConfig({}).offer.version, VERSION);
});

test('billing config stays "soon" before the terms take effect (21 Oct 2026, 00:00 Lima), whatever is configured', () => {
  assert.deepEqual(publicBillingConfig(OPEN, STARTS - 1), closed('soon', CONTACT_VIEW), 'the last millisecond of 20 Oct 2026 in Lima');
  assert.deepEqual(publicBillingConfig(OPEN, Date.parse('2026-11-30T15:00:00.000Z')), closed('soon', CONTACT_VIEW), 'the day before');
  assert.equal(publicBillingConfig(OPEN, STARTS).state, 'open', 'exactly when the terms take effect');
});

test('billing config says "ended" from endsAt on, whatever is configured, and offers nothing', () => {
  assert.deepEqual(publicBillingConfig(OPEN, ENDS), closed('ended', CONTACT_VIEW), 'exactly at endsAt');
  assert.deepEqual(publicBillingConfig(OPEN, ENDS + 86400000), closed('ended', CONTACT_VIEW), 'the day after');
  assert.deepEqual(publicBillingConfig(ENABLED, ENDS), closed('ended'), 'nothing configured');
  assert.deepEqual(publicBillingConfig({ ...ENABLED, MERCADOPAGO_LINK_ANNUAL: ONCE }, ENDS), closed('ended'), 'a link without a contact');
});

test('only distinct checkout destinations for the advertised payment terms can receive an acceptance', async (t) => {
  const billingEnv = { ...OPEN };
  const { db, base, member } = await boot(t, { billingEnv });
  const { cookie } = member();
  for (const [once, installments] of [
    [ONCE, ONCE + '#details'],
    [ONCE, ONCE + '/?utm_source=mail'],
    ['https://mpago.la/nodal?utm_source=web', 'https://mpago.la/nodal?utm_source=mobile'],
    [TWICE, TWICE],
    [TWICE, ONCE],
    [ONCE + '?preapproval_plan_id=wrong', TWICE + '%20invalid'],
    ['https://mpago.la/', 'https://www.mercadopago.com.pe/'],
    ['https://mpago.la:8443/plan', 'https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id='],
    [TWICE, 'https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id=a&preapproval_plan_id=b'],
  ]) {
    billingEnv.MERCADOPAGO_LINK_ANNUAL = once;
    billingEnv.MERCADOPAGO_LINK_INSTALLMENTS = installments;
    assert.deepEqual(await (await fetch(base + '/api/billing/config')).json(), closed('soon', CONTACT_VIEW));
    for (const option of ['once', 'installments']) {
      const denied = await accept(base, cookie, valid(option));
      assert.equal(denied.status, 503);
      assert.deepEqual(await denied.json(), { code: 'membership_unavailable' });
    }
  }
  assert.deepEqual(rows(db), []);
  billingEnv.MERCADOPAGO_LINK_ANNUAL = ONCE;
  assert.deepEqual(publicBillingConfig(billingEnv, BEFORE).options, [OPTION_ONCE], 'an invalid plan leaves the genuine one-time payment available');
});

test('a stale payment form cannot record an acceptance for a different signed-in member', async t => {
  const { db, base, member } = await boot(t);
  const ana = member(), bea = member('Bea','bea@example.test');
  const body = { ...valid(), expectedAccountId: ana.user.id };
  const missing = await accept(base, ana.cookie, { ...body, expectedAccountId: undefined });
  assert.equal(missing.status, 409);
  assert.deepEqual(await missing.json(), {code:'account_changed'});
  const stale = await accept(base, bea.cookie, body);
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {code:'account_changed'});
  assert.deepEqual(rows(db), []);
  assert.equal((await accept(base, ana.cookie, body)).status, 201);
  assert.equal(rows(db)[0].user_id, ana.user.id);
});

test('active Founders cannot accidentally redeem an outstanding invitation or apply again', async t => {
  const { db, base, member, repository } = await boot(t, {admitted:false});
  const { user, cookie } = member();
  await createTrainingStore({db}).setMemberTerm(user.id, 'active', BEFORE, VERSION);
  const code = 'A'.repeat(32);
  const invite = await repository.admissions.invite('guest@example.test', hashInvitation(code), new Date(BEFORE).toISOString());
  for (const body of [{action:'verify',code}, {action:'apply',reason:'Community'}]) {
    const result = await fetch(base+'/api/membership/admission', {
      method:'POST', headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), {code:'membership_active'});
  }
  assert.equal(db.prepare('SELECT code_hash FROM founder_admissions WHERE id=?').get(invite.id).code_hash, hashInvitation(code));
  assert.equal(await repository.admissions.application(user.id), undefined);
});

test('expiration closes the offer permanently even with checkout paused', async (t) => {
  const billingEnv = { ...OPEN, MERCADOPAGO_CHECKOUT_ENABLED: 'false' };
  let at = ENDS - 1;
  const { db, base, member } = await boot(t, { billingEnv, now: () => at });
  const { cookie } = member();
  assert.equal(publicBillingConfig(billingEnv, at).paused, true);
  at = ENDS;
  assert.deepEqual(await (await fetch(base + '/api/billing/config')).json(), closed('ended', CONTACT_VIEW));
  const answer = await accept(base, cookie, valid());
  assert.equal(answer.status, 410);
  assert.deepEqual(await answer.json(), { code: 'offer_ended' });
  assert.deepEqual(rows(db), []);
});

test('a contact email that is not a plain address keeps the membership closed, a complaints link that is not https is left out, and each is logged once', (t) => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  t.after(() => { console.warn = original; });
  for (const email of ['not-an-email', 'a@b', 'membresias@nodal', 'two@@nodal.example', 'with space@nodal.example', 'x@nodal.example?subject=hi',
    '<membresias@nodal.example>', 'mailto:membresias@nodal.example', 'membresias@nodal.example,other@nodal.example', `${'a'.repeat(250)}@nodal.example`]) {
    assert.deepEqual(publicBillingConfig({ ...OPEN, MEMBERSHIP_CONTACT_EMAIL: email }, BEFORE), closed('soon',{...CONTACT_VIEW,email:null}), email);
  }
  for (const url of ['http://reclamos.example/nodal', 'https://user:pass@reclamos.example/nodal', 'https://user@reclamos.example/nodal', 'javascript:alert(1)',
    'not a url', '//reclamos.example/nodal', 'ftp://reclamos.example/nodal', 'data:text/html,hi']) {
    const config = publicBillingConfig({ ...OPEN, MEMBERSHIP_COMPLAINTS_URL: url }, BEFORE);
    assert.equal(config.state, 'open', url);assert.deepEqual(config.contact, { email: CONTACT_VIEW.email, complaintsUrl: null }, url);
  }
  assert.equal(warnings.filter((w) => w.includes('MEMBERSHIP_CONTACT_EMAIL')).length, 10);
  assert.equal(warnings.filter((w) => w.includes('MEMBERSHIP_COMPLAINTS_URL')).length, 8);
  assert.ok(warnings.every((w) => !w.includes('user:pass') && !w.includes('alert')), 'the value itself is never logged');
  const logged = warnings.length;
  publicBillingConfig({ ...OPEN, MEMBERSHIP_CONTACT_EMAIL: 'not-an-email', MEMBERSHIP_COMPLAINTS_URL: 'not a url' }, BEFORE);
  assert.equal(warnings.length, logged, 'once per value and instance');
  // Surrounding spaces are not a mistake.
  assert.deepEqual(publicBillingConfig({ ...OPEN, MEMBERSHIP_CONTACT_EMAIL: ' membresias@nodal.example ', MEMBERSHIP_COMPLAINTS_URL: ' https://reclamos.example/nodal ' }, BEFORE).contact, CONTACT_VIEW);
  assert.equal(publicBillingConfig({ ...OPEN, MEMBERSHIP_COMPLAINTS_URL: 'https://Reclamos.example/libro?id=7' }, BEFORE).contact.complaintsUrl, 'https://reclamos.example/libro?id=7');
});

test('an acceptance needs a signed-in, same-origin request with exactly true flags for a known, offered option of the current terms', async (t) => {
  const { db, base, member } = await boot(t);
  const { cookie } = member();
  assert.equal((await accept(base, null, valid())).status, 401);
  assert.equal((await accept(base, cookie, valid(), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await accept(base, cookie, valid(), { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const invalid = [
    { ...valid(), option: 'yearly' }, { ...valid(), option: 'toString' }, { ...valid(), option: '__proto__' }, { ...valid(), option: ['once'] }, { version: VERSION, accept: valid().accept },
    { ...valid(), accept: undefined }, { ...valid(), accept: null }, { ...valid(), accept: [true, true, true] }, { ...valid(), accept: true },
    { ...valid(), accept: { terms: 'true', payment: true, renewal: true } }, { ...valid(), accept: { terms: true, payment: 1, renewal: true } },
    { ...valid(), accept: { terms: true, payment: true, renewal: false } }, { ...valid(), accept: { terms: true, payment: true } },
  ];
  for (const body of invalid) {
    const res = await accept(base, cookie, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(await res.json(), { code: 'acceptance_invalid' });
  }
  for (const version of ['FUNDADORES-2027-v0', 'fundadores-2027-v2','FUNDADORES-2027-v1', '', undefined, 1]) {
    const res = await accept(base, cookie, { ...valid(), version });
    assert.equal(res.status, 409, String(version));
    assert.deepEqual(await res.json(), { code: 'terms_changed', version: VERSION });
  }
  assert.deepEqual(rows(db), [], 'a refusal stores nothing');
});

test('an acceptance is refused with 410 from endsAt on and with 503 while its option or the contact is missing', async (t) => {
  const ended = await boot(t, { now: () => ENDS });
  const res = await accept(ended.base, ended.member().cookie, valid());
  assert.equal(res.status, 410);
  assert.deepEqual(await res.json(), { code: 'offer_ended' });
  const onlyOnce = await boot(t, { billingEnv: { MERCADOPAGO_LINK_ANNUAL: ONCE, ...ENABLED_WITH_CONTACT } });
  const cookie = onlyOnce.member().cookie;
  const unavailable = await accept(onlyOnce.base, cookie, valid('installments'));
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { code: 'membership_unavailable' });
  assert.equal((await accept(onlyOnce.base, cookie, valid('once'))).status, 201);
  // Without the contact email nothing is sold; without the complaints book alone it is (the user's decision, 21 Oct 2026).
  const noContact = await boot(t, { billingEnv: { ...ENABLED, MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE, MEMBERSHIP_COMPLAINTS_URL: ENABLED_WITH_CONTACT.MEMBERSHIP_COMPLAINTS_URL } });
  const missing = await accept(noContact.base, noContact.member().cookie, valid('once'));
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { code: 'membership_unavailable' });
  assert.deepEqual([rows(ended.db), rows(noContact.db)], [[], []]);
  const noBook = await boot(t, { billingEnv: { ...ENABLED, MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE, MEMBERSHIP_CONTACT_EMAIL: ENABLED_WITH_CONTACT.MEMBERSHIP_CONTACT_EMAIL } });
  assert.equal((await accept(noBook.base, noBook.member().cookie, valid('once'))).status, 201);
  // Before the terms take effect nothing can be accepted under them.
  let at = STARTS - 1;
  const early = await boot(t, { now: () => at });
  const earlyCookie = early.member().cookie;
  const tooEarly = await accept(early.base, earlyCookie, valid('once'));
  assert.equal(tooEarly.status, 503);
  assert.deepEqual(await tooEarly.json(), { code: 'membership_unavailable' });
  assert.deepEqual(rows(early.db), []);
  at = STARTS;
  assert.equal((await accept(early.base, earlyCookie, valid('once'))).status, 201);
});

test('acceptances spend the write budget profile saves use, so a loop answers 429', async (t) => {
  const { base, member } = await boot(t);
  const { cookie } = member();
  let limited = null;
  for (let i = 0; i < 400 && !limited; i += 1) {
    const res = await accept(base, cookie, { option: 'nope' });
    if (res.status === 429) limited = res;
    else assert.equal(res.status, 400);
  }
  assert.ok(limited, 'rate limited');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('a member records at most 10 acceptances an hour, so a loop cannot flood the acceptances CSV', async (t) => {
  const { db, base, member } = await boot(t);
  const ana = member('Ana Fundadora', 'ana@example.test'), beatriz = member('Beatriz', 'beatriz@example.test');
  // Refusals store nothing and spend none of it.
  for (let i = 0; i < 5; i += 1) assert.equal((await accept(base, ana.cookie, { ...valid(), version: 'FUNDADORES-2027-v0' })).status, 409);
  for (let i = 0; i < 10; i += 1) assert.equal((await accept(base, ana.cookie, valid(i % 2 ? 'installments' : 'once'))).status, 201, `acceptance ${i + 1}`);
  const limited = await accept(base, ana.cookie, valid('once'));
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { error: 'too many requests' });
  const retryAfter = Number(limited.headers.get('retry-after'));
  assert.ok(retryAfter > 3500 && retryAfter <= 3600, `about an hour, not a minute: ${retryAfter}`);
  assert.equal(rows(db).length, 10, 'the eleventh is not stored');
  assert.equal((await accept(base, beatriz.cookie, valid('once'))).status, 201, 'per member');
});

test('an acceptance stores who accepted what and when, and answers the Mercado Pago link of that option', async (t) => {
  let at = BEFORE;
  const { db, base, member } = await boot(t, { now: () => at });
  const { user, cookie } = member('Ana Fundadora', 'ana@example.test');
  const first = await accept(base, cookie, { ...valid('once'), accept: { terms: true, payment: true, renewal: true, extra: 'ignored' } });
  assert.equal(first.status, 201);
  const once = await first.json();
  assert.equal(once.url, ONCE);
  assert.match(once.acceptance.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(once.acceptance, { id: once.acceptance.id, option: 'once', version: VERSION, acceptedAt: '2026-12-01T15:00:00.000Z' });
  at += 60000;
  const second = await accept(base, cookie, valid('installments'));
  assert.equal(second.status, 201);
  const twice = await second.json();
  assert.equal(twice.url, TWICE);
  assert.equal(twice.acceptance.option, 'installments');
  const authorizations = JSON.stringify({ terms: true, payment: true, renewal: true });
  assert.deepEqual(rows(db), [
    { id: once.acceptance.id, user_id: user.id, email: 'ana@example.test', full_name: 'Ana Fundadora', option: 'once', terms_version: VERSION, amount_text: 'S/ 499', authorizations, accepted_at: '2026-12-01T15:00:00.000Z' },
    { id: twice.acceptance.id, user_id: user.id, email: 'ana@example.test', full_name: 'Ana Fundadora', option: 'installments', terms_version: VERSION, amount_text: '2 × S/ 275 (S/ 550)', authorizations, accepted_at: '2026-12-01T15:01:00.000Z' },
  ]);
});

test('a storage failure is answered 503 and reported; a deliberate refusal is not reported', async (t) => {
  const reports = [];
  const errorReport = { enabled: true, report: async (error, context) => { reports.push({ message: error.message, ...context }); return true; } };
  const db = createDatabase({ filename: ':memory:' });
  t.after(() => db.close());
  const repository = { ...createRepository({ db }), recordMembershipAcceptance: async () => { throw Object.assign(new Error('membership insert failed'), { status: 503, expose: false }); } };
  const server = createProductionApp({ db, repository, billingEnv: { MERCADOPAGO_LINK_ANNUAL: ONCE, ...ENABLED_WITH_CONTACT }, now: () => BEFORE, pilotMode: false, enrollmentOpen: true, errorReport, citySearch: { search: async () => ({ cities: [] }) } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const user = createUser(db, { fullName: 'Ana', email: 'ana@example.test', passwordHash: 'unused' });
  seedAdmission(db,user);
  const cookie = memberCookie(t, db, user);
  assert.equal((await accept(base, cookie, valid('installments'))).status, 503, 'not offered');
  assert.deepEqual(reports, [], 'a closed option is not an error');
  const failed = await accept(base, cookie, valid('once'));
  assert.equal(failed.status, 503);
  const body = await failed.json();
  assert.deepEqual(body, { code: 'membership_unavailable' });
  assert.ok(!('url' in body), 'no link without a record');
  assert.deepEqual(reports, [{ message: 'membership insert failed', method: 'POST', route: '/api/membership/acceptances', status: 503 }]);
  // A failed insert gives its unit of the hourly budget back: the member is asked to try again.
  for (let i = 0; i < 10; i += 1) assert.equal((await accept(base, cookie, valid('once'))).status, 503, `retry ${i + 1}`);
});

test('the acceptances CSV is for platform admins, newest first, with Lima time beside UTC and formulas neutralised', async (t) => {
  let at = BEFORE;
  const { base, member } = await boot(t, { now: () => at });
  const admin = member('Admin Persona', 'admin@example.test', 'admin');
  const plain = member('Beatriz', 'beatriz@example.test');
  const hostile = member('=HYPERLINK("https://evil.example","x")', 'hostile@example.test');
  const late = member('Carla', 'carla@example.test');
  assert.equal((await accept(base, hostile.cookie, valid('once'))).status, 201);
  at += 60000;
  assert.equal((await accept(base, plain.cookie, valid('installments'))).status, 201);
  // 21:10 on 31 Dec 2026 in Lima is already 1 Jan 2027 in UTC: Mercado Pago shows the Lima date.
  at = Date.parse('2027-01-01T02:10:00.000Z');
  assert.equal((await accept(base, late.cookie, valid('once'))).status, 201);
  const csvUrl = `${base}/api/admin/membership/acceptances`;
  assert.equal((await fetch(csvUrl)).status, 401);
  assert.equal((await fetch(csvUrl, { headers: { Cookie: plain.cookie } })).status, 403);
  const res = await fetch(csvUrl, { headers: { Cookie: admin.cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="membresia-fundador-acceptances\.csv"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a byte order mark, so Excel reads it as UTF-8');
  assert.deepEqual(bytes.subarray(3).toString('utf8').split('\r\n'), [
    '"accepted_at","accepted_at_lima","full_name","email","option","amount","terms_version","account_deleted"',
    `"2027-01-01T02:10:00.000Z","2026-12-31 21:10","Carla","carla@example.test","once","S/ 499","${VERSION}",""`,
    `"2026-12-01T15:01:00.000Z","2026-12-01 10:01","Beatriz","beatriz@example.test","installments","2 × S/ 275 (S/ 550)","${VERSION}",""`,
    `"2026-12-01T15:00:00.000Z","2026-12-01 10:00","'=HYPERLINK(""https://evil.example"",""x"")","hostile@example.test","once","S/ 499","${VERSION}",""`,
  ]);
  assert.equal((await fetch(csvUrl, { method: 'POST', headers: { Cookie: admin.cookie, Origin: base } })).status, 404, 'read only');
});

test('a member\'s export includes their acceptances, and deleting the account keeps each record without its user id', async (t) => {
  const { db, base, member } = await boot(t);
  const ana = member('Ana Fundadora', 'ana@example.test');
  const other = member('Otra', 'otra@example.test');
  const { acceptance } = await (await accept(base, ana.cookie, valid('installments'))).json();
  assert.equal((await accept(base, other.cookie, valid('once'))).status, 201);
  const { data } = await (await fetch(`${base}/api/me/export`, { headers: { Cookie: ana.cookie } })).json();
  assert.deepEqual(data.membershipAcceptances, [{
    id: acceptance.id, option: 'installments', termsVersion: VERSION, amountText: '2 × S/ 275 (S/ 550)',
    authorizations: { terms: true, payment: true, renewal: true }, email: 'ana@example.test', fullName: 'Ana Fundadora', acceptedAt: '2026-12-01T15:00:00.000Z',
  }]);
  const deleted = await fetch(`${base}/api/me`, { method: 'DELETE', headers: { Cookie: ana.cookie, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmEmail: 'ana@example.test' }) });
  assert.equal(deleted.status, 200);
  const kept = db.prepare('SELECT user_id, email, full_name, option FROM membership_acceptances WHERE id = ?').get(acceptance.id);
  assert.deepEqual({ ...kept }, { user_id: null, email: 'ana@example.test', full_name: 'Ana Fundadora', option: 'installments' }, 'contract evidence outlives the account');
  assert.equal(deleteUserById(db, other.user.id), true);
  assert.deepEqual(rows(db).map((row) => [row.user_id, row.email]), [[null, 'ana@example.test'], [null, 'otra@example.test']]);
});

/* A Founder member who deletes their account is still charged the second S/ 275 by Mercado Pago, which knows nothing of
   NODAL accounts: the CSV says which acceptances lost their account, so the team can contact the payer (audit 22 Oct). */
test('the acceptances CSV marks the rows whose account was deleted', async (t) => {
  let at = BEFORE;
  const { base, member } = await boot(t, { now: () => at });
  const admin = member('Admin Persona', 'admin@example.test', 'admin');
  const ana = member('Ana Fundadora', 'ana@example.test');
  const kept = member('Beatriz', 'beatriz@example.test');
  assert.equal((await accept(base, ana.cookie, valid('installments'))).status, 201);
  at += 60000;
  assert.equal((await accept(base, kept.cookie, valid('once'))).status, 201);
  const deleted = await fetch(`${base}/api/me`, { method: 'DELETE', headers: { Cookie: ana.cookie, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmEmail: 'ana@example.test' }) });
  assert.equal(deleted.status, 200);
  const text = (await (await fetch(`${base}/api/admin/membership/acceptances`, { headers: { Cookie: admin.cookie } })).text()).replace(/^\uFEFF/, '');
  const [header, ...lines] = text.split('\r\n');
  assert.match(header, /,"account_deleted"$/, 'the last column, so spreadsheets built on the earlier CSV keep their positions');
  assert.deepEqual(lines.map((line) => [line.split(',')[3], line.split(',').at(-1)]), [['"beatriz@example.test"', '""'], ['"ana@example.test"', '"yes"']]);
});

test('a signed-in member can read the payments page at every offer state during the course pilot', async (t) => {
  const billingEnv = { ...ENABLED };
  let at = BEFORE;
  const { base, member } = await boot(t, { billingEnv, now: () => at, pilotMode: true });
  const { cookie } = member();
  const page = () => fetch(`${base}/payments.html`, { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal((await page()).status, 200, 'nothing configured');
  Object.assign(billingEnv, { ...ENABLED, MERCADOPAGO_LINK_ANNUAL: ONCE, MERCADOPAGO_LINK_INSTALLMENTS: TWICE });
  assert.equal((await page()).status, 200, 'links without a contact');
  Object.assign(billingEnv, ENABLED_WITH_CONTACT);
  assert.equal((await page()).status, 200, 'open');
  at = STARTS - 1;
  assert.equal((await page()).status, 200, 'everything set, before the terms take effect');
  at = ENDS;
  assert.equal((await page()).status, 200, 'ended: the page says the offer closed');
  for (const key of Object.keys(billingEnv)) delete billingEnv[key];
  assert.equal((await page()).status, 200, 'ended with nothing configured');
  const outside = await boot(t, { billingEnv: {}, pilotMode: false });
  assert.equal((await fetch(`${outside.base}/payments.html`, { redirect: 'manual', headers: { Cookie: outside.member().cookie } })).status, 200, 'outside the pilot the page is never redirected');
});

test('the public Fundadores terms page, its script and its style are served like the privacy policy', async (t) => {
  assert.equal(staticSourcePath('/terminos-fundadores.html'), path.join(ROOT, 'web', 'pages', 'terminos-fundadores.html'));
  assert.equal(staticSourcePath('/membership-terms.js'), path.join(ROOT, 'web', 'scripts', 'membership-terms.js'));
  assert.equal(staticSourcePath('/terms.css'), path.join(ROOT, 'web', 'styles', 'terms.css'));
  const { base } = await boot(t);
  const res = await fetch(`${base}/terminos-fundadores.html`, { redirect: 'manual' });
  assert.notEqual(res.status, 302, 'signed out, it is never sent to sign-in');
  assert.equal(res.headers.get('location'), null);
});

const SUPABASE_ENV = { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-public-key', SUPABASE_SECRET_KEY: 'test-server-key' };
const USER_ID = '00000000-0000-0000-0000-000000000001';
const ROW = {
  id: '11111111-1111-4111-8111-111111111111', user_id: USER_ID, email: 'ana@example.test', full_name: 'Ana Fundadora', option: 'once',
  terms_version: VERSION, amount_text: 'S/ 499', authorizations: { terms: true, payment: true, renewal: true }, accepted_at: '2026-12-01T15:00:00+00:00',
};
const RECORD = {
  id: ROW.id, userId: USER_ID, email: 'ana@example.test', fullName: 'Ana Fundadora', option: 'once', termsVersion: VERSION,
  amountText: 'S/ 499', authorizations: { terms: true, payment: true, renewal: true }, acceptedAt: '2026-12-01T15:00:00.000Z',
};
function supabaseFake(acceptanceRows = [ROW]) {
  const calls = [];
  const fetchImpl = async (raw, options = {}) => {
    const url = new URL(raw), method = options.method || 'GET';
    calls.push({ url, method, headers: options.headers, body: options.body ? JSON.parse(options.body) : undefined });
    if (url.pathname === '/rest/v1/membership_acceptances' && method === 'POST') return new Response(null, { status: 201 });
    if (url.pathname === '/rest/v1/membership_acceptances') {
      const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 1000);
      const page = acceptanceRows.slice(offset, offset + Math.min(limit, 2));
      return new Response(JSON.stringify(page), { headers: { 'Content-Type': 'application/json', 'Content-Range': page.length ? `${offset}-${offset + page.length - 1}/*` : '*/*' } });
    }
    if (url.pathname === '/rest/v1/profiles') return Response.json([{ id: USER_ID, full_name: 'Ana Fundadora', email: 'ana@example.test' }]);
    if (method === 'GET' && url.pathname.startsWith('/rest/v1/')) return Response.json([]);
    throw new Error(`unexpected Supabase request: ${method} ${url.pathname}`);
  };
  return { calls, repository: createSupabaseRepository({ env: SUPABASE_ENV, fetchImpl }) };
}

test('only the confirmed, active GoTrue email on the same account verifies an invitation',async()=>{
  const user={id:USER_ID,email:'Ana@Example.Test',email_confirmed_at:'2026-12-01T05:00:00Z'};
  for(const [data,expected] of [[user,'ana@example.test'],[{...user,email_confirmed_at:null},null],
      [{...user,id:'another'},null],[{...user,is_anonymous:true},null],[{...user,banned_until:'2099-01-01T00:00:00Z'},null]]){
    const repository=createSupabaseRepository({env:SUPABASE_ENV,fetchImpl:async raw=>{
      assert.equal(new URL(raw).pathname,'/auth/v1/admin/users/'+USER_ID);
      return Response.json(data);
    }});
    assert.equal(await repository.verifiedMembershipEmail(USER_ID),expected);
  }
});
test('Supabase stores an acceptance with the service role in one insert and answers the record', async () => {
  const { calls, repository } = supabaseFake();
  assert.deepEqual(await repository.recordMembershipAcceptance(RECORD), RECORD);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url.pathname, '/rest/v1/membership_acceptances');
  assert.equal(calls[0].headers.Prefer, 'return=minimal');
  assert.equal(calls[0].headers.Authorization, 'Bearer test-server-key');
  assert.deepEqual(calls[0].body, [{ ...ROW, accepted_at: '2026-12-01T15:00:00.000Z' }]);
});

test('Supabase lists acceptances newest first, page by page up to the limit, and exports a member\'s own', async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ ...ROW, id: `${i}1111111-1111-4111-8111-111111111111`, accepted_at: `2026-12-0${5 - i}T15:00:00+00:00` }));
  const { calls, repository } = supabaseFake(many);
  const listed = await repository.listMembershipAcceptances();
  assert.deepEqual(listed.map((row) => row.acceptedAt), ['2026-12-05T15:00:00.000Z', '2026-12-04T15:00:00.000Z', '2026-12-03T15:00:00.000Z', '2026-12-02T15:00:00.000Z', '2026-12-01T15:00:00.000Z']);
  assert.deepEqual(listed[0], { ...RECORD, id: many[0].id, acceptedAt: '2026-12-05T15:00:00.000Z' });
  for (const call of calls) {
    assert.equal(call.url.searchParams.get('order'), 'accepted_at.desc,id.desc');
    assert.ok(Number(call.url.searchParams.get('limit')) <= 500);
  }
  assert.deepEqual((await supabaseFake(many).repository.listMembershipAcceptances({ limit: 3 })).length, 3);
  const exporting = supabaseFake();
  const exported = await exporting.repository.exportUserData(USER_ID);
  assert.deepEqual(exported.membershipAcceptances, [{ id: ROW.id, option: 'once', termsVersion: VERSION, amountText: 'S/ 499', authorizations: RECORD.authorizations, email: 'ana@example.test', fullName: 'Ana Fundadora', acceptedAt: '2026-12-01T15:00:00.000Z' }]);
  const scoped = exporting.calls.filter((call) => call.url.pathname === '/rest/v1/membership_acceptances');
  assert.ok(scoped.length > 0 && scoped.every((call) => call.url.searchParams.get('user_id') === `eq.${USER_ID}`), 'only the member\'s own records');
});

test('the Supabase table is server-only contract evidence that outlives the profile it names', () => {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  const name = readdirSync(dir).find((file) => file.endsWith('_membership_acceptances.sql'));
  assert.equal(name, '20261021000000_membership_acceptances.sql');
  const raw = readFileSync(path.join(dir, name), 'utf8');
  assert.match(raw, /npx --no-install supabase db query --linked -f supabase\/migrations\/20261021000000_membership_acceptances\.sql/);
  assert.match(raw, /supabase migration repair --status applied 20261021000000/);
  assert.match(raw, /Never `db push`/);
  // Applied before main is pushed: until then the acceptances, the account export and the admin CSV fail on Supabase.
  assert.match(raw, /BEFORE pushing `main`/);
  for (const route of ['/api/membership/acceptances', '/api/me/export', '/api/admin/membership/acceptances']) assert.ok(raw.includes(route), route);
  const deployment = readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8');
  const step = deployment.slice(deployment.indexOf('## Founder Membership acceptances'), deployment.indexOf('## Founder badge'));
  assert.match(step, /before pushing `main`/);
  for (const route of ['/api/me/export', '/api/admin/membership/acceptances']) assert.ok(step.includes(route), `DEPLOYMENT.md: ${route}`);
  const statements = raw.replace(/--[^\n]*/g, '').split(';').map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  assert.equal(statements[0], 'BEGIN');
  assert.equal(statements.at(-1), 'COMMIT');
  const table = statements.find((statement) => /^CREATE TABLE public\.membership_acceptances /i.test(statement));
  assert.ok(table, 'the table');
  assert.match(table, /user_id uuid REFERENCES public\.profiles\(id\) ON DELETE SET NULL/i);
  assert.match(table, /option text NOT NULL CHECK ?\(option IN \('once','installments'\)\)/i);
  for (const column of ['id uuid PRIMARY KEY', 'email text NOT NULL', 'full_name text NOT NULL', 'terms_version text NOT NULL', 'amount_text text NOT NULL', 'authorizations jsonb NOT NULL', 'accepted_at timestamptz NOT NULL']) assert.ok(table.includes(column), column);
  assert.ok(statements.some((statement) => /^CREATE INDEX \w+ ON public\.membership_acceptances ?\(user_id\)$/i.test(statement)), 'user_id index');
  assert.ok(statements.some((statement) => /^CREATE INDEX \w+ ON public\.membership_acceptances ?\(accepted_at DESC\)$/i.test(statement)), 'accepted_at index');
  assert.ok(statements.includes('ALTER TABLE public.membership_acceptances ENABLE ROW LEVEL SECURITY'));
  assert.ok(statements.includes('REVOKE ALL ON TABLE public.membership_acceptances FROM PUBLIC,anon,authenticated,service_role'), 'nothing for the browser roles, and only what follows for the server');
  assert.ok(statements.includes('GRANT SELECT,INSERT ON TABLE public.membership_acceptances TO service_role'));
  assert.ok(!statements.some((statement) => /^CREATE POLICY/i.test(statement)), 'no client policy');
  assert.equal(statements.length, 8, 'nothing else');
});

test('both Founder payment links leave private learning content locked until staff reconciles the actual payment',async t=>{
 const {base,db,member}=await boot(t,{pilotMode:true});
 const {user,cookie}=member(),staff=member('Equipo','staff@example.test','admin');
 const courseId=FIIU_COURSE_PERK.courseId,moduleId='11111111-1111-4111-8111-111111111111';
 const at='2026-10-01T12:00:00.000Z';
 db.prepare("INSERT INTO pilot_courses(id,title,status,enrollment_open,created_at,updated_at) VALUES(?,?,'published',0,?,?)").run(courseId,'Founder course',at,at);
 db.prepare("INSERT INTO course_modules(id,course_id,title,status,position,instructions,created_at,updated_at) VALUES(?,?,?,'published',1,?,?,?)").run(moduleId,courseId,'Session','Private course material',at,at);
 db.prepare('INSERT INTO course_intakes(id,course_id,user_id,answers,updated_at) VALUES(?,?,?,?,?)').run('intake',courseId,user.id,'{}',at);
 const material=()=>fetch(base+'/api/courses/'+courseId+'/modules/'+moduleId,{headers:{Cookie:cookie}});
 for(const [option,url] of [['once',ONCE],['installments',TWICE]]){
   const result=await accept(base,cookie,valid(option));assert.equal(result.status,201);assert.equal((await result.json()).url,url);
   const returned=await fetch(base+'/payments.html?status=approved',{headers:{Cookie:cookie}});assert.equal(returned.status,200);
   assert.equal((await material()).status,403);
 }
 const grant=await fetch(base+'/api/admin/courses/'+courseId+'/participants',{method:'POST',headers:{Cookie:staff.cookie,Origin:base,'Content-Type':'application/json'},body:JSON.stringify({email:user.email})});
 assert.equal(grant.status,201);assert.equal((await material()).status,200);
});
