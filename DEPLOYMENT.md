# NODAL Deployment Checklist

For the September course pilot, follow [course pilot operations](docs/course-pilot-operations.md) and apply all pending migrations before deploying the server. The guide covers internal-team forms/feedback exports, course setup, upload reconciliation, and capacity acceptance.

## December 1 Founder and programme release

Apply these files in order using the single-file migration procedure.

1. `supabase/migrations/20261201020000_community_proposals.sql` extends the existing organiser inbox to accept community contributions and mentoring requests.
2. `supabase/migrations/20261201021000_community_news_category.sql` adds story categories to the publishing desk. Previously published news remains readable.
3. `supabase/migrations/20261201205650_founder_admissions.sql` stores private Founder applications and invitations.
4. `supabase/migrations/20261201210140_founder_training_v2.sql` preserves existing training terms and lets organisers associate the three v2 course choices with published courses.

After the release serves locked opportunity previews, publish the reviewed launch catalogue using `docs/ops/2026-12-01-launch-catalog.sql`. This imports seven opportunities and a case study, and publishes the three opportunities and three guides that were reviewed in the desk. It preserves subsequent editorial edits and does not feature any item for email distribution. Verify the public previews, an active member's detail, and the free resources.

The Founder desk reviews applications and issues invitations. Once the seller confirms the first payment, activate the training term for the accepted offer version. The three 2027 course slots are public space in March, mobility in July and climate in September. The permanent profile badge is managed separately. Set the official complaints-book address in `MEMBERSHIP_COMPLAINTS_URL` when the seller supplies it.

## October 1 release: three migrations before `main`

Merging to `main` deploys Production. Apply these three migrations to the
production Supabase project **before** that merge, one file at a time in
timestamp order (see "SQL Migration Steps": never `supabase db push` against
production). Each one is safe for the code that is
live today, so applying them first never breaks the current site; deploying the
code first does.

1. `20261001011348_close_mobility_pilot_enrollment.sql`: data only. Closes
   enrolment on "Curso Movilidad Nivel 2" (`72e3cc56-a506-4a1b-97b5-9333e8d283ca`)
   and does nothing if the course is already closed or has another id. Run
   `select id, title, enrollment_open, version from pilot_courses order by created_at;`
   first to confirm the id. Unticking "Enrollment open" in the teaching workspace
   has the same effect without a deploy.
2. `20261001011356_nodal_news.sql`: the `nodal_news` table for NODAL-wide news
   (RLS on, no browser grants, service role limited to select/insert/update/delete).
   Without it every `/api/news` and `/api/admin/news` request fails with
   404 `{"error":"request failed"}` (PostgREST reports the missing table as 404,
   and the server passes that status on with a masked message).
3. `20261001011759_fiiu_checkin.sql`: adds `fiiu_attendance.method`
   (`'staff'` or `'qr'`, existing rows become `'staff'`), an `activity_id` index,
   and replaces `fiiu_event_summary` with the same signature and grants plus the
   check-in figures. The new server selects `method` on every attendance read and
   write, so until this is applied those requests fail with 400
   `{"error":"request failed"}` (PostgREST's answer to the unknown column): the
   FIIU registration load for anyone who has registered, `/api/me/export`, the
   organiser's registration detail and attendance toggle (an untick deletes the
   row and then reports the error), self check-in and the participant CSV.

Confirm after applying:

```sql
select id, enrollment_open, version from pilot_courses where id = '72e3cc56-a506-4a1b-97b5-9333e8d283ca';
select column_name, column_default from information_schema.columns
 where table_schema = 'public' and table_name = 'fiiu_attendance' and column_name = 'method';
select has_table_privilege('anon', 'public.nodal_news', 'select'),
       has_table_privilege('service_role', 'public.nodal_news', 'truncate');  -- both false
```

Record the applied versions (`npx supabase migration list`) in
`docs/course-pilot-validation.md`. Only then merge to `main`.

## FIIU registration summary email: one migration before `main`

After a person's **first** FIIU registration the server emails them a summary
(see "FIIU registration summary email" below). Apply
`20261003013301_fiiu_confirmation_email.sql` to the production Supabase project
**before** merging. It only adds three columns to `fiiu_registrations`
(`confirmation_status`, default `'none'`, `confirmation_language` and
`confirmation_sent_at`) with CHECK constraints: existing rows become `'none'`,
and the code live today never reads them, so applying it first is safe. The new
server selects these columns on every registration read, so deploying the code
first breaks the FIIU registration, `/api/me/export`, the organiser list and
detail and the CSV with 400 `{"error":"request failed"}` until it is applied.

```sql
select column_name, column_default, is_nullable from information_schema.columns
 where table_schema = 'public' and table_name = 'fiiu_registrations' and column_name like 'confirmation_%';
-- confirmation_language | (null) | YES
-- confirmation_sent_at  | (null) | YES
-- confirmation_status   | 'none'::text | NO
```

Merging without the email variables below is fine: the email is simply off and
registrations behave as before (status `none`).

## October 3 full review: two migrations, applied by hand

Both files are additive and idempotent and safe for the code that is live
today: the server reaches these objects only as `service_role`, and the
trigger change keeps what the function does. Apply them one at a time with
`npx --no-install supabase db query --linked -f supabase/migrations/<file>.sql`
(never `supabase db push`, see "SQL Migration Steps"), then the project owner
records each version with `supabase migration repair --status applied <version>`.

1. `20261003201144_course_posts_revision_definer.sql`: runs the
   `course_posts_revision()` trigger as its owner (`SECURITY DEFINER`, empty
   `search_path`). Until it is applied, deleting the account of anyone who ever
   posted in a course fails (Supabase Auth deletes as `supabase_auth_admin`,
   which cannot update `course_modules`), and `DELETE /api/me` answers 500 after
   part of that member's course data is already gone.
2. `20261003201338_close_client_grants_on_server_tables.sql`: revokes the
   browser roles' default rights on `organizations`, `organization_memberships`
   and `stripe_events`, `EXECUTE` on `set_updated_at()` and the sequence
   `member_interactions_id_seq`. Revokes only.

Read-only checks, before and after:

```sql
select prosecdef from pg_proc where proname = 'course_posts_revision';   -- false before, true after
select has_table_privilege('supabase_auth_admin', 'public.course_modules', 'UPDATE');  -- false
select has_table_privilege('anon', 'public.stripe_events', 'SELECT'),
       has_table_privilege('authenticated', 'public.organizations', 'SELECT');        -- false, false after
```

## Final survey (Curso Movilidad Nivel 2): one migration, applied by hand, before `main`

The final survey and certificates for *Curso Movilidad Nivel 2* (see
[docs/implementation/course-final-survey.md](docs/implementation/course-final-survey.md))
add two server-only tables. Apply
`20261006004500_course_final_survey.sql` to the production Supabase project
**before** merging, then merge. It is additive and wrapped in a transaction:
it creates `course_survey_responses` and `course_certificates` (RLS on, no
browser grants, `service_role` limited to select/insert/update/delete) and
changes nothing that exists, so the code live today is unaffected. A second
run fails on "already exists" and changes nothing.

**Do not deploy the code first.** The new server reads these tables for
*every* member's `GET /api/me/export` and `DELETE /api/me` (course data export
and erasure), not only on this course: until the migration is applied those
fail for everyone, and the course page and the organiser tab of this course
fail too. `npm run uploads:reconcile` also reads them.

```sh
npx --no-install supabase db query --linked -f supabase/migrations/20261006004500_course_final_survey.sql
# the project owner then records it (never `supabase db push`):
supabase migration repair --status applied 20261006004500
```

Read-only checks after applying:

```sql
select relname, relrowsecurity from pg_class
 where oid in ('public.course_survey_responses'::regclass, 'public.course_certificates'::regclass);  -- both true
select has_table_privilege('anon', 'public.course_survey_responses', 'SELECT'),
       has_table_privilege('authenticated', 'public.course_certificates', 'SELECT');                -- false, false
select to_regclass('public.course_certificates_one_ready');                                         -- not null
```

Also confirm through the Data API (not only SQL) that PostgREST sees the new
tables: a service-role `GET /rest/v1/course_survey_responses?select=id&limit=0`
and the same for `course_certificates` must answer 200. If they answer 404, run
`NOTIFY pgrst, 'reload schema';` and check again.

