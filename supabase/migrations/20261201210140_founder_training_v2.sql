BEGIN;
ALTER TABLE public.training_terms_2027 ADD COLUMN terms_version text NOT NULL DEFAULT 'FUNDADORES-2027-v1'
  CHECK(terms_version IN ('FUNDADORES-2027-v1','FUNDADORES-2027-v2'));
ALTER TABLE public.training_offerings_2027 ADD COLUMN program_slot text UNIQUE
  CHECK(program_slot IS NULL OR (kind='course' AND program_slot IN ('public_space','mobility','climate')));
CREATE FUNCTION public.training_2027_set_term_version(p_user uuid,p_status text,p_at timestamptz,p_version text) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM id FROM public.profiles WHERE id=p_user AND (p_status<>'active' OR account_status='active') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'training_member_missing'; END IF;
 INSERT INTO public.training_terms_2027 AS t(user_id,status,activated_at,updated_at,terms_version)
 VALUES(p_user,p_status,CASE WHEN p_status='active' THEN p_at END,p_at,p_version) ON CONFLICT(user_id) DO UPDATE
 SET terms_version=CASE WHEN t.activated_at IS NULL THEN excluded.terms_version ELSE t.terms_version END, status=excluded.status,activated_at=coalesce(t.activated_at,excluded.activated_at),updated_at=excluded.updated_at;
 RETURN public.training_2027_term(p_user);
END $$;
CREATE OR REPLACE FUNCTION public.training_2027_configure(p_course uuid,p_config jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE c public.pilot_courses; kind_name text := p_config->>'kind'; cap integer := (p_config->>'capacity')::integer;
BEGIN
 SELECT * INTO c FROM public.pilot_courses WHERE id=p_course FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'training_offering_missing'; END IF;
 IF p_course='72e3cc56-a506-4a1b-97b5-9333e8d283ca' OR c.starts_on !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR c.starts_on NOT BETWEEN '2027-01-01' AND '2028-02-29'
 OR (c.ends_on<>'' AND (c.ends_on !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR c.ends_on NOT BETWEEN c.starts_on AND '2028-02-29')) THEN RAISE EXCEPTION 'training_invalid'; END IF;
 IF cap<public.training_2027_occupied(p_course) OR EXISTS(SELECT FROM public.training_reservations_2027 WHERE course_id=p_course AND kind<>kind_name)
 THEN RAISE EXCEPTION 'training_conflict'; END IF;
 INSERT INTO public.training_offerings_2027(course_id,kind,included_eligible,regular_cents,promo_cents,capacity,program_slot)
 VALUES(p_course,kind_name,(p_config->>'includedEligible')::boolean,(p_config->>'regularCents')::integer,(p_config->>'promoCents')::integer,cap,p_config->>'programSlot')
 ON CONFLICT(course_id) DO UPDATE SET kind=excluded.kind,included_eligible=excluded.included_eligible,
 regular_cents=excluded.regular_cents,promo_cents=excluded.promo_cents,capacity=excluded.capacity,
 program_slot=CASE WHEN p_config ? 'programSlot' THEN excluded.program_slot ELSE training_offerings_2027.program_slot END;
 RETURN public.training_2027_offering(p_course);
EXCEPTION WHEN unique_violation OR check_violation THEN RAISE EXCEPTION 'training_conflict';
END $$;
REVOKE ALL ON FUNCTION public.training_2027_set_term_version(uuid,text,timestamptz,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.training_2027_set_term_version(uuid,text,timestamptz,text) TO service_role;
COMMIT;
