# NODAL architecture and security

How NODAL is built, where it runs, how it protects accounts and data, and what is still on the roadmap. Last checked 20 Oct 2026, against the code on `main` and the live deployment.

## Where it runs

| Part | Service | Region |
|---|---|---|
| Scripts, styles, fonts, images, and four pages: opportunities, privacy, terminos-fundadores and fundadores | Vercel CDN | edge locations worldwide, so visitors in Lima, Santiago and São Paulo load them from nearby |
| Server: every `/api/*` request and every other page, public or private, built on each visit | Vercel Functions, Node 22 | `pdx1`, Portland, Oregon |
| Database, sign-in and file storage | Supabase: Postgres, Auth and Storage | `us-west-2`, Oregon |

- **The server and database are close together.** They sit in the same region, so each database call the server makes takes a few milliseconds.
- **Visitors in Lima wait about 150 ms per page view and per data request.** That's the round trip to Oregon; only the scripts, styles, fonts and the four CDN pages come from nearby.
- **Moving closer to Latin America would mean São Paulo.** That needs a new Supabase project and a data migration, so it's only worth doing if that latency becomes a real problem.
- **One database.** It is a single Postgres primary with no read replica, and Supabase handles backups according to the project's plan (check it in the Supabase dashboard). At NODAL's size a replica wouldn't help.

## Stack

- **Server:** a Node.js HTTP server with no runtime dependencies (`server/`), deployed through `api/index.js`. Supabase, GeoDB and Sentry are called with plain `fetch`; email goes out over a TLS connection to the SMTP server, and the optional Redis cache through a small built-in client.
- **Pages:** HTML in `web/pages` and plain JavaScript in `web/scripts`, with no framework and no third-party scripts.
- **Build:** each Vercel deploy runs lint and the whole test suite (about 2,390 tests) with the production environment, then builds the static files. A failing test stops the deploy.
- **Development:** locally the same server runs on SQLite instead of Supabase.

## Accounts, sign-in and sessions

- **Sign-in:** email and password through Supabase Auth, with email confirmation and password recovery. Sign-in with Google can be switched on (`GOOGLE_SIGNIN_ENABLED`, off by default): the server runs the whole exchange with Supabase Auth (OAuth with PKCE), so the browser never receives a token and the session cookies are the same pair. A short-lived cookie holds that browser's own proof for the exchange.
- **Sessions:** the access and refresh tokens live in `HttpOnly`, `Secure`, `SameSite=Lax` cookies. Page scripts can never read them. The server checks each request with Supabase Auth (the festival chat and live polls reuse a check for up to 30 seconds), renews the access token when it expires, and signing out ends only that browser's session.
- **Data access:** the browser never talks to the database. The server holds Supabase's secret key and enforces who may read or change what. Row-level security is on for every table exposed through Supabase's API, as a second barrier.
- **Two-factor sign-in:** not built yet. Supabase supports authenticator-app codes (TOTP). The plan is to offer them first to organiser and admin accounts.

## Protection against abuse

**Rate limits** (defaults, each changeable in Vercel; see `.env.example`):

| What | Limit |
|---|---|
| Wrong passwords | 10 per email and client every 5 minutes |
| | 50 per email from all clients every 5 minutes |
| Sign-ups and sign-ins | 800 per client address every 5 minutes |
| Anonymous sign-ups | 200 an hour |
| Rejected session renewals | 30 per client every 5 minutes |
| Directory, globe and city lookups | 60 a minute |
| Member searches | 40 a minute |
| Profile saves | 60 a minute |
| Follows and other interactions | 60 a minute |
| Exports and other costly actions | 10 every 10 minutes |
| Globe polls | 40 a minute |
| Organisation requests, a Nodo or sponsoring memberships (landing page form, no account; fixed in code) | 20 per client address an hour, 3 per email address a day |
| | 40 emailed to the team a day (Lima time), counted in the database, so it holds across instances |
| Admin home figures (`GET /api/admin/metrics`, administrators only) | 60 a minute per account; 6 a minute per account for a recomputation (`?fresh=1`) and for saving a reading (`POST /api/admin/metrics/readings`) |
| Visit counts (every public and member page, no account; fixed in code) | 600 a minute per client address; 1,200 counted a minute per instance, the rest answered and not counted |

Supabase Auth applies its own limits on sign-ins and token renewals (raised to 600 every 5 minutes on 7 Sep 2026). Every sign-in reaches Supabase from NODAL's servers, so those limits are shared by all visitors rather than kept per visitor.

Other protections:
- **CSRF:** every request that changes something must come from NODAL's own pages.
- **Request size:** most request bodies are capped at 32 KB, course requests at 64 KB (module saves at 256 KB, because a module carries its text in the base language, up to three translations and twelve materials), organisation requests at 16 KB, visit counts at 1 KB, and uploads have their own size and type checks.
- **Known gap:** the counters are kept in each server instance's memory. Under heavy traffic Vercel runs several instances, so the limits are per instance, not global. Redis (`REDIS_URL`) is used only for caching today; making the limits global would need the limiter to keep its counters there too.

## Browser security

Every page and answer the server builds is served with:

