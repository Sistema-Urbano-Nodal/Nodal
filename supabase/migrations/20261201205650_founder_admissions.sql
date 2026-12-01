BEGIN;
CREATE TABLE public.founder_admissions (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  status text NOT NULL CHECK (status IN ('pending','approved','declined')),
  applicant_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  claimed_by uuid UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  code_hash text UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  CHECK (status='approved' OR (code_hash IS NULL AND claimed_by IS NULL))
);
CREATE INDEX founder_admissions_pending ON public.founder_admissions(created_at,id) WHERE status='pending';
ALTER TABLE public.founder_admissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.founder_admissions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.founder_admissions TO service_role;
GRANT UPDATE(status,code_hash,claimed_by) ON public.founder_admissions TO service_role;
COMMIT;