Before the survey is announced, run two read-only checks and share the results
with the organiser:

```sql
-- 1. Who holds app_role admin. Every administrator can read individual answers, while the survey tells
--    participants that teachers only receive grouped results: no teacher of the course may be on this list.
select id, full_name, email from profiles where app_role = 'admin' order by full_name;
-- 2. Enrolled administrators. They are organisers: they get a read-only preview and are left out of every
--    count, list, CSV and certificate (expected today: 3 of the 20 enrolled, so 17 participants).
select p.full_name, p.email from course_enrollments e join profiles p on p.id = e.user_id
 where e.course_id = '72e3cc56-a506-4a1b-97b5-9333e8d283ca' and p.app_role = 'admin';
```

After the merge, check the Vercel deployment status (the build runs the
tests), then smoke-test as a non-enrolled administrator: the teaching
workspace lists the participants with 0 answered, both CSVs download, and the
course page shows the read-only preview. Do not enrol staff accounts in
production for testing.

Afterwards:

- The form closes by itself at `2026-10-24T05:00:00Z` (end of 23 October in
  Lima). No deploy is needed.
- **Keep the course published.** Participants reach the survey and download
  their certificate only while *Curso Movilidad Nivel 2* is `published`.
  Archiving it or setting it to draft hides both, including certificates of
  people who already answered. Leave it published for as long as certificates
  should stay downloadable.
- If an upload or a deletion of a certificate failed with a Storage error, run
  `npm run uploads:reconcile` (dry run; see its `certificates` part), then
  `npm run uploads:reconcile -- --apply`. Run it with `DATA_BACKEND=supabase`,
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and
  `SUPABASE_SECRET_KEY` loaded, as for `setup:course-pilot`: its report starts
  with the backend it read (`backend` plus `host` or `database`), and it warns on
  stderr when it read a local SQLite file instead of production.
- Retention of the responses (including started-only rows) is not decided yet;
  record the decision with the other course categories in `docs/privacy/`.

## FIIU programme editor, party notice, General and ratings: one migration before `main`

`20261013120000_fiiu_programme_general.sql` adds three server-only tables
(`fiiu_programme` for organiser edits to programme blocks, `fiiu_notices` for
one-off festival emails such as the closing-party announcement, `fiiu_ratings`
for 1–10 rating answers), two columns on `fiiu_questions` (`kind`, default
`'chat'`, and `rating_counts`), the trigger that keeps the rating totals and
revision, the type lock and the `set_fiiu_rating` RPC. It is additive: existing
questions become `'chat'` and the code live today never reads the new columns,
so applying it first is safe. The new server selects `kind` and `rating_counts`
on every conversation read and reads `fiiu_programme` for the programme, so
deploying the code first breaks the festival page, check-in and conversations
until it is applied.

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261013120000_fiiu_programme_general.sql
npx --no-install supabase migration repair --status applied 20261013120000
```

```sql
select count(*) from pg_tables where schemaname = 'public'
 and tablename in ('fiiu_programme','fiiu_notices','fiiu_ratings') and rowsecurity;
-- 3
select column_name, column_default from information_schema.columns
 where table_schema = 'public' and table_name = 'fiiu_questions' and column_name in ('kind','rating_counts');
-- kind          | 'chat'::text
-- rating_counts | (null)
```

The party announcement uses the summary email's settings and shares its daily
cap; without them the panel says email is off and nothing is sent.

## Organisation node requests: one migration before `main`

`20261103000000_node_requests.sql` adds the server-only table `node_requests`:
one row per request sent through the landing page's "Para organizaciones NODAL"
form, with or without an account (name, organisation, email, optional phone,
message and language, the desk's status, and how the team email ended). The
server may read, insert, update and delete it: the desk deletes a request on
demand, and closed requests are purged 12 months after their last change. It is
additive, and the code live today never reads it, so applying it first is safe.

**Apply it before pushing `main`:** Vercel deploys on push, and until the table
exists the new code fails on Supabase. Every node request
(`POST /api/node-requests`) answers 503 (nothing stored, nothing sent), and the
desk's Nodos band (`/api/admin/node-requests`) fails to load. Nothing else reads
the table.

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261103000000_node_requests.sql
npx --no-install supabase migration repair --status applied 20261103000000
```

```sql
select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'node_requests';
-- t
select has_table_privilege('anon', 'public.node_requests', 'select'),
       has_table_privilege('service_role', 'public.node_requests', 'delete');  -- false, true
```

The team email needs nothing new in Vercel: it goes out through the production
mail account (`EMAIL_SMTP_URL`, `EMAIL_FROM`, `PUBLIC_BASE_URL`) to the two
addresses in `server/node-requests-email.js`, at most 40 requests a day in Lima
time. On a Preview, or without those settings, requests are still stored and
listed in the desk with the email `off`.

## Sponsorship requests: one migration before `main`

`20261109000000_node_request_kinds.sql` lets the landing page's "Para
organizaciones NODAL" form carry sponsorship requests as well as Nodo
requests. It adds three columns to `node_requests`: `kind` (`node` or
`sponsorship`; every existing row becomes `node`), and the `community` a sponsor
wants to support and roughly how many `memberships` (`1-10`, `11-25`, `26-50`,
`50+` or `unsure`), both empty on a Nodo request. It also adds an index for the
desk's kind filter. It is additive, and the code live today inserts no kind, so
its rows get the `node` default: applying it first is safe.

**Apply it before pushing `main`:** Vercel deploys on push, and until the
columns exist the new code fails on Supabase. Every request
(`POST /api/node-requests`) answers 503 (nothing stored, nothing sent), and the
desk's organisations band (`/api/admin/node-requests`) fails to load.

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261109000000_node_request_kinds.sql
npx --no-install supabase migration repair --status applied 20261109000000
```

```sql
select count(*) from public.node_requests where kind is null;  -- 0
select kind, count(*) from public.node_requests group by kind;  -- node only, until the first sponsorship
```

Nothing changes in Vercel: sponsorship requests use the same team email, the
same two recipients and the same 40-a-day ceiling as Nodo requests.

## Visit counter: one migration before `main`

`20261114000000_visit_counts.sql` stores the first-party visit counter: the
`visit_counts` table (one row per Lima day, kind, page and source, a daily total
and never a visitor, cookie, address or referrer) and two functions,
`count_visit` (adds a view and, for an arrival, its source) and `visit_totals`
(returns the daily, page and source totals, read by the check file below and, from
R3, by the admin home). Everything is server-only: row-level security with
no policy, and `anon` and `authenticated` hold nothing. It is additive, so
applying it first is safe.

**Apply it before pushing `main`:** until the table exists, `POST /api/visit`
answers 204 and counts nothing, and every day lost stays lost.

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261114000000_visit_counts.sql
npx --no-install supabase migration repair --status applied 20261114000000
```

Then check it took (read-only, one row):

```bash
npx --no-install supabase db query --linked -f docs/ops/2026-11-14-visit-counts-check.sql
```

Expected, after the repair above: `rls_on` true · `browser_grants` 0 ·
`functions_invoker` 2 · `functions_closed` 0 · `migration_row` 1 ·
`last_7_days` "no visits yet".

Nothing changes in Vercel.

### After the push

- The Vercel Production deployment status is `success` (not only a 200).
- `https://sistema-urbano-nodal-ten.vercel.app/visit.js?v=20261114b` answers 200.
- The landing page, opened in a browser that never opened a staff page, sends
  `POST /api/visit` and gets 204.
- The check file above, run again, shows today's Lima day in `last_7_days`.
- The same day, the read-only baseline for the indicator sheet (it changes
  nothing, so it may also run before the push):

```bash
npx --no-install supabase db query --linked -f docs/ops/2026-11-14-metrics-baseline.sql
```

## Private messages and project groups

Before releasing the member workspace, apply `supabase/migrations/20261119013754_member_workspace.sql` using the SQL Migration Steps below and record version `20261119013754` in migration history. The migration adds the service-only `member_workspace` function, private group data and account-erasure triggers. The Messages page and account export use this function. Verify the member flow with test accounts on a local database before release.

