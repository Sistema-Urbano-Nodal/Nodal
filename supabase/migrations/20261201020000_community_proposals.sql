-- Authenticated community proposals share the staff inbox and its existing service-role access.
BEGIN;
ALTER TABLE public.node_requests
 ALTER COLUMN organization DROP NOT NULL,
 ADD COLUMN subject text CHECK(char_length(subject) BETWEEN 1 AND 160),
 ADD CONSTRAINT node_requests_kind_subject_check CHECK((kind IN ('node','sponsorship') AND organization IS NOT NULL AND subject IS NULL)
  OR (kind NOT IN ('node','sponsorship') AND organization IS NULL AND subject IS NOT NULL)),
 DROP CONSTRAINT node_requests_kind_check,
 DROP CONSTRAINT node_requests_kind_fields,
 ADD CONSTRAINT node_requests_kind_check CHECK(kind IN ('node','sponsorship','chela','news','resource','mentoring')),
 ADD CONSTRAINT node_requests_kind_fields CHECK((kind<>'sponsorship' AND community IS NULL AND memberships IS NULL) OR
  (kind='sponsorship' AND community IS NOT NULL AND memberships IS NOT NULL AND char_length(community) BETWEEN 1 AND 200
   AND memberships IN ('1-10','11-25','26-50','50+','unsure')));
COMMIT;
