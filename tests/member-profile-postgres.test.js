import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createSupabaseRepository } from '../server/supabase.js';

const database = process.env.NODAL_PROFILE_TEST_DATABASE_URL;
const id = '10000000-0000-4000-8000-000000000001';
const fn = 'public.apply_member_profile_edit';

test('PostgreSQL commits concurrent member edits, first-time inserts, privacy choices and read receipts atomically', { skip: !database }, async () => {
  const url = new URL(database);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.search
    && /^\/nodal_profile_test_[a-z0-9_]+$/.test(url.pathname));
  const execute = promisify(execFile);
  const psql = process.env.NODAL_PROFILE_TEST_PSQL || 'psql';
  const run = async (...args) => (await execute(psql, [database, '-XqAt', '-v', 'ON_ERROR_STOP=1', ...args])).stdout.trim();
  const sql = query => run('-c', query);
  const migrate = file => run('-f', fileURLToPath(new URL('../supabase/migrations/' + file, import.meta.url)));
  assert.equal(await sql("select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')"), '0');
  await sql(`create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';`);
  await migrate('20260709_production_core.sql');
  await migrate('20261128214500_atomic_profile_edits.sql');
  await sql(`grant usage on schema public to service_role;
    grant select, insert, update on public.profiles, public.profile_preferences, public.onboarding_responses to service_role;
    insert into auth.users values ('${id}');
    insert into public.profiles(id,full_name,city_region) values ('${id}','Ana','Lima');`);
  const signature = fn + '(uuid,jsonb,text,jsonb,jsonb,jsonb)';
  assert.equal(await sql(`select has_function_privilege('anon','${signature}','EXECUTE'),
    has_function_privilege('authenticated','${signature}','EXECUTE'),
    has_function_privilege('service_role','${signature}','EXECUTE')`), 'f|f|t');

  const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
  const json = value => value === null ? 'null::jsonb' : quote(JSON.stringify(value)) + '::jsonb';
  async function commit(body) {
    const city = body.p_expected_city === null ? 'null' : quote(body.p_expected_city);
    return sql(`set role service_role; select ${fn}('${id}',${json(body.p_expected)},${city},
      ${json(body.p_profile)},${json(body.p_preferences)},${json(body.p_onboarding)})`);
  }
  const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-browser', SUPABASE_SECRET_KEY: 'test-server' };
  const retries = [];
  function connection(beforeWrite = async () => {}) {
    return createSupabaseRepository({ env, fetchImpl: async (address, options) => {
      const route = new URL(address).pathname.replace('/rest/v1/', '');
      let value;
      if (route === 'rpc/apply_member_profile_edit') {
        const change = JSON.parse(options.body);
        await beforeWrite(change);
        value = await commit(change);
        if (value === 'stale') retries.push(change);
      } else {
        assert.ok(['profiles', 'profile_preferences', 'onboarding_responses'].includes(route));
        const column = route === 'profiles' ? 'id' : 'user_id';
        value = JSON.parse(await sql(`set role service_role; select coalesce(json_agg(t), '[]')
          from public.${route} t where ${column}='${id}'`));
      }
      return Response.json(value);
    } });
  }
  const reader = connection();
  async function overlap(left, right) {
    let arrived = 0;
    const ready = Promise.withResolvers();
    const barrier = async () => {
      if (++arrived === 2) ready.resolve();
      await ready.promise;
    };
    const initialRetries = retries.length;
    await Promise.all([connection(barrier).updateUserProfile(id, left), connection(barrier).updateUserProfile(id, right)]);
    assert.ok(retries.length > initialRetries, 'a stale merge had to re-read the committed row');
    return reader.getUserById(id);
  }

  // Both snapshots predate the first child row; exactly one member row is created.
  let member = await overlap({ interests: ['parks'] }, { skills: ['planning'] });
  assert.deepEqual(member.interests, ['parks']);
  assert.deepEqual(member.skills, ['planning']);
  assert.equal(await sql('select count(*) from public.onboarding_responses'), '1');
  await reader.updateUserProfile(id, { partC: { consent: true } });
  await sql(`update public.profile_preferences set notification_preferences='{"email":true}', data_consent=data_consent || '{"research":false}';`);
  member = await overlap({ partC: { bio: 'Bio', consent: false } }, { notifRead: true });
  assert.equal(member.partC.bio, 'Bio');
  assert.equal(member.partC.consent, false);
  assert.equal(member.notifRead, true);
  assert.equal(await sql("select notification_preferences->>'email',data_consent->>'research' from public.profile_preferences"), 'true|false');
  member = await overlap({ indicators: { leadership: 'Regularly' } }, { indicators: { transmission: 'Formally' } });
  assert.deepEqual(member.indicators, { leadership: 'Regularly', transmission: 'Formally' });

  await assert.rejects(reader.updateUserProfile(id, { city: 'Cusco', expectedCity: 'Arequipa', fullName: 'Stale edit' }), { status: 409 });
  const expected = JSON.parse(await sql(`select jsonb_build_object('profile',p.updated_at,
    'preferences',f.updated_at,'onboarding',o.updated_at) from public.profiles p
    join public.profile_preferences f on f.user_id=p.id join public.onboarding_responses o on o.user_id=p.id
    where p.id='${id}'`));
  await assert.rejects(commit({ p_expected: expected, p_expected_city: null, p_profile: { full_name: 'Incomplete' },
    p_preferences: { data_consent: { directoryPublic: 'invalid' } }, p_onboarding: null }), /check constraint/);
  member = await reader.getUserById(id);
  assert.equal(member.fullName, 'Ana');
  assert.equal(member.city, 'Lima');
});