Apply `supabase/migrations/20261119020652_member_profile_photos.sql` next and record version `20261119020652`. Existing profiles start with a null photo revision. The signed-in photo endpoint uses the new read and write functions, and deleting a profile removes its image. Verify that only the service role can execute these functions and that the Data API can select `profiles.photo_revision` with the service credential.

The chat composer and inbox previews use `supabase/migrations/20261119044206_private_message_attachments.sql`. Apply this file after the photo migration and record version `20261119044206`. Verify that a group member can read an attachment, an invited member cannot read it before joining, and leaving removes access to the shared thread. Files the member uploaded are available through their own account export.

Before releasing the notification bell, apply `supabase/migrations/20261119232657_workspace_notifications.sql` using the same single-file procedure and record version `20261119232657`. Verify that an incoming message and a pending group invitation appear for the recipient, then clear independently when the member reads the chat or responds to the invitation.

For news and featured opportunities in the bell, apply `supabase/migrations/20261124030000_editorial_bell.sql` after the publication email migrations and record version `20261124030000`. A new public editorial event becomes visible to existing members regardless of email subscription. Opening a notice clears it for that member. The chat-only notification RPC remains available to older clients.

### Directory consent and leaving a group

Before releasing the dashboard and messages changes, apply `supabase/migrations/20261128214000_confirm_last_group_leave.sql` and `supabase/migrations/20261128214500_atomic_profile_edits.sql` using the single-file SQL Migration Steps below. Record both versions. The first migration checks the active membership before allowing a group to be deleted. The second gives profile saves a single transaction across the profile, preferences and onboarding answers.

### Founder training benefits for 2027

Before releasing the training flow, apply `supabase/migrations/20261128193756_training_benefits_2027.sql` using the single-file SQL Migration Steps and record version `20261128193756`. Existing accounts start without a verified training term. On the Founders tab of the publishing desk, look up the member and activate the training term after reconciling the first approved payment and terms acceptance. Record suspension only after any applicable grace period. The permanent badge and a 2026 pilot seat are separate from this term.

In the teaching workspace, create a 2027 activity in draft, open its setup and save its type, eligibility, capacity and prices in soles before publishing and opening registration. Members claim places from Courses. A paid additional reservation keeps the quoted fee and holds one place. The member can release a pending reservation. Staff can verify an independently received payment against that exact reservation and amount from the activity setup. No action in this flow initiates a Mercado Pago charge.

### Optional private-message emails

Before deploying the inbox preference and sender, apply `supabase/migrations/20261128145110_private_message_email_alerts.sql` using the single-file SQL Migration Steps and record version `20261128145110`. The service role needs access to the new preferences, outbox and delivery functions. Members opt in from Messages. The queue starts empty, including for people who already have unread messages.

The existing quarter-hour email schedule also drains up to 100 private-message alerts per run. It uses the SMTP and site settings described below. Multiple unread messages from the same conversation share one pending alert. Reading the conversation or opting out removes it. Before handing mail to SMTP, the sender checks for a current unread direct message, active accounts, a confirmed recipient address, and an unblocked conversation. The email contains links to the inbox and its email setting.

Temporary failures before provider acceptance retry after 15 minutes, up to three attempts. Check the provider before replaying an `uncertain` or stale `sending` row. The recovery workflow also drains this queue. The publication CLI only handles publication deliveries.

## Optional publication emails

