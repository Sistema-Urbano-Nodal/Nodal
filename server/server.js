import {hashInvitation, issueInvitation} from './founder-admissions.js';
/* NODAL server: static site + authenticated API.
   Run with `node server/server.js` (PORT, DATABASE_PATH, REDIS_URL optional). */

import http from 'node:http';
import {COVER_BODY_LIMIT, COVER_ROUTE} from './publication-cover.js';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// Writes of the test-only store mode (createApp's `store` option); the deployed app writes through the repository.
import { addFollow, recordInteraction } from './store.js';
import { recommend } from './engine.js';
import { createCache, MemoryCache } from './cache.js';
import { createNetworkSnapshots } from './network-cache.js';
import { createCourseStore } from './courses-repository.js';
import { createCourseApi, createByteBudget, DOWNLOAD_LIMITS } from './courses-api.js';
import {createTrainingApi, isTrainingRoute} from './training-api.js';
import { createCoursePerks } from './course-perks.js';
import { createFiiuStore } from './fiiu-repository.js';
import { createFiiuApi, exportFiiuData } from './fiiu-api.js';
import { createProgramme } from './fiiu-programme.js';
import { createTalkStore } from './fiiu-talk-repository.js';
import { createTalkApi, exportTalkData, assertTalkDataDeletable, deleteTalkData } from './fiiu-talk-api.js';
import { createLive } from './fiiu-live.js';
import { resolveCheckinSecret, checkinClock } from './fiiu-checkin.js';
import { createRegistrationConfirmation, createPartyNotice } from './fiiu-email.js';
import { encodeQr as encodeQrCode } from './qr.js';
import { createSqliteWorkspace } from './workspace-sqlite.js';
import { createHostedWorkspace, isWorkspaceRoute, serveWorkspace } from './workspace-api.js';
import { createNewsStore } from './news-repository.js';
import { createNewsApi } from './news-api.js';
import { createNodeRequestStore } from './node-requests-repository.js';
import { createNodeRequestApi } from './node-requests-api.js';
import { createNodeRequestNotice } from './node-requests-email.js';
import { createVisitStore, VISIT_WRITE_MS } from './visits-repository.js';
import { createVisitApi } from './visits-api.js';
import { createMetricsStore } from './metrics-repository.js';
import { createMetricsApi } from './metrics-api.js';
import { ENROLLMENT_OPEN, enrollmentPage, preparePageHtml } from './page-shell.js';
import {createLocationProvider,validatePosition,validateCityId} from './location.js';
import { createCourseParticipants } from './course-participants.js';
import { bucFeedFromEnv, bucReadings, parseReadingsQuery, READINGS_ERROR } from './buc.js';
import { exportCourseData, assertCourseDataDeletable, prepareCourseAccountDeletion } from './courses-privacy.js';
import {
  paymentsConfig, createCheckoutSession, verifyStripeWebhook, CYCLES,
} from './payments.js';
import { parseCookies, validateEmail, validatePassword, weakNewPassword } from './auth.js';
import { createRepository } from './repository.js';
import { MAX_PHOTO_BYTES, normalizeProfilePhoto } from './profile-photo.js';
import { profilePhotoFields } from './profile-policy.js';
import { dataBackend, resolveSupabaseEnv } from './supabase.js';
import { createErrorReporter, diagnosticMessage, routeOf } from './error-report.js';
import { csv } from './courses-domain.js';
import { FUNDADORES_2027, OFFER_VIEW, OPTION_VIEWS, OPTION_AMOUNT_TEXT } from './membership-offer.js';
import {
  decodeCatalogCursor,
  decodeCatalogInterestCursor,
  isCatalogItemClosed,
  localizeCatalogItem,
  publicCatalogUrl,
  validateCatalogDraft,
  validateCatalogInterestMessage,
  validateCatalogPublication,
} from './catalog.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB_ROOT = path.join(ROOT, 'web');
const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const REC_TTL_MS = 5 * 60 * 1000;                 // 5-minute cache, per spec
const PHOTO_ROUTE = /^\/api\/users\/([^/]+)\/photo$/;
const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[a-z0-9-]{1,40}$/;
const API_INTERACTION_TYPES = new Set(['skip']);
const MAX_BODY = 32 * 1024;
// /fiiu-checkin.html is public on purpose: a signed-out scan must land on the check-in page, which says
// "Sign in to check in" for that session and links to sign-in with the same code. It holds no data, and
// /api/fiiu/checkin still requires a session.
const PRIVATE_PAGES = new Set(['/fiiu-admin.html', '/fiiu-qr.html', '/dashboard.html', '/messages.html', '/profile.html', '/payments.html', '/admin.html', '/courses.html', '/course.html', '/teaching.html', '/admin-home.html']);
const STATIC_PAGES = new Set(['fiiu.html', 'fiiu-admin.html', 'fiiu-qr.html', 'fiiu-checkin.html', 'fiiu-talk.html', 'fiiu-session.html', 'organisers-only.html', 'community.html', 'resources.html', 'knowledge.html', 'index.html', 'login.html', 'reset-password.html', 'accept-invitation.html', 'dashboard.html', 'messages.html', 'profile.html', 'payments.html', 'opportunities.html', 'privacy.html', 'terminos-fundadores.html', 'fundadores.html', 'admin.html', 'courses.html', 'course.html', 'teaching.html', 'admin-home.html']);
const STATIC_SCRIPTS = new Set(['fiiu-ui.js', 'fiiu-live.js', 'fiiu.js', 'fiiu-admin.js', 'fiiu-hubs.js', 'programme-hubs.js', 'fiiu-checkin.js', 'fiiu-qr.js', 'fiiu-talk.js', 'news-feed.js', 'overview-return.js', 'buc.js', 'admin.js', 'app.js', 'auth.js', 'password-recovery.js', 'recovery-i18n.js', 'accept-invitation.js', 'invitation-i18n.js', 'catalog.js', 'coastline.js', 'dashboard.js', 'messages.js', 'messages-i18n.js', 'workspace-notifications.js', 'globe.js', 'globe-geo.js', 'i18n.js', 'i18n-dashboard.js', 'locale.js', 'nav.js', 'payments.js', 'profile.js', 'script.js', 'hero-network.js', 'courses.js', 'training.js', 'training-admin.js', 'teaching.js', 'pilot.js', 'pilot-i18n.js', 'location-check.js', 'location-i18n.js', 'privacy.js', 'membership-terms.js', 'fundadores.js', 'founder-admission.js', 'node-request.js', 'visit.js', 'admin-nav.js', 'admin-home.js']);
/* /admin is the short address of the administrators' front door, the metrics home. */
const ADMIN_ALIASES = new Set(['/admin']);
/* The check-in screen shows <host>/checkin for phones that cannot scan. Typed by hand it may come in any case, without
   .html or with a trailing slash; each spelling is sent to the page with its query (?a=&c=) intact. */
const CHECKIN_ALIASES = new Set(['/checkin', '/fiiu-checkin', '/fiiu-checkin.htm', '/fiiu-checkin.html']);
/* A session's questions and chat live on its session page now. Every conversation link already sent, printed or
   projected (fiiu-talk.html?a=, ?q=, &present=1) goes there with its query, in any of the spellings above; so do loose
   spellings of the session page itself, whose address the projector shows for typing. */
const SESSION_ALIASES = new Set(['/fiiu-talk', '/fiiu-talk.htm', '/fiiu-talk.html', '/fiiu-session', '/fiiu-session.htm', '/fiiu-session.html']);
const STATIC_STYLES = new Set(['fiiu.css', 'fiiu-talk.css', 'auth.css', 'styles.css', 'dashboard.css', 'messages.css', 'workspace-notifications.css', 'catalog.css', 'admin.css', 'courses.css', 'training-detail.css', 'recovery.css', 'fonts.css', 'locale.css', 'privacy.css', 'terms.css', 'fundadores.css', 'node-request.css', 'admin-nav.css', 'admin-home.css', 'public-pages.css', 'member-workspace.css', 'staff-workspace.css']);
const STATIC_ASSETS = new Set(['latam-map.webp', 'nodal-community.webp', 'nodal-wordmark.webp', 'training-city.webp', 'training-city-684.webp', 'signin-city.webp', 'signin-city-1000.webp']);
const STATIC_FONTS = new Set(['montserrat-v31-latin-normal.woff2', 'montserrat-v31-latin-ext-normal.woff2', 'montserrat-v31-latin-italic.woff2', 'montserrat-v31-latin-ext-italic.woff2', 'OFL.txt']);
// Published email artwork is loaded by mail clients from other origins.
const STATIC_EMAIL_ASSETS = new Set(['nodal-lockup.png', 'nodal-lockup-dark.png', 'nodal-network-map-v1.png']);
const AUTH_RATE_WINDOW_MS = 5 * 60 * 1000;
const AUTH_RATE_LIMIT = envInt('AUTH_RATE_LIMIT', 10);
// A classroom may share one public IP. Keep account guessing strict while
// bounding aggregate signup/login work independently (1–10,000 per window).
const AUTH_IP_RATE_LIMIT = Math.min(10000, Math.max(1, Math.floor(envInt('AUTH_IP_RATE_LIMIT', 800))));
/* Failed sign-ins are counted per account and requester (AUTH_RATE_LIMIT), so
   wrong guesses from one other address never lock the owner out, and per account
   across every requester (this limit) against distributed guessing. That shared
   count is checked before the password, so wrong guesses spread over several
   addresses can still close the account's sign-in to everyone, its owner
   included, for the rest of the 5-minute window (per server instance).
   Successes count for neither. */
const AUTH_ACCOUNT_RATE_LIMIT = envInt('AUTH_ACCOUNT_RATE_LIMIT', 5 * AUTH_RATE_LIMIT);
/* Every anonymous sign-up can make the auth provider send an email, and that
   quota (300 an hour on the Supabase project, over the same Gmail account as
   FIIU mail) also carries password-recovery links and course invitations. Sign-ups
   stop at this many an hour per instance, which leaves the rest for those. */
const SIGNUP_EMAIL_HOURLY_LIMIT = envInt('SIGNUP_EMAIL_HOURLY_LIMIT', 200);
/* A refresh token that GoTrue rejects costs it a refresh against its per-IP limit,
   and GoTrue sees this server's address, not the visitor's. Each client address
   may cause this many rejected refreshes per five minutes; a real browser
   refreshes about once an hour, and successful refreshes are not counted. */
const SESSION_REFRESH_FAILURE_LIMIT = envInt('SESSION_REFRESH_FAILURE_LIMIT', 30);
const SUPABASE_ACCESS_COOKIE = 'nodal_session';
const SUPABASE_REFRESH_COOKIE = 'nodal_refresh';
const VIEW_CHECK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const memberViewStamp = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/* Routes that never read the session: resolving one would only cost provider calls.
   The FIIU programme is the same for everyone, so signed-in readers share the
   public per-address budget guests use. The conversation pulse is the same for
   everyone too, and never sets a cookie, so the CDN can answer its polls. An organisation's node request is sent
   without an account, so it never waits on (or fails with) the session service. A visit is counted without reading the session either.
   The two Google sign-in routes carry their own proof (the flow's signed cookie): a stale session must not delay them,
   fail them during an outage of the session service, or add cookies of its own to their answer. */
const SESSIONLESS_API = new Set(['/api/health', '/api/billing/config', '/api/stripe/webhook', '/api/fiiu', '/api/fiiu/pulse', '/api/readings', '/api/node-requests', '/api/visit',
  '/api/auth/google', '/api/auth/google/callback']);
/* Returns from Google, with a flow cookie of this site's, that one address may make in the sign-in window. Each costs a
   call to the provider, which counts them all against the allowance password sign-in and session renewal share. A
   sign-in needs one or two; the number leaves room for a classroom signing in from one address. */
const GOOGLE_CALLBACK_RATE_LIMIT = 120;
/* What the provider answers when it cannot match a return from Google to a flow it began (more than five minutes at
   Google, the Back button, a second use). It has no return address for these, so it sends them to the site's own. */
const GOOGLE_STATE_ERRORS = new Set(['bad_oauth_state', 'bad_oauth_callback', 'flow_state_already_used']);
/* BUC readings (server/buc.js) depend on the query only: the CDN answers repeats for 5 minutes and serves a stale
   answer for 10 more while it asks again. */
const READINGS_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=600';
// Per-account conversation writes and file reads a minute (server/fiiu-talk-api.js); other reads and writes use the
// FIIU budgets.
const TALK_RATE_LIMITS = { message: 10, upload: 6, like: 60, moderate: 120, file: 300 };
/* Organisation node requests (POST /api/node-requests, no account): per client address an hour, generous because a
   room on shared Wi-Fi or a mobile carrier's NAT shares one address, and per email address a day. The 40 emailed a
   Lima day are counted in the database instead (server/node-requests-api.js). */
const NODE_REQUEST_RATE_LIMITS = { perAddress: 20, perEmail: 3 };
/* Visit counts (POST /api/visit, server/visits-api.js): a minute's hits per client address, the accepted writes a minute
   one instance makes (well above real traffic), the store call's limit and the pause after the store fails. */
const VISIT_RATE_LIMITS = { perAddress: 600, ceiling: 1200, writeMs: VISIT_WRITE_MS, pauseMs: 60000 };
/* Every phone in a room polls GET /api/fiiu/questions/:id/messages every few seconds, and on Supabase each request
   costs a GoTrue /user call and a profile read before the conversation's own reads. For that one read route, a session
   that resolved without changing any cookie is remembered per instance for 30 seconds (never past the access token's
   own expiry), keyed by a SHA-256 of the access token so the token itself is never kept. The trade-off: a suspension,
   a sign-out elsewhere or a revoked token stops this route's answers up to 30 seconds late (the festival registration
   memo already allows 60). Every other route, the same path's writes and the file downloads included, verifies each
   request, and a refusal is never remembered, so signing in again works at once. The festival live window
   (GET /api/fiiu/live) is polled by the same phones every 30 s, so it shares the memo. */
const CHAT_POLL = /^\/api\/fiiu\/(?:questions\/[^/]+\/messages|live)$/;
const POLL_SESSION_MS = 30000, POLL_SESSION_MAX = 5000;
/* Routes that answer without a member and only personalise when there is one. A
   session-service outage serves them signed out instead of failing them. */
const OPTIONAL_SESSION_API = /^\/api\/(?:auth\/state|news|catalog(?:\/[a-z0-9-]{1,40})?)$/;
/* Routes that use only the member's id, email, name, role and account status, which
   the profile row carries. The full profile adds two reads to every request. */
const ID_ONLY_API = /^\/api\/(?:network\/places|users|users\/search|users\/[^/]+\/(?:follow|interactions)|recommendations\/[^/]+|cities|billing\/status|checkout|me\/export|me\/catalog-interests|me\/location\/(?:suggest|accept)|(?:admin\/)?catalog(?:\/.*)?|admin\/interests(?:\/.*)?|admin\/node-requests(?:\/.*)?|admin\/metrics(?:\/.*)?|(?:admin\/)?membership\/acceptances|admin\/membership\/founders(?:\/[^/]+)?)$/;
// A Stripe subscription in any of these states exists and can still bill the member.
const LIVE_SUBSCRIPTION_STATUSES = new Set(['pending', 'active', 'trialing', 'past_due', 'unpaid', 'paused']);
// The account deletion's upload refusals, by their wording, and the code the console translates each one by.
const DELETION_REFUSALS = [
  [/^An upload is in progress\b/, 'upload_in_progress'],
  [/^A course certificate is being uploaded\b/, 'certificate_upload_in_progress'],
  [/^An upload is awaiting reconciliation\b/, 'upload_awaiting_reconciliation'],
];
const INTERACTION_RATE_WINDOW_MS = 60 * 1000;
const INTERACTION_RATE_LIMIT = envInt('INTERACTION_RATE_LIMIT', 60);
const LINKEDIN_RE = /^https:\/\/(www\.)?linkedin\.com\/(in|company)\/[A-Za-z0-9_-]+/;
const CITY_SEARCH_MIN_QUERY = 2;
const MEMBER_SEARCH_MIN_QUERY = 2;
const MEMBER_SEARCH_LIMIT = 8;
const MEMBER_SEARCH_WINDOW_MS = 60 * 1000;
const MEMBER_SEARCH_RATE_LIMIT = envInt('MEMBER_SEARCH_RATE_LIMIT', 40);
const CATALOG_READ_RATE_LIMIT = envInt('CATALOG_READ_RATE_LIMIT', 60);
const CATALOG_WRITE_RATE_LIMIT = envInt('CATALOG_WRITE_RATE_LIMIT', 20);
const CATALOG_PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=60';
const CATALOG_KINDS = new Set(['opportunity', 'project', 'learning_circle', 'resource', 'case_study']);
const CATALOG_SUBTYPES = new Set(['job', 'consulting', 'grant', 'open_call', 'fellowship', 'other']);
const CATALOG_STATUSES = new Set(['draft', 'published', 'archived']);
/* Anything below either leaves the building (an external geocoder, Stripe) or
   reads the whole directory. Unlimited, one signed-in account could burn a
   third-party quota or hold the database busy for everyone else. */
const READ_RATE_LIMIT = envInt('READ_RATE_LIMIT', 60);          // per minute
const WRITE_RATE_LIMIT = envInt('WRITE_RATE_LIMIT', 60);        // per minute
const COSTLY_RATE_WINDOW_MS = 10 * 60 * 1000;
const COSTLY_RATE_LIMIT = envInt('COSTLY_RATE_LIMIT', 10);      // per ten minutes
const PLACE_TTL_MS = 30 * 24 * 60 * 60 * 1000;   // a city does not move
const NETWORK_GEOCODE_PER_REQUEST = envInt('NETWORK_GEOCODE_PER_REQUEST', 4);
// Total time one places build may spend waiting on the geocoder.
const NETWORK_GEOCODE_BUDGET_MS = envInt('NETWORK_GEOCODE_BUDGET_MS', 2000);
// A city the provider could not place (or a failed lookup) is not asked about again for this long.
const PLACE_MISS_TTL_MS = 10 * 60 * 1000;
const CITY_SEARCH_MAX_QUERY = 80;
const CITY_SEARCH_LIMIT = envInt('CITY_SEARCH_LIMIT', 8);
const CITY_SEARCH_CACHE_MS = 24 * 60 * 60 * 1000;
const CITY_SEARCH_MIN_INTERVAL_MS = envInt('CITY_SEARCH_MIN_INTERVAL_MS', 1000);
const CITY_SEARCH_BASE_URL = process.env.CITY_SEARCH_URL || 'https://geodb-free-service.wirefreethought.com/v1/geo/cities';
const CITY_SEARCH_ATTRIBUTION = 'GeoDB Cities';
const STATIC_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
const BASE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

// The types of the files the STATIC_* allowlists serve; a new kind of file needs its entry here too.
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

function securityHeaders(headers = {}) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    ...headers,
  };
  if (process.env.NODE_ENV === 'production') {
    h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return h;
}

function contentSecurityPolicy(env = process.env, courseRecordings = false) {
  const directives = [...BASE_CSP];
  if (courseRecordings) directives.push('frame-src https://drive.google.com https://www.youtube-nocookie.com https://player.vimeo.com');
  if (env.NODE_ENV === 'production') directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

function htmlSecurityHeaders(headers = {}, courseRecordings = false) {
  return securityHeaders({ 'Content-Security-Policy': contentSecurityPolicy(process.env, courseRecordings), ...headers });
}

// Keep provider callback data out of a member's destination, just as web/scripts/auth.js does.
const CALLBACK_FIELDS = new Set(['code', 'token', 'token_hash', 'access_token', 'refresh_token', 'id_token',
  'provider_token', 'provider_refresh_token', 'error', 'error_code', 'error_description', 'next']);
function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/dashboard.html';
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return '/dashboard.html';
  try {
    const parsed = new URL(value, 'https://nodal.local');
    if (parsed.origin !== 'https://nodal.local' || parsed.pathname.startsWith('//')) return '/dashboard.html';
    const normalized = path.posix.normalize(parsed.pathname);
    if (!normalized.startsWith('/') || normalized.startsWith('//')) return '/dashboard.html';
    for (const key of new Set(parsed.searchParams.keys())) {
      if (CALLBACK_FIELDS.has(key.toLowerCase())) parsed.searchParams.delete(key);
    }
    const fragment = new URLSearchParams(parsed.hash.slice(1));
    if ([...fragment.keys()].some(key => CALLBACK_FIELDS.has(key.toLowerCase()))) parsed.hash = '';
    return `${normalized}${parsed.search}${parsed.hash}`;
  } catch {
    return '/dashboard.html';
  }
}

