-- A profile edit spans three rows. A stale client-side merge must retry with their current values.
create or replace function public.apply_member_profile_edit(
  p_user_id uuid, p_expected jsonb, p_expected_city text, p_profile jsonb,
  p_preferences jsonb, p_onboarding jsonb
) returns text
language plpgsql security invoker set search_path = ''
as $$
declare
  member public.profiles%rowtype;
  prefs public.profile_preferences%rowtype;
  answers public.onboarding_responses%rowtype;
begin
  select * into member from public.profiles where id = p_user_id for update;
  if not found then return 'missing'; end if;
  if p_expected_city is not null and p_expected_city <> coalesce(member.city_region, '') then
    return 'location_conflict';
  end if;
  select * into prefs from public.profile_preferences where user_id = p_user_id for update;
  select * into answers from public.onboarding_responses where user_id = p_user_id for update;

  if member.updated_at is distinct from (p_expected->>'profile')::timestamptz
     or (prefs.user_id is not null) <> (p_expected ? 'preferences')
     or prefs.updated_at is distinct from (p_expected->>'preferences')::timestamptz
     or (answers.user_id is not null) <> (p_expected ? 'onboarding')
     or answers.updated_at is distinct from (p_expected->>'onboarding')::timestamptz then
    return 'stale';
  end if;

  if p_profile <> '{}'::jsonb then
    member := jsonb_populate_record(member, p_profile);
    update public.profiles set full_name = member.full_name, preferred_name = member.preferred_name,
      bio = member.bio, public_role = member.public_role, city_region = member.city_region
      where id = p_user_id;
  end if;
  if p_preferences <> '{}'::jsonb then
    prefs := jsonb_populate_record(prefs, p_preferences);
    if p_expected ? 'preferences' then
      update public.profile_preferences set visibility = prefs.visibility, data_consent = prefs.data_consent,
        notification_preferences = prefs.notification_preferences where user_id = p_user_id;
    else
      insert into public.profile_preferences(user_id, visibility, data_consent, notification_preferences)
        values (p_user_id, prefs.visibility, prefs.data_consent, prefs.notification_preferences);
    end if;
  end if;
  if p_onboarding is not null then
    answers := jsonb_populate_record(answers, p_onboarding);
    if p_expected ? 'onboarding' then
      update public.onboarding_responses set interests = answers.interests, skills = answers.skills, goals = answers.goals,
        contribution_preferences = answers.contribution_preferences, availability = answers.availability,
        mentoring_interest = answers.mentoring_interest, raw_answers = answers.raw_answers where user_id = p_user_id;
    else
      insert into public.onboarding_responses(user_id, interests, skills, goals, contribution_preferences,
        availability, mentoring_interest, raw_answers) values (p_user_id, answers.interests, answers.skills,
        answers.goals, answers.contribution_preferences, answers.availability, answers.mentoring_interest, answers.raw_answers);
    end if;
  end if;
  return 'stored';
exception when unique_violation then
  -- Another writer created a previously absent child row. Roll back the whole edit and re-read.
  return 'stale';
end;
$$;

revoke all on function public.apply_member_profile_edit(uuid,jsonb,text,jsonb,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.apply_member_profile_edit(uuid,jsonb,text,jsonb,jsonb,jsonb) to service_role;