Apply `supabase/migrations/20261122010000_news_email_alerts.sql` using the single-file procedure and record version `20261122010000`. Subscribers opt in from [Community](https://sistema-urbano-nodal-ten.vercel.app/community.html#news-email). New published news and public featured opportunities queue one delivery per subscriber. Existing accounts begin unsubscribed. Earlier publications are not backfilled. Unsubscribing removes the account’s pending deliveries.

Before releasing publication previews and public bylines, apply `supabase/migrations/20261123235000_publication_email_credits.sql` and record version `20261123235000`. It adds the optional credit and the sender function that reads the news body or the localized opportunity summary. Existing subscriptions and queued deliveries carry over.

Apply `supabase/migrations/20261123235500_publication_covers.sql` before releasing optional email covers, and record version `20261123235500`. The publishing desk accepts a photo or poster for a news item or opportunity. Posts without a cover use the standard NODAL map.

Supabase Cron calls the production sender at minutes 7, 22, 37 and 52 UTC each hour. Run `docs/ops/news-email-schedule-key.sql` on the linked production database, then put its SHA-256 result in the Vercel Production variable `NODAL_NEWS_SCHEDULE_SHA256`. The bearer itself stays in Vault. Deploy the sender, then run `docs/ops/news-email-schedule.sql` on the same database to register future runs. Verify the job in `cron.job_run_details`. A failed HTTP response marks the run as failed. The HTTPS call is synchronous so its authorization header stays out of shared queues. The function uses the server-side Supabase configuration, `EMAIL_SMTP_URL`, `EMAIL_FROM`, `PUBLIC_BASE_URL` and optional `EMAIL_REPLY_TO`. The GitHub recovery workflow uses its existing `NODAL_NEWS_CRON_SECRET` and the Vercel Production `CRON_SECRET`.

For an immediate run, choose **Actions → Deliver NODAL publication emails → Run workflow** on `main`. The run records delivery counts. Any deferred delivery remains queued for a later run. For an `uncertain` or stale `sending` row, check the SMTP provider before resending because it may already have accepted the message. `401` indicates that the caller secret is missing or does not match. `503` indicates a configuration or service failure. The CLI `node scripts/deliver-news-alerts.js --send --limit 10` can also run a bounded batch in a configured environment.

## Course certificates and paid course access

Before releasing the paid-course controls, apply `supabase/migrations/20261123000000_course_founder_grant.sql` through the single-file procedure and record version `20261123000000`. The provenance field lets the teaching workspace distinguish a reconciled paid enrollment from a separate right to attend. Staff should use the merchant record when reconciling an older enrollment.

The certificate generator uses the existing private course-certificate bucket and tables. Test generation in a published course, open the PDF from the recipient’s own course page, and check the participant name, course title and NODAL artwork. See [course operations](docs/course-pilot-operations.md) and [supporter payments](docs/supporter-payments.md).

## Admin home and metrics: one migration before `main`

`20261114010000_metrics.sql` holds what the admin home (`/admin-home.html`, read
through `/api/admin/metrics`) needs from Supabase: two functions and one table,
all server-only (`anon` and `authenticated` hold nothing; `service_role` may
execute the functions, and read and add readings but never change or delete
one).

- `metrics_account_days()` counts accounts per Lima day (created, and of those
  the ones with a confirmed email). It is the only function that reads
  `auth.users`, so it runs as its owner (`postgres`, who applies the file) with
  an empty search path, and answers counts only.
- `metrics_member_days(p_today)` runs as the server on public tables: first
  entries, profile saves, follows, interest requests, festival registrations,
  acceptances, Founder badges and organisation requests per Lima day; the
  current profile, team, membership and course counts; members with recorded
  activity in the last 7 and 30 Lima days, per kind; and the festival country
  answers by trimmed text. No grant is added on any table.
- `metrics_readings` keeps one saved reading per Lima day (row-level security
  with no policy). A wrong reading is removed by hand with
  `docs/ops/2026-11-14-metrics-reading-reset.sql`.

It is additive, so applying it first is safe.

**Apply it before pushing `main`:** until it is applied, the home answers but
shows "Aún no está activado en la base de datos" in the blocks that read the
accounts or the members (Registros, Perfiles, Actividad, Membresías, the
festival countries and the course learners and openers) and saves no reading, so the day
is lost for "Seguimiento".

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261114010000_metrics.sql
npx --no-install supabase migration repair --status applied 20261114010000
```

Then check it took, and compare the raw counts with the home the same Lima
day (read-only, one row):

```bash
npx --no-install supabase db query --linked -f docs/ops/2026-11-14-metrics-check.sql
```

Expected, after the repair above: `account_days_definer` true ·
`member_days_invoker` true · `functions_closed` 0 · `readings_browser_grants`
0 · `readings_server` "SELECT, INSERT" · `account_days_owner` postgres ·
`owner_reads_auth_users` true · `service_role_cannot_read` "none" ·
`readings_rls` true · `migration_row` 1, and counts at or above those of 14
November 2026 (accounts 525, confirmed 494, profiles 486, registrations 375).
`migration_row` is 0 until the repair command has run. If
`owner_reads_auth_users` is false, Cuentas, Con correo confirmado and Cuentas
nuevas show "No disponible en este momento" (the server is refused, and one
error report is sent) until the function belongs to `postgres`.

No Vercel variable changes. Confirm in the project settings that the
function's maximum duration is at least 10 seconds (a part of the home may
take 6). On the day the home is first opened, run
`docs/ops/2026-11-14-metrics-baseline.sql` again and compare it with the home.

## Founder Membership acceptances: one migration before `main`

`20261021000000_membership_acceptances.sql` adds the server-only table
`membership_acceptances`: one row per purchase acceptance (the account's email
and name at that moment, the option and its amount, the terms version, the three
authorizations, the time). It is contract evidence: erasing an account only
clears `user_id`. The server may only insert and read it. It is additive, and
the code live today never reads it, so applying it first is safe.

**Apply it before pushing `main`:** Vercel deploys on push, and until the table
exists the new code fails on Supabase. Every acceptance
(`POST /api/membership/acceptances`) answers 503 `membership_unavailable`, so no
Mercado Pago link goes out; every member's data download (`/api/me/export`)
fails; and so does the team's acceptances CSV
(`/api/admin/membership/acceptances`).

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261021000000_membership_acceptances.sql
npx --no-install supabase migration repair --status applied 20261021000000
```

```sql
select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'membership_acceptances';
-- t
select has_table_privilege('anon', 'public.membership_acceptances', 'select'),
       has_table_privilege('service_role', 'public.membership_acceptances', 'update');  -- both false
```

## Founder badge: one migration before `main`

`20261023000000_founder_badge.sql` adds the nullable column
`profiles.founder_since`: when an administrator gave the member the Founder
badge that `/fundadores.html` promises, or null for none. Only the admin desk's
**Membresía Fundador** tab sets it (`/api/admin/membership/founders`), never a
request body, and the badge goes with the account. It is additive: existing
rows read as no badge, and the code live today reads profiles with `select=*`,
so applying it first is safe. No grant changes: `service_role`'s table-level
`SELECT, INSERT, UPDATE` on `profiles` covers the new column, the browser roles
hold nothing on the table, and `public_profiles` lists its columns by name.

**Apply it before pushing `main`:** until the column exists, the badge desk
(`/api/admin/membership/founders`) answers 503 `founder_unavailable`, and
course posts and the teaching report show no badge (their badge read is
separate from the member read, so it fails alone and is logged). Nothing else
names the column: account deletion, the data download, the reports' CSVs and
the final survey keep working.

```bash
npx --no-install supabase db query --linked -f supabase/migrations/20261023000000_founder_badge.sql
npx --no-install supabase migration repair --status applied 20261023000000
```

```sql
select data_type, is_nullable, column_default from information_schema.columns
 where table_schema = 'public' and table_name = 'profiles' and column_name = 'founder_since';
-- timestamp with time zone | YES | (null)
select has_column_privilege('service_role', 'public.profiles', 'founder_since', 'update'),
       has_column_privilege('authenticated', 'public.profiles', 'founder_since', 'update');  -- true, false
```

## Supabase Setup

1. Create a Supabase project.
2. Open Project Settings -> API Keys.
3. Copy the Project URL into `NEXT_PUBLIC_SUPABASE_URL`.
4. Prefer the new `sb_publishable_...` key for `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
5. Prefer the new Supabase secret key for `SUPABASE_SECRET_KEY`.
6. Legacy projects may use `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`.
7. Never put `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY` in browser code.

## SQL Migration Steps

Migration directory:

```text
supabase/migrations/
```

**Never run `supabase db push` against production.** The production project's
migration history (`supabase_migrations.schema_migrations`) records most of the
schema under different version numbers than the files here, because earlier
releases applied them by other means. `npx supabase migration list --linked`
therefore shows many already-applied files as pending; `db push` refuses, and
"repairing" those versions as reverted to make it proceed would re-run
already-applied migrations against the live database and fail partway through
(`20260905175135_network_revision.sql`, for one, creates its table and
triggers without `IF NOT EXISTS`), leaving the history half-repaired.

Apply only the new files, one at a time and in timestamp order, from a machine
whose Supabase CLI is linked to the production project:

```sh
npx --no-install supabase db query --linked -f supabase/migrations/<file>.sql
```

Before each one, check that the code live at that moment tolerates the change
(the release sections above say so for each file). Afterwards, verify with
read-only queries (`npx --no-install supabase db query --linked "<select ...>"`,
such as the checks listed with each release), and then the project owner
records the applied versions in the history table:

```sh
npx supabase migration repair --status applied <version> [<version> ...]
```

The SQL Editor in the Supabase dashboard is an alternative for a single file.
`supabase db push` is only for a fresh preview project whose history matches
these files from the start (see README.md).

Confirm after applying:

- RLS is enabled on every app table.
- Browser roles cannot read `public.public_profiles` or the underlying member/course tables directly. The server returns only authorized projections.
- No card data, Stripe secrets, passwords, or raw payment details are stored.
- `profile_preferences`, `onboarding_responses`, and `stripe_customers` have `user_id` indexes.
- Supabase `profiles` (SQLite `users`) has `city_lat`, `city_lon` and `city_label`
  (`20260727000000_member_location.sql`). The server writes them when a member
  saves a city and never accepts them from a request body; existing rows fill in
  the first time each member saves their profile, and any row still missing
  coordinates is geocoded on read, so no backfill is required.

## Vercel Environment Variables

Set these in Vercel Project Settings:

```text
DATA_BACKEND=supabase
NEXT_PUBLIC_APP_URL=https://your-domain.example
PUBLIC_BASE_URL=https://your-domain.example
COOKIE_SECURE=true
TRUST_PROXY=true
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SECRET_KEY=<server-only Supabase secret key>
PAYMENTS_MODE=preview
PILOT_MODE=true
```

The paid membership is the **Founder Membership 2027** (*Membresía Fundador
2027*), paid on Mercado Pago through links Mariana creates in her own Mercado
Pago account (a payment link for S/ 499, and a two-charge plan for
2 × S/ 275). NODAL only hands out the links;
the team adds each payer by hand. The full routine is in
[docs/supporter-payments.md](docs/supporter-payments.md). Prices, dates and the
seller come from the terms version in `server/membership-offer.js`
(`FUNDADORES-2027-v2`), never from settings: a price change is a new terms
version.

Leave `NODAL_ENROLLMENT_OPEN` unset or false to show “Coming soon” and suppress new course sign-up prompts. During this pause NODAL rejects new Founder applications, invitation claims and checkout requests. The billing endpoint returns `soon` with no offer or payment options. Existing memberships, course access and staff records remain intact.

Before reopening, check the offer dates and terms. Set `NODAL_ENROLLMENT_OPEN=true` for both build and runtime, then rebuild and redeploy. This restores the enrollment pages. Mercado Pago checkout also requires `MERCADOPAGO_CHECKOUT_ENABLED=true` and valid merchant settings. [Payment operations](docs/supporter-payments.md)

With enrollment open, `GET /api/billing/config` reports the following states.

- `open` (`checkout: true`): with the launch flag enabled, from 1 Dec 2026 00:00 Lima, when the terms take
  effect (`effectiveFromAt`), until 12 Jan 2027 00:00 Lima, with at least one
  option whose link is an `https` Mercado Pago Peru address (`mercadopago.com.pe`
  or a subdomain, `mpago.la`, `mpago.li`) **and** a valid `MEMBERSHIP_CONTACT_EMAIL`.
  Only the options with a link are listed, and never the links themselves: an
  invited member gets a link only from `POST /api/membership/acceptances`, after their
  acceptances are recorded.
- `soon` (`checkout: false`, no options): checkout is paused for launch, the
  configured links or contact are unavailable, or the terms have not taken effect yet.
- `ended` (`checkout: false`): from 12 Jan 2027 00:00 Lima, whatever is set. The
  payments page opens and says the offer has closed.

Each bad value is logged once per instance and ignored:

```text
MERCADOPAGO_LINK_ANNUAL=https://link.mercadopago.com.pe/your-link
MERCADOPAGO_LINK_INSTALLMENTS=https://www.mercadopago.com.pe/subscriptions/checkout?preapproval_plan_id=your-plan
MEMBERSHIP_CONTACT_EMAIL=membresias@your-domain.example
MEMBERSHIP_COMPLAINTS_URL=https://your-complaints-book.example/nodal
```

`MEMBERSHIP_CONTACT_EMAIL` is a plain address (questions, non-renewal and
refunds), required to sell; `MEMBERSHIP_COMPLAINTS_URL` is the `https` Libro de
Reclamaciones link, without credentials, shown on the payments and terms pages
once set (checkout opens without it, by the team's decision of 21 Oct 2026;
Peruvian consumer rules require it for online sales, so add it as soon as it
exists). `SUBSCRIPTION_PRICE_ANNUAL_LABEL`,
`SUBSCRIPTION_PRICE_INSTALLMENTS_LABEL` and `SUBSCRIPTION_ANNUAL_PERIOD` are no
longer read and can be removed from Vercel. Vercel applies settings only to new
deployments: set them before pushing `main`, or redeploy after adding them. The
acceptances need the migration
under "Founder Membership acceptances" above. Platform admins download them,
newest first, from `/api/admin/membership/acceptances` (CSV), each time both in
UTC (`accepted_at`) and in Lima time (`accepted_at_lima`), with a last column
`account_deleted` (`yes` once the payer deleted their NODAL account).

Stripe is dormant (it cannot onboard a Peruvian business); its variables below
only matter if that route is ever revived.

Do not set `NODE_ENV` as a project variable: the Vercel runtime sets it for the
functions, and a project value also reaches the build, where `npm ci` would then
skip the devDependencies the build runs (ESLint and the tests). `vercel.json`
installs with `npm ci --include=dev` so a stray value cannot break the build.

CI ends with `npm audit --audit-level=low`, so a red CI run whose tests all pass
usually means a new advisory. `package.json` `overrides` gives ESLint (and
`@eslint/config-array` beneath it) `minimatch` `^11.0.1`, because ESLint 10
still asks for 10.x, which GHSA-g3hv-75wg-m249 covers. The override reaches
nothing outside ESLint. Remove it when you upgrade ESLint to a release whose
`eslint` and `@eslint/config-array` both depend on `minimatch` 11.0.1 or later
(eslint/eslint#21463, eslint/rewrite#533), then run `npm install`, `npm run lint`
and `npm audit --audit-level=low`.

The server refuses to boot on Vercel Production (`VERCEL_ENV=production`) unless
`PUBLIC_BASE_URL` (or `NEXT_PUBLIC_APP_URL`) is an explicit `https` origin
without credentials; `VERCEL_URL` does not count there. `TRUST_PROXY` never
stops a Vercel boot: there the proxy's address headers are trusted unless it is
`false`, so `TRUST_PROXY=true` above is harmless but optional. Never set it to
`false` on Vercel: the instance still boots, with one warning in the log, but
every visitor then shares one rate-limit bucket. Off Vercel, `TRUST_PROXY` must
be `true`, `false` or unset (any other spelling stops the boot), and only `true`
trusts the headers.

Optional limits (defaults shown; each is per server instance):

```text
AUTH_RATE_LIMIT=10               # wrong passwords per account and client address per 5 min
AUTH_ACCOUNT_RATE_LIMIT=50       # wrong passwords per account from all addresses per 5 min
AUTH_IP_RATE_LIMIT=800           # sign-ups and sign-ins per address per 5 min (invitation acceptances get their own)
SIGNUP_EMAIL_HOURLY_LIMIT=200    # anonymous sign-ups (each can send a confirmation email) per hour
SESSION_REFRESH_FAILURE_LIMIT=30 # session refreshes Supabase rejects, per client address per 5 min
NETWORK_GEOCODE_BUDGET_MS=2000   # time one globe poll may wait on the city geocoder
```

Raising one of these in Vercel's environment cannot fail the build: `npm test`
loads `tests/setup/clear-limits.js`, which clears every limit the server reads, so
the tests always run against the defaults.

Only wrong passwords count against the sign-in limits; a successful sign-in
clears that requester's count. Sign-ups stop at `SIGNUP_EMAIL_HOURLY_LIMIT` an
hour with 429 "Confirmation email is temporarily unavailable", which keeps the
rest of Supabase's 300 emails an hour for password recovery and course
invitations. A class signing up together therefore gets 200 sign-ups an hour
per instance, not the whole 800-request classroom budget. Password-recovery
emails are limited to 3 per address and requester and 10 per address from
everyone per 15 minutes; over that the request answers 429 `recovery_rate`
("Too many attempts") instead of a silent "sent".

A Vercel deployment boots only with all three Supabase variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`), Preview as much as Production: its data backend is Supabase (`DATA_BACKEND=supabase` above, and the default on Vercel). Scope `SUPABASE_SECRET_KEY` to trusted preview branches only: previews share the production database, and the key bypasses RLS. A Preview of any other branch is therefore not a working site: the CDN still serves the four static pages (opportunities, privacy, terminos-fundadores and fundadores) and the assets, but every other address, `/` and `/api/health` included, answers 500 `{"error":"internal error"}`, and the function log says `instance could not start: SUPABASE_SECRET_KEY is required for Supabase`. That is expected for a branch without the key, not a regression; do not widen the key to every Preview to make it boot. Set `PUBLIC_BASE_URL` or `NEXT_PUBLIC_APP_URL` explicitly for each environment: password recovery and invitations require that configured origin and do not fall back to `VERCEL_URL`. Add each intended callback URL to Supabase's redirect allowlist.