function canonicalPathname(pathname) {
  try {
    const decoded = decodeURIComponent(pathname);
    if (decoded.includes('\0')) return null;
    const normalized = path.posix.normalize(decoded);
    return normalized.startsWith('/') ? normalized : `/${normalized}`;
  } catch {
    return null;
  }
}

export function createWindowRateLimiter({ windowMs, limit }) {
  const buckets = new Map();
  let sweptAt = 0;
  return {
    // How many buckets are held, so a test can see the sweep below keep the map bounded.
    get size() { return buckets.size; },
    take(key, now = Date.now()) {
      // buckets are only ever added, so an attacker rotating keys would grow
      // this map without bound; drop the expired ones as we go
      if (now - sweptAt > windowMs) {
        sweptAt = now;
        for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
      }
      const bucket = buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { ok: true, retryAfter: 0 };
      }
      if (bucket.count >= limit) {
        return { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
      }
      bucket.count += 1;
      return { ok: true, retryAfter: 0 };
    },
    // Whether take() would succeed, without spending anything.
    peek(key, now = Date.now()) {
      const bucket = buckets.get(key);
      return !bucket || now >= bucket.resetAt || bucket.count < limit;
    },
    /* Gives back one unit from take(). A budget that only counts failures takes
       before the outcome is known, so parallel attempts cannot all slip past it,
       and returns the unit when the attempt did not fail. */
    release(key) {
      const bucket = buckets.get(key);
      if (bucket && bucket.count > 0) bucket.count -= 1;
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

/* The expiry of a token shaped like a JWT, read without verifying the signature:
   enough to know that asking the auth provider about it is pointless, never
   enough to trust it. null when the value is not a JWT at all. */
function jwtExpiry(token) {
  const value = String(token || '');
  const parts = value.split('.');
  if (value.length > 8192 || parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const exp = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))?.exp;
    return Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

// GoTrue refresh tokens are short printable strings; empty, spaced or binary values are not.
const usableRefreshToken = value => /^[!-~]{1,2048}$/.test(String(value || ''));

// The same request with some cookies left out, for code that reads only req.headers.cookie.
function withoutCookies(req, names) {
  const cookie = String(req.headers.cookie || '').split(';')
    .filter(part => !names.includes(part.split('=')[0].trim()))
    .join(';');
  return { headers: { ...req.headers, cookie }, socket: req.socket, method: req.method, url: req.url };
}

/* Behind a proxy the leftmost X-Forwarded-For entry is whatever the client
   claimed, so keying a rate limit on it lets anyone reset their own bucket by
   rotating a header. Prefer X-Real-IP, which the proxy sets and a client cannot
   forge through it; otherwise take the rightmost hop, which is the address the
   nearest trusted proxy observed. */
/* Vercel always runs the app behind its own proxy, which sets X-Real-IP and X-Forwarded-For, so its headers are
   trusted there unless TRUST_PROXY is explicitly "false". Elsewhere only TRUST_PROXY=true trusts them. */
export function trustsProxy(env = process.env) {
  return env.TRUST_PROXY === 'true' || (env.VERCEL === '1' && env.TRUST_PROXY !== 'false');
}

function clientIp(req) {
  if (trustsProxy()) {
    const real = String(req.headers['x-real-ip'] ?? '').trim();
    if (real) return real.slice(0, 80);
    const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map((v) => v.trim()).filter(Boolean);
    if (chain.length) return chain[chain.length - 1].slice(0, 80);
  }
  return req.socket.remoteAddress || 'unknown';
}

function publicBaseUrl(env = process.env) {
  const vercelUrl = String(env.VERCEL_URL ?? '').trim();
  const configured = env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_APP_URL || (vercelUrl ? `https://${vercelUrl}` : '');
  if (!configured) {
    throw Object.assign(new Error('public base URL is required when payments are configured'), { status: 500 });
  }
  try {
    const url = new URL(configured);
    const loopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (!url.hostname || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
      throw new Error('invalid base URL');
    }
    return url.origin;
  } catch {
    throw Object.assign(new Error('public base URL is invalid'), { status: 500 });
  }
}

/* The Founder Membership 2027 (server/membership-offer.js) is sold through links Mariana
   creates in her own Mercado Pago (a payment link for S/ 499, and a plan of two
   charges); NODAL only sends members there and the team adds each payer. A link
   counts only on https and on Mercado Pago Peru or its short-link hosts, so a typo
   or a foreign address hides the option instead of sending money elsewhere. The
   amounts are the terms version's, never a setting. */
const PAYMENT_LINK_HOST = /^(?:[a-z0-9-]+\.)*mercadopago\.com\.pe$|^mpago\.l[ai]$/;
const PAYMENT_OPTIONS = [['once', 'MERCADOPAGO_LINK_ANNUAL'], ['installments', 'MERCADOPAGO_LINK_INSTALLMENTS']];
// A plain address, so the page's mailto: link can carry nothing else (no ?subject=, no second recipient).
const CONTACT_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
const OFFER_STARTS_AT = Date.parse(FUNDADORES_2027.effectiveFromAt), OFFER_ENDS_AT = Date.parse(FUNDADORES_2027.endsAt);
// What a Founder Membership purchase asks the member to tick (POST /api/membership/acceptances), all three every time.
const ACCEPTANCES = ['terms', 'payment', 'renewal'];
// The acceptances CSV holds the newest this many: far more than one offer period sells.
const MEMBERSHIP_EXPORT_LIMIT = 10000;
// The admin desk lists at most this many Founder badges, newest first: more than one offer period sells.
const FOUNDER_LIST_LIMIT = 2000;
// The downloads with the most personal data, each logged with who and when (see the request handler).
const LOGGED_DOWNLOADS = new Set(['/api/admin/fiiu/export', '/api/admin/membership/acceptances']);
/* Mercado Pago shows the team Lima time (UTC-05:00 all year), so the CSV gives each acceptance's time there too,
   as "YYYY-MM-DD HH:MM", beside the exact UTC instant. */
const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000;
function limaMinute(iso) {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? new Date(at - LIMA_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '';
}
// Each bad value is logged once per instance, by its setting's name only.
const rejectedSettings = new Set();
function rejectSetting(key, raw, message) {
  if (!rejectedSettings.has(key + raw)) { rejectedSettings.add(key + raw); console.warn(`${key} ${message}`); }
  return null;
}
function paymentLink(value, key) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
        && PAYMENT_LINK_HOST.test(url.hostname) && /[^/]/.test(url.pathname)) return url;
  } catch { /* reported below */ }
  return rejectSetting(key, raw, 'is not a Mercado Pago Peru checkout link; its payment option stays hidden');
}
// Keep this in sync with checkoutUrl() in web/scripts/payments.js. Short links are opaque
// and still require seller verification. A direct subscription needs exactly one plan.
function matchesPaymentOption(url, id) {
  const plans = url.searchParams.getAll('preapproval_plan_id');
  if (/^\/subscriptions\/checkout\/?$/i.test(url.pathname)) {
    return id === 'installments' && plans.length === 1 && /^[a-z0-9_-]+$/i.test(plans[0]);
  }
  if (plans.length || /^\/subscriptions(?:\/|$)/i.test(url.pathname)) return false;
  return id === 'once' || /^mpago\.l[ai]$/.test(url.hostname);
}
function contactEmail(value, key) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return raw.length <= 254 && validateEmail(raw) && CONTACT_EMAIL.test(raw) ? raw : rejectSetting(key, raw, 'is not a plain email address; the membership stays closed');
}
function complaintsUrl(value, key) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url.href;
  } catch { /* reported below */ }
  return rejectSetting(key, raw, 'is not an https address without credentials; the Libro de Reclamaciones link stays hidden');
}
// The options whose link is set, with the link: [{id, url}]. Only an acceptance hands a link out.
export function paymentOptions(env = process.env) {
  const links = PAYMENT_OPTIONS.flatMap(([id, key]) => {
    const url = paymentLink(env[key], key);
    return url ? [{ id, key, url }] : [];
  });
  // Tracking parameters, fragments and trailing slashes cannot turn one link into two products.
  const destination = ({url}) => url.origin + url.pathname.replace(/\/+$/, '');
  if (links.length === 2 && destination(links[0]) === destination(links[1])) {
    rejectSetting('MERCADOPAGO_LINK_ANNUAL and MERCADOPAGO_LINK_INSTALLMENTS', links[0].url.href, 'share a checkout destination; both payment options stay hidden');
    return [];
  }
  return links.flatMap(({ id, key, url }) => {
    if (!matchesPaymentOption(url, id)) {
      rejectSetting(key, url.href, 'does not match the configured payment option; its payment option stays hidden');
      return [];
    }
    return [{ id, url: url.href }];
  });
}
/* The contact for questions, non-renewal and refunds, and the Libro de Reclamaciones. The terms promise both; the
   email is required to sell, the book's link is shown once it is set. */
function membershipContact(env) {
  const email = contactEmail(env.MEMBERSHIP_CONTACT_EMAIL, 'MEMBERSHIP_CONTACT_EMAIL');
  const complaints = complaintsUrl(env.MEMBERSHIP_COMPLAINTS_URL, 'MEMBERSHIP_COMPLAINTS_URL');
  // 21 Oct 2026, the user's decision: sales open with the contact email alone; the Libro de Reclamaciones link joins
  // the pages once Sistema Urbano's book exists (null until then).
  return email || complaints ? { email, complaintsUrl: complaints } : null;
}
// Retain the merchant links while sales are paused. Reading the offer and accepting it share this gate.
function membershipState(env, at) {
  const contact = membershipContact(env);
  if (at >= OFFER_ENDS_AT) return { state: 'ended', contact, options: [] };
  if (env.MERCADOPAGO_CHECKOUT_ENABLED !== 'true') return { state: 'paused', contact, options: [] };
  const options = paymentOptions(env);
  const state = at >= OFFER_STARTS_AT && options.length && contact?.email ? 'open' : 'soon';
  return { state, contact, options: state === 'open' ? options : [] };
}

// The pages read state, checkout, offer, options (with their amounts) and contact; nothing else is sent.
export function publicBillingConfig(env = process.env, at = Date.now()) {
  const { state, contact, options } = membershipState(env, at);
  if (state === 'paused') return { checkout: false, state: 'soon', paused: true, offer: OFFER_VIEW, options: [], contact };
  if (state !== 'open') return { checkout: false, state, offer: OFFER_VIEW, options: [], contact };
  return { checkout: true, state, offer: OFFER_VIEW, options: options.map(({ id }) => OPTION_VIEWS[id]), contact };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const safeErrorMessage = (err) => (err instanceof Error ? err.message : String(err || 'unknown error'));

function cleanCityQuery(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, CITY_SEARCH_MAX_QUERY);
}

const cityCoordinate = (value, bound) => value !== null && value !== undefined && value !== ''
  && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= bound ? Number(value) : null;

// One GeoDB city row (createCitySearch asks GeoDB only); a row without a name is dropped.
function cityResultFromPlace(place) {
  if (!place?.city && !(place?.name && place?.countryCode)) return null;
  const name = String(place.city || place.name || '').trim();
  if (!name) return null;
  const region = String(place.region || '').trim();
  const country = String(place.country || '').trim();
  const label = [...new Set([name, region, country].filter(Boolean))].join(', ');
  return {
    name,
    label: label || name,
    region,
    country,
    countryCode: String(place.countryCode || '').toUpperCase(),
    lat: cityCoordinate(place.latitude, 90),
    lon: cityCoordinate(place.longitude, 180),
    source: 'geodb',
  };
}

export function createCitySearch({
  fetchImpl = fetch,
  baseUrl = CITY_SEARCH_BASE_URL,
  minIntervalMs = CITY_SEARCH_MIN_INTERVAL_MS,
  now = Date.now,
  wait = sleep,
  env = process.env,
  maxEntries = 256,
  requestTimeoutMs = 4500,
} = {}) {
  const cache = new MemoryCache({ now, maxEntries });
  const pending = new Map();
  let nextRequestAt = 0;
  return {
    async search(query, acceptLanguage = '') {
      const q = cleanCityQuery(query);
      if (q.length < CITY_SEARCH_MIN_QUERY) return { cities: [], attribution: CITY_SEARCH_ATTRIBUTION };
      const lang = String(acceptLanguage || '').slice(0, 120);
      const cacheKey = `${q.toLowerCase()}|${lang.toLowerCase()}`;
      const cached = await cache.get(cacheKey);
      if (cached) return cached;
      if (pending.has(cacheKey)) return pending.get(cacheKey);
      const delay = Math.max(0, nextRequestAt - now());
      if (delay > 2000 || pending.size >= 32) throw new Error('city provider busy');
      nextRequestAt = Math.max(now(), nextRequestAt) + Math.max(0, minIntervalMs);
      const operation = (async () => {
        if (delay) await wait(delay);

        const url = new URL(baseUrl);
        url.searchParams.set('limit', String(Math.min(Math.max(CITY_SEARCH_LIMIT, 1), 20)));
        url.searchParams.set('namePrefix', q);
        url.searchParams.set('sort', '-population');
        url.searchParams.set('types', 'CITY');
        if (env.CITY_SEARCH_CONTACT_EMAIL) url.searchParams.set('email', env.CITY_SEARCH_CONTACT_EMAIL);

        const headers = {
          Accept: 'application/json',
          'Accept-Language': lang || 'en,pt;q=0.9,es;q=0.8',
          'User-Agent': env.CITY_SEARCH_USER_AGENT || 'NODAL city search/1.0',
        };
        const appUrl = env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_APP_URL;
        if (appUrl) headers.Referer = appUrl;

        const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(requestTimeoutMs) });
        if (!res.ok) throw new Error(`city provider returned ${res.status}`);
        const payload = await res.json();
        const rows = Array.isArray(payload?.data) ? payload.data : payload;
        const seen = new Set();
        const cities = (Array.isArray(rows) ? rows.slice(0, 20) : [])
          .map(cityResultFromPlace)
          .filter(Boolean)
          .filter((city) => {
            const key = city.label.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        const value = { cities, attribution: CITY_SEARCH_ATTRIBUTION };
        await cache.set(cacheKey, value, CITY_SEARCH_CACHE_MS);
        return value;
      })();
      pending.set(cacheKey, operation);
      try { return await operation; } finally { pending.delete(cacheKey); }
    },
  };
}

/* Password-recovery and invitation emails, the FIIU summary and its check-in links
   use only the configured origin (server/supabase.js emailLinkOrigin). VERCEL_URL
   names one deployment, behind Vercel's protection, so the public site needs this. */
function requireExplicitOrigin(env) {
  const raw = String(env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_APP_URL || '').trim();
  if (!raw) throw new Error('PUBLIC_BASE_URL (or NEXT_PUBLIC_APP_URL) is required on Vercel Production; email links never use VERCEL_URL');
  let url;
  try { url = new URL(raw); } catch { throw new Error('PUBLIC_BASE_URL must be a valid https origin'); }
  if (url.protocol !== 'https:') throw new Error('PUBLIC_BASE_URL must use https');
  if (url.username || url.password) throw new Error('PUBLIC_BASE_URL must not contain credentials');
}

export function validateRuntimeConfig(env = process.env) {
  const backend = dataBackend(env);
  const vercelProduction = env.VERCEL_ENV === 'production';
  /* Off Vercel, clientIp() trusts proxy headers only for the exact string "true"; any other spelling would silently
     key every per-client limit on the proxy's own hop, so one visitor would spend the budget of everyone. On Vercel
     the proxy is always there (trustsProxy), so a missing or odd value must not stop production from booting. */
  if (env.VERCEL !== '1' && !['', 'true', 'false'].includes(env.TRUST_PROXY ?? '')) throw new Error('TRUST_PROXY must be "true" or "false"');
  if (vercelProduction && env.TRUST_PROXY === 'false') console.warn('TRUST_PROXY=false on Vercel Production: every visitor shares one rate-limit bucket');
  if (vercelProduction) requireExplicitOrigin(env);
  if (env.NODE_ENV === 'production') {
    if (backend === 'sqlite' && !env.DATABASE_PATH) throw new Error('DATABASE_PATH is required in production');
    if (env.COOKIE_SECURE === 'false') throw new Error('COOKIE_SECURE must not be false in production');
    publicBaseUrl(env);
  }
  if (backend === 'supabase') resolveSupabaseEnv(env, { requireServer: true });
  // The FIIU check-in secret must be strong when set; the dev clock override never reaches production.
  if (env.FIIU_CHECKIN_SECRET) resolveCheckinSecret(env, backend);
  if (env.NODE_ENV === 'production' && String(env.FIIU_CHECKIN_NOW ?? '').trim()) throw new Error('FIIU_CHECKIN_NOW must not be set in production');
  checkinClock(env, backend);
  paymentsConfig(env);
}

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  const payload = isObj ? JSON.stringify(body) : body;
  const responseHeaders = securityHeaders({
    'Content-Type': isObj ? 'application/json; charset=utf-8' : headers['Content-Type'] || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.writeHead(status, responseHeaders);
  res.end(payload);
}

function redirect(res, location, headers = {}) {
  res.writeHead(302, securityHeaders({
    Location: location,
    'Cache-Control': 'no-store',
    ...headers,
  }));
  res.end();
}

/* A private page asked for while the session service is down. The browser gets a
   page it can show, not a JSON error, and is asked to retry shortly. */
const UNAVAILABLE_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>NODAL</title></head>
<body>
<h1>NODAL is temporarily unavailable</h1>
<p>We could not check your sign-in just now. Please reload this page in a minute.</p>
<p lang="es">NODAL no está disponible en este momento. Recarga esta página en un minuto.</p>
<p lang="pt">A NODAL está temporariamente indisponível. Recarregue esta página em um minuto.</p>
</body>
</html>
`;

function sendUnavailablePage(req, res) {
  res.writeHead(503, htmlSecurityHeaders({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Retry-After': '30',
  }));
  res.end(req.method === 'HEAD' ? undefined : UNAVAILABLE_PAGE);
}

/* CSRF guard for state-changing requests: same-origin only */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      // Compare the complete origin, including scheme and port. Only a
      // configured reverse proxy can supply the original request protocol.
      const forwarded = trustsProxy() && req.headers['x-forwarded-proto'];
      const scheme = req.socket.encrypted || forwarded === 'https' ? 'https' : 'http';
      return Boolean(req.headers.host) && origin === new URL(`${scheme}://${req.headers.host}`).origin;
    } catch { return false; }
  }
  return true;
}

/* An oversized body is answered 413 while the rest of it is read and dropped: destroying the request reset the
   connection, which a browser reports as a network failure instead of the answer. Nothing past the cap is kept. */
const tooLarge = () => Object.assign(new Error('request too large'), { status: 413 });

function readJsonBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
      reject(Object.assign(new Error('expected application/json'), { status: 415 }));
      return;
    }
    let size = 0, over = false;
    const chunks = [];
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > max) { over = true; chunks.length = 0; reject(tooLarge()); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('expected object');
        resolve(body);
      }
      catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function readRawBody(req, { max = 128 * 1024, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0, over = false;
    const chunks = [];
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > max) { over = true; chunks.length = 0; reject(tooLarge()); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const bytes = Buffer.concat(chunks);
      resolve(binary ? bytes : bytes.toString('utf8'));
    });
    req.on('error', reject);
  });
}

function stripeTimestampToIso(value) {
  const seconds = Number(value);
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) && seconds > 0 ? date.toISOString() : '';
}