- **A strict Content Security Policy:** scripts, styles, fonts and connections from NODAL itself only; `object-src 'none'`; `frame-ancestors 'none'`.
- **The standard protective headers:** Strict-Transport-Security, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy` that turns off the camera, microphone and payment APIs, and same-origin `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`.
- **No caching of personal answers:** `Cache-Control: no-store` on pages and API answers. A few public reads are cached briefly at the CDN: the festival programme (fresh for 15 s; after a quiet spell a stale copy up to ~75 s old, refreshed in the background), its conversation pulse (2 s), the BUC readings (5 min) and the public catalog (1 min).

The four CDN pages (opportunities, privacy, terminos-fundadores and fundadores) and the static files come straight from the CDN with the headers in `vercel.json`: `nosniff`, a same-origin resource policy, and `frame-ancestors 'none'`. In production the server never sees those requests (only `npm start` serves them locally), so a header or redirect for them belongs in `vercel.json` or `scripts/build-static.js`, not in `server/server.js`.

Payments don't need any change to these rules. The Supporting membership is paid through Mercado Pago links ([supporter-payments.md](supporter-payments.md)), which open Mercado Pago's own page, and the policy restricts what NODAL's pages load, not where their links lead. Only embedding a third-party form or script would need its domain added, and only that one domain.

## Outside services

| Service | Used for | What it receives |
|---|---|---|
| Vercel | hosting and CDN | every request |
| Supabase | database, sign-in, file storage | all stored data |
| Google (only while sign-in with Google is switched on, and only for a person who chooses it) | proving who is signing in | Google learns that the person signed in to NODAL; it sends Supabase their name, email address, whether it verified the address, a picture address and the account identifier. NODAL does not keep or show the picture |
| Email over SMTP (`EMAIL_SMTP_URL`) | confirmations, password recovery, festival emails, and each organisation request, a Nodo or a sponsorship of memberships, to the two team members (`server/node-requests-email.js`) | the recipient's address and the message; a request's notice carries everything the organisation sent, a sponsor's community and range included |
| GeoDB Cities | city search and placing members on the map | the typed city or approximate coordinates |
| Mercado Pago | Supporting membership payments, on its own page | what the payer enters there; NODAL sends nothing |
| Sentry (optional) | server error reports | see *Errors and monitoring* |
| BUC (off until `BUC_FEED_URL` is set) | readings shown in the console and courses | nothing about members; only topic words |
| YouTube (no-cookie), Vimeo, Google Drive | course recordings, embedded on course pages | what the viewer's browser sends their player |
| Redis (optional, not set) | caching | cached public data |
| Stripe (dormant) | nothing: it cannot onboard a Peruvian business | nothing |

The privacy policy (`docs/privacy/`, published at `/privacy.html`) names each of them.

## Errors and monitoring

- **Logs:** every server error is written to the Vercel function logs.
- **Sentry:** once `SENTRY_DSN` is set, errors also go to Sentry (`server/error-report.js`, over Sentry's plain HTTP API). Sent: every error that reaches the server's error handler with an answer of 500 or above, errors from the database that it hides behind "request failed", sign-up, sign-in, password-recovery, course-invitation and course-participant failures answered 500 or above, and an instance that cannot start. Deliberate "not configured" answers are not sent.
- **Checking it is on:** each instance writes one line to the Vercel logs when it starts: `error reports are on (Sentry project …)`, or `SENTRY_DSN is set but is not a valid https Sentry DSN; error reports are off`.
- **What a report contains:** the error's type, its message with emails, keys, tokens, query values, ids and long numbers (phones, national ids) removed, the code location, the request method, the route with anything but NODAL's own path words replaced, and the status.
- **What a report never contains:** a query string, a header, a cookie, a request body, an IP address or an account.
- **Limits:** each server instance sends at most 20 reports a minute, and the same error on the same route once a minute. If Sentry asks to slow down, it waits as long as asked. A report waits at most 1.5 s.
- **Where reporting is on:** only where the server is run for real: the Vercel function (`api/index.js`) and `npm start`. An app built inside a test never reports, so a Vercel build sends nothing.

## Security reviews

- **July 2026:** two multi-agent security audits. Their findings were fixed, covering forwarded-address rate-limit keys, unlimited costly endpoints and session amplification.
- **19-20 Oct 2026:** a pre-festival audit of security, bugs and load, with 49 confirmed findings and none critical. The festival-relevant ones were fixed and deployed the same day.
- **Deferred:** the remaining items are recorded for after the festival (internal notes).

## Roadmap

1. **Two-factor sign-in,** for organiser and admin accounts first.
2. **Global rate limits** through Redis.
3. **Aggregate, cookie-free analytics** (shipped, first-party): page views and arrivals are counted as daily totals (`web/scripts/visit.js`, `server/visits-api.js`, table `visit_counts`), with no tracking of individuals and no clicks on the payment buttons. The privacy policy describes it. No third-party analytics (Plausible, Vercel Web Analytics) is planned.
4. **The admin home** (shipped): `/admin-home.html` shows NODAL's indicators with their definitions, from `GET /api/admin/metrics` (`server/metrics-api.js`, `server/metrics-repository.js`). The answer is computed as six parts that can each fail alone (accounts, members, festival, courses, visits, readings), each with a 6-second deadline, and shared in a 5-minute memo (30 seconds when anything was unavailable). It adds `GET /api/admin/metrics/export` (CSV) and `POST /api/admin/metrics/readings`, which saves at most one reading of the totals per Lima day for the month-by-month comparison; a reading with anything unavailable is never saved. Limits per account: 60 a minute, and 6 a minute for `fresh=1` and the POST. Only totals are shown: no names, emails or individual answers, and a country or attendee profile given by fewer than three people is grouped as "other". The privacy policy describes it.
5. **A way for staff to remove a course participant.** It's needed before the first memberships end, around 2027.
5. **The full Mercado Pago integration,** once Supporters are too many to add by hand ([integrations/mercadopago-subscriptions.md](integrations/mercadopago-subscriptions.md)).
6. **A load test** against a preview deployment, never production.