Optional, for festival check-in (see "FIIU check-in on the day" below):

```text
FIIU_CHECKIN_SECRET=<server-only, at least 32 random characters>
```

Without it the check-in secret is derived from the Supabase server key, which
is fine; set it only if you want to rotate check-in codes independently. A value
shorter than 32 characters stops the deployment from booting. Never set
`FIIU_CHECKIN_NOW` on Vercel: it is a local rehearsal clock, and production
refuses to boot with it.

Optional, for the FIIU registration summary email (see "FIIU registration
summary email" below). **Production scope only, never Preview**: preview
deployments that share the production database would email real people. The
code enforces this too: on any Vercel deployment whose `VERCEL_ENV` is not
`production` the email is off even when the variables are set, and
`GET /api/admin/fiiu/confirmations` reports `configured: false`.

```text
EMAIL_SMTP_URL=smtps://<user>:<password>@<host>:465
EMAIL_FROM=FIIU Fest 11 <address the provider lets you send from>
EMAIL_REPLY_TO=fiiu@ocupatucalle.com
```

Optional, for BUC readings (see "BUC readings" below). Leave it unset until
BUC publishes its feed:

```text
BUC_FEED_URL=https://buc.sistemaurbano.org/api/publicaciones.json
```

Optional, for sign-in with Google (see "Sign-in with Google" below). Production
only, and only after the provider is set up there; without it the sign-in page
has no Google button and the two routes do not exist:

```text
GOOGLE_SIGNIN_ENABLED=true
```

Add these when Stripe goes live:

```text
PAYMENTS_MODE=live
STRIPE_SECRET_KEY=<server-only Stripe live secret key>
STRIPE_WEBHOOK_SECRET=<server-only Stripe webhook signing secret>
STRIPE_PRICE_MONTHLY=price_...
STRIPE_PRICE_ANNUAL=price_...
```

## Auth Redirect URL Setup

In Supabase Auth URL configuration:

- Site URL: `https://your-domain.example`
- Redirect URLs:
  - `https://your-domain.example/login.html`
  - `https://your-domain.example/dashboard.html`
  - `https://your-domain.example/profile.html`
  - `https://your-domain.example/reset-password.html`
  - `https://your-domain.example/accept-invitation.html`
  - `https://your-domain.example/api/auth/google/callback` (only for sign-in with Google)

### Sign-in with Google

Off unless `GOOGLE_SIGNIN_ENABLED=true`. The server handles both ends
(`GET /api/auth/google` and `GET /api/auth/google/callback`, in
`server/server.js` and `server/supabase.js`): the browser never receives a
token, and a Google sign-in ends in the same session cookies as a password
sign-in. NODAL holds no Google client ID or secret; they live in Supabase.

Set it up in this order, and turn the switch on last:

0. Before anything else: publish the privacy policy with its sentences about
   sign-in with Google (see below), and check in Supabase → Authentication
   that "Confirm email" is ON, "Allow unverified email sign-ins" is off and
   "Allow new users to sign up" is on (with sign-ups closed, only existing
   members could use Google).
1. Google Cloud → Google Auth Platform: fill in Branding (app name, support
   email, home page, privacy policy, authorised domains), Audience "External",
   under Data Access add `openid` (the email and profile scopes are there by
   default), and publish the app ("In production"). These basic scopes need
   no Google review.
2. Google Cloud → Clients → create an OAuth client of type "Web application".
   Authorised redirect URI: the callback shown on Supabase's Google provider
   page, `https://<project-ref>.supabase.co/auth/v1/callback` (Supabase's
   address, not NODAL's).
3. Supabase → Authentication → Sign In / Providers → Google: enable it and
   paste the client ID and secret. Leave "Skip nonce check" off.
4. Supabase → Authentication → URL Configuration: add
   `https://your-domain.example/api/auth/google/callback` to Redirect URLs,
   exactly. Keep the Site URL at the bare origin: when the provider cannot
   match a return from Google to a flow (more than five minutes at Google, the
   Back button) it sends the person there, and the home page forwards them to
   sign-in.
5. Vercel, Production scope only: `GOOGLE_SIGNIN_ENABLED=true`, then redeploy.
   `PUBLIC_BASE_URL` must be the production origin: the provider returns
   there, and a sign-in begun on any other host that serves the app is sent to
   that origin first. A preview would need its own origin in both
   `PUBLIC_BASE_URL` and the Redirect URLs.

Keep these as they are while Google sign-in is on:

- Supabase → Email provider → "Confirm email" stays ON, and "Allow unverified
  email sign-ins" stays off. Supabase attaches a Google sign-in to the member
  who already has that email address only when the address is verified; with
  confirmation off it would accept an address nobody verified, which would
  let it into that member's account.
- The privacy policy (`docs/privacy/`) says that a person can sign in with
  Google, what Google sends (name, email address, whether Google has
  verified it, a picture address and the Google account identifier), that
  the sign-in service (Supabase) keeps these with the account, and that
  NODAL does not copy the picture into the profile or show it. The team
  approves that wording before the switch is turned on.

One address may return from Google 120 times in five minutes (a classroom
signing in from the same network fits); returns without the flow's own cookie
cost nothing and are not counted.

What to expect: a Google address that already belongs to a confirmed member
signs in to that same account, and their profile is not changed. For an
account that was created with a password but never confirmed, Supabase
removes that password and confirms the account for the owner of the Google
address (its protection against someone registering another person's
address). A first sign-in creates the profile from the Google name; the
Google picture is not stored.

### Signup confirmation email

In Supabase Auth → Email Templates → Confirm signup, set the subject from
`supabase/templates/confirmation.subject.txt` and the body from
`supabase/templates/confirmation.html`. The corresponding Auth configuration
fields are `mailer_subjects_confirmation` and `mailer_templates_confirmation_content`.
Save a copy of those two settings before publishing so you can restore them together.

The signup form passes its selected language to Auth as `data.language`. The template
uses English, Spanish or Portuguese for the subject, message and button. It uses
Spanish when the metadata is missing or unsupported. The button uses Supabase's
`{{ .ConfirmationURL }}` and the NODAL logos load from the configured Site URL.
After editing the copy or shared email design, regenerate the two files with
`node scripts/build-signup-confirmation-email.js`. A web deployment updates the
signup form and API. The hosted email template is published separately in Supabase.

## Local Development Setup

SQLite fallback:

```sh
npm install
DATA_BACKEND=sqlite npm run migrate
DATA_BACKEND=sqlite npm start
```

Supabase-backed local run:

```sh
DATA_BACKEND=supabase \
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co \
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_... \
SUPABASE_SECRET_KEY=<server-only Supabase secret key> \
PUBLIC_BASE_URL=http://127.0.0.1:4173 \
npm start
```

## Production Deployment Steps

1. Confirm `.env`, `.env.local`, `.env.production`, `.vercel/`, and `data/` are not committed.
2. Apply every pending Supabase migration (every file in the release sections
   above, most recently `20261201210140_founder_training_v2.sql` under
   "December 1 Founder and programme release", before pushing `main`) one file
   at a time as described in "SQL Migration Steps" (never `supabase db push`
   against production) and confirm them.
3. Configure Vercel environment variables.
4. Run `npm ci` and `npm run build`; verify generated `public/` assets exist and no source PNG files are copied there.
5. Connect the Git repository to Vercel.
6. Keep Framework Preset as Other or use the committed `vercel.json`.
7. Deploy. Vercel serves generated `public/` assets directly and routes HTML/API requests through `api/index.js`.
8. Visit `/api/health`.
9. Create a test account.
10. Confirm `/dashboard.html` redirects unauthenticated users to `/login.html`.
11. Confirm profile edits persist after refresh.
12. Confirm the dormant Stripe route stays shut. An authenticated `POST /api/checkout` returns 503 during the enrollment pause and 409 when enrollment is open with `PILOT_MODE=true`.
13. During the pause, confirm “Coming soon” on the homepage, `/fundadores.html` and `/terminos-fundadores.html`, and confirm `/payments.html` redirects to the same notice. When enrollment is open, follow the membership button from the homepage to `/fundadores.html`. Check
    the payment options shown against `/api/billing/config`. With checkout open,
    the join button leads to `/payments.html`. A signed-out visitor returns
    there after signing in. Check the displayed price for each available method
    and verify that continuing requires a choice and all three authorizations.
    With checkout closed, the payment page shows availability. From 12 Jan 2027
    (Lima) the offer is marked ended. Staff verify payment approval in Mercado
    Pago before granting benefits.
14. Confirm `/api/news` returns 200, and that `/fiiu-qr.html`,
    `/fiiu-admin.html`, `/admin.html`, `/teaching.html` and `/admin-home.html`
    show "Organisers only" (status 403) to a member account and the real pages
    to an administrator.

## FIIU check-in on the day

Any administrator account (`app_role = 'admin'`) runs check-in; there is no
separate organiser role. Only the six NODAL blocks can be checked in: the
20 October laboratory and the five conference blocks (21 Oct morning and
evening, 22 Oct morning and evening, 23 Oct morning). Workshops and routes are
registered with their facilitators and are never checked in here.

1. On the laptop connected to the venue screen, sign in, open
   `/fiiu-admin.html#checkin` and choose "Open check-in screen" for the block.
   That opens `/fiiu-qr.html?a=<block>` in a new tab; choose "Full screen".
   The screen keeps the display awake where the browser allows it, refreshes
   every 30 seconds, and shows the QR, the address to type and a 6-character
   code, plus a live "checked in" count. The code rotates every minute and a
   code stays valid for about 5 minutes, so a photo of the screen soon stops
   working.
2. Attendees scan the QR with their phone camera. The link opens
   `/fiiu-checkin.html`; a signed-out attendee sees "Sign in to check in" for
   that session, signs in and comes back to the same link. Without a camera, they open `/fiiu-checkin.html` and type the
   6-character code.
3. A scan counts at any time until the block's check-in closes, 30 minutes
   after it ends, Lima time; there is no opening time, so a scan on an earlier
   day is recorded too. The laboratory has no time yet, so its check-in closes at
   the end of 20 October in Lima. After the close everyone, administrators
   included, is told check-in has closed. The person must have that
   block in their registration (for the laboratory, an accepted application).
   Otherwise the page says why and, while registration is open, links to the
   registration so they can add the block and scan again. A laboratory refusal
   sends the person to the registration desk instead, since the laboratory
   cannot be added from the registration.
4. Scanning twice is harmless: the first confirmation is kept, even when the
   second scan comes after check-in has closed. Reloading the confirmation
   page shows the confirmation again. Testing a screen is a real check-in: an
   administrator registered for that block is recorded as attending, so remove
   that row in the participant detail if it was only a test.
5. The team can still confirm or remove attendance by hand in the participant
   detail. Each row says whether it came from the QR or the team.

Certificate hours count conference blocks only: 4 h for a morning block, 2 h for
an evening block. The laboratory counts for attendance and badges but adds 0 h
until its length is confirmed. A person's total is rounded half up to whole
hours. The participant CSV adds attended blocks, days, minutes, certificate
hours, check-in methods and a Lima check-in time for each block.

The QR encodes `PUBLIC_BASE_URL` (then `NEXT_PUBLIC_APP_URL`, then
`https://VERCEL_URL`). Production sets `PUBLIC_BASE_URL`; on a Preview
deployment without it, the QR would point at the protected per-deployment URL.

To rehearse locally, start a SQLite server with a festival time, for example
`DATA_BACKEND=sqlite FIIU_CHECKIN_NOW=2026-10-21T09:10:00-05:00 npm start`
(the 21 October morning block is under way). The clock runs on from that moment, and
check-ins written under it carry the rehearsal time.

## FIIU registration summary email

What it does: after a person's first FIIU registration, NODAL emails the
account address a summary in the language of the page they registered on
(English, Spanish or Portuguese; Spanish when unknown): their conference blocks
by Lima date, time and venue, the laboratory application and its status, each
workshop and route saved as an interest with its Google Form and the reminder
that only that form confirms the place (without any, one general line that
workshops and routes are booked through their own Google Form, linked to the
NODAL programme), the shared festival Google Calendar
(`FIIU_EVENT.calendarUrl` in `server/fiiu-domain.js`), a link back to
`/fiiu.html#registration` and a note that the live programme is the reference.
It never contains the national ID, age, gender, accessibility or other private
answers. Edits and later saves send nothing.

How it behaves:

- The save waits for the email, at most 8 seconds (Vercel gives no work time
  after the response). The registration is saved first; an email problem never
  fails or undoes it. The page then says "We emailed a summary to <address>",
  "Your registration is saved. We could not send the summary email." (`failed`),
  or "Your registration is saved. The summary email may be delayed or may not
  arrive." (`uncertain`); the last two in the amber warning style.
- Each registration records `confirmation_status`: `sent`, `failed` (the
  provider refused it or could not be reached, so it cannot have the message),
  `uncertain` (the whole message went out but no final, well-formed answer came
  back), `skipped` (a reserved test or example address: `.test`, `.example`,
  `.invalid`, `.localhost`, `example.com`, `example.net`, `example.org`),
  `pending` (a send that never reported back) or `none` (no email yet:
  registered before this existed, email was off, or over the sending limit).
  Organisers see it as one line in the participant detail and in the
  `confirmationEmail` column of the CSV.
- Sending limits, counted per server instance and per hour: 3 summary emails
  per account (cancelling and registering again sends a new one) and 60 across
  all accounts, well under Google's daily quota. A registration over either
  limit is saved as usual and stays `none`, so the dashboard's "Send the
  summary" (the backfill below) can send it.
- Server logs name only the registration id, the stage and the SMTP code.

Configuration (Vercel, **Production scope only**; `PUBLIC_BASE_URL` must be set,
since the links in the email use it and never `VERCEL_URL`):

- `EMAIL_SMTP_URL`: `smtps://user:password@host:465`. Implicit TLS only, with
  the certificate verified. Percent-encode reserved characters in the user and
  password (`@` is `%40`).
  - Google Workspace or Gmail: turn on 2-Step Verification for the sending
    account, create an app password, and use
    `smtps://account%40yourdomain.org:<16-letter app password, no spaces>@smtp.gmail.com:465`.
    `EMAIL_FROM` must be that account or one of its verified "Send mail as"
    addresses. Google limits sending to about 500 messages a day for Gmail and
    2,000 for Workspace, well above FIIU's volume.
  - Resend (or another SMTP relay): `smtps://resend:<API key>@smtp.resend.com:465`,
    with `EMAIL_FROM` on a domain verified in Resend.
- `EMAIL_FROM`: `FIIU Fest 11 <address>` or a bare address.
- `EMAIL_REPLY_TO`: optional, defaults to `fiiu@ocupatucalle.com`, so replies
  reach the organisers.

Missing `EMAIL_SMTP_URL` or `EMAIL_FROM` turns the email off. A malformed value
also turns it off and logs `FIIU confirmation email is off: <reason>` once at
start-up, without the secret; registrations keep working either way. To turn the
email off, remove `EMAIL_SMTP_URL` and redeploy. A local SQLite server only ever
sends to a loopback mail catcher (`smtp://127.0.0.1:<port>`), never to a real
provider, and the test suite uses an in-memory outbox.

Sending a test:

1. Layout and provider settings, from a trusted machine, without touching any
   data (export the production values in that shell only; never save them to a
   file in the repository):

   ```sh
   EMAIL_SMTP_URL='smtps://…' EMAIL_FROM='FIIU Fest 11 <…>' PUBLIC_BASE_URL=https://your-domain.example \
   node scripts/send-fiiu-confirmations.js --test-to <an inbox you read> --language es
   ```

   It prints `sample summary (es): sent` and a sample registration arrives. Use
   a real inbox you can open: reserved example addresses (`example.org` and the
   like) are skipped, and anything else that cannot receive mail bounces
   against the sending account.
2. End to end on production after the deploy: create a fresh NODAL account with
   an address you read, register for FIIU, check the notice under "Your FIIU
   registration", the email, and the line in the organiser participant detail.
   Cancel that registration afterwards.

Backfill (optional; the owner decides): people who registered before the email
existed, while it was off, or over the hourly limit have
`confirmation_status = 'none'` and receive nothing automatically. Send it to
them from the organiser dashboard, since the email credentials live only in
Vercel:

1. Open `/fiiu-admin.html#settings` as an administrator. Under "Registration
   and links", **Summary emails** says, for example, "46 registrations have not
   received the summary email · 31 sent · 2 failed". If it says the email is
   off, set the variables above and redeploy first.
2. Press **Send the summary to 46 people**, then **Confirm: send 46 emails**.
   The page sends a small batch per request (at most 4 emails at once, each
   capped at 8 seconds, so every request ends well inside the function time
   limit) and shows "Sent 12 of 46…" until it ends with "Sent 44 · Failed 2".
   **Stop** finishes the batch in flight and sends nothing more; pressing the
   button again later continues with whoever is still waiting.
3. **Retry failed (N)** sends again to the `failed` rows only (the provider
   refused or never received those messages). `uncertain` rows are never
   retried.

Every row is claimed with a compare-and-set (`none` or `failed` to `pending`)
before its email goes out, so a double click, two organisers at once, or the
dashboard and the script together never email anyone twice. Each person gets
the summary in the language stored with the registration, else Spanish;
reserved test addresses end as `skipped`. A daily safety cap stops the button
once **150 summary emails** have gone out in the current UTC day (counted from
`confirmation_sent_at` in the database, sign-up emails included, so every server
instance agrees); the page then says sending can continue after 19:00 Lima time.
Every send that may have reached Gmail counts: `confirmation_sent_at` is stamped
when a send starts and kept for `sent` and `uncertain` (only `failed` and
`skipped` clear it), so a slow mail server cannot push the button past the cap.
Sign-ups are never held back by it. The requests spend the organiser write
budget (30 a minute); when it runs out the page pauses half a minute and carries
on. API: `GET /api/admin/fiiu/confirmations` answers
`{configured, counts, dailyCap, sentToday, resetsAt}`, and
`POST /api/admin/fiiu/confirmations` with `{retryFailed?, after?}` sends one
batch and answers `{sent, failed, uncertain, skipped, claimedElsewhere,
remaining, next, counts, ...}`, 503 `email_not_configured` without a sender, or
429 `daily_cap`. Administrators only, same-origin.

The same sending is also available from a trusted machine that has the
production Supabase and email variables in the shell:
`node scripts/send-fiiu-confirmations.js` lists who is waiting (masked
addresses, writes nothing); add `--send` to email them one at a time with the
same compare-and-set (`server/fiiu-confirmations.js` is shared by both);
`--retry-failed` also retries `failed` rows, and `--limit N` (or `--limit=N`)
caps a run, so `--send --limit 1` is a safe first canary. The command stops
before sending anything if it does not understand an argument: an unknown flag,
a missing value, a `--limit` that is not a positive whole number, or
`--test-to` together with `--send`. The script applies the same daily cap as
the dashboard, counting today's sends again before every email (the dashboard's
included), and stops with `"capped": true`, the cap, today's count and
`resetsAt` once it is reached; rerun it after that time for the rest.
`--send --ignore-cap` overrides the cap on purpose (Gmail's daily quota also
carries sign-up and password mail); `--ignore-cap` without `--send` is refused.

## BUC readings

BUC (the Biblioteca Urbana Colaborativa, https://buc.sistemaurbano.org/) is
NODAL's source of readings. `GET /api/readings` (server/buc.js) answers every
placement: the console's Learning band, the knowledge hub, festival session
pages, course pages and the suggestion under a chat message that asks for
readings. It is public like BUC itself and the same for everyone: it never reads
the session, sets no cookie and is cached by the CDN for 5 minutes
(`s-maxage=300, stale-while-revalidate=600`).

- **Without `BUC_FEED_URL`** (today) the answer is links into BUC's own search
  form (`/busqueda?q=…&c=…`), tagged `utm_source=nodal&utm_medium=<placement>`.
  NODAL makes no request to BUC at all; members reach BUC only by following a
  link. Which BUC category each topic and festival block searches is edited in
  one place, `TOPIC_TO_BUC` and `BLOCK_TO_BUC` in `server/buc.js`. The words
  NODAL may search BUC for are `BUC_VOCABULARY` there: a chat suggestion asks
  for a topic it names, never the message's words, and `/api/readings`
  refuses any other `q` (400 `invalid_readings_query`). A new `q` is checked by
  hand on BUC's search first, and `web/scripts/buc.js` keeps an identical copy
  (a test compares them).
- **With `BUC_FEED_URL`** (once BUC publishes the feed in
  `docs/integrations/buc-feed.md`) the answer also carries the publications
  themselves. Set it for Production and Preview alike (the feed is public) and
  redeploy the current build; no release is needed. Each server instance reads
  the whole catalogue at most every 6 hours (`If-None-Match` with the feed's
  ETag, 10 s timeout, 5 MB cap) and logs one line per read:
  `BUC feed: N publications, M skipped` (skipped ones broke a rule of the feed
  spec), or `BUC feed read failed (reason); keeping the last copy` /
  `…; serving links`. A failed read is retried after 15 minutes, and readings
  wait at most 2 s for an instance's first read, so a slow, broken or missing
  feed never breaks a page: readings fall back to the last good copy, else to
  links. Only an `https` address without credentials is used; any other value
  keeps the feed off and logs `BUC_FEED_URL is not an https address…` once per
  instance. It must be the feed's final address: the reader follows no
  redirect (to a canonical host, a trailing slash or a CDN), and every read of
  one fails with `BUC feed read failed (unexpected redirect)`, so the feed
  stays on links. To turn the feed off, remove the variable and redeploy.

## Security Checklist

- No real secrets in Git.
- Supabase secret/service-role key exists only in Vercel server env.
- RLS remains enabled on all Supabase tables.
- Public directory data is served only from intentional fields.
- Member directory visibility is opt-in: only members whose Part C `consent` is
  true appear in `GET /api/users`, `POST /api/users/search` and `GET /api/users/:id`.
  A member who never consented returns 404 from the card endpoint, so it cannot be
  used to confirm that an account exists.
- `POST /api/users/search` (JSON body `{q}`, same-origin only) matches name, role
  and city on substring but requires a full registration email to match by address,
  and never returns an email. It is rate limited per session
  (`MEMBER_SEARCH_RATE_LIMIT`, default 40/min). The query is in the body so a typed
  address never lands in a URL or the platform's request logs; the older
  `GET ?q=` form remains for dashboards loaded before the change and refuses any
  query containing `@`.
- Every globe node represents a member's saved profile city. A member can edit
  that city manually or accept an optional location suggestion. The dashboard
  requests browser location permission, rounds coordinates to two decimal places
  before transmission, and sends them through NODAL to the configured GeoDB
  provider. Precise browser position and location history are not stored by NODAL.
  Automatic checks default off, require existing browser permission, and run at
  most once per local day while the network view is visible. A detected city
  changes the saved profile only after the member accepts it.
  A card names the member, their role, a link to their member page and their
  LinkedIn if they added one; an email address is never in the payload.
- A member's pin is resolved server-side at save time and stored in
  `city_lat`/`city_lon`/`city_label`. `PATCH /api/me` ignores those fields in the
  request body - they are not in the profile allow-list - so a member cannot
  place their own pin anywhere except by naming a city the geocoder recognises.
- Named globe listings respect Part C's "list my name" choice (`partC.listName`)
  in addition to directory consent. An absent legacy value defaults to named;
  clearing the checkbox keeps the member in
  the city count but drops their name, role and links from the payload entirely.
- The lines between cities are aggregate. They come from the follow graph reduced
  to city-pair counts, so a line says two cities are connected and how strongly,
  never which two members.
- Updates are polled while visible, roughly every 15 seconds plus jitter, with
  backoff after provider errors. Revision checks invalidate cached snapshots
  after committed profile, consent and graph changes. While the revision stands,
  a server instance keeps its directory and graph (rereading them at most every
  10 minutes as a backstop), so a poll that ends in 304 reads the revision, not
  the five network tables.
- `GET /api/network/places` feeds the globe. It groups consenting members by city
  and resolves each city through the same provider the profile form uses, so any
  city on Earth can appear - not a hardcoded list. Coordinates are cached for a
  month (city centers do not move). Responses include the viewer's listing
  status and use private/no-store caching. Named people include member IDs,
  names, roles, joining dates and profile links, never email addresses.
  `?topic=` filters the roll-up to one area of work; the value is compared
  against the member's own topics and is never interpolated into a query.
- Auth cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- Stripe webhook signature verification is configured before live billing.
- Production logs do not include passwords, access tokens, service keys, or raw profile payloads.
- Every endpoint that leaves the building or reads the whole directory is rate
  limited per session: the geocoder proxy, the globe roll-up, the member
  directory, profile saves, data export and Stripe checkout. Limits are keyed by
  account when there is one, by address otherwise.
- Rate limits are keyed on `X-Real-IP`, or the rightmost `X-Forwarded-For` hop -
  never the leftmost, which the caller controls. On Vercel these headers are
  trusted unless `TRUST_PROXY=false`, which makes every visitor share one
  bucket; behind any other proxy only `TRUST_PROXY=true` reads the real address.
- **Serverless caveat:** rate-limit buckets live in the function instance's
  memory, so limits apply per warm instance rather than globally. `REDIS_URL`
  shares recommendation/city cache values only; it does not share request
  budgets. Global enforcement needs an explicit shared limiter or deployment
  firewall configuration.
- Interaction history retains at most 50 events per directed pair. Follow
  events are recorded only when a new edge is inserted. Apply the retention
  migration before deploying the corresponding Supabase writer.
- Upload allowances include pending reservations and are checked atomically
  by course and owner: 100 files and 30 MiB. Official materials use the course's
  separate allowance. Keep uncertain uploads reserved until reconciliation.

## Interface Language

- Members pick EN / ES / PT at sign-in; the choice persists in `localStorage`
  under `nodal.lang` and carries into the console, the member profile and the
  membership page. A saved choice takes precedence over `?lang=en|es|pt`;
  the URL language is used when the visitor has not saved a preference.
- Membership prices come from `server/membership-offer.js` and are the same in all
  three languages. Compare the join and payment pages against the options in
  `/api/billing/config`. The one-time payment is S/ 499. The two-payment plan is
  S/ 275 per charge, S/ 550 in total.

## Error reports (optional)

Set `SENTRY_DSN` in Vercel Production to send server errors to Sentry as well as the Vercel logs. Create a free
Sentry account and a **Node.js** project, then copy its DSN from the project's *Settings → Projects → (the project)
→ Client Keys (DSN)*; paste it without quotes. What a report contains, and what it never contains, is in
[docs/architecture.md](docs/architecture.md#errors-and-monitoring). To check it after a redeploy, open the Vercel
logs: each instance writes `error reports are on (Sentry project …)` when it starts, or a line saying the DSN is not
valid. Nothing is sent while everything works.

## Manual External Configuration Still Required

- Supabase project creation and SQL migration execution.
- Supabase Auth email settings.
- The Mercado Pago payment link and two-installment plan in Mariana's account (docs/supporter-payments.md). Stripe is dormant.
- Vercel project env vars, production domain, TLS, and deployment protection.
- Optional Redis cache with `rediss://` if remote caching is needed.