async function recordStripeEvent(repository, event, config) {
  const object = event?.data?.object;
  if (!object || typeof object !== 'object' || typeof event.id !== 'string' || !event.id.trim() ||
      typeof object.id !== 'string' || !object.id.trim() || typeof object.customer !== 'string' || !object.customer.trim()) return;
  if (event.livemode !== undefined && event.livemode !== config.secretKey.startsWith('sk_live_')) return;
  const rank = {
    'checkout.session.completed': 10,
    'customer.subscription.updated': 20,
    'customer.subscription.deleted': 30,
  }[event.type];
  if (!Number.isInteger(rank)) return;
  const mutation = {
    eventId: String(event.id || ''),
    eventType: String(event.type || ''),
    eventCreated: Number(event.created) || 0,
    eventRank: rank,
    stripeCustomerId: String(object.customer || ''),
    stripeSubscriptionId: null,
    stripeCheckoutSessionId: null,
    currentPeriodEnd: null,
  };
  if (event.type === 'checkout.session.completed') {
    /* Only a membership checkout counts. Another Checkout flow in the same Stripe
       account (a one-off payment, a Payment Link that accepts client_reference_id
       in its URL) must never mark a member as subscribed. */
    if (object.mode !== 'subscription' || typeof object.subscription !== 'string' || !object.subscription.trim()) return;
    /* createCheckoutSession always sets metadata.nodal_user_id, and a Payment Link
       cannot: one that only carries client_reference_id is not a NODAL checkout. */
    const userId = object.metadata?.nodal_user_id;
    if (typeof userId !== 'string' || !userId || object.client_reference_id !== userId) return;
    if (!(await repository.getUserById(userId))) return;
    const paid = object.payment_status === 'paid' || object.payment_status === 'no_payment_required';
    await repository.applyStripeEvent({
      ...mutation,
      userId,
      stripeSubscriptionId: String(object.subscription || ''),
      stripeCheckoutSessionId: String(object.id || ''),
      status: paid ? 'active' : 'pending',
    });
    return;
  }
  const metadataUserId = String(object.metadata?.nodal_user_id || '');
  const userId = metadataUserId && await repository.getUserById(metadataUserId) ? metadataUserId : null;
  await repository.applyStripeEvent({
    ...mutation,
    userId,
    stripeSubscriptionId: String(object.id || ''),
    status: event.type === 'customer.subscription.deleted' ? 'canceled' : object.status,
    // Stripe API 2025-03-31.basil moved the billing period from the subscription to its items.
    currentPeriodEnd: stripeTimestampToIso(object.current_period_end ?? object.items?.data?.[0]?.current_period_end),
  });
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

export function graphFingerprint(graph) {
  const state = {
    users: [...graph.users.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, user]) => [id, stableValue(user)]),
    follows: [...graph.follows.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, targets]) => [id, [...targets].sort()]),
    engagement: [...graph.engagement.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      /* The sort has to be a total order, or the fingerprint depends on the
         order rows came back in. Two events on one edge can share a timestamp
         and a weight — a follow and a like both weigh 3 — and neither store
         orders its reads past created_at, so the type has to break the tie. */
      .map(([edge, events]) => [edge, [...events].map(stableValue).sort(
        (a, b) => a.at - b.at || a.w - b.w || String(a.type).localeCompare(String(b.type)),
      )]),
  };
  return createHash('sha256').update(JSON.stringify(state)).digest('base64url').slice(0, 24);
}

/* A strong validator over the exact bytes the caller would receive. The globe
   polls often and usually nothing has changed, so this turns almost every poll
   into an empty 304 instead of a full roll-up. */
function entityTag(serialized) {
  return `"${createHash('sha256').update(serialized).digest('base64url').slice(0, 24)}"`;
}

/* 304 carries no body and no content type — and stays no-store, because this
   payload is built for one viewer and must never sit in a shared cache. */
function sendNotModified(res, etag) {
  res.writeHead(304, securityHeaders({ ETag: etag, 'Cache-Control': 'no-store' }));
  res.end();
}

function sanitizeProfilePatch(body) {
  if (!body || typeof body !== 'object') throw Object.assign(new Error('invalid profile payload'), { status: 400 });
  /* Server-owned: the role, and the Founder badge only an administrator gives (/api/admin/membership/founders). */
  const owned = ['app_role', 'appRole', 'role', 'permission'].some((key) => key in body) ? 'app_role'
    : ['founder', 'founderSince', 'founder_since'].some((key) => key in body) ? 'founder_since' : null;
  if (owned) throw Object.assign(new Error(`${owned} cannot be changed through profile updates`), { status: 400 });
  /* The name is a string, the other text fields a string or null (stored as empty). JSON can send an object instead,
     and String() of one such as {"toString":1} throws: refused here, with the field's own message, not a 500 below. */
  const text = (value) => value === undefined || value === null || typeof value === 'string';
  if ('fullName' in body && (typeof body.fullName !== 'string' || body.fullName.trim().length < 2)) {
    throw Object.assign(new Error('full name is required'), { status: 400 });
  }
  /* Both places a LinkedIn URL can arrive are checked, and each on its own:
     `??` only falls through on null/undefined, so an empty partC.linkedin used
     to skip the check entirely and let an arbitrary top-level `linkedin` — a
     javascript: URL among them — be stored and served to other members. */
  for (const li of [body.partC?.linkedin, body.linkedin]) {
    if (!text(li) || (li && !LINKEDIN_RE.test(li))) {
      throw Object.assign(new Error('LinkedIn link must use https://linkedin.com/in/...'), { status: 400 });
    }
  }
  const portfolio = body.partC?.portfolio ?? '';
  if (!text(portfolio) || (portfolio && !/^https?:\/\/\S+\.\S+/.test(portfolio))) {
    throw Object.assign(new Error('portfolio link must start with http:// or https://'), { status: 400 });
  }
  if (![body.title, body.city, body.partC?.bio, body.partC?.references, body.partC?.availability, body.indicators?.leadership, body.indicators?.transmission].every(text)) {
    throw Object.assign(new Error('invalid profile payload'), { status: 400 });
  }
  if (Object.hasOwn(body, 'directoryConsent')) {
    const { directoryConsent, ...fields } = body;
    if (typeof directoryConsent !== 'boolean') throw badRequest('directoryConsent must be a boolean');
    return { ...fields, partC: { ...fields.partC, consent: directoryConsent } };
  }
  // The previous dashboard included its cached checkbox with every name change and read receipt.
  // Only a deliberate choice may grant visibility. An older client can still withdraw.
  if (body.partC?.consent === true && ('fullName' in body || 'notifRead' in body)) {
    const partC = { ...body.partC };
    delete partC.consent;
    return { ...body, partC };
  }
  return body;
}

function requireAuth(res, user) {
  if (user) return true;
  send(res, 401, { error: 'authentication required' });
  return false;
}

function requireAdmin(res, user) {
  if (!requireAuth(res, user)) return false;
  if ((user.permission || user.role) === 'admin') return true;
  send(res, 403, { error: 'administrator access required' });
  return false;
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function oneQueryValue(params, name) {
  const values = params.getAll(name);
  if (values.length > 1) throw badRequest(`${name} is invalid`);
  return values[0];
}

function boundedQueryText(params, name, max) {
  const value = oneQueryValue(params, name);
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!text || text.length > max) throw badRequest(`${name} is invalid`);
  return text;
}

function catalogQueryFromUrl(params, { admin = false } = {}) {
  const allowed = new Set(['lang', 'kind', 'subtype', 'q', 'topic', 'location', 'featured', 'state', 'cursor', 'limit', ...(admin ? ['status'] : ['sort'])]);
  if ([...params.keys()].some((key) => !allowed.has(key))) throw badRequest('catalog query is invalid');
  const lang = oneQueryValue(params, 'lang');
  if (lang === '') throw badRequest('lang is invalid');
  const resolvedLang = lang || 'en';
  if (!['en', 'es', 'pt'].includes(resolvedLang)) throw badRequest('lang is invalid');
  const query = { lang: resolvedLang };
  if (params.has('sort')) {
    if (oneQueryValue(params, 'sort') !== 'recent' || params.has('cursor')) throw badRequest('sort is invalid');
    query.sort = 'recent';
  }
  const kind = boundedQueryText(params, 'kind', 160);
  if (kind !== undefined) {
    const kinds = kind.split(',').map((part) => part.trim());
    if (!kinds.length || kinds.some((part) => !part || !CATALOG_KINDS.has(part))) throw badRequest('kind is invalid');
    query.kind = kinds.join(',');
  }
  const subtype = boundedQueryText(params, 'subtype', 40);
  if (subtype !== undefined) {
    if (!CATALOG_SUBTYPES.has(subtype)) throw badRequest('subtype is invalid');
    query.subtype = subtype;
  }
  for (const [name, max] of [['q', 320], ['topic', 60], ['location', 180]]) {
    const value = boundedQueryText(params, name, max);
    if (value !== undefined) query[name] = value;
  }
  const featured = oneQueryValue(params, 'featured');
  if (featured !== undefined) {
    if (featured !== 'true' && featured !== 'false') throw badRequest('featured is invalid');
    query.featured = featured;
  }
  const state = oneQueryValue(params, 'state');
  if (state === '') throw badRequest('state is invalid');
  const resolvedState = state || (admin ? 'all' : 'open');
  if (!['open', 'all'].includes(resolvedState)) throw badRequest('state is invalid');
  query.state = resolvedState;
  const cursor = oneQueryValue(params, 'cursor');
  if (cursor !== undefined) {
    try { decodeCatalogCursor(cursor); } catch { throw badRequest('catalog cursor is invalid'); }
    query.cursor = cursor;
  }
  const limit = oneQueryValue(params, 'limit');
  if (limit !== undefined) {
    if (!/^[1-9]\d*$/.test(limit) || Number(limit) > 24) throw badRequest('limit is invalid');
    query.limit = Number(limit);
  }
  if (admin) {
    const status = oneQueryValue(params, 'status');
    if (status !== undefined) {
      if (!CATALOG_STATUSES.has(status)) throw badRequest('status is invalid');
      query.status = status;
    }
  } else if (params.has('status')) {
    throw badRequest('status is invalid');
  }
  return query;
}

function catalogViewer(user) {
  return user ? { id: user.id, permission: user.permission || user.role } : null;
}

/* lockedOpportunities: the viewer gets the locked opportunity card (not a Founder), so the list must not match
   an opportunity on the fields that card hides (db.js matchesCatalogQuery, supabase.js matchesCatalogList). */
function catalogPublicViewer(user, { lockedOpportunities = false } = {}) {
  const viewer = user ? { id: user.id, permission: 'member' } : null;
  return lockedOpportunities ? { ...viewer, lockedOpportunities: true } : viewer;
}

function catalogPublicProjection(item, lang, { interestStatus, historical = false, founder = false } = {}) {
  const localized = localizeCatalogItem(item, lang, { fallback: historical });
  const cover = item.coverUrl && item.status === 'published' && item.visibility === 'public' ? {coverUrl:item.coverUrl, coverAlt:item.coverAlt} : {};
  if (item.kind === 'opportunity' && !founder) {
    return {id:item.id, kind:item.kind, subtype:item.subtype, title:localized.title, organization:item.organization, ...cover,
      deadlineAt:item.deadlineAt, featured:Boolean(item.featured), locked:true, isClosed:isCatalogItemClosed(item)};
  }
  return {
    ...localized,
    publicByline: item.publicByline,
    ...cover,
    organization: item.organization,
    location: item.location,
    topics: item.topics,
    startsAt: item.startsAt,
    deadlineAt: item.deadlineAt,
    endDate: item.endDate,
    sourceLabel: item.sourceLabel,
    sourceUrl: publicCatalogUrl(item.sourceUrl),
    sourceVerifiedAt: item.sourceVerifiedAt,
    actionMode: item.actionMode,
    actionUrl: publicCatalogUrl(item.actionUrl),
    featured: Boolean(item.featured),
    isClosed: isCatalogItemClosed(item),
    ...(interestStatus === undefined ? {} : { interestStatus }),
  };
}

function catalogAdminInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('catalog item is invalid');
  try {
    return body.status === 'published' ? validateCatalogPublication(body) : validateCatalogDraft(body);
  } catch (err) {
    throw badRequest(safeErrorMessage(err));
  }
}

function requiredVersion(value) {
  if (!Number.isInteger(value) || value < 1) throw badRequest('version is invalid');
  return value;
}

async function adminInterestProjection(repository, interest) {
  if (!interest) return null;
  const user = repository.toApiUser(await repository.getUserById(interest.userId));
  const item = interest.item || await repository.getCatalogItem(interest.itemId, { permission: 'admin' });
  return {
    id: interest.id,
    version: interest.version,
    member: { name: user?.fullName || '', email: user?.email || '' },
    item: {
      itemId: interest.itemId,
      title: item?.translations?.en?.title || '',
      kind: item?.kind || '',
      organization: item?.organization || '',
    },
    message: interest.message,
    status: interest.status,
  };
}

function resolveUserId(param, sessionUser, useDb) {
  if (param === 'me') return sessionUser?.id ?? null;
  if (!useDb) return param;   // the test-only store mode has no sessions
  return sessionUser?.id === param ? param : null;
}

/* A browser asking for a page that does not exist (an address typed by hand, an
   old link) gets a small page with a way on (the home page, and the console, which
   asks a signed-out visitor to sign in first) instead of raw JSON; scripts, styles,
   images and other clients keep the JSON answer. The page has no script and never
   echoes the address. Its language follows the site's: a language picked on the
   site (an unmarked 'en' is the old automatic save), else the browser's, else
   Spanish. Its stylesheets carry no ?v= key, so right after a deploy they may be
   an hour old: harmless on a page this small. */
const NOT_FOUND_TEXT = {
  es: ['Página no encontrada', 'No encontramos esta página', 'Puede que la dirección tenga un error o que la página ya no exista.', 'Ir a la página de inicio', 'Ir a Mi panel'],
  en: ['Page not found', 'We could not find this page', 'The address may have a typo, or the page may no longer exist.', 'Go to the home page', 'Go to my console'],
  pt: ['Página não encontrada', 'Não encontramos esta página', 'O endereço pode ter um erro, ou a página pode não existir mais.', 'Ir para a página inicial', 'Ir para o painel'],
};
const SITE_LANGUAGES = ['es', 'en', 'pt'];
function requestLanguage(req, selected) {
  if (SITE_LANGUAGES.includes(selected)) return selected;
  const cookies = parseCookies(req.headers.cookie), saved = cookies.get('nodal.lang');
  if (SITE_LANGUAGES.includes(saved) && (saved !== 'en' || cookies.get('nodal.lang.chosen') === '1')) return saved;
  return String(req.headers['accept-language'] || '').split(',').map(tag => tag.trim().slice(0, 2).toLowerCase()).find(tag => SITE_LANGUAGES.includes(tag)) || 'es';
}
function notFound(req, res) {
  if (!/\btext\/html\b/.test(req.headers.accept || '')) { send(res, 404, { error: 'not found' }); return; }
  const lang = requestLanguage(req), [title, heading, hint, home, panel] = NOT_FOUND_TEXT[lang];
  res.writeHead(404, { ...htmlSecurityHeaders(), 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : `<!DOCTYPE html>
<html lang="${lang}" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>NODAL · ${title}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cline x1='20' y1='22' x2='44' y2='42' stroke='%2359bc53' stroke-width='5'/%3E%3Ccircle cx='20' cy='22' r='11' fill='%233d5c38'/%3E%3Ccircle cx='44' cy='42' r='8' fill='%2359bc53'/%3E%3C/svg%3E"><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/fiiu.css"></head>
<body class="f-page"><main class="f-shell"><section class="f-locked"><h1>${heading}</h1><p>${hint}</p><div class="f-actions"><a class="f-button" href="/">${home}</a><a class="f-button secondary" href="/dashboard.html">${panel}</a></div></section></main></body></html>
`);
}

/* Takes the canonical path — already decoded and normalised by
   canonicalPathname — so the private-page check and the file lookup can never
   disagree, and nothing is decoded a second time. */
async function serveStatic(req, res, canonical, pilotMode, { status = 200, enrollmentOpen = ENROLLMENT_OPEN, googleSignIn = false } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { error: 'method not allowed' }); return; }

  const filePath = staticSourcePath(enrollmentPage(canonical, enrollmentOpen));
  if (!filePath) { notFound(req, res); return; }

  const type = MIME[path.extname(filePath).toLowerCase()];
  if (!type) { notFound(req, res); return; }

  try {
    const raw = await fs.readFile(filePath);
    const data = type.startsWith('text/html') ? preparePageHtml(raw.toString('utf8'), { pilotMode, enrollmentOpen, googleSignIn }) : raw;
    // Mail clients load the email logo from another origin (vercel.json sends the same policy in production).
    const headers = type.startsWith('text/html') ? htmlSecurityHeaders({}, canonical === '/course.html')
      : securityHeaders(canonical.startsWith('/assets/email/') ? { 'Cross-Origin-Resource-Policy': 'cross-origin' } : {});
    res.writeHead(status, {
      ...headers,
      ...(canonical==='/dashboard.html'?{'Permissions-Policy':'camera=(), microphone=(), geolocation=(self), payment=()'}:{}),
      ...(['/login.html','/reset-password.html','/accept-invitation.html'].includes(canonical) ? { 'Referrer-Policy': 'no-referrer' } : {}),
      'Content-Type': type,
      // These shells hide their live contents on departure and confirm the current member on restoration.
      'Cache-Control': ['/dashboard.html', '/profile.html'].includes(canonical) ? 'private, no-cache' : type.startsWith('text/html') ? 'no-store' : STATIC_CACHE_CONTROL,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    notFound(req, res);
  }
}

export function staticSourcePath(pathname) {
  const rel = pathname === '/' ? 'index.html' : String(pathname || '').replace(/^\/+/, '');
  if (STATIC_PAGES.has(rel)) return path.join(WEB_ROOT, 'pages', rel);
  if (STATIC_SCRIPTS.has(rel)) return path.join(WEB_ROOT, 'scripts', rel);
  if (STATIC_STYLES.has(rel)) return path.join(WEB_ROOT, 'styles', rel);
  if (rel.startsWith('assets/fonts/')) {
    const name = rel.slice('assets/fonts/'.length);
    if (STATIC_FONTS.has(name)) return path.join(WEB_ROOT, 'assets', 'fonts', name);
  }
  if (rel.startsWith('assets/email/')) {
    const name = rel.slice('assets/email/'.length);
    if (STATIC_EMAIL_ASSETS.has(name)) return path.join(WEB_ROOT, 'assets', 'email', name);
  }
  if (rel.startsWith('assets/')) {
    const name = rel.slice('assets/'.length);
    if (STATIC_ASSETS.has(name)) return path.join(WEB_ROOT, 'assets', 'optimized', name);
  }
  return null;
}

export function createApp({
  /* A test-only fixture: an in-memory demo graph (server/store.js createStore) in place of a database. Nothing deployed
     passes it (api/index.js and npm start build the repository from the environment), and an app built with it has no
     sessions, page gates or admin checks, so a test of it says nothing about production. Every `!useDb` branch below
     serves only this mode. */
  store,
  db,
  cache = new MemoryCache(),
  payments = { config: paymentsConfig(), fetchImpl: fetch },
  citySearch = createCitySearch(),
  locationProvider = createLocationProvider(),
  repository = createRepository({ db, store }),
  pilotMode = process.env.PILOT_MODE !== 'false',
  enrollmentOpen = ENROLLMENT_OPEN,
  /* Sign-in with Google is offered only when the deployment says so, and only where the repository can finish it
     (see googleLive). Tests pass it themselves: Vercel runs the suite with the deployment's own environment. */
  googleSignIn = process.env.GOOGLE_SIGNIN_ENABLED === 'true',
  /* Where the Mercado Pago links and the membership contact are read: the deployment's environment, or a test's own
     (Vercel runs the suite with the former). */
  billingEnv = process.env,
  /* The membership's clock: whether the Founder Membership 2027 offer has ended, and when an acceptance was given. Node
     requests read it too: their stamps, the Lima day of the email ceiling and the 12-month purge. Tests move it. */
  now = () => Date.now(),
  /* Where server errors are reported besides the log. Only the deployed entry points (api/index.js, npm start) pass
     createErrorReporter(), which sends to Sentry when SENTRY_DSN is set; an app built anywhere else, a test included,
     reports nothing, so a Vercel build running the suite with the production environment sends nothing. */
  errorReport = { enabled: false, report: async () => false },
  courseStore = repository?.database ? createCourseStore({db:repository.database}) : repository?.kind === 'supabase' ? createCourseStore() : null,
  trainingStore = courseStore?.createTrainingStore?.() ?? null,
  fiiuStore = repository?.database ? createFiiuStore({db:repository.database}) : repository?.kind === 'supabase' ? createFiiuStore() : null,
  /* {secret, now} for the rotating FIIU check-in codes: FIIU_CHECKIN_SECRET, else derived from the Supabase server
     key, else (SQLite) random per process; the clock honours FIIU_CHECKIN_NOW only on a local SQLite server. */
  fiiuCheckin = fiiuStore ? {
    secret: resolveCheckinSecret(process.env, repository?.kind === 'supabase' ? 'supabase' : 'sqlite'),
    now: checkinClock(process.env, repository?.kind === 'supabase' ? 'supabase' : 'sqlite'),
  } : null,
  /* The festival programme with the organisers' edits (server/fiiu-programme.js), read at most every 30 s per instance.
     One for the festival API and the conversations, so a save clears the memo both read. */
  fiiuProgramme = fiiuStore ? createProgramme({ store: fiiuStore }) : null,
  // text => {size, modules} QR encoder for the check-in screen; null makes the API answer qr: null.
  encodeQr = encodeQrCode,
  /* The FIIU registration summary email (server/fiiu-email.js), sent after a first registration, or null (off).
     Supabase sends through EMAIL_SMTP_URL; a local SQLite server only to a loopback mail catcher, so local work and
     tests never reach a real provider. Tests inject an outbox. */
  fiiuConfirmation = fiiuStore ? createRegistrationConfirmation({ loopbackOnly: repository?.kind !== 'supabase' }) : null,
  // The organisers' one-off closing-party announcement (server/fiiu-notices.js), gated exactly like the summary email.
  fiiuPartyNotice = fiiuStore ? createPartyNotice({ loopbackOnly: repository?.kind !== 'supabase' }) : null,
  // Summary emails per hour: per account, and for the whole server instance (see fiiuEmailCeiling below).
  fiiuEmailLimits = { perAccount: 3, overall: 60 },
  /* The organiser's "Send the summary" and "Announce the party" buttons (POST /api/admin/fiiu/confirmations and
     /api/admin/fiiu/notices/closing-party): emails per request and per UTC day, defaults in
     server/fiiu-confirmations.js. Their requests spend the FIIU write budget (fiiuWriteLimiter). */
  fiiuBackfill = {},
  // The FIIU block conversations (questions, chat, likes and files), on the FIIU tables' backend. They read the FIIU
  // registrations, so a server without the FIIU store (fiiuStore: null) has none either.
  talkStore = !fiiuStore ? null : repository?.database ? createTalkStore({db:repository.database}) : repository?.kind === 'supabase' ? createTalkStore() : null,
  // Overrides for TALK_RATE_LIMITS, and the conversations' clock (registration memo, timestamps, upload grace); tests set both.
  talkLimits = TALK_RATE_LIMITS,
  talkClock = Date.now,
  // The byte windows of the download budget course and festival files share (courses-api.js); tests shrink it.
  downloadLimits = DOWNLOAD_LIMITS,
  workspaceStore = repository?.database ? createSqliteWorkspace(repository.database)
    : repository?.kind === 'supabase' ? createHostedWorkspace() : null,
  newsStore = repository?.database ? createNewsStore({db:repository.database}) : repository?.kind === 'supabase' ? createNewsStore() : null,
  // Organisation node requests from the landing page (server/node-requests-api.js), on the same backend as the news.
  nodeRequestStore = repository?.database ? createNodeRequestStore({db:repository.database}) : repository?.kind === 'supabase' ? createNodeRequestStore() : null,
  /* The team's email for each node request (server/node-requests-email.js), or null (stored as 'off'). Gated like the
     FIIU summary: a local SQLite server only sends to a loopback mail catcher. Tests inject a notifier. */
  nodeRequestNotice = nodeRequestStore ? createNodeRequestNotice({ loopbackOnly: repository?.kind !== 'supabase' }) : null,
  // Overrides for NODE_REQUEST_RATE_LIMITS; tests raise them to send more than twenty requests from one address.
  nodeRequestLimits = NODE_REQUEST_RATE_LIMITS,
  // Daily visit totals (server/visits-api.js), on the same backend as the news; null leaves the route answering 204.
  visitStore = repository?.database ? createVisitStore({db:repository.database}) : repository?.kind === 'supabase' ? createVisitStore() : null,
  // Overrides for VISIT_RATE_LIMITS; tests lower them.
  visitLimits = VISIT_RATE_LIMITS,
  /* The admin home's figures (server/metrics-repository.js), built last so the other stores' SQLite tables exist; null
     leaves GET /api/admin/metrics to the 404. metricsOptions is spread into createMetricsApi (tests shorten deadlineMs). */
  metricsStore = repository?.database ? createMetricsStore({db:repository.database}) : repository?.kind === 'supabase' ? createMetricsStore() : null,
  metricsOptions = {},
  /* BUC's publication feed (server/buc.js): off, making no request, unless BUC_FEED_URL is an https address. Tests
     inject a reader with a fake fetch. */
  bucFeed = bucFeedFromEnv(),
} = {}) {
  const useDb = Boolean(repository);
  /* A provider failure a route answers itself (sign-up, sign-in, password recovery, course invitations and participants)
     is reported as the global handler would report it. Deliberate "not configured" answers are left out. */
  const reportAnswer = (req, status, error, { logged = false } = {}) => {
    if (status < 500) return false;
    const err = error instanceof Error ? error : new Error(String(error));
    if (!logged) console.error('request error:', diagnosticMessage(err));
    return errorReport.report(err, { method: req.method, route: routeOf(req.url), status });
  };
  const networkSnapshots = repository ? createNetworkSnapshots(repository) : null;
  const placeSnapshots = new WeakMap();
  const fingerprints = new WeakMap();
  const fingerprintOf = graph => {
    if (!fingerprints.has(graph)) fingerprints.set(graph, graphFingerprint(graph));
    return fingerprints.get(graph);
  };
  // The Supabase backend has both halves of the flow; the local one has neither, so there the routes do not exist.
  const googleLive = googleSignIn && ['startGoogleSignIn', 'completeGoogleSignIn', 'googleSignInReturn', 'clearGoogleSignIn'].every(name => typeof repository?.[name] === 'function');
  const googleCallbackLimiter = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: GOOGLE_CALLBACK_RATE_LIMIT });
  /* Back to sign-in from a Google sign-in that did not end in a session: our own marker and nothing of the provider's,
     with where the flow was going (read from its signed cookie) and the header that ends it. The address that asked is
     never passed on as a referrer, and the empty fragment keeps one left on it from travelling (RFC 9110 §10.2.2). */
  const googleBack = (req, res, outcome, flow) => {
    const marker = ['cancelled', 'unavailable', 'rate'].includes(outcome) ? outcome : 'failed';
    redirect(res, `/login.html?google=${marker}&next=${encodeURIComponent(safeNext(flow?.next))}&lang=${requestLanguage(req, flow?.lang)}#`,
      { 'Referrer-Policy': 'no-referrer', 'Set-Cookie': [repository.clearGoogleSignIn()] });
  };
  const authAccountLimiter = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: AUTH_RATE_LIMIT });
  const authIpLimiter = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: AUTH_IP_RATE_LIMIT });
  const authAllowed = (limiter, key, res) => {
    const rate = limiter.take(key);
    if (rate.ok) return true;
    send(res, 429, { error: 'too many authentication attempts' }, { 'Retry-After': String(rate.retryAfter) });
    return false;
  };
  const authAccountKey = (action, email) => `${action}:${createHash('sha256').update(email).digest('hex')}`;
  // Failed sign-ins for one account from every requester together (see AUTH_ACCOUNT_RATE_LIMIT).
  const authAddressLimiter = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: AUTH_ACCOUNT_RATE_LIMIT });
  const signupEmailCeiling = createWindowRateLimiter({ windowMs: 60 * 60 * 1000, limit: SIGNUP_EMAIL_HOURLY_LIMIT });
  /* Recovery emails: three per address per requester, so nobody can spend a
     member's budget for them, and ten per address from everyone together, so one
     inbox cannot be flooded from many places. */
  const recoveryEmailLimiter = createWindowRateLimiter({ windowMs: 15 * 60 * 1000, limit: 3 });
  const recoveryAddressLimiter = createWindowRateLimiter({ windowMs: 15 * 60 * 1000, limit: 10 });
  /* Recovery requests from one network (venue Wi-Fi, a carrier's shared IP):
     room for a queue of people resetting together, while one address still
     cannot spend the shared email quota in minutes. Completing a reset sends no
     email and gets the classroom budget. */
  const recoveryIpLimiter = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: 40 });
  const sessionRefreshFailures = createWindowRateLimiter({ windowMs: AUTH_RATE_WINDOW_MS, limit: SESSION_REFRESH_FAILURE_LIMIT });
  // The repository's own cleared-cookie headers; a logout without an access token makes no provider call.
  const clearedSessionCookies = async () => (await repository.logout({ headers: {} }, process.env))?.cookies || [];

  /* Supabase sessions cost GoTrue calls: /user for the access token and, when that
     is rejected, a refresh, which GoTrue rate-limits per IP (this server's IP).
     Cookies are checked here first, so a value that cannot be a session is never
     sent, and the refreshes one client address can make fail are budgeted. */
  function sessionCookieState(req) {
    const cookies = parseCookies(req.headers.cookie);
    const expiry = jwtExpiry(cookies.get(SUPABASE_ACCESS_COOKIE));
    return {
      present: cookies.has(SUPABASE_ACCESS_COOKIE) || cookies.has(SUPABASE_REFRESH_COOKIE),
      liveAccess: expiry !== null && expiry * 1000 > Date.now(),
      refreshUsable: usableRefreshToken(cookies.get(SUPABASE_REFRESH_COOKIE)),
      budgetKey: `session-refresh:${clientIp(req)}`,
    };
  }
  async function resolveRequestSession(req, options) {
    if (repository.kind !== 'supabase') return repository.resolveSession(req, options);
    const { present, liveAccess, refreshUsable, budgetKey } = sessionCookieState(req);
    if (!present) return { user: null, cookies: [] };
    if (liveAccess) {
      // The provider may still reject the token (revoked, forged) and fall back to the refresh token.
      const mayRefresh = refreshUsable && sessionRefreshFailures.peek(budgetKey);
      const result = await repository.resolveSession(mayRefresh ? req : withoutCookies(req, [SUPABASE_REFRESH_COOKIE]), options);
      if (mayRefresh && !result.user && result.cookies?.length) sessionRefreshFailures.take(budgetKey);
      return result;
    }
    // Missing, expired or malformed access token: only a refresh can lead to a session.
    if (!refreshUsable) return { user: null, cookies: await clearedSessionCookies() };
    // Over budget: signed out for this request, cookies kept for when the budget returns.
    if (!sessionRefreshFailures.take(budgetKey).ok) return { user: null, cookies: [] };
    let result;
    try {
      result = await repository.resolveSession(withoutCookies(req, [SUPABASE_ACCESS_COOKIE]), options);
    } finally {
      // Only a refresh the provider rejected stays counted; a session or an outage hands the unit back.
      if (!result || result.user) sessionRefreshFailures.release(budgetKey);
    }
    return result;
  }
  const pollSessions = new Map();
  async function resolvePollSession(req, options) {
    const token = parseCookies(req.headers.cookie).get(SUPABASE_ACCESS_COOKIE);
    if (!token) return resolveRequestSession(req, options);
    const key = createHash('sha256').update(token).digest('hex'), now = talkClock(), hit = pollSessions.get(key);
    if (hit && now < hit.until) return { user: hit.user, cookies: [] };
    pollSessions.delete(key);
    const session = await resolveRequestSession(req, options);
    if (session.user && !session.cookies?.length) {
      const expiry = jwtExpiry(token);
      pollSessions.set(key, { user: session.user, until: Math.min(now + POLL_SESSION_MS, expiry === null ? Infinity : expiry * 1000) });
      if (pollSessions.size > POLL_SESSION_MAX) pollSessions.delete(pollSessions.keys().next().value);
    }
    return session;
  }
  /* Sign-out revokes the session at the provider and may redeem the refresh token
     to do it. The route takes no other budget, so a token that cannot be live is
     not sent, and each refresh it may cost reserves a unit of the same per-address
     budget. The unit is handed back unless the provider rejected that refresh
     token, so members signing out together from one school network never use up
     the budget their classmates' session refreshes depend on. Over budget, the
     cookies are still cleared here; only the revocation is skipped. */
  async function logoutSession(req) {
    if (repository.kind !== 'supabase') return repository.logout(req, process.env);
    const { liveAccess, refreshUsable, budgetKey } = sessionCookieState(req);
    const drop = [];
    if (!liveAccess) drop.push(SUPABASE_ACCESS_COOKIE);
    const reserved = refreshUsable && sessionRefreshFailures.take(budgetKey).ok;
    if (!reserved) drop.push(SUPABASE_REFRESH_COOKIE);
    let result;
    try {
      result = await repository.logout(drop.length ? withoutCookies(req, drop) : req, process.env);
    } finally {
      if (reserved && !result?.refreshRejected) sessionRefreshFailures.release(budgetKey);
    }
    return result;
  }
  const interactionLimiter = createWindowRateLimiter({ windowMs: INTERACTION_RATE_WINDOW_MS, limit: INTERACTION_RATE_LIMIT });
  const recommendationLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: READ_RATE_LIMIT });
  // each search walks the whole directory, so it is bounded per member
  const searchLimiter = createWindowRateLimiter({ windowMs: MEMBER_SEARCH_WINDOW_MS, limit: MEMBER_SEARCH_RATE_LIMIT });
  const readLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: READ_RATE_LIMIT });
  const catalogReadLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: CATALOG_READ_RATE_LIMIT });
  const catalogWriteLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: CATALOG_WRITE_RATE_LIMIT });
  /* Polling has its own budget so an open globe cannot starve directory
     search. The browser refreshes every 15 seconds with jitter. */
  const networkLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: envInt('NETWORK_RATE_LIMIT', 40) });
  const writeLimiter = createWindowRateLimiter({ windowMs: 60 * 1000, limit: WRITE_RATE_LIMIT });
  /* Each Founder Membership acceptance stores a row that outlives the account, and the team reads them all in one CSV: a
     member records at most this many an hour, far more than choosing an option and changing one's mind needs. */
  const membershipAcceptanceLimiter = createWindowRateLimiter({ windowMs: 60 * 60 * 1000, limit: 10 });
  const locationLimiter = createWindowRateLimiter({windowMs:60000,limit:6});
  const costlyLimiter = createWindowRateLimiter({ windowMs: COSTLY_RATE_WINDOW_MS, limit: COSTLY_RATE_LIMIT });
  /* City names change hands rarely and cities never move, so a resolved point
     is cached for a month. Returns null when the provider cannot place it —
     the member is told, rather than being dropped somewhere wrong. */
  const placeKey = (city) => `place:v1:${String(city).trim().toLowerCase()}`;
  async function resolveCity(city, acceptLanguage) {
    const key = placeKey(city);
    const remembered = await cache.get(key);
    /* A miss is remembered too, for a shorter time. Otherwise every rebuild of the
       globe's places asked a failing (or rate-limited) provider about the same
       cities again, one after another, inside the request. */
    if (remembered === 'null') return null;
    if (remembered) { try { return JSON.parse(remembered); } catch { /* refetch */ } }
    let point = null;
    try {
      const found = await citySearch.search(city, acceptLanguage);
      const best = (found.cities || []).find((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon));
      if (best) point = { lat: best.lat, lon: best.lon, label: best.label || city };
    } catch { point = null; }
    try {
      await cache.set(key, point ? JSON.stringify(point) : 'null', point ? PLACE_TTL_MS : PLACE_MISS_TTL_MS);
    } catch { /* an unavailable cache only costs a later lookup */ }
    return point;
  }
  // Whether resolveCity remembers a point for the city, from the cache alone: never a request to the provider.
  async function cityPlaced(city) {
    try {
      const remembered = await cache.get(placeKey(city));
      return Boolean(remembered && remembered !== 'null' && JSON.parse(remembered));
    } catch { return false; }
  }

  /* Keyed by session when there is one, by address otherwise, so a limit
     follows the account rather than a shared office IP. */
  const throttle = (limiter, res2, req2, user, scope) => {
    const rate = limiter.take(`${scope}:${user?.id || clientIp(req2)}`);
    if (rate.ok) return true;
    send(res2, 429, { error: 'too many requests' }, { 'Retry-After': String(rate.retryAfter) });
    return false;
  };
  const courseReadLimiter=createWindowRateLimiter({windowMs:60000,limit:120});
  const courseWriteLimiter=createWindowRateLimiter({windowMs:60000,limit:40});
  const courseUploadLimiter=createWindowRateLimiter({windowMs:60000,limit:6});
  const courseInvitationLimiter=createWindowRateLimiter({windowMs:60000,limit:6});
  const courseParticipants=courseStore?createCourseParticipants({store:courseStore,userRepository:repository}):null;
  const fiiuReadLimiter=createWindowRateLimiter({windowMs:60000,limit:120});
  // Organiser reads: at the door rush one organiser account polls /api/admin/fiiu/* from two or three desk devices, the
  // dashboards and the QR screens together, which outran 120 a minute. Platform administrators read those on a budget of
  // their own; members, the organiser's own member reads and the full-table export keep the per-account one above.
  const fiiuOrganiserReadLimiter=createWindowRateLimiter({windowMs:60000,limit:600});
  const organiserRead=(user,pathname)=>user?.permission==='admin'&&pathname.startsWith('/api/admin/fiiu/')&&pathname!=='/api/admin/fiiu/export';
  // Festival attendees may open the public programme from the same venue Wi-Fi.
  // Keep that shared-IP budget separate from private per-account operations.
  const fiiuPublicReadLimiter=createWindowRateLimiter({windowMs:60000,limit:600});
  const fiiuWriteLimiter=createWindowRateLimiter({windowMs:60000,limit:30});
  // Door check-in: one organiser account may confirm a queue of arrivals from several
  // devices, so attendance toggles have their own budget and never spend or exhaust
  // the one for reviews, settings and publications.
  const fiiuCheckInLimiter=createWindowRateLimiter({windowMs:60000,limit:300});
  // Attendee QR check-ins: a person scans once per block, so 20 a minute leaves room for retries while making the
  // 6-character fallback code impractical to guess. Separate, so it never spends registration or organiser budgets.
  const fiiuSelfCheckInLimiter=createWindowRateLimiter({windowMs:60000,limit:20});
  // Summary emails: three per account per hour, so registering and cancelling in a loop cannot turn NODAL into a mailer,
  // and a ceiling across all accounts (60 an hour per server instance), which slows a handful of accounts doing that.
  // It does not by itself protect the sending account's daily quota (about 500 for Gmail, 2,000 for Workspace): 60 an
  // hour is 1,440 a day, and each Vercel instance keeps its own count. A durable per-day send ledger is the open
  // follow-up (October 3 review, fiiu-1). The account limit is checked first, so one account never spends the shared
  // ceiling beyond its own three. A registration over either limit keeps confirmation_status 'none' for the backfill.
  const fiiuEmailLimiter=createWindowRateLimiter({windowMs:60*60*1000,limit:fiiuEmailLimits.perAccount});
  const fiiuEmailCeiling=createWindowRateLimiter({windowMs:60*60*1000,limit:fiiuEmailLimits.overall});
  // Check-in links point at the configured public origin; only a server outside production falls back to its Host.
  const fiiuPublicOrigin=req=>{try{return publicBaseUrl();}catch(err){if(process.env.NODE_ENV==='production')throw err;return new URL(`http://${req.headers.host}`).origin;}};
  const fiiuApi=fiiuStore?createFiiuApi({store:fiiuStore,sameOrigin,send,checkin:fiiuCheckin??{},encodeQr,publicOrigin:fiiuPublicOrigin,
    confirmation:fiiuConfirmation,emailAllowed:user=>fiiuEmailLimiter.take(`fiiu-email:${user.id}`).ok&&fiiuEmailCeiling.take('fiiu-email:all').ok,backfill:fiiuBackfill,partyNotice:fiiuPartyNotice,programme:fiiuProgramme,
    rateLimit:(req,res,user,pathname)=>['GET','HEAD'].includes(req.method)?(organiserRead(user,pathname)?throttle(fiiuOrganiserReadLimiter,res,req,user,'fiiu-organiser'):throttle(user?fiiuReadLimiter:fiiuPublicReadLimiter,res,req,user,'fiiu'))
      :req.method==='PUT'&&/^\/api\/admin\/fiiu\/registrations\/[^/]+\/attendance$/.test(pathname)?throttle(fiiuCheckInLimiter,res,req,user,'fiiu-checkin')
      :req.method==='POST'&&pathname==='/api/fiiu/checkin'?throttle(fiiuSelfCheckInLimiter,res,req,user,'fiiu-self-checkin')
      :throttle(fiiuWriteLimiter,res,req,user,'fiiu'),
  }):null;
  // One download budget for course files and festival files, so an account cannot double its Storage egress.
  const downloads=createByteBudget(downloadLimits);
  /* Conversations: each kind of write has its own per-account budget, so a lively chat never blocks likes or an
     organiser's moderation, and file reads have one, so thumbnails never spend what the sync polls need. The pulse
     asks for none (see SESSIONLESS_API); every other read is a signed-in account's. */
  const talkLimit={...TALK_RATE_LIMITS,...talkLimits};
  const talkMessageLimiter=createWindowRateLimiter({windowMs:60000,limit:talkLimit.message}),talkUploadLimiter=createWindowRateLimiter({windowMs:60000,limit:talkLimit.upload}),talkLikeLimiter=createWindowRateLimiter({windowMs:60000,limit:talkLimit.like}),talkModerateLimiter=createWindowRateLimiter({windowMs:60000,limit:talkLimit.moderate}),talkFileLimiter=createWindowRateLimiter({windowMs:60000,limit:talkLimit.file});
  // The festival live window: one view per instance every 15 s, on the conversations' clock (tests move it).
  const fiiuLive=talkStore&&fiiuStore&&fiiuProgramme?createLive({fiiuStore,talkStore,programme:fiiuProgramme,clock:talkClock}):null;
  const talkApi=talkStore?createTalkApi({store:talkStore,sameOrigin,send,downloads,encodeQr,publicOrigin:fiiuPublicOrigin,clock:talkClock,programme:fiiuProgramme,live:fiiuLive,
    rateLimit:(req,res,user,pathname,kind)=>throttle({read:fiiuReadLimiter,file:talkFileLimiter,message:talkMessageLimiter,upload:talkUploadLimiter,like:talkLikeLimiter,moderate:talkModerateLimiter}[kind]??fiiuWriteLimiter,res,req,user,`fiiu-talk-${kind}`),
  }):null;
  // BUC readings come from the CDN for most readers; what reaches an instance gets the venue-Wi-Fi budget of the programme.
  const readingsLimiter=createWindowRateLimiter({windowMs:60000,limit:600});
  // NODAL news: guests read the public feed from shared venue or office Wi-Fi, so their budget mirrors the FIIU
  // public read one; the desk's writes share a small per-account budget.
  const workspaceReadLimiter = createWindowRateLimiter({ windowMs: 60000, limit: 120 });
  const workspaceWriteLimiter = createWindowRateLimiter({ windowMs: 60000, limit: 60 });
  const newsReadLimiter=createWindowRateLimiter({windowMs:60000,limit:120});
  const newsPublicReadLimiter=createWindowRateLimiter({windowMs:60000,limit:600});
  const newsWriteLimiter=createWindowRateLimiter({windowMs:60000,limit:30});
  const newsApi=newsStore?createNewsApi({store:newsStore,sameOrigin,send,
    rateLimit:(req,res,user)=>['GET','HEAD'].includes(req.method)?throttle(user?newsReadLimiter:newsPublicReadLimiter,res,req,user,'news')
      :throttle(newsWriteLimiter,res,req,user,'news-write'),
  }):null;
  /* Node requests: the public form's budgets per client address and per email address (sha256, like the sign-up's
     account key), and the desk's writes on a per-account budget like the news desk's. */
  const nodeRequestLimit={...NODE_REQUEST_RATE_LIMITS,...nodeRequestLimits};
  const nodeRequestIpLimiter=createWindowRateLimiter({windowMs:60*60*1000,limit:nodeRequestLimit.perAddress});
  const nodeRequestEmailLimiter=createWindowRateLimiter({windowMs:24*60*60*1000,limit:nodeRequestLimit.perEmail});
  const nodeRequestEmailKey=email=>`node-request-email:${createHash('sha256').update(email).digest('hex')}`;
  const nodeRequestWriteLimiter=createWindowRateLimiter({windowMs:60000,limit:30});
  const founderTerm = (id, at = now()) => trainingStore?.getTerm(id, new Date(at).toISOString());
  const hasFounderAccess = async id => Boolean((await founderTerm(id))?.active);
  async function hasActiveFounderMembership(id, at) {
    const term = await founderTerm(id, at);
    if (typeof term?.active !== 'boolean') throw new Error('Founder membership status unavailable');
    return term.active;
  }
  const nodeRequestApi=nodeRequestStore?createNodeRequestApi({store:nodeRequestStore,notify:nodeRequestNotice,hasFounderAccess,sameOrigin,send,now,
    ipAllowed:(req,res)=>throttle(nodeRequestIpLimiter,res,req,null,'node-request'),
    emailAllowed:(email,res)=>{
      const rate=nodeRequestEmailLimiter.take(nodeRequestEmailKey(email));
      if(rate.ok)return true;
      send(res,429,{error:'too many requests'},{'Retry-After':String(rate.retryAfter)});return false;
    },
    // A request the store could not keep gives its unit back (taken first, so parallel requests cannot all slip past).
    emailRelease:email=>nodeRequestEmailLimiter.release(nodeRequestEmailKey(email)),
    adminRateLimit:(req,res,user)=>throttle(nodeRequestWriteLimiter,res,req,user,'node-request-write'),
  }):null;
  const visitLimit={...VISIT_RATE_LIMITS,...visitLimits};
  const visitAddressLimiter=createWindowRateLimiter({windowMs:60000,limit:visitLimit.perAddress});
  const visitCeiling=createWindowRateLimiter({windowMs:60000,limit:visitLimit.ceiling});
  const visitApi=createVisitApi({store:visitStore,send,sameOrigin,now,writeMs:visitLimit.writeMs,pauseMs:visitLimit.pauseMs,
    addressAllowed:(req,res)=>throttle(visitAddressLimiter,res,req,null,'visit'),
    ceilingAllowed:()=>visitCeiling.take('visit:all').ok,
  });
  /* The admin home's indicators: 60 reads a minute per account, and 6 a minute for a recomputation (?fresh=1). A failed
     part is reported under the metrics route: the computation is shared, so the request that started it is not named. */
  const metricsReadLimiter=createWindowRateLimiter({windowMs:60000,limit:60});
  const metricsHeavyLimiter=createWindowRateLimiter({windowMs:60000,limit:6});
  const metricsApi=useDb&&metricsStore?createMetricsApi({store:metricsStore,visitStore,fiiuStore,fiiuProgramme,courseStore,sameOrigin,send,now,
    rateLimit:(req,res,user,kind)=>throttle(kind==='heavy'?metricsHeavyLimiter:metricsReadLimiter,res,req,user,kind==='heavy'?'metrics-heavy':'metrics'),
    report:error=>reportAnswer({method:'GET',url:'/api/admin/metrics'},503,error),
    ...metricsOptions,
  }):null;
  const trainingApi=trainingStore?createTrainingApi({store:trainingStore,courses:courseStore,users:repository,sameOrigin,send,now,
    allowed:(req,res,user)=>throttle(req.method==='GET'?courseReadLimiter:courseWriteLimiter,res,req,user,'training'),
  }):null;
  const courseApi=courseStore?createCourseApi({store:courseStore,userRepository:repository,sameOrigin,send,downloads,reportAnswer,trainingStore,trainingClock:now,perks:createCoursePerks({fiiuStore}),
    // Only an upload spends the upload budget; staff list the file library after every upload, use and delete.
    rateLimit:(req,res,user,pathname)=>throttle(pathname.endsWith('/invitations')?courseInvitationLimiter:req.method==='POST'&&pathname.endsWith('/attachments')?courseUploadLimiter:['GET','HEAD'].includes(req.method)?courseReadLimiter:courseWriteLimiter,res,req,user,'course'),
  }):null;
  /* Recommendations for a member outside the directory need their private graph:
     the shared directory plus their own profile, and every follow and interaction.
     The authoritative network revision moves on any write to those rows, so a
     cached answer is looked up by revision before any of that is read. Supabase
     revisions are one database-wide counter; SQLite's are per connection, so
     there the key is also tied to this server. */
  const revisionScope = repository?.kind === 'supabase' ? 'db' : randomUUID();
  // SQLite's change counter belongs to this connection; it can restart at the same value on a new one.
  const directoryViewRevision = revision => revision == null ? null : revisionScope + ':' + revision;
  // Hosted member projections come entirely from the three tables covered by the network-revision triggers.
  // SQLite already returns its full member in a single local session read.
  function stampForView(user, revision) {
    if (repository.kind !== 'supabase') return memberViewStamp(user);
    return revision == null ? null : memberViewStamp(['member-view-v1', user.id, user.permission, revision]);
  }
  async function currentViewRevision() {
    try { return directoryViewRevision(await repository.getNetworkRevision?.()); }
    catch { return null; } // An unavailable counter requires a full profile on the next return.
  }
  async function buildUnlisted(snapshot, userId) {
    const key = `rec:v5:${revisionScope}:${userId}:${snapshot.revision}`;
    const cached = await cache.get(key);
    if (cached) return { payload: cached, hit: true };
    const graph = await repository.loadGraphStore({ viewerId: userId, directoryRows: snapshot.rows });
    if (!graph.users.has(userId)) return null;
    // The model trained on this private graph is kept under its own key, never the shared one.
    const recommendations = recommend(graph, userId, { modelKey: graphFingerprint(graph) }) ?? [];
    const payload = JSON.stringify({ userId, generatedAt: new Date().toISOString(), recommendations });
    await cache.set(key, payload, REC_TTL_MS);
    return { payload, hit: false };
  }

  if (repository?.cleanupExpiredSessions) repository.cleanupExpiredSessions();

  const server = http.createServer(async (req, res) => {
    try {
      /* A request target starting with // parses as an absolute URL and throws
         the base away: "//" throws outright (a 500 on a trivially reachable
         path) and "//host/x" resolves to host with pathname /x. Concatenating
         keeps the base authoritative, so these become ordinary paths that
         canonicalPathname normalises or rejects. */
      const url = new URL(`http://127.0.0.1${req.url.startsWith('/') ? '' : '/'}${req.url}`);
      const { pathname } = url;
      if(pathname==='/api/config' && req.method==='GET') { send(res,200,{pilotMode});return; }
      const canonical = canonicalPathname(pathname);
      // Bookmarks and provider returns should not prompt for sign-in while enrollment is paused.
      // Keep only an explicit site language and clear any incoming fragment.
      if (!enrollmentOpen && canonical === '/payments.html' && ['GET', 'HEAD'].includes(req.method)) {
        const lang = url.searchParams.get('lang');
        redirect(res, `/fundadores.html${SITE_LANGUAGES.includes(lang) ? `?lang=${lang}` : ''}#`);
        return;
      }
      const isApiRequest = pathname.startsWith('/api/');
      const pageNeedsSession = !isApiRequest
        && canonical
        && (PRIVATE_PAGES.has(canonical) || canonical === '/login.html');
      // These endpoints authenticate their own submitted credentials/proof.
      // A stale browser session must not delay sign-in or password recovery.
      const authenticatesRequest = req.method === 'POST' && [
        '/api/auth/login', '/api/auth/signup', '/api/auth/logout',
        '/api/auth/recovery/request', '/api/auth/recovery/complete',
        '/api/auth/course-invitation/complete',
      ].includes(pathname);
      const needsSession = pageNeedsSession || (isApiRequest && !authenticatesRequest && !SESSIONLESS_API.has(pathname));
      const stampedProfile = req.method === 'GET' && pathname === '/api/auth/me' && req.headers['x-nodal-view'] === '1';
      const hostedView = repository?.kind === 'supabase' && req.method === 'GET' && pathname === '/api/auth/view';
      const authorizationOnly = hostedView || pageNeedsSession || pathname === '/api/auth/state'
        || /^\/api\/(?:fiiu|admin\/fiiu)(?:\/|$)/.test(pathname)
        || /^\/api\/(?:admin\/)?news(?:\/|$)/.test(pathname)
        || /^\/api\/(?:courses(?:\/|$)|admin\/courses(?:\/|$)|course-attachments\/|feedback(?:\/|$)|admin\/feedback(?:\/|$))/.test(pathname)
        || pathname === '/api/me/photo' || PHOTO_ROUTE.test(pathname) || COVER_ROUTE.test(pathname)
        || isTrainingRoute(pathname) || isWorkspaceRoute(pathname) || ID_ONLY_API.test(pathname) || (req.method === 'DELETE' && pathname === '/api/me');
      const optionalSession = (req.method === 'GET' || req.method === 'HEAD')
        && (isApiRequest ? OPTIONAL_SESSION_API.test(pathname) || COVER_ROUTE.test(pathname) : canonical === '/login.html');
      let session = { user: null, cookies: [] };
      let profileRevision = null;
      if (useDb && needsSession) {
        try {
          const options = { authorizationOnly };
          if (hostedView) options.speculativeProfile = false;
          if (stampedProfile && repository.kind === 'supabase') {
            // GoTrue must confirm the identity before this read. Capture the revision BEFORE the bundle,
            // or a concurrent profile change could permanently label old answers with the new revision.
            options.beforeProfileRead = async () => { profileRevision = await currentViewRevision(); };
          }
          session = await (req.method === 'GET' && CHAT_POLL.test(pathname) ? resolvePollSession : resolveRequestSession)(req, options);
        } catch (err) {
          /* The session service is down (or rate limiting this server). A route
             that works without a member is served signed out, with the cookies
             left alone; the rest fail closed, a private page as a page. */
          if (err?.status !== 503) throw err;
          if (!optionalSession) {
            if (!isApiRequest) { console.error('request error:', diagnosticMessage(err)); await errorReport.report(err, { method: req.method, route: routeOf(req.url), status: 503 }); sendUnavailablePage(req, res); return; }
            throw err;
          }
          console.error('session unavailable, serving signed out:', diagnosticMessage(err));
        }
      }
      const sessionUser = session.user;
      // A locale preference and its chosen-by-hand marker do not personalize catalog
      // data (lang is in the URL). Keep every other cookie private, including expired sessions.
      const hasPrivateCookies = (req.headers.cookie || '').split(';').some(value => {
        const cookie = value.trim();
        return cookie && !/^nodal\.lang(?:=(?:en|es|pt)|\.chosen=1)$/.test(cookie);
      });
      const catalogReadIsPrivate = Boolean(sessionUser || hasPrivateCookies);
      if (session.cookies?.length) res.setHeader('Set-Cookie', session.cookies);

      if (!pathname.startsWith('/api/')) {
        if (!canonical) { send(res, 400, { error: 'bad path' }); return; }
        if (useDb && PRIVATE_PAGES.has(canonical) && !sessionUser) {
          // A link that names its language (a Spanish reminder, say) opens sign-in in that language too.
          const lang = url.searchParams.get('lang');
          redirect(res, `/login.html?next=${encodeURIComponent(safeNext(canonical + url.search))}${['en', 'es', 'pt'].includes(lang) ? `&lang=${lang}` : ''}`);
          return;
        }
        if (useDb && ['/admin.html','/teaching.html','/fiiu-admin.html','/fiiu-qr.html','/admin-home.html'].includes(canonical) && (sessionUser?.permission || sessionUser?.role) !== 'admin') {
          /* A member who follows a staff link (an organiser page, the desk, teaching, or the admin home that /admin opens)
             gets a page that explains it, carrying no staff data or script, instead of raw JSON. */
          if (['GET','HEAD'].includes(req.method)) { await serveStatic(req, res, '/organisers-only.html', pilotMode, { status: 403 }); return; }
          send(res, 403, { error: 'administrator access required' });
          return;
        }
        if (useDb && canonical === '/login.html' && sessionUser) {
          /* A confirmation link opens sign-in with the new account's tokens in its fragment, and a Location without one
             keeps it (RFC 9110 §10.2.2): an explicit empty fragment leaves them out of the next page's address. */
          const to = safeNext(url.searchParams.get('next'));
          redirect(res, to.includes('#') ? to : `${to}#`);
          return;
        }
        if (['GET', 'HEAD'].includes(req.method) && ADMIN_ALIASES.has(canonical.toLowerCase().replace(/\/+$/, ''))) { redirect(res, '/admin-home.html'); return; }
        if (['GET', 'HEAD'].includes(req.method) && canonical !== '/fiiu-checkin.html' && CHECKIN_ALIASES.has(canonical.toLowerCase().replace(/\/+$/, ''))) { redirect(res, `/fiiu-checkin.html${url.search}`); return; }
        if (['GET', 'HEAD'].includes(req.method) && canonical !== '/fiiu-session.html' && SESSION_ALIASES.has(canonical.toLowerCase().replace(/\/+$/, ''))) { redirect(res, `/fiiu-session.html${url.search}`); return; }
        /* A return from Google that the provider could not match to a flow comes to the site's address, not to the
           callback. Sign-in is where it is explained, and the flow's own cookie still says where the member was going. */
        if (googleLive && ['GET', 'HEAD'].includes(req.method) && ['/', '/index.html'].includes(canonical) && GOOGLE_STATE_ERRORS.has(url.searchParams.get('error_code'))) {
          googleBack(req, res, 'failed', repository.googleSignInReturn(req));
          return;
        }
        await serveStatic(req, res, canonical, pilotMode, { enrollmentOpen, googleSignIn: googleLive });
        return;
      }

      // HEAD too: uptime probes default to it, and a 404 there reads as an outage
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') { send(res, 200, { ok: true }); return; }
      /* Readings from BUC for a topic, a festival block, a course or a chat request. Public like BUC itself and the
         same for everyone: the session is never read (SESSIONLESS_API) and no cookie is set. A feed that is off, slow
         or failing only turns the answer into search links. */
      if (pathname === '/api/readings') {
        if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' }); return; }
        if (!throttle(readingsLimiter, res, req, null, 'readings')) return;
        let query;
        try { query = parseReadingsQuery(url.searchParams); } catch { send(res, 400, { code: READINGS_ERROR }); return; }
        send(res, 200, await bucReadings(query, { feed: bucFeed }), { 'Cache-Control': READINGS_CACHE_CONTROL });
        return;
      }
      // A page view and its arrival source, counted without an account (server/visits-api.js).
      if (await visitApi({ req, res, url })) return;
      /* Who downloaded every festival registration (national ids among them) or every Founder Membership acceptance,
         and when: the account id and the time, nothing else, once the download has been served. */
      if (sessionUser && req.method === 'GET' && LOGGED_DOWNLOADS.has(pathname)) {
        res.on('finish', () => { if (res.statusCode === 200) console.info(`download ${pathname} by ${sessionUser.id} at ${new Date().toISOString()}`); });
      }
      if(trainingApi && await trainingApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      if(courseApi && await courseApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      // Before the FIIU API, which would ask the sessionless pulse to sign in; other paths it does not own fall through.
      if(talkApi && await talkApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      if(fiiuApi && await fiiuApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      if (isWorkspaceRoute(pathname)) {
        const limiter = req.method === 'GET' ? workspaceReadLimiter : workspaceWriteLimiter;
        await serveWorkspace({ req, res, url, actor: sessionUser, store: workspaceStore, send, sameOrigin, readJsonBody, downloads,
          allowed: () => throttle(limiter, res, req, sessionUser, 'workspace'),
        });
        return;
      }
      if(newsApi && await newsApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      if(nodeRequestApi && await nodeRequestApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;
      if(metricsApi && await metricsApi({req,res,url,user:sessionUser?repository.toApiUser(sessionUser):null}))return;

      if(req.method==='POST'&&pathname==='/api/auth/course-invitation/complete') {
        if(!sameOrigin(req)){send(res,403,{code:'invitation_forbidden'});return;}
        /* A class accepts its invitations together from one school network, so the
           address gets the classroom budget sign-up and sign-in have. The invitation
           token is the credential, and each one gets the strict budget instead. */
        const rate=authIpLimiter.take(`invitation:${clientIp(req)}`);
        if(!rate.ok){send(res,429,{code:'invitation_rate'},{'Retry-After':String(rate.retryAfter)});return;}
        if(!courseParticipants||!repository?.completeCourseInvitation){send(res,503,{code:'invitation_unavailable'});return;}
        const input=await readJsonBody(req);
        if(!input||typeof input!=='object'||Array.isArray(input)){send(res,400,{code:'invitation_invalid'});return;}
        if(weakNewPassword(input.password)){send(res,400,{code:'invitation_password_weak'});return;}
        if(typeof input.tokenHash==='string'){
          const tokenRate=authAccountLimiter.take(`invitation:${createHash('sha256').update(input.tokenHash).digest('hex')}`);
          if(!tokenRate.ok){send(res,429,{code:'invitation_rate'},{'Retry-After':String(tokenRate.retryAfter)});return;}
        }
        const result=await repository.completeCourseInvitation({tokenHash:input.tokenHash,password:input.password,fullName:input.fullName,authorize:courseParticipants.authorize,enroll:courseParticipants.accept});
        await reportAnswer(req,result.status,new Error(`course invitation: ${result.code||'failed'}`));
        send(res,result.status,{ok:result.status<400,...(result.code?{code:result.code}:{}),...(result.passwordChanged?{passwordChanged:true}:{}),...(result.courseIds?{courseIds:result.courseIds}:{})},result.cookies?.length?{'Set-Cookie':result.cookies}:{});
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/catalog') {
        const query = catalogQueryFromUrl(url.searchParams);
        if (!throttle(catalogReadLimiter, res, req, sessionUser, 'catalog-read')) return;
        /* Founder access decides what the search may match, so it is read before listing, and only when the
           kinds asked for can include an opportunity. A guest is never a Founder, so a cached public answer is always locked. */
        const founder = Boolean(sessionUser) && (!query.kind || query.kind.split(',').includes('opportunity')) && await hasFounderAccess(sessionUser.id);
        const result = await repository.listCatalogItems(query, catalogPublicViewer(sessionUser, { lockedOpportunities: !founder }));
        const payload = {
          items: result.items.map((item) => catalogPublicProjection(item, query.lang, {founder})),
          nextCursor: result.nextCursor,
        };
        if (catalogReadIsPrivate) { send(res, 200, payload); return; }
        const serialized = JSON.stringify(payload);
        const etag = entityTag(serialized);
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, securityHeaders({ ETag: etag, Vary: 'Cookie', 'Cache-Control': CATALOG_PUBLIC_CACHE_CONTROL }));
          res.end();
          return;
        }
        send(res, 200, serialized, { ETag: etag, Vary: 'Cookie', 'Cache-Control': CATALOG_PUBLIC_CACHE_CONTROL, 'Content-Type': 'application/json; charset=utf-8' });
        return;
      }

      let catalogMatch = pathname.match(/^\/api\/catalog\/([a-z0-9-]{1,40})$/);
      if (useDb && req.method === 'GET' && catalogMatch) {
        const suppliedLang = oneQueryValue(url.searchParams, 'lang');
        const lang = suppliedLang || 'en';
        if (suppliedLang === '' || !['en', 'es', 'pt'].includes(lang) || [...url.searchParams.keys()].some((key) => key !== 'lang')) throw badRequest('catalog detail query is invalid');
        // The list's budget: guessing ids one by one costs what paging through the catalog does.
        if (!throttle(catalogReadLimiter, res, req, sessionUser, 'catalog-read')) return;
        const item = await repository.getCatalogItem(catalogMatch[1], catalogPublicViewer(sessionUser));
        if (!item) { send(res, 404, { error: 'catalog item not found' }); return; }
        let interestStatus;
        if (sessionUser) {
          interestStatus = (await repository.getCatalogInterest(item.id, sessionUser.id))?.status ?? null;
        }
        const founder = sessionUser && item.kind === 'opportunity' && await hasFounderAccess(sessionUser.id);
        const payload = { item: catalogPublicProjection(item, lang, {interestStatus, founder}) };
        if (catalogReadIsPrivate) { send(res, 200, payload); return; }
        const serialized = JSON.stringify(payload);
        const etag = entityTag(serialized);
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, securityHeaders({ ETag: etag, Vary: 'Cookie', 'Cache-Control': CATALOG_PUBLIC_CACHE_CONTROL }));
          res.end();
          return;
        }
        send(res, 200, serialized, { ETag: etag, Vary: 'Cookie', 'Cache-Control': CATALOG_PUBLIC_CACHE_CONTROL, 'Content-Type': 'application/json; charset=utf-8' });
        return;
      }

      catalogMatch = pathname.match(/^\/api\/catalog\/([a-z0-9-]{1,40})\/interest$/);
      if (useDb && catalogMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
        if (!requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(catalogWriteLimiter, res, req, sessionUser, 'catalog-interest')) return;
        const itemId = catalogMatch[1];
        if (req.method === 'PUT') {
          const item = await repository.getCatalogItem(itemId, catalogPublicViewer(sessionUser));
          if (item?.kind === 'opportunity' && !await hasFounderAccess(sessionUser.id)) {
            send(res, 403, { error: 'Founder membership required', code: 'founder_required' }); return;
          }
          if (!item || item.actionMode !== 'interest' || isCatalogItemClosed(item)) {
            send(res, 404, { error: 'catalog item does not accept interest' });
            return;
          }
          const body = await readJsonBody(req);
          let message;
          try { message = validateCatalogInterestMessage(body.message); } catch (err) { throw badRequest(safeErrorMessage(err)); }
          const interest = await repository.upsertCatalogInterest(itemId, sessionUser.id, message);
          send(res, 200, { interest: { itemId: interest.itemId, status: interest.status, message: interest.message } });
          return;
        }
        const existing = await repository.getCatalogInterest(itemId, sessionUser.id);
        if (!existing) { send(res, 404, { error: 'catalog interest not found' }); return; }
        const withdrawn = existing.status === 'withdrawn' || await repository.withdrawCatalogInterest(itemId, sessionUser.id);
        if (!withdrawn) { send(res, 404, { error: 'catalog interest not found' }); return; }
        send(res, 200, { interest: {
          itemId,
          status: 'withdrawn',
          message: existing?.message || '',
        } });
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/me/catalog-interests') {
        if (!requireAuth(res, sessionUser)) return;
        const requestedLang = oneQueryValue(url.searchParams, 'lang');
        const lang = requestedLang === undefined ? 'en' : requestedLang;
        const limit = oneQueryValue(url.searchParams, 'limit');
        const cursor = oneQueryValue(url.searchParams, 'cursor');
        if (!['en', 'es', 'pt'].includes(lang) || [...url.searchParams.keys()].some((key) => !['lang', 'limit', 'cursor'].includes(key))) throw badRequest('catalog interests query is invalid');
        if (limit !== undefined && (!/^[1-9]\d*$/.test(limit) || Number(limit) > 24)) throw badRequest('limit is invalid');
        if (cursor !== undefined) {
          try { decodeCatalogInterestCursor(cursor); } catch { throw badRequest('interest cursor is invalid'); }
        }
        const result = await repository.listCatalogInterestsForUser(sessionUser.id, {
          limit: limit === undefined ? undefined : Number(limit), cursor,
        });
        const founder = result.interests.some(row => row.item?.kind === 'opportunity') && await hasFounderAccess(sessionUser.id);
        send(res, 200, {
          interests: result.interests.map((interest) => ({
            itemId: interest.itemId,
            status: interest.status,
            message: interest.message,
            item: interest.item?.status === 'published'
              ? { ...catalogPublicProjection(interest.item, lang, { historical: true, founder }), status: interest.item.status }
              : null,
          })),
          nextCursor: result.nextCursor,
        });
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/admin/catalog') {
        if (!requireAdmin(res, sessionUser)) return;
        const query = catalogQueryFromUrl(url.searchParams, { admin: true });
        const result = await repository.listCatalogItems(query, catalogViewer(sessionUser));
        send(res, 200, result);
        return;
      }

      if (useDb && req.method === 'POST' && pathname === '/api/admin/catalog') {
        if (!requireAdmin(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(catalogWriteLimiter, res, req, sessionUser, 'admin-catalog')) return;
        const item = await repository.createCatalogItem(catalogAdminInput(await readJsonBody(req, COVER_BODY_LIMIT)), sessionUser.id);
        send(res, 201, { item });
        return;
      }

      let adminMatch = pathname.match(/^\/api\/admin\/catalog\/([a-z0-9-]{1,40})$/);
      if (useDb && req.method === 'PATCH' && adminMatch) {
        if (!requireAdmin(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(catalogWriteLimiter, res, req, sessionUser, 'admin-catalog')) return;
        const body = await readJsonBody(req, COVER_BODY_LIMIT);
        const version = requiredVersion(body.version);
        const input = catalogAdminInput(body);
        try {
          const item = await repository.updateCatalogItem(adminMatch[1], input, version, sessionUser.id);
          if (!item) { send(res, 404, { error: 'catalog item not found' }); return; }
          send(res, 200, { item });
        } catch (err) {
          if (err?.code !== 'CATALOG_VERSION_CONFLICT') throw err;
          const current = await repository.getCatalogItem(adminMatch[1], catalogViewer(sessionUser));
          send(res, 409, { error: 'catalog item changed by another editor', current });
        }
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/admin/interests') {
        if (!requireAdmin(res, sessionUser)) return;
        const status = oneQueryValue(url.searchParams, 'status');
        const limit = oneQueryValue(url.searchParams, 'limit');
        const cursor = oneQueryValue(url.searchParams, 'cursor');
        if ([...url.searchParams.keys()].some((key) => !['status', 'limit', 'cursor'].includes(key))) throw badRequest('admin interests query is invalid');
        if (status !== undefined && !['new', 'contacted', 'closed', 'withdrawn'].includes(status)) throw badRequest('interest status is invalid');
        if (limit !== undefined && (!/^[1-9]\d*$/.test(limit) || Number(limit) > 24)) throw badRequest('limit is invalid');
        if (cursor !== undefined) {
          try { decodeCatalogInterestCursor(cursor); } catch { throw badRequest('interest cursor is invalid'); }
        }
        const result = await repository.listAdminInterests({ status, limit: limit === undefined ? undefined : Number(limit), cursor });
        const interests = await Promise.all(result.interests.map((interest) => adminInterestProjection(repository, interest)));
        send(res, 200, { interests, nextCursor: result.nextCursor });
        return;
      }

      adminMatch = pathname.match(/^\/api\/admin\/interests\/([a-z0-9-]{1,40})$/);
      if (useDb && req.method === 'PATCH' && adminMatch) {
        if (!requireAdmin(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(catalogWriteLimiter, res, req, sessionUser, 'admin-interest')) return;
        const body = await readJsonBody(req);
        const version = requiredVersion(body.version);
        if (!['new', 'contacted', 'closed', 'withdrawn'].includes(body.status)) throw badRequest('interest status is invalid');
        try {
          const interest = await repository.updateCatalogInterest(adminMatch[1], { status: body.status }, version, sessionUser.id);
          if (!interest) { send(res, 404, { error: 'catalog interest not found' }); return; }
          send(res, 200, { interest: { id: interest.id, version: interest.version, status: interest.status } });
        } catch (err) {
          if (err?.code !== 'CATALOG_VERSION_CONFLICT') throw err;
          const current = await repository.getCatalogInterestById(adminMatch[1]);
          send(res, 409, { error: 'catalog interest changed by another editor', current: await adminInterestProjection(repository, current) });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/billing/config') {
        // A paused launch also hides the offer dates, even with valid merchant settings.
        send(res, 200, enrollmentOpen ? publicBillingConfig(billingEnv, now()) : {
          checkout: false, state: 'soon', paused: true, offer: null, options: [], contact: null,
        });
        return;
      }

      const admissionRoute = pathname === '/api/membership/admission';
      const deskRoute = pathname === '/api/admin/membership/admissions';
      if (useDb && (admissionRoute || deskRoute) && ['GET','POST'].includes(req.method)) {
        if (!(deskRoute ? requireAdmin : requireAuth)(res, sessionUser)) return;
        const isWrite = req.method === 'POST';
        if (isWrite && !sameOrigin(req)) { send(res,403,{code:'cross_origin'});return; }
        if (admissionRoute && isWrite && !enrollmentOpen) { send(res, 503, { code: 'membership_unavailable' }); return; }
        if (!throttle(isWrite ? writeLimiter : readLimiter,res,req,sessionUser,'founder-admission')) return;
        const store = repository.admissions, account = repository.toApiUser(sessionUser);
        if (!store) { send(res,503,{code:'admission_unavailable'});return; }
        try {
          if (!isWrite) {
            if (deskRoute) {
              const rows=await store.listPending();
              send(res,200,{open:now()<OFFER_ENDS_AT,applications:rows.map(({id,email,reason,created_at})=>({id,email,reason,createdAt:created_at}))});
            } else {
              const at = now(), open = enrollmentOpen && at < OFFER_ENDS_AT;
              if (await hasActiveFounderMembership(account.id, at)) {
                send(res, 200, { open, eligible: false, activeMembership: true, application: null });
                return;
              }
              const claimed=await store.claimed(account.id);
              const application=claimed ? null : await store.application(account.id);
              send(res,200,{open,eligible:Boolean(claimed),application:application?.status || null});
            }
            return;
          }
          if (now() >= OFFER_ENDS_AT) {send(res,410,{code:'offer_ended'});return;}
          const body=await readJsonBody(req,8192);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {send(res,400,{code:'admission_invalid'});return;}
          if (deskRoute) {
            const code=issueInvitation();
            let row;
            if (body.action === 'invite') {
              const email=typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
              if (email.length>254 || !CONTACT_EMAIL.test(email)) {send(res,400,{code:'invalid_email'});return;}
              row=await store.invite(email,hashInvitation(code),new Date(now()).toISOString());
            } else if (['approve','decline'].includes(body.action) && typeof body.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.id)) {
              row=await store.review(body.id,body.action==='approve'?'approved':'declined',body.action==='approve'?hashInvitation(code):null);
            } else {send(res,400,{code:'admission_invalid'});return;}
            if (!row) {send(res,409,{code:'admission_conflict'});return;}
            send(res,200,body.action==='decline'?{status:'declined'}:{status:'approved',email:row.email,code});return;
          }
          // A previously opened form can outlive an organizer's manual activation.
          if (await hasActiveFounderMembership(account.id, now())) {
            send(res,409,{code:'membership_active'});return;
          }
          if (body.action === 'apply') {
            const reason=typeof body.reason==='string' ? body.reason.trim() : '';
            if (!reason || reason.length>1000) {send(res,400,{code:'admission_invalid'});return;}
            const application=await store.apply(account.id,account.email.trim().toLowerCase(),reason,new Date(now()).toISOString());
            if (!application) {send(res,409,{code:'verify_invitation'});return;}
            send(res,200,{status:application.status});return;
          }
          if(body.action !== 'verify' || (body.code != null && typeof body.code!=='string')) {send(res,400,{code:'admission_invalid'});return;}
          const code=(body.code||'').trim().toUpperCase();
          if(code && !/^[A-F0-9]{32}$/.test(code)) {send(res,403,{code:'invitation_invalid'});return;}
          const verifiedEmail=code?null:await repository.verifiedMembershipEmail(account.id);
          const eligible=await store.claim(account.id,{codeHash:code?hashInvitation(code):null,verifiedEmail});
          send(res,eligible?200:403,eligible?{eligible:true}:{code:'invitation_invalid'});return;
        } catch(error) {
          if(isWrite && error.status && error.status <500 && error.expose !== false) throw error;
          await reportAnswer(req,503,error);send(res,503,{code:'admission_unavailable'});return;
        }
      }

      /* A Founder Membership purchase starts here. The member's three acceptances for the option they chose are recorded
         as contract evidence (who, which option and amount, which terms, when) before that option's Mercado Pago link
         is handed out. The email and name are the account's at that moment; the record outlives the account. */
      if (useDb && req.method === 'POST' && pathname === '/api/membership/acceptances') {
        if (!requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!enrollmentOpen) { send(res, 503, { code: 'membership_unavailable' }); return; }
        if (!throttle(writeLimiter, res, req, sessionUser, 'membership')) return;
        const body = await readJsonBody(req, 8192), { accept } = body;
        // An account switch in another tab replaces the cookie. The form can veto
        // a stale submission, but only the authenticated session selects the payer.
        if (body.expectedAccountId !== sessionUser.id) {
          send(res, 409, { code: 'account_changed' }); return;
        }
        const option = typeof body.option === 'string' && Object.hasOwn(OPTION_VIEWS, body.option) ? body.option : null;
        if (!option || !accept || typeof accept !== 'object' || Array.isArray(accept) ||
            ACCEPTANCES.some((key) => !Object.hasOwn(accept, key) || accept[key] !== true)) { send(res, 400, { code: 'acceptance_invalid' }); return; }
        if (body.version !== FUNDADORES_2027.version) { send(res, 409, { code: 'terms_changed', version: FUNDADORES_2027.version }); return; }
        const at = now(), membership = membershipState(billingEnv, at);
        const offered = membership.options.find((entry) => entry.id === option);
        try {
          if (await hasActiveFounderMembership(sessionUser.id, at)) { send(res, 409, { code: 'membership_active' }); return; }
          if (membership.state === 'ended') { send(res, 410, { code: 'offer_ended' }); return; }
          if (!offered) { send(res, 503, { code: 'membership_unavailable' }); return; }
          if (!repository.admissions || !await repository.admissions.claimed(sessionUser.id)) {send(res,403,{code:'invitation_required'});return;}
        } catch(error) {await reportAnswer(req,503,error);send(res,503,{code:'membership_unavailable'});return;}
        // Only an acceptance that would be stored spends the hourly budget, and one that fails to be gives it back.
        if (!throttle(membershipAcceptanceLimiter, res, req, sessionUser, 'membership-acceptance')) return;
        const account = repository.toApiUser(sessionUser);
        const record = {
          id: randomUUID(), userId: account.id, email: account.email, fullName: account.fullName, option,
          termsVersion: FUNDADORES_2027.version, amountText: OPTION_AMOUNT_TEXT[option],
          authorizations: Object.fromEntries(ACCEPTANCES.map((key) => [key, true])), acceptedAt: new Date(at).toISOString(),
        };
        try {
          await repository.recordMembershipAcceptance(record);
        } catch (err) {
          // No link without its record: the member is asked to try again.
          membershipAcceptanceLimiter.release(`membership-acceptance:${sessionUser.id}`);
          await reportAnswer(req, 503, err);
          send(res, 503, { code: 'membership_unavailable' });
          return;
        }
        send(res, 201, { url: offered.url, acceptance: { id: record.id, option, version: record.termsVersion, acceptedAt: record.acceptedAt } });
        return;
      }

      /* What the team checks before adding a payer by hand. csv() neutralises formulas in the names people wrote.
         account_deleted (last, so spreadsheets built on the earlier CSV keep their columns) is "yes" once the account
         is gone: Mercado Pago still charges a pending second payment, so the team contacts that payer. */
      if (useDb && req.method === 'GET' && pathname === '/api/admin/membership/acceptances') {
        if (!requireAdmin(res, sessionUser)) return;
        if (!throttle(readLimiter, res, req, sessionUser, 'membership-export')) return;
        const acceptances = await repository.listMembershipAcceptances({ limit: MEMBERSHIP_EXPORT_LIMIT });
        const rows = [['accepted_at', 'accepted_at_lima', 'full_name', 'email', 'option', 'amount', 'terms_version', 'account_deleted'],
          ...acceptances.map((a) => [a.acceptedAt, limaMinute(a.acceptedAt), a.fullName, a.email, a.option, a.amountText, a.termsVersion, a.userId == null ? 'yes' : ''])];
        send(res, 200, csv(rows), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="membresia-fundador-acceptances.csv"' });
        return;
      }

      /* The Founder badge /fundadores.html promises each Membresía Fundador member, for as long as they keep their NODAL
         account. NODAL never sees the Mercado Pago payment, so only the team gives it, by the email of the payer's
         account, once the payment and its acceptance are checked (docs/supporter-payments.md): never inferred from the
         Supporter course (FIIU registrants are enrolled too) nor from an acceptance (given before paying). Unconfirmed
         and suspended accounts can hold it. A second grant keeps the first date; removing one corrects a mistake. The
         log names the administrator and the member by id, never by email. */
      if (useDb && pathname === '/api/admin/membership/founders' && (req.method === 'GET' || req.method === 'POST')) {
        if (!requireAdmin(res, sessionUser)) return;
        if (req.method === 'GET') {
          if (!throttle(readLimiter, res, req, sessionUser, 'membership-founders')) return;
          let founders;
          try { founders = await repository.listFounders({ limit: FOUNDER_LIST_LIMIT }); }
          catch (err) { await reportAnswer(req, 503, err); send(res, 503, { code: 'founder_unavailable' }); return; }
          send(res, 200, { founders });
          return;
        }
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(writeLimiter, res, req, sessionUser, 'membership-founder')) return;
        const body = await readJsonBody(req);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (email.length > 254 || !validateEmail(email)) { send(res, 400, { code: 'founder_email_invalid' }); return; }
        let granted;
        try {
          // Exact, case-insensitive: the course participant lookup, which refuses an address two profiles share.
          const account = await repository.findCourseAccount(email);
          if (!account) { send(res, 404, { code: 'founder_not_found' }); return; }
          granted = await repository.grantFounder(account.id, new Date(now()).toISOString());
        } catch (err) {
          // The lookup's own refusals carry no expose flag; a provider's answer always has expose: false.
          if (err?.status === 400 && err.expose !== false) { send(res, 400, { code: 'founder_email_invalid' }); return; }
          if (err?.status === 409 && err.expose !== false) { send(res, 409, { code: 'founder_account_conflict' }); return; }
          await reportAnswer(req, 503, err);
          send(res, 503, { code: 'founder_unavailable' });
          return;
        }
        if (!granted) { send(res, 404, { code: 'founder_not_found' }); return; }
        if (granted.result === 'granted') console.info(`founder badge granted to ${granted.founder.id} by ${sessionUser.id}`);
        send(res, granted.result === 'granted' ? 201 : 200, { result: granted.result, founder: granted.founder });
        return;
      }

      const founderPath = pathname.match(/^\/api\/admin\/membership\/founders\/([^/]+)$/);
      if (useDb && req.method === 'DELETE' && founderPath) {
        if (!requireAdmin(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(writeLimiter, res, req, sessionUser, 'membership-founder')) return;
        let removed;
        try { removed = await repository.removeFounder(founderPath[1]); }
        catch (err) { await reportAnswer(req, 503, err); send(res, 503, { code: 'founder_unavailable' }); return; }
        if (!removed) { send(res, 404, { code: 'founder_not_found' }); return; }
        console.info(`founder badge removed from ${founderPath[1]} by ${sessionUser.id}`);
        send(res, 200, { result: 'removed' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/cities') {
        if (useDb && !requireAuth(res, sessionUser)) return;
        if (!throttle(readLimiter, res, req, sessionUser, 'cities')) return;
        try {
          send(res, 200, await citySearch.search(url.searchParams.get('q'), req.headers['accept-language']));
        } catch {
          send(res, 200, { cities: [], attribution: CITY_SEARCH_ATTRIBUTION });
        }
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/auth/state') {
        send(res, 200, { authenticated: Boolean(sessionUser) });
        return;
      }

      if (useDb && req.method === 'POST' && pathname === '/api/auth/signup') {
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!authAllowed(authIpLimiter, clientIp(req), res)) return;
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { error: 'JSON object required' }); return; }
        // Text only: String() of a JSON object such as {"toString":1} throws.
        const givenName = body.fullName ?? body.name;
        const fullName = typeof givenName === 'string' ? givenName.trim() : '';
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (fullName.length < 2) { send(res, 400, { error: 'full name is required' }); return; }
        if (email.length > 254 || !validateEmail(email)) { send(res, 400, { error: 'valid email is required' }); return; }
        if (!validatePassword(password)) { send(res, 400, { error: 'password must be 8 to 72 characters' }); return; }
        if (weakNewPassword(password)) { send(res, 400, { error: 'password is too weak', code: 'weak_password' }); return; }
        if (!authAllowed(authAccountLimiter, authAccountKey('signup', email), res)) return;
        const ceiling = signupEmailCeiling.take('signup-email:all');
        if (!ceiling.ok) {
          send(res, 429, { error: 'Confirmation email is temporarily unavailable. Please try again later.' }, { 'Retry-After': String(ceiling.retryAfter) });
          return;
        }
        let result;
        try {
          result = await repository.signup({ fullName, email, password, language: requestLanguage(req, body.language), env: process.env });
          // A refused sign-up sent no email, so it does not count against the ceiling.
          if (result?.error) signupEmailCeiling.release('signup-email:all');
        } catch (err) {
          if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) signupEmailCeiling.release('signup-email:all');
          if (err?.status === 429) {
            send(res, 429, { error: 'Confirmation email is temporarily unavailable. Please try again later.' });
            return;
          }
          /* The provider's mail server refused the confirmation (supabase.js signup): no account and no email exist,
             so the slot goes back and the person is told the email is unavailable, never "sign in". */
          if (err?.emailUnavailable) {
            signupEmailCeiling.release('signup-email:all');
            await reportAnswer(req, 503, err);
            send(res, 503, { error: 'Confirmation email is temporarily unavailable. Please try again later.' }, { 'Retry-After': '300' });
            return;
          }
          /* The provider's own address and password checks, said as the form's own: "sign in" would send a typo or a
             breached password to a sign-in that cannot work. */
          if (['email_address_invalid', 'validation_failed'].includes(err?.code) && err.status >= 400 && err.status < 500) {
            send(res, 400, { error: 'valid email is required' });
            return;
          }
          if (err?.code === 'weak_password' && err.status >= 400 && err.status < 500) {
            send(res, 400, { error: 'password is too weak', code: 'weak_password' });
            return;
          }
          if (Number.isInteger(err?.status) && err.status >= 400) {
            await reportAnswer(req, err.status < 500 ? err.status : 502, err);
            send(res, err.status < 500 ? err.status : 502, {
              error: 'Account creation could not be completed. If you already confirmed your email, sign in.',
            });
            return;
          }
          throw err;
        }
        if (result.error) { await reportAnswer(req, result.status, result.error); send(res, result.status, { error: result.error }); return; }
        send(res, result.status, {
          user: result.user,
          requiresEmailConfirmation: Boolean(result.requiresEmailConfirmation),
        }, result.cookies?.length ? { 'Set-Cookie': result.cookies } : {});
        return;
      }

      if (useDb && req.method === 'POST' && ['/api/auth/recovery/request', '/api/auth/recovery/complete'].includes(pathname)) {
        if (!sameOrigin(req)) { send(res, 403, { code: 'recovery_forbidden' }); return; }
        const rate = pathname.endsWith('/request') ? recoveryIpLimiter.take(`recovery:${clientIp(req)}`) : authIpLimiter.take(`recovery-complete:${clientIp(req)}`);
        if (!rate.ok) { send(res, 429, { code: 'recovery_rate' }, { 'Retry-After': String(rate.retryAfter) }); return; }
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { code: 'recovery_invalid' }); return; }
        let result;
        if (pathname.endsWith('/request')) {
          if (!repository.requestPasswordRecovery) { send(res, 503, { code: 'recovery_unavailable' }); return; }
          const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
          if (email.length > 254 || !validateEmail(email)) { send(res, 400, { code: 'recovery_email' }); return; }
          /* Keyed by requester first, so somebody else's requests never use up a
             member's own. Over budget is said plainly (the page shows "Too many
             attempts"); it applies to every address alike, so it reveals nothing
             about whether an account exists. A silent "sent" left members waiting
             for an email that never came. */
          const emailKey = createHash('sha256').update(email).digest('hex');
          const own = recoveryEmailLimiter.take(`${emailKey}:${clientIp(req)}`);
          const shared = own.ok ? recoveryAddressLimiter.take(emailKey) : own;
          if (!shared.ok) { send(res, 429, { code: 'recovery_rate' }, { 'Retry-After': String(shared.retryAfter) }); return; }
          result = await repository.requestPasswordRecovery({ email, req });
        } else {
          if (!repository.completePasswordRecovery) { send(res, 503, { code: 'recovery_unavailable' }); return; }
          if (weakNewPassword(body.password)) { send(res, 400, { code: 'recovery_password_weak' }); return; }
          result = await repository.completePasswordRecovery({ req, code: body.code, password: body.password });
        }
        await reportAnswer(req, result.status, new Error(`password recovery: ${result.code || 'failed'}`));
        send(res, result.status, { ok: result.status < 400, ...(result.code ? { code: result.code } : {}), ...(result.passwordChanged ? { passwordChanged: true } : {}) }, result.cookies?.length ? { 'Set-Cookie': result.cookies } : {});
        return;
      }

      if (useDb && req.method === 'POST' && pathname === '/api/auth/login') {
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!authAllowed(authIpLimiter, clientIp(req), res)) return;
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { error: 'JSON object required' }); return; }
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (email.length > 254 || !validateEmail(email) || !password) { send(res, 401, { error: 'invalid email or password' }); return; }
        /* Only wrong passwords count. Each attempt reserves a unit in both budgets
           before the check, so parallel guesses cannot all get past, and hands it
           back unless the password was wrong. A sign-in also forgives this
           requester's earlier mistakes. */
        const accountKey = authAccountKey('login', email);
        const requesterKey = `${accountKey}:${clientIp(req)}`;
        if (!authAllowed(authAccountLimiter, requesterKey, res)) return;
        if (!authAllowed(authAddressLimiter, accountKey, res)) { authAccountLimiter.release(requesterKey); return; }
        let result;
        try {
          result = await repository.login({ email, password, env: process.env });
        } finally {
          if (result?.status !== 401) { authAccountLimiter.release(requesterKey); authAddressLimiter.release(accountKey); }
        }
        if (!result.error && result.status < 400) authAccountLimiter.reset(requesterKey);
        if (result.error) { await reportAnswer(req, result.status, result.error); send(res, result.status, { error: result.error }); return; }
        send(res, result.status, { user: result.user }, result.cookies?.length ? { 'Set-Cookie': result.cookies } : {});
        return;
      }

      /* Sign-in with Google. Both routes are plain navigations, so every answer is a redirect, and the sign-in page
         turns the google= marker into a message in the page language. Off (googleLive false), neither exists. */
      if (googleLive && req.method === 'GET' && pathname === '/api/auth/google') {
        // Another site cannot start a flow here and replace the one in progress.
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const next = safeNext(url.searchParams.get('next'));
        const lang = requestLanguage(req, url.searchParams.get('lang'));
        const back = `next=${encodeURIComponent(next)}&lang=${lang}#`;
        const result = repository.startGoogleSignIn({ next, lang });
        if (result.status !== 302) {
          await reportAnswer(req, 503, new Error('google sign-in: the site address is not configured'));
          redirect(res, `/login.html?google=unavailable&${back}`);
          return;
        }
        /* The provider returns to the site's configured address, and the flow's cookie belongs to the host that set it.
           Begun on any other host that serves this app, the sign-in could never be finished: it starts over there. */
        let sameHost = false;
        try {
          const site = new URL(result.origin);
          sameHost = new URL(`${site.protocol}//${req.headers.host}`).host === site.host;
        } catch { /* no usable Host header: treated as another host */ }
        if (!sameHost) { redirect(res, `${result.origin}/login.html?${back}`); return; }
        redirect(res, result.location, { 'Set-Cookie': result.cookies });
        return;
      }
      if (googleLive && req.method === 'GET' && pathname === '/api/auth/google/callback') {
        /* Without this browser's own flow cookie nothing is asked of the provider, so the return is refused before it
           is counted: counted, anyone could spend an address's allowance with returns that cost them nothing. */
        const flow = repository.googleSignInReturn(req);
        if (!flow) { googleBack(req, res, 'failed', null); return; }
        const rate = googleCallbackLimiter.take(clientIp(req));
        if (!rate.ok) { googleBack(req, res, 'rate', flow); return; }
        let result;
        try {
          result = await repository.completeGoogleSignIn({
            req, code: url.searchParams.get('code'), error: url.searchParams.get('error'), errorCode: url.searchParams.get('error_code'),
          });
        } catch (err) {
          await reportAnswer(req, 503, err);
          googleBack(req, res, 'unavailable', flow);
          return;
        }
        if (result?.outcome !== 'signed-in') {
          await reportAnswer(req, result?.status ?? 503, result?.error || new Error(`google sign-in: ${result?.outcome}`));
          googleBack(req, res, result?.outcome, flow);
          return;
        }
        // The destination comes only from the flow's signed cookie, and is checked again on the way out.
        const to = safeNext(result.next);
        redirect(res, to.includes('#') ? to : `${to}#`, { 'Referrer-Policy': 'no-referrer', 'Set-Cookie': result.cookies });
        return;
      }

      if (useDb && req.method === 'POST' && pathname === '/api/auth/logout') {
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const result = await logoutSession(req);
        send(res, 200, { ok: true }, result.cookies?.length ? { 'Set-Cookie': result.cookies } : {});
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/auth/me') {
        if (!requireAuth(res, sessionUser)) return;
        const user = repository.toApiUser(sessionUser);
        const stamp = stampedProfile && stampForView(user, profileRevision);
        send(res, 200, { user }, stamp ? { 'X-Nodal-View-Stamp': stamp } : {});
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/auth/view') {
        if (!requireAuth(res, sessionUser)) return;
        const scope = url.searchParams.get('scope');
        if (scope !== 'profile' && scope !== 'dashboard') {
          send(res, 400, { error: 'unknown view' });
          return;
        }
        const revision = hostedView || scope === 'profile' ? await currentViewRevision() : null;
        const stamp = stampForView(repository.toApiUser(sessionUser), revision);
        const directoryRevision = scope === 'profile' ? revision : null;
        const check = url.searchParams.get('check');
        const cacheable = VIEW_CHECK_ID.test(check || '') && !res.hasHeader('Set-Cookie');
        send(res, 200, { stamp, directoryRevision }, {
          'Cache-Control': cacheable ? 'private, max-age=5, must-revalidate' : 'no-store',
          'CDN-Cache-Control': 'no-store',
          'Vary': 'Cookie, Authorization',
        });
        return;
      }

      if (useDb && pathname === '/api/me/photo' && (req.method === 'PUT' || req.method === 'DELETE')) {
        if (!requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!throttle(costlyLimiter, res, req, sessionUser, 'profile-photo-write')) return;
        let jpeg = null, revision = null;
        if (req.method === 'PUT') {
          if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'image/jpeg') {
            send(res, 415, { error: 'expected image/jpeg' }); return;
          }
          jpeg = normalizeProfilePhoto(await readRawBody(req, { max: MAX_PHOTO_BYTES, binary: true }));
          revision = randomUUID();
        }
        if (!await repository.setProfilePhoto(sessionUser.id, revision, jpeg)) {
          send(res, 403, { error: 'account unavailable' }); return;
        }
        send(res, 200, { photoUrl: profilePhotoFields(sessionUser.id, revision).photoUrl ?? null });
        return;
      }

      const photoRoute = PHOTO_ROUTE.exec(pathname);
      if (useDb && req.method === 'GET' && photoRoute) {
        if (!requireAuth(res, sessionUser)) return;
        if (!throttle(readLimiter, res, req, sessionUser, 'profile-photo-read')) return;
        const member = photoRoute[1], revision = url.searchParams.get('v');
        const jpeg = PHOTO_ID.test(member) && (revision === null || PHOTO_ID.test(revision))
          ? await repository.readProfilePhoto(sessionUser.id, member, revision) : null;
        if (!jpeg) { send(res, 404, { error: 'photo unavailable' }); return; }
        send(res, 200, jpeg, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' });
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/me/export') {
        if (!requireAuth(res, sessionUser)) return;
        if (!throttle(costlyLimiter, res, req, sessionUser, 'export')) return;
        const data=await repository.exportUserData(sessionUser.id);
        if (repository.admissions) {
          const [application, invitation]=await Promise.all([repository.admissions.application(sessionUser.id),repository.admissions.claimed(sessionUser.id)]);
          data.founderAdmission={eligible:Boolean(invitation),application:application?{email:application.email,reason:application.reason,status:application.status,createdAt:application.created_at}:null};
        }
        if (data.user?.photoUrl) {
          const jpeg = await repository.readProfilePhoto(sessionUser.id, sessionUser.id);
          if (jpeg) data.profilePhoto = { contentType: 'image/jpeg', data: jpeg.toString('base64') };
        }
        if(newsStore?.alerts)data.newsEmail=await newsStore.alerts.exportFor(sessionUser.id);
        if(courseStore)data.coursePilot=await exportCourseData(courseStore,sessionUser.id);
        if(trainingStore)data.training2027=await trainingStore.exportMember(sessionUser.id,new Date(now()).toISOString());
        if(fiiuStore)data.fiiu=await exportFiiuData(fiiuStore,sessionUser.id);
        if (workspaceStore?.emailAlerts) data.directMessageEmail = await workspaceStore.emailAlerts.exportFor(sessionUser.id);
        if (workspaceStore) data.memberWorkspace = await workspaceStore.execute(sessionUser.id, 'export', {});
        if(talkStore)data.fiiuConversations=await exportTalkData(talkStore,sessionUser.id);
        send(res, 200, { data });
        return;
      }

      if (useDb && req.method === 'DELETE' && pathname === '/api/me') {
        if (!requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const body = await readJsonBody(req);
        /* Each refusal below carries a code, so the console says it in the member's language; the English text stays
           for pages loaded before the codes existed. */
        const confirmEmail = typeof body.confirmEmail === 'string' ? body.confirmEmail.trim().toLowerCase() : '';
        if (confirmEmail !== String(sessionUser.email).toLowerCase()) {
          send(res, 400, { error: 'account deletion requires email confirmation', code: 'confirm_email_mismatch' });
          return;
        }
        /* Deleting the account removes the only record that ties a Stripe
           subscription to this member, while Stripe would go on charging them.
           The membership is cancelled first. */
        const subscription = repository.getSubscriptionStatus ? await repository.getSubscriptionStatus(sessionUser.id) : null;
        if (LIVE_SUBSCRIPTION_STATUSES.has(subscription?.status)) {
          send(res, 409, { error: 'Cancel your NODAL membership before deleting your account. Contact NODAL if you need help cancelling it.', code: 'subscription_active' });
          return;
        }
        /* Every refusal is checked before anything is erased: one after the festival data went would leave an active
           account without its messages, files and likes. Festival files then go before the account (their rows
           restrict it); an upload under way answers 409 to try again shortly. */
        try {
          if(talkStore)await assertTalkDataDeletable(talkStore,sessionUser.id,{now:talkClock()});
          if(courseStore)await assertCourseDataDeletable(courseStore,sessionUser.id);
          // The person's answers and name leave this instance's live window at once, as a withdrawal does.
          if(talkStore){await deleteTalkData(talkStore,sessionUser.id,{now:talkClock()});fiiuLive?.clear();}
          if(courseStore)await prepareCourseAccountDeletion(courseStore,sessionUser.id);
        } catch (err) {
          // Only the checks' own 409s (fiiu-talk-api.js, courses-privacy.js); anything else is the global handler's.
          const code = err?.status === 409 && err.expose !== false && DELETION_REFUSALS.find(([wording]) => wording.test(err.message))?.[1];
          if (!code) throw err;
          send(res, 409, { error: err.message, code });
          return;
        }
        await repository.deleteUserById(sessionUser.id);
        const result = await repository.logout(req, process.env);
        send(res, 200, { ok: true }, result.cookies?.length ? { 'Set-Cookie': result.cookies } : {});
        return;
      }

      if (useDb && req.method === 'GET' && pathname === '/api/billing/status') {
        if (!requireAuth(res, sessionUser)) return;
        send(res, 200, { subscription: await repository.getSubscriptionStatus(sessionUser.id) });
        return;
      }

      if(useDb&&req.method==='POST'&&['/api/me/location/suggest','/api/me/location/accept'].includes(pathname)) {
        if(!requireAuth(res,sessionUser))return;
        if(!sameOrigin(req)){send(res,403,{error:'cross-origin request rejected'});return;}
        if(!throttle(locationLimiter,res,req,sessionUser,'location'))return;
        if(url.search){send(res,400,{error:'location_invalid'});return;}
        const input=await readJsonBody(req);
        if(!input||typeof input!=='object'||Array.isArray(input)){send(res,400,{error:'location_invalid'});return;}
        if(pathname.endsWith('/suggest')) {
          const position=validatePosition(input);
          send(res,200,await locationProvider.suggest(position));return;
        }
        const cityId=validateCityId(input.cityId);
        if(typeof input.expectedCity!=='string'||input.expectedCity.length>120){send(res,400,{error:'location_invalid'});return;}
        const city=await locationProvider.city(cityId);
        const user=await repository.acceptUserLocation(sessionUser.id,city,input.expectedCity);
        if(!user){send(res,409,{error:'location_conflict'});return;}
        send(res,200,{user:repository.toApiUser(user)});return;
      }

      if (useDb && req.method === 'PATCH' && pathname === '/api/me') {
        if (!requireAuth(res, sessionUser)) return;
        if (!throttle(writeLimiter, res, req, sessionUser, 'profile')) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const patch = sanitizeProfilePatch(await readJsonBody(req));
        if(patch.expectedCity!==undefined&&(typeof patch.expectedCity!=='string'||patch.expectedCity.length>120)){send(res,400,{error:'location_invalid'});return;}
        const before = repository.toApiUser(await repository.getUserById(sessionUser.id));
        let user = await repository.updateUserProfile(sessionUser.id, patch);
        let saved = repository.toApiUser(user);

        /* The pin follows the city, and only the city. Coordinates are resolved
           here rather than accepted from the body, so nobody can drop their own
           pin on an arbitrary address, and the map never needs a geocoder when
           it is being drawn. */
        const cityChanged = String(saved.city || '') !== String(before?.city || '');
        if (repository.setUserLocation && (cityChanged || (saved.city && !saved.location))) {
          const point = saved.city ? await resolveCity(saved.city, req.headers['accept-language']) : null;
          user = await repository.setUserLocation(sessionUser.id, point, saved.city);
          saved = repository.toApiUser(user);
        }
        send(res, 200, { user: saved });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/users') {
        if (useDb) {
          if (!requireAuth(res, sessionUser)) return;
          if (!throttle(readLimiter, res, req, sessionUser, 'directory')) return;
          const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
          const snapshot = await networkSnapshots.read();
          const rows = snapshot.rows;
          const cursor = url.searchParams.get('cursor');
          const index = cursor ? rows.findIndex(row => row.id === cursor) : -1;
          if (cursor && index < 0) { send(res, 400, { error: 'directory cursor expired; restart pagination' }); return; }
          const page = rows.slice(index + 1, index + 1 + Math.floor(limit));
          const revision = directoryViewRevision(snapshot.revision);
          if (snapshot.settled !== false && revision !== null) res.setHeader('X-Nodal-Directory-Revision', revision);
          send(res, 200, {
            total: rows.length,
            nextCursor: index + 1 + page.length < rows.length ? page.at(-1).id : null,
            users: page.map((row) => {
              const user = repository.toApiUser(row);
              return { id: user.id, name: user.fullName, role: user.title, city: user.city, photoUrl: user.photoUrl, interests: user.interests, linkedin: user.linkedin };
            }),
          });
          return;
        }
        // The test-only store mode lists its demo graph.
        send(res, 200, { users: [...store.users.values()].map(({ id, name, role, city, interests }) => ({ id, name, role, city, interests })) });
        return;
      }

      /* The globe's data. Groups the directory by city and resolves each city
         to real coordinates through the same provider the profile form uses,
         so a member in any city on Earth lands in the right place — not only
         the ones someone thought to hardcode. Coordinates are cached for a
         month because cities do not move. Snapshot revision checks make
         committed profile and consent changes visible on the next request. */
      if (useDb && req.method === 'GET' && pathname === '/api/network/places') {
        if (!requireAuth(res, sessionUser)) return;
        if (!throttle(networkLimiter, res, req, sessionUser, 'places')) return;
        const topic = String(url.searchParams.get('topic') || '').trim().slice(0, 80);
        const serialized = await networkSnapshots.run(async snapshot => {
          let variants = placeSnapshots.get(snapshot);
          if (!variants) { variants = new Map(); placeSnapshots.set(snapshot, variants); }
          const variant = topic.toLowerCase();
          let work = variants.get(variant);
          if (!work) {
            // Bound topic variants independently of the profile directory size.
            if (variants.size >= 32) variants.delete(variants.keys().next().value);
            work = (async () => {
              const rows = snapshot.rows;
              const groups = new Map();
              const cityOf = new Map();
              const topics = new Map();
              // Cities where a listed member saved a point: the unfiltered map places them without the geocoder.
              const located = new Set();
              for (const row of rows) {
                const user = repository.toApiUser(row);
                (user.topics || []).forEach((entry) => {
                  const name = String(entry?.name || entry || '').trim();
                  if (name) topics.set(name, (topics.get(name) || 0) + 1);
                });
                const city = String(user.city || '').trim();
                if (city && user.location) located.add(city.toLowerCase());
                // the filter narrows who is counted, never who exists
                if (topic && !(user.topics || []).some((entry) => String(entry?.name || entry || '').trim().toLowerCase() === topic.toLowerCase())) continue;
                if (!city) continue;
                const key = city.toLowerCase();
                if (!groups.has(key)) groups.set(key, { city, point: user.location || null, members: [] });
                if (!groups.get(key).point && user.location) groups.get(key).point = user.location;
                cityOf.set(user.id, key);
                groups.get(key).members.push({
                  id: user.id,
                  name: user.fullName,
                  role: user.title,
                  linkedin: user.linkedin || '',
                  /* A member can be in the directory and still choose not to be named
                     on a map. Absent on older profiles, which means named. */
                  named: user.partC?.listName !== false,
                  joinedAt: user.createdAt || null,
                });
              }

              /* Almost every city arrives already placed — the coordinate is resolved
                 and stored when the member saves their profile. The rest are looked
                 up here, one at a time behind the provider's minimum interval, so a
                 backlog of them would hold the request open for a second each and run
                 the function past its timeout. A few per request is enough: a found
                 point is cached for a month, so the backlog drains over a handful of
                 polls and every city lands within a minute. A city the provider
                 cannot place, or a failed lookup, is retried after ten minutes. */
              let geocodeBudget = NETWORK_GEOCODE_PER_REQUEST;
              /* Lookups also share a time budget: a slow or hanging provider would
                 otherwise hold the poll for its whole timeout per city. A lookup cut
                 short keeps running and caches its answer for the next build. Once
                 the timer has cut one short the budget is spent: the wall clock
                 Date.now() reads can lag the timer's clock, and would otherwise
                 leave a few milliseconds for one more lookup. */
              const geocodeDeadline = Date.now() + NETWORK_GEOCODE_BUDGET_MS;
              let geocodeTimedOut = false;
              const places = [];
              for (const group of groups.values()) {
                let point = group.point;
                const remainingMs = geocodeDeadline - Date.now();
                if (!point && geocodeBudget > 0 && !geocodeTimedOut && remainingMs > 0) {
                  geocodeBudget -= 1;
                  let timer;
                  point = await Promise.race([
                    resolveCity(group.city, req.headers['accept-language']),
                    new Promise(resolve => { timer = setTimeout(() => { geocodeTimedOut = true; resolve(null); }, remainingMs); }),
                  ]).finally(() => clearTimeout(timer));
                }
                if (!point) continue;
                const named = group.members.filter((m) => m.named);
                places.push({
                  city: group.city,
                  label: point.label,
                  lat: point.lat,
                  lon: point.lon,
                  members: group.members.length,
                  named: named.length,
                  since: group.members.reduce((first, m) => (m.joinedAt && (!first || m.joinedAt < first) ? m.joinedAt : first), null),
                  people: named.slice(0, 12).map((m) => ({
                    id: m.id, name: m.name, role: m.role, linkedin: m.linkedin, joinedAt: m.joinedAt,
                  })),
                });
              }

              /* Real links, not geometry: who follows whom, rolled up to the pair of
                 cities they sit in. Aggregated on purpose — the map says two places
                 are connected and how strongly, never which two people. */
              const placeIndex = new Map(places.map((p, i) => [p.city.toLowerCase(), i]));
              const pairs = new Map();
              try {
                const graph = snapshot.graph;
                for (const [from, targets] of graph.follows) {
                  const a = placeIndex.get(cityOf.get(from));
                  if (a === undefined) continue;
                  for (const to of targets) {
                    const b = placeIndex.get(cityOf.get(to));
                    if (b === undefined || a === b) continue;
                    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
                    pairs.set(key, (pairs.get(key) || 0) + 1);
                  }
                }
              } catch { /* graph unavailable: the map still draws its places */ }
              const links = [...pairs].map(([key, weight]) => {
                const [a, b] = key.split(':').map(Number);
                return { a, b, weight };
              });

              return {
                members: places.reduce((n, p) => n + p.members, 0),
                places,
                links,
                topics: [...topics].sort((x, y) => y[1] - x[1]).map(([name, n]) => ({ name, members: n })),
                located,
              };
            })();
            variants.set(variant, work);
            work.catch(() => { if (variants.get(variant) === work) variants.delete(variant); });
          }
          const { located, ...shared } = await work;
          const viewerRow = snapshot.rows.find(row => row.id === sessionUser.id);
          const viewer = viewerRow ? repository.toApiUser(viewerRow) : null;
          const city = String(viewer?.city || '').trim();
          const cityKey = city.toLowerCase();
          /* onMap answers for the whole map, whatever the topic: the console asks a member it is false for to retype the
             city. A topic leaves out every city where nobody holds it, so the city also counts when the unfiltered map
             places it without a new lookup: a listed member there saved a point, or the provider's point is remembered. */
          const onMap = Boolean(viewer) && city !== '' && (located.has(cityKey)
            || shared.places.some(p => p.city.toLowerCase() === cityKey)
            || (topic !== '' && await cityPlaced(city)));
          return JSON.stringify({ ...shared, you: {
            listed: Boolean(viewer), hasCity: city !== '',
            onMap,
            city,
          } });
        });
        const etag = entityTag(serialized);
        if (req.headers['if-none-match'] === etag) { sendNotModified(res, etag); return; }
        send(res, 200, serialized, { 'X-Cache': 'MISS', ETag: etag, 'Content-Type': 'application/json; charset=utf-8' });
        return;
      }

      /* Directory search. Members opt in through Part C consent; everyone else
         stays unlisted. Name, role and city match on substring; email must match
         in full — so you can reach someone whose address you already know
         without the endpoint ever disclosing an address. The query comes in a
         POST body, so a typed address never sits in a URL (the platform logs
         those); GET is kept for dashboards loaded before that, and refuses '@'. */
      if (useDb && (req.method === 'POST' || req.method === 'GET') && pathname === '/api/users/search') {
        if (!requireAuth(res, sessionUser)) return;
        if (req.method === 'POST' && !sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const rate = searchLimiter.take(sessionUser.id);
        if (!rate.ok) {
          send(res, 429, { error: 'too many searches' }, { 'Retry-After': String(rate.retryAfter) });
          return;
        }
        const typed = req.method === 'POST' ? (await readJsonBody(req)).q : url.searchParams.get('q');
        const raw = (typeof typed === 'string' ? typed : '').trim().slice(0, CITY_SEARCH_MAX_QUERY);
        if (req.method === 'GET' && raw.includes('@')) { send(res, 400, { error: 'search by email must be sent in the request body' }); return; }
        const q = raw.toLowerCase();
        if (q.length < MEMBER_SEARCH_MIN_QUERY) { send(res, 200, { users: [] }); return; }
        const rows = (await networkSnapshots.read()).rows;
        const users = rows
          .filter((row) => row.id !== sessionUser.id)
          .map((row) => ({ row, user: repository.toApiUser(row) }))
          .filter(({ row, user }) => {
            const haystack = `${user.fullName} ${user.title} ${user.city}`.toLowerCase();
            return haystack.includes(q) || String(row.email || '').toLowerCase() === q;
          })
          .slice(0, MEMBER_SEARCH_LIMIT)
          .map(({ user }) => ({ id: user.id, name: user.fullName, role: user.title, city: user.city, photoUrl: user.photoUrl }));
        send(res, 200, { users });
        return;
      }

      let m = pathname.match(/^\/api\/users\/([^/]+)$/);
      if (useDb && m && req.method === 'GET') {
        if (!requireAuth(res, sessionUser)) return;
        if (!throttle(readLimiter, res, req, sessionUser, 'member-card')) return;
        const id = m[1];
        if (!ID_RE.test(id)) { send(res, 400, { error: 'invalid user id' }); return; }
        // The session was freshly resolved for this request, including role
        // and account status; do not fetch its own full profile a second time.
        const row = id === sessionUser.id ? sessionUser : await repository.getUserById(id);
        if (!row) { send(res, 404, { error: 'unknown user' }); return; }
        const user = repository.toApiUser(row);
        const self = id === sessionUser.id;
        // same rule as listDirectoryUsers, without reading every profile to answer it
        const inDirectory = user?.partC?.consent === true && user?.accountStatus === 'active';
        if (!self && !inDirectory) { send(res, 404, { error: 'unknown user' }); return; }
        // a member card carries only what the directory is meant to show
        send(res, 200, {
          user: self ? user : {
            id: user.id,
            fullName: user.fullName,
            photoUrl: user.photoUrl,
            title: user.title,
            city: user.city,
            interests: user.interests,
            topics: user.topics,
            assessed: user.assessed,
            founder: Boolean(user.founder),
            linkedin: user.linkedin,
            createdAt: user.createdAt,
            partC: { bio: user.partC?.bio || '', linkedin: user.linkedin, availability: user.partC?.availability || '', consent: true, portfolio: '', references: '' },
          },
          self,
        });
        return;
      }

      m = pathname.match(/^\/api\/recommendations\/([^/]+)$/);
      if (m && req.method === 'GET') {
        if (useDb && !requireAuth(res, sessionUser)) return;
        const userId = resolveUserId(m[1], sessionUser, useDb);
        if (!userId) { send(res, 403, { error: 'forbidden user scope' }); return; }
        if (!ID_RE.test(userId)) { send(res, 400, { error: 'invalid user id' }); return; }
        if (!throttle(recommendationLimiter, res, req, sessionUser, 'recommendations')) return;
        const build = async snapshot => {
          // An unlisted viewer's own graph is private and never enters shared
          // snapshots or shared model keys. Listed members reuse one graph.
          if (snapshot && !snapshot.graph.users.has(userId)) return buildUnlisted(snapshot, userId);
          const activeStore = snapshot ? snapshot.graph : store;
          if (!activeStore.users.has(userId)) return null;
          const fingerprint = snapshot ? fingerprintOf(activeStore) : graphFingerprint(activeStore);
          const key = `rec:v4:${userId}:${fingerprint}`;
          const cached = await cache.get(key);
          if (cached) return { payload: cached, hit: true };
          const recommendations = recommend(activeStore, userId, { modelKey: fingerprint }) ?? [];
          const payload = JSON.stringify({ userId, generatedAt: new Date().toISOString(), recommendations });
          await cache.set(key, payload, REC_TTL_MS);
          return { payload, hit: false };
        };
        // build(null) reads the demo graph of the test-only store mode.
        const result = useDb ? await networkSnapshots.run(build) : await build(null);
        if (!result) { send(res, 404, { error: 'unknown user' }); return; }
        send(res, 200, result.payload, { 'X-Cache': result.hit ? 'HIT' : 'MISS', 'Content-Type': 'application/json; charset=utf-8' });
        return;
      }

      m = pathname.match(/^\/api\/users\/([^/]+)\/(follow|interactions)$/);
      if (m && req.method === 'POST') {
        if (useDb && !requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        const userId = resolveUserId(m[1], sessionUser, useDb);
        const action = m[2];
        if (!userId) { send(res, 403, { error: 'forbidden user scope' }); return; }
        if (!ID_RE.test(userId) || (!useDb && !store.users.has(userId))) { send(res, 404, { error: 'unknown user' }); return; }
        // Invalid attempts consume the budget too, before parsing or repository IO.
        const rate = interactionLimiter.take(action === 'follow' ? `follow:${userId}` : userId);
        if (!rate.ok) {
          send(res, 429, { error: 'too many interaction requests' }, { 'Retry-After': String(rate.retryAfter) });
          return;
        }

        const body = await readJsonBody(req);
        const targetId = body.targetId;
        if (typeof targetId !== 'string' || !ID_RE.test(targetId) || targetId === userId) {
          send(res, 400, { error: 'invalid targetId' });
          return;
        }
        if (action === 'interactions' && !API_INTERACTION_TYPES.has(body.type)) { send(res, 400, { error: 'invalid interaction type' }); return; }
        const target = useDb ? repository.toApiUser(await repository.getUserById(targetId)) : store.users.get(targetId);
        if (!target || (useDb && (target.accountStatus !== 'active' || target.partC?.consent !== true))) {
          send(res, 400, { error: 'invalid targetId' }); return;
        }

        // Each inner `else` writes the demo graph of the test-only store mode.
        if (action === 'follow') {
          if (useDb) await repository.addFollow(userId, targetId);
          else addFollow(store, userId, targetId);
        } else {
          if (useDb) await repository.recordInteraction(userId, targetId, body.type);
          else recordInteraction(store, userId, targetId, body.type);
        }

        // Database revisions (or the demo graph fingerprint) invalidate derived
        // recommendations without rebuilding the whole network on each write.
        send(res, 200, { ok: true, userId, targetId, action });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/checkout') {
        if (useDb && !requireAuth(res, sessionUser)) return;
        if (!sameOrigin(req)) { send(res, 403, { error: 'cross-origin request rejected' }); return; }
        if (!enrollmentOpen) { send(res, 503, { code: 'membership_unavailable' }); return; }
        if(pilotMode) { send(res,409,{error:'payments are unavailable during the prototype pilot'});return; }
        if (!throttle(costlyLimiter, res, req, sessionUser, 'checkout')) return;
        const body = await readJsonBody(req);
        if (body.plan !== 'membership' || !CYCLES.has(body.cycle)) {
          send(res, 400, { error: 'invalid plan or cycle' });
          return;
        }
        if (!payments.config) { send(res, 501, { error: 'payments not configured' }); return; }
        /* A second Checkout Session would open a second subscription next to the
           live one: the member is billed twice, and the one stored row then follows
           whichever subscription sent the last event. */
        if (useDb && LIVE_SUBSCRIPTION_STATUSES.has((await repository.getSubscriptionStatus(sessionUser.id))?.status)) {
          send(res, 409, { error: 'You already have a NODAL membership.', code: 'already_subscribed' });
          return;
        }
        let origin;
        try {
          origin = publicBaseUrl();
        } catch (err) {
          send(res, err.status ?? 500, { error: err.message });
          return;
        }
        const session = await createCheckoutSession({
          cycle: body.cycle,
          origin,
          user: useDb ? repository.toApiUser(sessionUser) : { id: 'local', email: '' },   // 'local': the test-only store mode
        }, payments.config, payments.fetchImpl);
        send(res, 200, session);
        return;
      }

      if (useDb && req.method === 'POST' && pathname === '/api/stripe/webhook') {
        if (!payments.config?.webhookSecret) { send(res, 503, { error: 'payments webhook not configured' }); return; }
        const payload = await readRawBody(req, {binary:true});
        let event;
        try {
          event = verifyStripeWebhook(payload, req.headers['stripe-signature'], payments.config.webhookSecret);
        } catch (err) {
          send(res, err.status ?? 400, { error: err.message });
          return;
        }
        await recordStripeEvent(repository, event, payments.config);
        send(res, 200, { received: true });
        return;
      }

      send(res, 404, { error: 'not found' });
    } catch (err) {
      let status = err.status ?? 500;
      /* A provider's refusal (marked expose: false where it is raised) answers the request NODAL made, not the
         visitor's: passed through, its 401 read as signed out, its 403 as a locked page, its 404 as a missing item.
         It is a failed upstream (502), and an upstream rate limit is a short outage (503). */
      if (err?.expose === false && status < 500) status = status === 429 ? 503 : 502;
      /* Only our own wording goes back. A backend's message names columns, constraints and internal state, and this
         is the one place it would reach a caller. Our own refusals (4xx) are answers, not errors to report. */
      if (status >= 500) {
        console.error('request error:', diagnosticMessage(err));
        // Before answering: on Vercel the function may be frozen once the response ends. The report waits at most 1.5 s.
        await errorReport.report(err, { method: req.method, route: routeOf(req.url), status });
      }
      const body = status >= 500 ? 'internal error' : safeErrorMessage(err);
      // An outage (a provider timeout, a rate limit, the session service) asks the client to come back shortly.
      if (!res.headersSent) send(res, status, { error: body }, status === 503 ? { 'Retry-After': '30' } : {});
      else res.end();
    }
  });
  if (repository?.close) server.on('close', () => repository.close());
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.on('unhandledRejection', (err) => console.error('unhandled rejection:', diagnosticMessage(err)));
  process.on('uncaughtException', (err) => { console.error('uncaught exception:', diagnosticMessage(err)); process.exit(1); });

  validateRuntimeConfig();
  const port = Number(process.env.PORT || 4173);
  const cache = await createCache();
  createApp({ cache, errorReport: createErrorReporter() }).listen(port, () => {
    console.log(`NODAL serving site + API on http://localhost:${port}`);
  });
}
