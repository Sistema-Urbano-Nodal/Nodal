import {createFounderAdmissions} from './founder-admissions.js';
import {catalogColumns, catalogCoverUpdate, catalogCoverView, postgresJpeg} from './publication-cover.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookieSecure, parseCookies, sessionCookie, validateEmail, validatePassword } from './auth.js';
import { defaultProfilePreferences, PROFILE_NAME_MAX } from './domain.js';
import { recordInteraction } from './store.js';
import {
  decodeCatalogCursor,
  decodeCatalogInterestCursor,
  earliestOpenEndDate,
  encodeCatalogCursor,
  encodeCatalogInterestCursor,
  isCatalogItemClosed,
  validateCatalogInterestMessage,
  validateCatalogDraft,
  validateCatalogPublication,
} from './catalog.js';
import {
  DEFAULT_INDICATORS,
  canApplyForMentor,
  cleanIndicators,
  cleanProfileList,
  cleanRequests,
  cleanTopics,
  normalizePartC,
  withLinkedinAliases,
  profilePhotoFields,
  plainText,
} from './profile-policy.js';

const CATALOG_SELECT = catalogColumns();

const ROOT_ROLE = 'Member';
const ACCESS_COOKIE = 'nodal_session';
const REFRESH_COOKIE = 'nodal_refresh';
const SUBSCRIPTION_STATUSES = new Set([
  'pending',
  'active',
  'trialing',
  'past_due',
  'canceled',
  'unpaid',
  'incomplete',
  'incomplete_expired',
  'paused',
]);

const nowIso = () => new Date().toISOString();
const asArray = (value) => (Array.isArray(value) ? value : []);
const cleanString = (value, max = 220) => plainText(value).trim().slice(0, max);
const cleanStatus = (value) => (SUBSCRIPTION_STATUSES.has(String(value)) ? String(value) : 'pending');

const ACCOUNT_STATUSES = new Set(['active', 'disabled', 'pending']);
const APP_ROLES = new Set(['member', 'admin']);
const CATALOG_INTEREST_WRITE_ATTEMPTS = 3;
// Bounds one public catalog request to this many sequential PostgREST reads.
const CATALOG_SCAN_BATCHES = 8;
/* Anything unrecognised counts as not active. A column that has been tampered
   with, or a row written before the column existed, must fail closed. */
const cleanAccountStatus = (value) => {
  if (value === undefined || value === null || value === '') return 'active';
  return ACCOUNT_STATUSES.has(String(value)) ? String(value) : 'disabled';
};
const isActive = (user) => user?.accountStatus === 'active';

export function dataBackend(env = process.env) {
  const value = String(env.DATA_BACKEND || (env.VERCEL ? 'supabase' : 'sqlite')).trim().toLowerCase();
  if (!['sqlite', 'supabase'].includes(value)) {
    throw new Error('DATA_BACKEND must be either sqlite or supabase');
  }
  return value;
}

function required(value, name) {
  const out = String(value ?? '').trim();
  if (!out) throw new Error(`${name} is required for Supabase`);
  return out;
}

function normalizeProjectUrl(value) {
  const raw = required(value, 'NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must be a valid URL');
  }
  const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must be HTTPS outside localhost');
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must be an origin without credentials, path, query or fragment');
  }
  return parsed.origin;
}

// Legacy API keys are JWTs. This is a configuration check only. Never use
// a locally decoded claim as proof of a user's identity or permissions.
function legacyKeyRole(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role || 'invalid';
  } catch { return 'invalid'; }
}

function assertPublicKey(key) {
  const role = legacyKeyRole(key);
  if (key.startsWith('sb_secret_') || (role && role !== 'anon')) throw new Error('public Supabase key must not be a secret key');
  return key;
}

function assertServerKey(key) {
  const role = legacyKeyRole(key);
  if (key.startsWith('sb_publishable_') || (role && role !== 'service_role')) throw new Error('server Supabase key must not be a publishable key');
  return key;
}

export function resolveSupabaseEnv(env = process.env, { requireServer = false } = {}) {
  const url = normalizeProjectUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  const publishableKey = assertPublicKey(required(
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  ));
  const serverKeyValue = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const serverKey = requireServer || serverKeyValue ? assertServerKey(required(serverKeyValue, 'SUPABASE_SECRET_KEY')) : '';
  if (serverKey === publishableKey) throw new Error('Supabase public and server keys must be distinct');
  return { url, publishableKey, serverKey };
}

function encodeQuery(query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const out = params.toString();
  return out ? `?${out}` : '';
}

/* `expose: false` marks this as somebody else's error text. PostgREST and
   GoTrue answer with column names, constraint names and internal hints, and the
   request handler echoes any sub-500 message straight to the caller — so these
   are carried for our own logs and branching, never for the response body. */
function responseError(status, payload, fallback) {
  const message = payload?.msg || payload?.message || payload?.error_description || payload?.error || fallback;
  return Object.assign(new Error(message), {
    status,
    expose: false,
    code: String(payload?.error_code || payload?.code || ''),
  });
}

/* No answer (the 15 s timeout, a dropped connection) or an answer that is not JSON: the provider is unavailable for
   now, never refusing. 503 tells the routes to say "try again shortly" (with Retry-After) instead of a 500; every
   check that treats a missing status, a 5xx or a 429 as an outage treats this one the same. `upstream` names the
   failure for the log line (TimeoutError, TypeError, SyntaxError). The course store's counts, which call the
   provider directly, fail the same way (server/courses-repository.js). */
export function unavailableError(cause) {
  const upstream = cause?.name || 'Error';
  return Object.assign(new Error(`Supabase unavailable: ${upstream}`), { status: 503, expose: false, code: '', upstream, cause });
}

/* Only GoTrue's answers about the access or refresh token can mean signed out. A session that could not be checked
   (GoTrue down or rate limiting, or any failure reading the member's profile rows, whose PostgREST 401/403/404 say
   nothing about the session) is an outage: 503 with the cookies kept, so the refresh token is never spent on it. The
   log line names the upstream status and code, or the failure, never the provider's wording. */
function sessionUnavailable(err) {
  return Object.assign(new Error(`Session service temporarily unavailable: upstream ${err?.upstream || err?.status || err?.name || 'error'}${err?.code ? ` ${err.code}` : ''}`),
    { status: 503, expose: false, upstreamStatus: err?.status, upstream: err?.code || err?.upstream || err?.name });
}
async function sessionProfile(read) {
  try { return await read(); } catch (err) { throw sessionUnavailable(err); }
}

function createRestClient({ url, key, fetchImpl = fetch }) {
  async function request(path, {
    method = 'GET',
    query,
    body,
    headers = {},
    auth = key,
    includeRange = false,
    signal,
  } = {}) {
    const fullUrl = `${url}${path}${encodeQuery(query)}`;
    const finalHeaders = {
      apikey: key,
      Authorization: `Bearer ${auth}`,
      Accept: 'application/json',
      ...headers,
    };
    let payload;
    if (body !== undefined) {
      finalHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res, text;
    try {
      res = await fetchImpl(fullUrl, { method, headers: finalHeaders, body: payload, redirect: 'error', signal: signal || AbortSignal.timeout(15000) });
      text = await res.text();
    } catch (err) {
      throw unavailableError(err);
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (err) {
      // A refusal's HTML error page keeps its status for the code that branches on it; a success nobody can read is an outage.
      if (res.ok) throw unavailableError(err);
    }
    if (!res.ok) throw responseError(res.status, json, 'Supabase request failed');
    return includeRange ? { rows: json, contentRange: res.headers?.get('content-range') || '' } : json;
  }

  return {
    request,
    rest(table, options = {}) {
      return request(`/rest/v1/${table}`, options);
    },
    auth(path, options = {}) {
      return request(`/auth/v1${path}`, options);
    },
  };
}

export function createSupabaseClients({ env = process.env, fetchImpl = fetch } = {}) {
  const resolved = resolveSupabaseEnv(env, { requireServer: true });
  return {
    env: resolved,
    browser: createRestClient({ url: resolved.url, key: resolved.publishableKey, fetchImpl }),
    admin: createRestClient({ url: resolved.url, key: resolved.serverKey, fetchImpl }),
  };
}

function refreshCookie(value, { env = process.env, maxAge = 60 * 60 * 24 * 30 } = {}) {
  const secure = cookieSecure(env) ? '; Secure' : '';
  return `${REFRESH_COOKIE}=${encodeURIComponent(value)}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

function sessionCookies(session, env) {
  if (!session?.access_token) return [];
  const accessMaxAge = Math.max(60, Number(session.expires_in) || 60 * 60);
  const cookies = [sessionCookie(session.access_token, { env, maxAge: accessMaxAge })];
  if (session.refresh_token) cookies.push(refreshCookie(session.refresh_token, { env }));
  return cookies;
}

function clearSessionCookies(env) {
  return [
    sessionCookie('', { env, maxAge: 0 }),
    refreshCookie('', { env, maxAge: 0 }),
  ];
}

async function first(promise) {
  const rows = await promise;
  return Array.isArray(rows) ? rows[0] ?? null : rows;
}

function profileQuery(id) {
  return { id: `eq.${id}`, select: '*' };
}

/* The id an access token claims, read without verifying it: a strict UUID or
   null. Only ever trusted once GoTrue has confirmed that same id. */
function unverifiedUuidSub(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[1].length > 8192 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const sub = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))?.sub;
    return typeof sub === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sub) ? sub : null;
  } catch {
    return null;
  }
}

function userIdQuery(userId) {
  return { user_id: `eq.${userId}`, select: '*' };
}

// A Founder Membership acceptance (public.membership_acceptances) as the server passes it around.
function membershipAcceptanceFromSupabase(row) {
  return {
    id: row.id, userId: row.user_id ?? null, email: row.email, fullName: row.full_name, option: row.option, termsVersion: row.terms_version,
    amountText: row.amount_text, authorizations: row.authorizations ?? {}, acceptedAt: new Date(row.accepted_at).toISOString(),
  };
}

function profileName(profile = {}) {
  return cleanString(profile.full_name || profile.preferred_name || profile.email?.split('@')[0] || 'Member', PROFILE_NAME_MAX);
}

// The Founder badge's columns and the admin desk's view of them (/api/admin/membership/founders).
const FOUNDER_COLUMNS = 'id,email,full_name,preferred_name,founder_since';
function founderFromSupabase(row) {
  return { id: row.id, name: profileName(row), email: cleanString(row.email, 320), founderSince: canonicalTimestamp(row.founder_since) };
}

function toApiUserFromSupabase({ profile, preferences, onboarding }) {
  if (!profile) return null;
  const raw = onboarding?.raw_answers && typeof onboarding.raw_answers === 'object' ? onboarding.raw_answers : {};
  const rawPartC = raw.partC && typeof raw.partC === 'object' ? raw.partC : {};
  const dataConsent = preferences?.data_consent && typeof preferences.data_consent === 'object' ? preferences.data_consent : {};
  const notifications = preferences?.notification_preferences && typeof preferences.notification_preferences === 'object'
    ? preferences.notification_preferences
    : {};
  // through the same allow-list the write path uses, so anything a profile
  // picked up before that existed stops being served
  const partC = {
    ...normalizePartC({ ...rawPartC, linkedin: rawPartC.linkedin || raw.linkedin }),
    bio: cleanString(profile.bio || rawPartC.bio || '', 2000),
    availability: cleanString(onboarding?.availability || rawPartC.availability || '', 120),
    consent: dataConsent.directoryPublic === true || (dataConsent.directoryPublic === undefined && rawPartC.consent === true),
  };
  const title = cleanString(raw.title || profile.public_role || ROOT_ROLE, 80) || ROOT_ROLE;
  // Capped on read too, so rows written before the cap are not served whole to other members.
  const interests = cleanProfileList(asArray(onboarding?.interests), 12);
  const rawTopics = asArray(raw.topics);
  return {
    id: profile.id,
    ...profilePhotoFields(profile.id, profile.photo_revision),
    fullName: profileName(profile),
    name: profileName(profile),
    email: cleanString(profile.email, 320),
    permission: APP_ROLES.has(profile.app_role) ? profile.app_role : 'member',
    accountStatus: cleanAccountStatus(profile.account_status),
    role: title,
    title,
    city: cleanString(profile.city_region, 120),
    country: cleanString(profile.country, 80),
    interests,
    active: cleanProfileList(asArray(raw.active), 6),
    linkedin: partC.linkedin,
    topics: rawTopics,
    skills: cleanProfileList(asArray(onboarding?.skills), 12),
    goals: cleanProfileList(asArray(onboarding?.goals), 12),
    indicators: { ...DEFAULT_INDICATORS, ...(raw.indicators && typeof raw.indicators === 'object' ? raw.indicators : {}) },
    partC,
    requests: raw.requests && typeof raw.requests === 'object' ? raw.requests : {},
    mentorApplied: Boolean(raw.mentorApplied),
    assessed: Boolean(raw.assessed),
    notifRead: Boolean(notifications.dashboardRead ?? raw.notifRead),
    location: Number.isFinite(profile.city_lat) && Number.isFinite(profile.city_lon)
      ? { lat: profile.city_lat, lon: profile.city_lon, label: profile.city_label || cleanString(profile.city_region, 120) }
      : null,
    // Given only by an administrator (founder_since); a value that is not a date counts as no badge.
    founder: canonicalTimestamp(profile.founder_since) !== null,
    founderSince: canonicalTimestamp(profile.founder_since),
    createdAt: profile.created_at,
    updatedAt: profile.updated_at,
  };
}

function toGraphUser(user) {
  const topicInterests = user.topics.map((t) => String(t.name || t).toLowerCase()).filter(Boolean);
  return {
    id: user.id,
    name: user.fullName,
    role: user.title,
    city: user.city,
    interests: user.interests.length ? user.interests : topicInterests,
    active: user.active,
    linkedin: user.linkedin,
  };
}

function subscriptionToApi(row) {
  if (!row) return { status: 'none', active: false };
  return {
    status: row.subscription_status || 'pending',
    active: ['active', 'trialing'].includes(row.subscription_status),
    currentPeriodEnd: row.current_period_end || null,
    updatedAt: row.updated_at,
  };
}

function canonicalTimestamp(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

const CATALOG_DEADLINE_CURSOR_TIMESTAMP = Symbol('catalogDeadlineCursorTimestamp');
const CATALOG_PUBLISHED_CURSOR_TIMESTAMP = Symbol('catalogPublishedCursorTimestamp');
const CATALOG_INTEREST_CURSOR_TIMESTAMP = Symbol('catalogInterestCursorTimestamp');

function canonicalCursorTimestamp(value) {
  const canonical = canonicalTimestamp(value);
  if (!canonical) return null;
  const fraction = String(value).match(/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/i)?.[1];
  return fraction?.length > 3
    ? `${canonical.slice(0, 19)}.${fraction.padEnd(6, '0')}Z`
    : canonical;
}

function comparableCursorTimestamp(value) {
  if (typeof value !== 'string' || value === '\uffff' || value === '') return value;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    ? `${value.slice(0, -1)}000Z`
    : value;
}

function catalogItemFromSupabase(row) {
  if (!row) return null;
  const item = {
    id: row.id,
    kind: row.kind,
    ...catalogCoverView(row),
    subtype: row.subtype ?? null,
    status: row.status,
    visibility: row.visibility,
    translations: row.translations && typeof row.translations === 'object' ? row.translations : {},
    organization: row.organization || '',
    publicByline: row.public_byline || '',
    location: row.location || '',
    topics: asArray(row.topics).map(String),
    startsAt: canonicalTimestamp(row.starts_at),
    deadlineAt: canonicalTimestamp(row.deadline_at),
    endDate: canonicalTimestamp(row.end_date),
    sourceLabel: row.source_label || '',
    sourceUrl: row.source_url || '',
    sourceVerifiedAt: canonicalTimestamp(row.source_verified_at),
    actionMode: row.action_mode || 'none',
    actionUrl: row.action_url || '',
    featured: Boolean(row.featured),
    version: Number(row.version) || 1,
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    publishedBy: row.published_by || null,
    publishedAt: canonicalTimestamp(row.published_at),
    createdAt: canonicalTimestamp(row.created_at),
    updatedAt: canonicalTimestamp(row.updated_at),
  };
  Object.defineProperties(item, {
    [CATALOG_DEADLINE_CURSOR_TIMESTAMP]: { value: canonicalCursorTimestamp(row.deadline_at) },
    [CATALOG_PUBLISHED_CURSOR_TIMESTAMP]: { value: canonicalCursorTimestamp(row.published_at) },
  });
  return item;
}

function catalogInterestFromSupabase(row) {
  if (!row) return null;
  const interest = {
    id: row.id,
    itemId: row.item_id,
    userId: row.user_id,
    message: row.message || '',
    status: row.status,
    version: Number(row.version) || 1,
    updatedBy: row.updated_by || null,
    createdAt: canonicalTimestamp(row.created_at),
    updatedAt: canonicalTimestamp(row.updated_at),
  };
  Object.defineProperty(interest, CATALOG_INTEREST_CURSOR_TIMESTAMP, {
    value: canonicalCursorTimestamp(row.updated_at),
  });
  return interest;
}

function catalogSortTuple(item) {
  return [
    item.featured ? 1 : 0,
    item[CATALOG_DEADLINE_CURSOR_TIMESTAMP] || item.deadlineAt || '\uffff',
    item[CATALOG_PUBLISHED_CURSOR_TIMESTAMP] || item.publishedAt || '',
    item.id,
  ];
}

function compareCatalogTuples(left, right) {
  if (left[0] !== right[0]) return right[0] - left[0];
  for (let index = 1; index < left.length; index += 1) {
    const leftValue = index < 3 ? comparableCursorTimestamp(left[index]) : left[index];
    const rightValue = index < 3 ? comparableCursorTimestamp(right[index]) : right[index];
    if (leftValue === rightValue) continue;
    if (index === 2) return leftValue > rightValue ? -1 : 1;
    return leftValue < rightValue ? -1 : 1;
  }
  return 0;
}

function interestSortTuple(interest) {
  return [interest[CATALOG_INTEREST_CURSOR_TIMESTAMP] || interest.updatedAt, interest.id];
}

function compareInterestTuples(left, right, direction) {
  const leftTimestamp = comparableCursorTimestamp(left[0]);
  const rightTimestamp = comparableCursorTimestamp(right[0]);
  if (leftTimestamp !== rightTimestamp) {
    const ascending = leftTimestamp < rightTimestamp ? -1 : 1;
    return direction === 'desc' ? -ascending : ascending;
  }
  if (left[1] === right[1]) return 0;
  return left[1] < right[1] ? -1 : 1;
}

const CATALOG_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The open-state check of isCatalogItemClosed, as a PostgREST filter: a deadline
   decides; without one, end_date does. end_date is a timestamptz, and a date-only
   end date (stored as the end of its UTC day) stays open until the end of that
   day in Lima, so its bound sits Lima's five hours back (earliestOpenEndDate).
   An exact end date that passed within those hours is still read here and
   dropped by the exact check in matchesCatalogList; anything older never
   reaches the server. */
function catalogOpenFilter(now) {
  const instant = now.toISOString();
  return `(deadline_at.gte.${instant},and(deadline_at.is.null,end_date.is.null),and(deadline_at.is.null,end_date.gte.${earliestOpenEndDate(now)}))`;
}

/* Rows strictly after a decoded cursor in the listing order (featured.desc,
   deadline_at.asc.nullslast, published_at.desc.nullslast, id.asc), so each page
   starts where the last one ended instead of rescanning from the first row. The
   cursor's null sentinels become IS NULL tests; nothing invalid reaches Postgres.
   matchesCatalogList still applies the exact comparison afterwards. */
function catalogAfterCursor([featured, deadlineAt, publishedAt, id]) {
  // catalog_items.id is a uuid. Any other id cannot come from this server; it
  // widens the filter rather than send Postgres a value it rejects.
  const idAfter = CATALOG_UUID.test(id) ? `id.gt.${id}` : 'id.not.is.null';
  const publishedAfter = publishedAt === ''
    ? `and(published_at.is.null,${idAfter})`
    : `or(published_at.lt.${publishedAt},published_at.is.null,and(published_at.eq.${publishedAt},${idAfter}))`;
  const deadlineAfter = deadlineAt === '\uffff'
    ? `and(deadline_at.is.null,${publishedAfter})`
    : `or(deadline_at.gt.${deadlineAt},deadline_at.is.null,and(deadline_at.eq.${deadlineAt},${publishedAfter}))`;
  return featured
    ? `(or(featured.eq.false,and(featured.eq.true,${deadlineAfter})))`
    : `(and(featured.eq.false,${deadlineAfter}))`;
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function catalogListQuery(query = {}, viewer = null, { offset = 0, batchSize = 25, cursor = null, openAt = null } = {}) {
  const limit = Math.min(Math.max(Number(query.limit) || 24, 1), 24);
  const out = {
    select: CATALOG_SELECT,
    order: query.sort === 'recent' ? 'featured.desc,published_at.desc.nullslast,id.asc' : 'featured.desc,deadline_at.asc.nullslast,published_at.desc.nullslast,id.asc',
    limit: batchSize,
    offset,
  };
  if (openAt) out.or = catalogOpenFilter(openAt);
  if (cursor) out.and = catalogAfterCursor(cursor);
  if (viewer?.permission !== 'admin') {
    out.status = 'eq.published';
    out.visibility = viewer?.id ? 'in.(public,members)' : 'eq.public';
  } else if (query.status) out.status = `eq.${String(query.status).trim()}`;
  /* A locked opportunity never matches a location filter (matchesCatalogList). Leaving it in the PostgREST read would
     spend the scan budget on rows that are dropped and could put its sort tuple in nextCursor, so it is not asked for. */
  const lockedLocation = Boolean(viewer?.lockedOpportunities && query.location);
  const asked = String(query.kind || '').split(',').map((kind) => kind.trim()).filter(Boolean);
  const kinds = asked.filter((kind) => !(lockedLocation && kind === 'opportunity'));
  if (kinds.length === 1) out.kind = `eq.${kinds[0]}`;
  else if (kinds.length > 1) out.kind = `in.(${kinds.join(',')})`;
  else if (lockedLocation && asked.length) return { query: out, limit, empty: true };
  else if (lockedLocation) out.kind = 'neq.opportunity';
  if (query.subtype) out.subtype = `eq.${String(query.subtype).trim()}`;
  if (query.location) {
    // Match SQLite's literal substring semantics. PostgREST treats * as a
    // second spelling of %, so even a SQL LIKE escape alone is insufficient.
    const location = String(query.location).trim();
    out.location = /[%_*\\]/.test(location) ? 'imatch.' + escapeRegex(location) : `ilike.*${location}*`;
  }
  if (query.featured !== undefined) out.featured = `eq.${String(query.featured) === 'true'}`;
  return { query: out, limit };
}

function matchesCatalogList(item, query, cursor, viewer = null) {
  /* A guest or free member sees a locked opportunity as its title and organisation only: matching on the
     summary, body, location or topics it hides would tell them, word by word, what those say. catalogListQuery
     already keeps locked opportunities out of a location read; the check here is a backstop. */
  const locked = Boolean(viewer?.lockedOpportunities) && item.kind === 'opportunity';
  if (query.location && (locked || !item.location.toLowerCase().includes(String(query.location).trim().toLowerCase()))) return false;
  if (query.topic && (locked || !item.topics.some((topic) => topic.toLowerCase() === String(query.topic).trim().toLowerCase()))) return false;
  if (query.state !== 'all' && isCatalogItemClosed(item)) return false;
  if (query.q) {
    const term = String(query.q).trim().toLowerCase();
    const text = (locked ? [item.translations[query.lang || 'en']?.title, item.organization] : [
      ...Object.values(item.translations).flatMap((translation) => [translation.title, translation.summary, translation.body]),
      item.organization,
      item.location,
      ...item.topics,
    ]).join(' ').toLowerCase();
    if (term && !text.includes(term)) return false;
  }
  return !cursor || compareCatalogTuples(catalogSortTuple(item), cursor) > 0;
}

function catalogItemPayload(input, actorId, { version, currentStatus = null, publishedAt = null, publishedBy = null } = {}) {
  const item = input.status === 'published' ? validateCatalogPublication(input) : validateCatalogDraft(input);
  const now = nowIso();
  const cover = catalogCoverUpdate(item);
  const publishing = item.status === 'published' && currentStatus !== 'published';
  return {
    kind: item.kind,
    ...(cover.coverRevision === undefined ? {} : {cover_revision: cover.coverRevision}),
    ...(cover.coverAlt === undefined ? {} : {cover_alt: cover.coverAlt}),
    ...(cover.coverJpeg === undefined ? {} : {cover_jpeg: postgresJpeg(cover.coverJpeg)}),
    subtype: item.subtype,
    status: item.status,
    visibility: item.visibility,
    translations: item.translations,
    organization: item.organization,
    ...(item.publicByline === undefined ? {} : { public_byline: item.publicByline }),
    location: item.location,
    topics: item.topics,
    starts_at: item.startsAt,
    deadline_at: item.deadlineAt,
    end_date: item.endDate,
    source_label: item.sourceLabel,
    source_url: item.sourceUrl,
    source_verified_at: item.sourceVerifiedAt,
    action_mode: item.actionMode,
    action_url: item.actionUrl,
    featured: item.featured,
    ...(version === undefined ? { created_by: actorId } : { version: Number(version) + 1 }),
    updated_by: actorId,
    published_by: publishing ? actorId : publishedBy,
    published_at: publishing ? now : publishedAt,
  };
}

function catalogConflict() {
  return Object.assign(new Error('catalog item changed by another editor'), { code: 'CATALOG_VERSION_CONFLICT', status: 409 });
}

export function createSupabaseRepository({ env = process.env, fetchImpl = fetch } = {}) {
  const clients = createSupabaseClients({ env, fetchImpl });
  const { admin, browser } = clients;

  const courseEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const courseUserId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const confirmedCourseUser = user => Boolean(user?.email_confirmed_at && Number.isFinite(Date.parse(user.email_confirmed_at))) && user?.is_anonymous !== true;
  const bannedCourseUser = user => Date.parse(user?.banned_until || '') > Date.now();
  const courseAccountConflict = () => Object.assign(new Error('Account could not be verified. Ask the participant to sign in or contact NODAL.'), { status: 409 });
  function checkedCourseEmail(value) {
    const email = courseEmail(value);
    if (!validateEmail(email) || email.length > 254) throw Object.assign(new Error('A valid email is required.'), { status: 400 });
    return email;
  }
  function courseInvitationRedirect() {
    try {
      const url = new URL(env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_APP_URL || '');
      if (url.username || url.password || (url.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new Error('invalid origin');
      return url.origin + '/accept-invitation.html';
    } catch {
      throw Object.assign(new Error('Invitation delivery is unavailable.'), { status: 503 });
    }
  }

  // Recovery has its own cookie, never a NODAL login session. Standard Supabase
  // email links support PKCE without changing the provider's email template.
  const recoveryCookie = (value, maxAge = 3600) => `nodal_recovery=${value}; HttpOnly; Path=/api/auth/recovery; Max-Age=${maxAge}; SameSite=Lax${cookieSecure(env) ? '; Secure' : ''}`;
  const signRecovery = value => createHmac('sha256', clients.env.serverKey).update('nodal-password-recovery:' + value).digest('base64url');
  function recoveryVerifier(req) {
    const raw = parseCookies(req?.headers?.cookie).get('nodal_recovery') || '';
    const [verifier, issued, signature, extra] = raw.split('.');
    if (extra || !/^[A-Za-z0-9_-]{43}$/.test(verifier || '') || !/^\d{13}$/.test(issued || '') || !/^[A-Za-z0-9_-]{43}$/.test(signature || '')) return null;
    const age = Date.now() - Number(issued);
    if (age < 0 || age > 3600_000 || !timingSafeEqual(Buffer.from(signature), Buffer.from(signRecovery(`${verifier}.${issued}`)))) return null;
    return verifier;
  }
  const recoveryFailure = (code = 'recovery_invalid', status = 400) => ({ status, code, cookies: [recoveryCookie('', 0)] });
  function emailLinkOrigin() {
    // Never use Host, Referer, or a caller-supplied redirect for an email link.
    const url = new URL(env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_APP_URL || '');
    if (url.username || url.password || (url.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new Error('Email link origin is not configured');
    return url.origin;
  }
  const recoveryRedirect = () => emailLinkOrigin() + '/reset-password.html';
  function isRecoverySession(session) {
    // The token is obtained directly from GoTrue over TLS, not from the caller.
    // Decode only that trusted response and bind its subject to the same response.
    try {
      const claims = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
      const now = Math.floor(Date.now() / 1000);
      return Boolean(session.user?.id && claims.sub === session.user.id && claims.iss === clients.env.url + '/auth/v1'
        && claims.aud === 'authenticated' && claims.exp > now
        && claims.amr?.some(entry => entry.method === 'recovery' && entry.timestamp <= now + 60 && entry.timestamp >= now - 900));
    } catch { return false; }
  }

  /* Google sign-in: a server-mediated OAuth flow with PKCE through Supabase Auth. Like recovery it has a cookie of its
     own, never a NODAL session: this browser's PKCE verifier, when the flow began, the page language and where the
     member was going, signed so none of them can be changed. A code is never exchanged without it, which is what stops
     another site from finishing its own Google sign-in in a member's browser. On HTTPS the name carries __Host-, which
     a sibling host cannot set over this one; on a local http preview it is scoped to the two routes by its path. */
  const GOOGLE_FLOW_MS = 360_000; // the provider's own flow lasts 300 s from the moment the browser is sent to it
  const googleCookieName = () => (cookieSecure(env) ? '__Host-nodal_google' : 'nodal_google');
  const googleCookie = (value, maxAge = GOOGLE_FLOW_MS / 1000) => `${googleCookieName()}=${value}; HttpOnly; Path=${cookieSecure(env) ? '/' : '/api/auth/google'}; Max-Age=${maxAge}; SameSite=Lax${cookieSecure(env) ? '; Secure' : ''}`;
  const signGoogle = value => createHmac('sha256', clients.env.serverKey).update('nodal-google-signin:' + value).digest('base64url');
  function googleFlow(req) {
    const raw = parseCookies(req?.headers?.cookie).get(googleCookieName()) || '';
    const [verifier, issued, lang, next, signature, extra] = raw.split('.');
    if (extra !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(verifier || '') || !/^\d{13}$/.test(issued || '') || !/^(?:en|es|pt)$/.test(lang || '')
      || !/^[A-Za-z0-9_-]{1,1368}$/.test(next || '') || !/^[A-Za-z0-9_-]{43}$/.test(signature || '')) return null;
    const age = Date.now() - Number(issued);
    if (age < 0 || age > GOOGLE_FLOW_MS || !timingSafeEqual(Buffer.from(signature), Buffer.from(signGoogle(`${verifier}.${issued}.${lang}.${next}`)))) return null;
    return { verifier, lang, next: Buffer.from(next, 'base64url').toString('utf8') };
  }
  function isGoogleSession(session) {
    // As for recovery, the token comes straight from the provider over TLS, never from the caller. amr says how this
    // session began, so the Google session of a member who also has a password carries oauth too.
    try {
      const claims = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
      const now = Math.floor(Date.now() / 1000);
      return Boolean(session.user?.id && claims.sub === session.user.id && claims.iss === clients.env.url + '/auth/v1'
        && claims.aud === 'authenticated' && claims.exp > now
        && claims.amr?.some(entry => entry.method === 'oauth' && entry.timestamp <= now + 60 && entry.timestamp >= now - 900));
    } catch { return false; }
  }

  async function attachCatalogItems(interests) {
    if (!interests.length) return interests;
    const itemIds = [...new Set(interests.map((interest) => interest.itemId))];
    const rows = await admin.rest('catalog_items', {
      query: { id: `in.(${itemIds.join(',')})`, select: CATALOG_SELECT },
    });
    const items = new Map(rows.map(catalogItemFromSupabase).map((item) => [item.id, item]));
    return interests.map((interest) => ({ ...interest, item: items.get(interest.itemId) || null }));
  }

  async function readOwnedCatalogInterest(itemId, userId) {
    // catalog_interests.item_id is a uuid: a guessed id has no interest, without a provider call PostgREST would refuse (22P02).
    if (typeof itemId !== 'string' || !CATALOG_UUID.test(itemId)) return null;
    return catalogInterestFromSupabase(await first(admin.rest('catalog_interests', {
      query: { item_id: `eq.${itemId}`, user_id: `eq.${userId}`, select: '*' },
    })));
  }

  async function readInterestPage(baseQuery, query, direction) {
    const cursor = query.cursor ? decodeCatalogInterestCursor(query.cursor) : null;
    const limit = Math.min(Math.max(Number(query.limit) || 24, 1), 24);
    const restQuery = {
      ...baseQuery,
      select: '*',
      order: `updated_at.${direction},id.asc`,
      limit: limit + 1,
    };
    if (cursor) {
      const [updatedAt, id] = cursor;
      const comparison = direction === 'desc' ? 'lt' : 'gt';
      // As in catalogAfterCursor: an id that is not a uuid cannot come from this server, so it widens the filter
      // rather than send Postgres a value it rejects, and the exact comparison below decides.
      const idAfter = CATALOG_UUID.test(id) ? `id.gt.${id}` : 'id.not.is.null';
      restQuery.or = `(updated_at.${comparison}.${updatedAt},and(updated_at.eq.${updatedAt},${idAfter}))`;
    }
    const rows = await admin.rest('catalog_interests', { query: restQuery });
    const matching = rows.map(catalogInterestFromSupabase)
      .sort((left, right) => compareInterestTuples(interestSortTuple(left), interestSortTuple(right), direction))
      .filter((interest) => !cursor || compareInterestTuples(interestSortTuple(interest), cursor, direction) > 0);
    const page = matching.slice(0, limit);
    return {
      interests: await attachCatalogItems(page),
      nextCursor: matching.length > page.length ? encodeCatalogInterestCursor(interestSortTuple(page.at(-1))) : null,
    };
  }

  async function bundleForUser(userId) {
    const [profile, preferences, onboarding] = await Promise.all([
      first(admin.rest('profiles', { query: profileQuery(userId) })),
      first(admin.rest('profile_preferences', { query: userIdQuery(userId) })),
      first(admin.rest('onboarding_responses', {
        query: { ...userIdQuery(userId), order: 'created_at.desc', limit: 1 },
      })),
    ]);
    return { profile, preferences, onboarding };
  }

  // PostgREST caps single responses. Explicit ordered pages avoid silently
  // losing members/edges above that cap; excessive graphs fail rather than
  // serving an apparently complete but truncated directory.
  async function readPages(table, query = {}, maxRows = 50_000) {
    const rows = [];
    const pageSize = 500;
    for (;;) {
      const { rows: page, contentRange } = await admin.rest(table, { includeRange: true, query: { ...query, limit: pageSize, offset: rows.length } });
      if (!Array.isArray(page)) throw new Error('Invalid network page');
      rows.push(...page);
      if (rows.length > maxRows) throw Object.assign(new Error('Network snapshot exceeds supported size'), { status: 503 });
      // A lower project max-rows can shorten a nonfinal page. When PostgREST
      // supplies Content-Range, continue until an empty page proves exhaustion.
      if (!page.length || (!contentRange && page.length < pageSize)) return rows;
    }
  }

  async function apiUser(userId) {
    return toApiUserFromSupabase(await bundleForUser(userId));
  }

  async function existingOrEnsureProfile(authUser, { authorizationOnly = false } = {}) {
    const userId = authUser?.id;
    if (!userId) throw Object.assign(new Error('Supabase auth did not return a user'), { status: 502 });
    if (authorizationOnly) {
      // Course/HTML authorization needs the current role and account status,
      // not the member's full onboarding answers. Never cache these decisions.
      const profile = await first(admin.rest('profiles', { query: profileQuery(userId) }));
      if (profile) return toApiUserFromSupabase({ profile });
      return ensureProfile(authUser);
    }
    const bundle = await bundleForUser(userId);
    if (bundle.profile && bundle.preferences) return toApiUserFromSupabase(bundle);
    return ensureProfile(authUser);
  }

  async function ensureProfile(authUser, fallbackName = '') {
    const userId = authUser?.id;
    if (!userId) throw Object.assign(new Error('Supabase auth did not return a user'), { status: 502 });
    const metadata = authUser.user_metadata || {};
    const email = cleanString(authUser.email, 320);
    /* A name can come from a sign-in provider, which checks nothing. One with fewer than two characters a person can
       see, or with control characters, line separators or marks that change the direction of the text around it,
       gives way to the name in the address. */
    const offered = cleanString(fallbackName || metadata.full_name || metadata.name, PROFILE_NAME_MAX);
    const legible = offered.replace(/[\p{Cf}\s]/gu, '').length >= 2
      && !/[\p{Cc}\p{Cs}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(offered);
    const fullName = legible ? offered : cleanString(email.split('@')[0] || 'Member', PROFILE_NAME_MAX);
    await Promise.all([
      admin.rest('profiles', {
        method: 'POST',
        query: { on_conflict: 'id' },
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: [{
          id: userId,
          preferred_name: fullName.split(/\s+/)[0] || fullName,
          full_name: fullName,
          email,
          // Never the picture address a sign-in provider sends with an account: a member's photo is the private one
          // they upload here, and nothing reads this column.
          avatar_url: '',
          public_role: ROOT_ROLE,
        }],
      }),
      admin.rest('profile_preferences', {
        method: 'POST',
        query: { on_conflict: 'user_id' },
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: [defaultProfilePreferences(userId)],
      }),
    ]);
    return apiUser(userId);
  }

  async function authUserFromToken(accessToken) {
    const data = await browser.auth('/user', { auth: accessToken });
    return data?.user || data;
  }

  const cityExpectation = expectedCity => expectedCity === ''
    ? {or:'(city_region.is.null,city_region.eq.)'}
    : {city_region:`eq.${expectedCity}`};

  function profileEdit(userId, changes, bundle) {
    const patch = withLinkedinAliases(changes);
    const current = toApiUserFromSupabase(bundle);
    if (!current) throw Object.assign(new Error('profile not found'), { status: 404 });
    const partC = 'partC' in patch ? normalizePartC(patch.partC, current.partC) : current.partC;
    const preferences = {};
    if ('notifRead' in patch) {
      preferences.notification_preferences = { ...bundle.preferences?.notification_preferences, dashboardRead: Boolean(patch.notifRead) };
    }
    if (Object.hasOwn(patch.partC ?? {}, 'consent')) {
      preferences.visibility = { ...bundle.preferences?.visibility, directory: partC.consent };
      preferences.data_consent = { ...bundle.preferences?.data_consent, directoryPublic: partC.consent };
    }
    const title = 'title' in patch ? cleanString(patch.title, 80) : current.title;
    const fullName = 'fullName' in patch ? cleanString(patch.fullName, PROFILE_NAME_MAX) : current.fullName;
    const city = 'city' in patch ? cleanString(patch.city, 120) : current.city;
    const topics = 'topics' in patch ? cleanTopics(patch.topics, current.topics) : current.topics;
    const indicators = 'indicators' in patch ? cleanIndicators(patch.indicators, current.indicators) : current.indicators;
    const assessed = 'assessed' in patch ? Boolean(patch.assessed) : current.assessed;
    const canApplyMentor = canApplyForMentor({ assessed, topics, indicators });
    const mentorApplied = 'mentorApplied' in patch
      ? Boolean(current.mentorApplied || (patch.mentorApplied && canApplyMentor))
      : current.mentorApplied;
    const rawAnswers = {
      ...bundle.onboarding?.raw_answers,
      linkedin: partC.linkedin,
      title,
      active: 'active' in patch ? cleanProfileList(asArray(patch.active), 6) : current.active,
      topics,
      indicators,
      partC,
      requests: 'requests' in patch ? cleanRequests(patch.requests, current.requests, partC) : current.requests,
      mentorApplied,
      assessed,
      notifRead: 'notifRead' in patch ? Boolean(patch.notifRead) : current.notifRead,
    };
    const expected = {};
    for (const [key, row] of Object.entries(bundle)) {
      if (row) expected[key] = row.updated_at ?? null;
    }
    return {
      p_user_id: userId,
      p_expected: expected,
      p_expected_city: 'city' in patch ? patch.expectedCity ?? null : null,
      p_profile: {
        ...('fullName' in patch ? { full_name: fullName, preferred_name: fullName.split(/\s+/)[0] || fullName } : {}),
        ...('city' in patch ? { city_region: city } : {}),
        ...(Object.hasOwn(patch.partC ?? {}, 'bio') ? { bio: cleanString(partC.bio, 2000) } : {}),
        ...('title' in patch ? { public_role: title } : {}),
      },
      p_preferences: preferences,
      p_onboarding: Object.keys(patch).length === 1 && 'notifRead' in patch ? null : {
        interests: 'interests' in patch ? cleanProfileList(asArray(patch.interests), 12) : current.interests,
        skills: 'skills' in patch ? cleanProfileList(asArray(patch.skills), 12) : current.skills,
        goals: 'goals' in patch ? cleanProfileList(asArray(patch.goals), 12) : current.goals,
        contribution_preferences: rawAnswers.active,
        availability: cleanString(partC.availability, 120),
        mentoring_interest: rawAnswers.mentorApplied ? 'applied' : 'none',
        raw_answers: rawAnswers,
      },
    };
  }

  return {
    kind: 'supabase',
    admissions: createFounderAdmissions({admin}),
    async verifiedMembershipEmail(id) {
      const result = await admin.auth('/admin/users/' + encodeURIComponent(id), {signal: AbortSignal.timeout(15000)});
      const user = result?.user || result;
      return user?.id === id && confirmedCourseUser(user) && !bannedCourseUser(user) ? courseEmail(user.email) : null;
    },
    async findCourseAccount(value) {
      const email = checkedCourseEmail(value);
      // Anchored, escaped regex gives case-insensitive equality. ILIKE treats
      // '*', '_' and '%' as wildcards, even when they belong to an email address.
      const profiles = await admin.rest('profiles', {
        query: { email: `imatch.^${escapeRegex(email)}$`, select: 'id,email,full_name,preferred_name,account_status', limit: 2 },
        signal: AbortSignal.timeout(15000),
      });
      if (!profiles?.length) return null;
      if (profiles.length !== 1 || courseEmail(profiles[0].email) !== email || !courseUserId(profiles[0].id)) throw courseAccountConflict();
      const profile = profiles[0];
      let data;
      try { data = await admin.auth(`/admin/users/${profile.id}`, { signal: AbortSignal.timeout(15000) }); }
      catch (error) { if (error?.status === 404) throw courseAccountConflict(); throw error; }
      const authUser = data?.user || data;
      if (authUser?.id !== profile.id || courseEmail(authUser.email) !== email) throw courseAccountConflict();
      return { id: profile.id, email, name: profileName(profile), confirmed: confirmedCourseUser(authUser), active: cleanAccountStatus(profile.account_status) === 'active' && !bannedCourseUser(authUser) };
    },
    async sendCourseInvitation({ email: value }) {
      const email = checkedCourseEmail(value);
      const data = await admin.auth('/invite', {
        method: 'POST', query: { redirect_to: courseInvitationRedirect() }, body: { email }, signal: AbortSignal.timeout(15000),
      });
      const authUser = data?.user || data;
      if (!courseUserId(authUser?.id) || courseEmail(authUser.email) !== email) throw courseAccountConflict();
      return { id: authUser.id, email };
    },
    async completeCourseInvitation({ tokenHash, password, fullName, authorize, enroll } = {}) {
      const name = typeof fullName === 'string' ? fullName.trim() : '';
      const failure = (code = 'invitation_invalid', status = 400) => ({ status, code, cookies: clearSessionCookies(env) });
      if (typeof tokenHash !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(tokenHash)
        || !validatePassword(password) || name.length < 2 || name.length > PROFILE_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)
        || typeof authorize !== 'function' || typeof enroll !== 'function') return { status: 400, code: 'invitation_invalid', cookies: [] };
      let session;
      try {
        // The invite-only email template sends its one-time hash to the setup
        // page. Neither browser bearer tokens nor user IDs are accepted here.
        session = await browser.auth('/verify', {
          method: 'POST', body: { type: 'invite', token_hash: tokenHash }, signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        return failure(error?.status === 429 ? 'invitation_rate' : error?.status >= 400 && error?.status < 500 ? 'invitation_invalid' : 'invitation_unavailable', error?.status === 429 ? 429 : error?.status >= 400 && error?.status < 500 ? 400 : 503);
      }
      const discard = async (scope = 'local') => {
        if (!session?.access_token) return false;
        try { await browser.auth('/logout', { method: 'POST', query: { scope }, auth: session.access_token, signal: AbortSignal.timeout(5000) }); return true; }
        catch { return false; }
      };
      const authUser = session?.user;
      if (!session?.access_token || !courseUserId(authUser?.id) || !confirmedCourseUser(authUser) || bannedCourseUser(authUser)
        || !validateEmail(courseEmail(authUser?.email)) || courseEmail(authUser?.email).length > 254) {
        await discard(); return failure();
      }
      try {
        // profiles.email alone is not proof of email ownership. Both identity
        // and pending course invitation must match the provider's verified user.
        const user = await ensureProfile(authUser, name);
        if (!isActive(user) || user.id !== authUser.id || courseEmail(user.email) !== courseEmail(authUser.email)
          || await authorize(authUser) !== true) { await discard(); return failure('invitation_invalid', 403); }
      } catch { await discard(); return failure('invitation_unavailable', 503); }
      try {
        // A previously unconfirmed signup may already have a password. Always
        // replace it with the invitee's choice; no administrative password API.
        await browser.auth('/user', { method: 'PUT', auth: session.access_token, body: { password, data: { full_name: name } }, signal: AbortSignal.timeout(15000) });
      } catch (error) {
        await discard();
        return failure(error?.status >= 400 && error?.status < 500 ? 'invitation_password_rejected' : 'invitation_uncertain', error?.status >= 400 && error?.status < 500 ? 400 : 503);
      }
      let courseIds = [], partial = false, closed = false;
      try {
        await admin.rest('profiles', { method: 'PATCH', query: { id: `eq.${authUser.id}` }, body: { full_name: name, preferred_name: name.split(/\s+/)[0] }, signal: AbortSignal.timeout(15000) });
      } catch { partial = true; }
      try {
        // accept() reports courses it could not join because enrolment closed;
        // a bare array is the earlier contract. Anything else is unconfirmed.
        const outcome = await enroll(authUser);
        if (Array.isArray(outcome)) courseIds = outcome;
        else if (Array.isArray(outcome?.courseIds) && Array.isArray(outcome.closedCourseIds)) {
          courseIds = outcome.courseIds; closed = !courseIds.length && outcome.closedCourseIds.length > 0;
        } else partial = true;
      } catch { partial = true; }
      // Password setup is complete even if enrollment or revocation fails.
      // Sign-in is explicit, so no temporary invite session reaches the browser.
      if (!await discard('global')) partial = true;
      // A closed course is settled, so it outranks the partial "ask staff to finish" outcome.
      const code = closed ? 'invitation_enrollment_closed' : partial ? 'invitation_partial' : null;
      return { status: 200, passwordChanged: true, courseIds, ...(code ? { code } : {}), cookies: clearSessionCookies(env) };
    },
    async requestPasswordRecovery({ email, req }) {
      // Reuse valid browser state during provider email cooldowns. Rotating it
      // on an unsent retry would break the link already in the user's inbox.
      const existing = recoveryVerifier(req);
      const verifier = existing || randomBytes(32).toString('base64url');
      const value = `${verifier}.${Date.now()}`;
      const cookies = [recoveryCookie(`${value}.${signRecovery(value)}`)];
      try {
        await browser.auth('/recover', {
          method: 'POST', query: { redirect_to: recoveryRedirect() },
          body: { email, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 's256' },
          signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        // Match unknown/existing addresses, including provider email cooldowns.
        if ([400, 404, 422, 429].includes(error?.status)) return { status: 202, cookies };
        // An email may have been sent before its response was lost. Preserve the
        // verifier for that link instead of leaving it impossible to redeem.
        return { status: 503, code: 'recovery_unavailable', cookies };
      }
      return { status: 202, cookies };
    },
    async completePasswordRecovery({ req, code, password }) {
      if (!validatePassword(password)) return { status: 400, code: 'recovery_password_length', cookies: [] };
      const verifier = recoveryVerifier(req);
      if (!verifier || typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(code)) return recoveryFailure();
      let session;
      try {
        session = await browser.auth('/token', {
          method: 'POST', query: { grant_type: 'pkce' }, body: { auth_code: code, code_verifier: verifier }, signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        /* No answer, or the provider failed or throttled: the one-use code may still be unspent, so the verifier
           stays for a retry. A spent code is refused with a 4xx on that retry, which then ends the link. */
        if (!error?.status || error.status >= 500 || error.status === 429) return { status: 503, code: 'recovery_unavailable', cookies: [] };
        return recoveryFailure();
      }
      if (!isRecoverySession(session)) return recoveryFailure();
      const clear = [...clearSessionCookies(env), recoveryCookie('', 0)];
      try {
        // GoTrue binds /user to the recovery token's subject and revokes the
        // owner's other sessions when changing the password. No admin user ID.
        await browser.auth('/user', { method: 'PUT', auth: session.access_token, body: { password }, signal: AbortSignal.timeout(15000) });
      } catch (error) {
        // The PKCE code has been consumed. A fresh email is needed to try again.
        // A timeout can mean the update committed; never claim it did not.
        try { await browser.auth('/logout', { method: 'POST', query: { scope: 'local' }, auth: session.access_token, signal: AbortSignal.timeout(5000) }); } catch {}
        return { ...recoveryFailure(error?.status >= 400 && error?.status < 500 ? 'recovery_password_rejected' : 'recovery_uncertain', error?.status >= 400 && error?.status < 500 ? 400 : 503), cookies: clear };
      }
      try {
        await browser.auth('/logout', { method: 'POST', query: { scope: 'global' }, auth: session.access_token, signal: AbortSignal.timeout(5000) });
      } catch {
        // The password is already saved; retrying this consumed link cannot help.
        return { status: 200, code: 'recovery_changed', passwordChanged: true, cookies: clear };
      }
      return { status: 200, passwordChanged: true, cookies: clear };
    },
    async resolveSession(req, { authorizationOnly = false, speculativeProfile = true, beforeProfileRead } = {}) {
      const cookies = parseCookies(req.headers.cookie);
      const accessToken = cookies.get(ACCESS_COOKIE);
      const refreshToken = cookies.get(REFRESH_COOKIE);
      if (accessToken) {
        let authUser, verified = false, profileRead = null, claimed = null;
        try {
          /* Authorization needs only the profile row, so the row of the id the
             token claims is read while GoTrue checks the token. It is used only
             when GoTrue confirms that id; otherwise, or when that read fails, the
             usual read follows. Only with a refresh cookie too, as real browsers send:
             the server drops that cookie once an address runs out of refresh failures,
             so forged access tokens alone never buy a second upstream read. */
          const verifying = authUserFromToken(accessToken);
          claimed = authorizationOnly && speculativeProfile && refreshToken ? unverifiedUuidSub(accessToken) : null;
          profileRead = claimed ? first(admin.rest('profiles', { query: profileQuery(claimed) })).catch(() => null) : null;
          authUser = await verifying;
          verified = true;
        } catch (err) {
          if (!err?.status || err.status >= 500 || err.status === 429) throw sessionUnavailable(err);
          if (!refreshToken || ![401, 403].includes(err?.status)) {
            return { user: null, cookies: err?.status === 401 ? clearSessionCookies(env) : [] };
          }
        }
        // GoTrue refused this access token (401/403) and a refresh token remains: the refresh below decides.
        if (verified) {
          if (!authUser?.id) return { user: null, cookies: clearSessionCookies(env) };
          if (beforeProfileRead) await beforeProfileRead();
          const user = await sessionProfile(async () => {
            const profile = profileRead && authUser.id === claimed ? await profileRead : null;
            return profile ? toApiUserFromSupabase({ profile }) : existingOrEnsureProfile(authUser, { authorizationOnly });
          });
          /* A suspended member's token is still valid as far as the auth
             provider is concerned, so this is the only thing standing between
             them and every authenticated route. Their cookies go too, or the
             browser keeps replaying a session the server will not honour. */
          if (!isActive(user)) return { user: null, cookies: clearSessionCookies(env) };
          return { user, cookies: [] };
        }
      }
      if (!refreshToken) return { user: null, cookies: [] };
      let session, authUser;
      try {
        session = await browser.auth('/token', {
          method: 'POST',
          query: { grant_type: 'refresh_token' },
          body: { refresh_token: refreshToken },
        });
        authUser = session?.user || await authUserFromToken(session?.access_token);
      } catch (err) {
        if (!err?.status || err.status >= 500 || err.status === 429) throw sessionUnavailable(err);
        return { user: null, cookies: clearSessionCookies(env) };
      }
      if (!authUser?.id) return { user: null, cookies: clearSessionCookies(env) };
      if (beforeProfileRead) await beforeProfileRead();
      const user = await sessionProfile(() => existingOrEnsureProfile(authUser, { authorizationOnly }));
      // a refresh must not hand a suspended member a fresh pair of cookies
      if (!isActive(user)) return { user: null, cookies: clearSessionCookies(env) };
      return { user, cookies: sessionCookies(session, env) };
    },
    async signup({ fullName, email, password, language = 'es' }) {
      // The confirmation email returns to sign-in, where the browser still remembers the page that asked for it
      // (a check-in, say). Without a configured origin, Supabase keeps its own Site URL.
      let confirmTo = null;
      try { confirmTo = emailLinkOrigin() + '/login.html'; } catch { /* origin not configured */ }
      /* A PKCE challenge makes the link come back with ?code= instead of a session's tokens in the fragment, which the
         browser's history kept (a refresh token that never expired). Sign-in is explicit, so the code is never
         exchanged and its verifier is not kept anywhere: confirming on another device works the same. */
      const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
      let data;
      try {
        data = await browser.auth('/signup', {
          method: 'POST',
          ...(confirmTo ? { query: { redirect_to: confirmTo } } : {}),
          body: { email, password, data: { full_name: fullName, language }, code_challenge: challenge, code_challenge_method: 's256' },
        });
      } catch (err) {
        /* GoTrue sends the confirmation inside the sign-up and rolls the account back when the mail server refuses it
           ("Error sending confirmation email", a sending quota say): no account exists, so the route says the email is
           unavailable rather than "sign in". */
        if (err?.status >= 500 && /error sending .*mail/i.test(err.message)) err.emailUnavailable = true;
        throw err;
      }
      const authUser = data.user || (data.id ? data : null);
      const session = data.session || (data.access_token ? data : null);
      /* No session means the address must be confirmed first. GoTrue answers
         an address with a confirmed account with a stand-in user, and one with
         an unconfirmed account with the first registrant's real user; a new
         address gets a new user. All three get this one answer, and no profile
         is written: anything else tells a caller which addresses are members.
         The profile is created at the first sign-in (existingOrEnsureProfile),
         from the confirmed account's own metadata. */
      if (!session?.access_token) {
        return { status: 202, user: null, cookies: [], requiresEmailConfirmation: true };
      }
      const user = await ensureProfile(authUser, fullName);
      return {
        status: 201,
        user,
        cookies: sessionCookies(session, env),
        requiresEmailConfirmation: false,
      };
    },
    /* Answers in the same shape the sqlite backend does. Letting a rejected
       sign-in throw sent GoTrue's own wording — and its status — to the browser
       instead of the one message the login form is meant to show. */
    async login({ email, password }) {
      let data;
      try {
        data = await browser.auth('/token', {
          method: 'POST',
          query: { grant_type: 'password' },
          body: { email, password },
        });
      } catch (err) {
        if (err?.code === 'email_not_confirmed') {
          return { status: 403, error: 'Confirm your email before signing in.', cookies: [] };
        }
        if ([400, 401, 403, 422].includes(err?.status)) {
          return { status: 401, error: 'invalid email or password', cookies: [] };
        }
        throw err;
      }
      const authUser = data.user;
      const user = await existingOrEnsureProfile(authUser);
      /* Same answer a wrong password gets, and the same one the sqlite backend
         gives: telling a caller that this particular address is suspended would
         confirm the account exists to anyone who guessed it. */
      if (!isActive(user)) return { status: 401, error: 'invalid email or password', cookies: [] };
      return { status: 200, user, cookies: sessionCookies(data, env) };
    },
    /* Google sign-in, first half. Nothing is asked of the provider here: the browser is sent to it with the challenge
       of a verifier only this browser holds, and the provider returns to the fixed address below, never to one a
       caller supplied. The route sends the cookie only on the site's own address (origin), where the return lands. */
    startGoogleSignIn({ next = '/dashboard.html', lang = 'es' } = {}) {
      let origin;
      try { origin = emailLinkOrigin(); } catch { return { status: 503, outcome: 'unavailable', cookies: [] }; }
      const verifier = randomBytes(32).toString('base64url');
      const to = typeof next === 'string' && next && next.length <= 1024 ? next : '/dashboard.html';
      const value = `${verifier}.${Date.now()}.${['en', 'es', 'pt'].includes(lang) ? lang : 'es'}.${Buffer.from(to).toString('base64url')}`;
      const location = new URL(clients.env.url + '/auth/v1/authorize');
      location.search = new URLSearchParams({
        provider: 'google',
        redirect_to: origin + '/api/auth/google/callback',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 's256',
        // The account chooser every time: a shared computer never signs in silently as whoever used Google there last.
        prompt: 'select_account',
      }).toString();
      return { status: 302, outcome: 'started', origin, location: location.href, cookies: [googleCookie(`${value}.${signGoogle(value)}`)] };
    },
    /* Google sign-in, second half. Every way out clears the flow cookie, and none says more than that it did not
       work: like a wrong password, a suspended member is not told why. The provider's own words never leave here. */
    async completeGoogleSignIn({ req, code, error, errorCode } = {}) {
      const flow = googleFlow(req);
      const back = { next: flow?.next || null, lang: flow?.lang || null };
      const done = (status, outcome, extra = {}) => ({ status, outcome, ...back, cookies: [googleCookie('', 0)], ...extra });
      // No verifier of this browser's own (missing, changed, or older than the flow): the code is not even tried.
      if (!flow) return done(400, 'failed');
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(code)) {
        /* Only a person who declined at Google comes back with access_denied and no code of the provider's own; its
           refusals (sign-ups closed, a banned account, an address Google has not verified) carry one. */
        return done(400, error === 'access_denied' && !errorCode ? 'cancelled' : 'failed');
      }
      let session;
      try {
        session = await browser.auth('/token', {
          method: 'POST', query: { grant_type: 'pkce' }, body: { auth_code: code, code_verifier: flow.verifier }, signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        if (!err?.status || err.status >= 500 || err.status === 429) return done(503, 'unavailable', { error: err });
        return done(400, 'failed');
      }
      // A session that will not be handed to the browser is ended at the provider, so no refresh token outlives it.
      const discard = async () => {
        if (!session?.access_token) return;
        try { await browser.auth('/logout', { method: 'POST', query: { scope: 'local' }, auth: session.access_token, signal: AbortSignal.timeout(5000) }); } catch { /* it ends with its token */ }
      };
      const authUser = session?.user;
      /* The address must be one the provider has confirmed. That, in turn, rests on the project keeping "Confirm email"
         on: with it off, the provider would attach a Google address nobody verified to the member who has it. */
      if (!isGoogleSession(session) || typeof authUser.email !== 'string' || !authUser.email || !confirmedCourseUser(authUser)) {
        await discard();
        return done(400, 'failed');
      }
      let user;
      try { user = await existingOrEnsureProfile(authUser); } catch (err) { await discard(); return done(503, 'unavailable', { error: err }); }
      if (!isActive(user)) { await discard(); return done(400, 'failed'); }
      return { status: 302, outcome: 'signed-in', ...back, user, cookies: [...sessionCookies(session, env), googleCookie('', 0)] };
    },
    /* Where the flow in this browser was going, read from its signed cookie with no call to the provider, and the
       header that ends the flow: for the answers the route gives before, or instead of, the exchange. */
    googleSignInReturn(req) {
      const flow = googleFlow(req);
      return flow ? { next: flow.next, lang: flow.lang } : null;
    },
    clearGoogleSignIn() {
      return googleCookie('', 0);
    },
    /* Revokes this browser's session at Supabase, not only its cookies; scope
       local keeps the account's other devices (a projector, a desk phone)
       signed in, where GoTrue's default would end them all. The access
       cookie lives about an hour, so a page left open longer signs out with
       only the refresh token; that token stays redeemable until revoked, so it
       is exchanged once for an access token that can sign the session out. */
    async logout(req) {
      const cookies = parseCookies(req.headers.cookie);
      const accessToken = cookies.get(ACCESS_COOKIE);
      const refreshToken = cookies.get(REFRESH_COOKIE);
      const revoke = async (token) => {
        try { await browser.auth('/logout', { method: 'POST', query: { scope: 'local' }, auth: token, signal: AbortSignal.timeout(5000) }); return 'revoked'; }
        catch (error) { return [401, 403].includes(error?.status) ? 'rejected' : 'failed'; }
      };
      const outcome = accessToken ? await revoke(accessToken) : 'rejected';
      /* refreshRejected tells the caller that the provider refused the refresh token,
         the only outcome its per-address refresh-failure budget should keep counting. */
      let refreshRejected = false;
      if (outcome === 'rejected' && refreshToken) {
        try {
          const session = await browser.auth('/token', {
            method: 'POST', query: { grant_type: 'refresh_token' }, body: { refresh_token: refreshToken }, signal: AbortSignal.timeout(5000),
          });
          if (session?.access_token) await revoke(session.access_token);
        } catch (error) {
          // Already revoked, expired or unreachable: the cookies go regardless.
          refreshRejected = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 && error.status !== 429;
        }
      }
      return { status: 200, cookies: clearSessionCookies(env), refreshRejected };
    },
    toApiUser(user) {
      return user;
    },
    // Profiles key on the auth user's uuid: any other id cannot exist, and PostgREST would refuse it (22P02).
    async getUserById(id) {
      return courseUserId(id) ? apiUser(id) : null;
    },
    async readProfilePhoto(actorId, userId, revision = null) {
      const encoded = await admin.rest('rpc/read_member_profile_photo', {
        method: 'POST', body: { p_actor: actorId, p_member: userId, p_revision: revision },
      });
      return encoded ? Buffer.from(encoded, 'base64') : null;
    },
    async setProfilePhoto(actorId, revision, jpeg) {
      return admin.rest('rpc/set_member_profile_photo', {
        method: 'POST', body: { p_actor: actorId, p_revision: revision, p_jpeg: jpeg ? '\\x' + jpeg.toString('hex') : null },
      });
    },
    async updateUserProfile(id, patch) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const body = profileEdit(id, patch, await bundleForUser(id));
        const result = await admin.rest('rpc/apply_member_profile_edit', { method: 'POST', body });
        if (result === 'stored') return apiUser(id);
        if (result === 'missing') throw Object.assign(new Error('profile not found'), { status: 404 });
        if (result === 'location_conflict') throw Object.assign(new Error(result), { status: 409 });
        if (result !== 'stale') throw new Error('unexpected profile edit result');
      }
      throw Object.assign(new Error('profile is being updated; please retry'), { status: 503 });
    },
    /* Separate from updateUserProfile on purpose: its allow-list is fed by the
       request body, and a coordinate must only ever come from the server. */
    async setUserLocation(id, point, expectedCity) {
      await admin.rest('profiles', {
        method: 'PATCH',
        query:{id:`eq.${id}`,...(expectedCity===undefined?{}:cityExpectation(expectedCity))},
        body: {
          city_lat: point?.lat ?? null,
          city_lon: point?.lon ?? null,
          city_label: point?.label ?? '',
        },
      });
      return apiUser(id);
    },
    async acceptUserLocation(id,city,expectedCity) {
      const rows=await admin.rest('profiles',{method:'PATCH',query:{id:`eq.${id}`,...cityExpectation(expectedCity),account_status:'eq.active'},headers:{Prefer:'return=representation'},body:{city_region:city.label,city_lat:city.lat,city_lon:city.lon,city_label:city.label,updated_at:nowIso()}});
      return rows?.length?apiUser(id):null;
    },
    async getNetworkRevision() {
      try {
        const row = await first(admin.rest('network_revision', { query: { id: 'eq.1', select: 'revision', limit: 1 } }));
        return row?.revision === undefined ? null : String(row.revision);
      } catch (error) {
        // The snapshot layer requires this revision and fails closed if absent.
        if (['42P01', 'PGRST205'].includes(error.code)) return null;
        throw error;
      }
    },
    async listDirectoryUsers() {
      /* Postgres gives no row-order guarantee without ORDER BY, and this row
         order becomes the order of `places`/`topics` in the globe payload —
         the ETag hashes the bytes that order produces. created_at alone can
         tie, so id breaks the tie and makes the order total. */
      const [profiles, prefsRows, onboardingRows] = await Promise.all([
        readPages('profiles', { select: '*', order: 'created_at.asc,id.asc' }),
        readPages('profile_preferences', { select: '*', order: 'user_id.asc' }),
        readPages('onboarding_responses', { select: '*', order: 'user_id.asc' }),
      ]);
      const prefsByUser = new Map(prefsRows.map((row) => [row.user_id, row]));
      const onboardingByUser = new Map(onboardingRows.map((row) => [row.user_id, row]));
      return profiles
        .map((profile) => toApiUserFromSupabase({
          profile,
          preferences: prefsByUser.get(profile.id),
          onboarding: onboardingByUser.get(profile.id),
        }))
        // consent puts you in the directory; being active keeps you there
        .filter((user) => user?.partC?.consent === true && isActive(user));
    },
    async loadGraphStore({ viewerId, directoryRows } = {}) {
      const visible = directoryRows || await this.listDirectoryUsers();
      const viewer = viewerId && !visible.some(user => user.id === viewerId) ? await apiUser(viewerId) : null;
      const users = new Map();
      for (const user of [...visible, viewer].filter(user => user && isActive(user))) users.set(user.id, toGraphUser(user));
      const follows = new Map([...users.keys()].map((id) => [id, new Set()]));
      const [followRows, interactionRows] = await Promise.all([
        readPages('member_follows', { select: 'user_id,target_user_id', order: 'user_id.asc,target_user_id.asc' }, 250_000),
        readPages('member_interactions', { select: 'id,from_user_id,to_user_id,type,created_at', order: 'created_at.asc,id.asc' }, 250_000),
      ]);
      for (const row of followRows) {
        if (follows.has(row.user_id) && users.has(row.target_user_id)) follows.get(row.user_id).add(row.target_user_id);
      }
      const store = { users, follows, engagement: new Map() };
      for (const row of interactionRows) {
        if (users.has(row.from_user_id) && users.has(row.to_user_id)) {
          recordInteraction(store, row.from_user_id, row.to_user_id, row.type, Date.parse(row.created_at));
        }
      }
      return store;
    },
    async addFollow(from, to) {
      const rows = await admin.rest('member_follows', {
        method: 'POST',
        query: { on_conflict: 'user_id,target_user_id' },
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: [{ user_id: from, target_user_id: to }],
      });
      // A database row trigger records only newly inserted follows, atomically
      // with the edge. Repeated follows and lost-response retries add no event.
      return rows.length > 0;
    },
    async recordInteraction(from, to, type) {
      await admin.rest('member_interactions', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: [{ from_user_id: from, to_user_id: to, type }],
      });
    },
    async exportUserData(userId) {
      const user = await apiUser(userId);
      const [follows, followers, interactions, catalogInterests, subscription, membershipAcceptances] = await Promise.all([
        readPages('member_follows', { user_id: `eq.${userId}`, select: 'target_user_id,created_at', order: 'target_user_id.asc' }),
        readPages('member_follows', { target_user_id: `eq.${userId}`, select: 'user_id,created_at', order: 'user_id.asc' }),
        readPages('member_interactions', { from_user_id: `eq.${userId}`, select: 'to_user_id,type,created_at', order: 'created_at.asc,id.asc' }),
        readPages('catalog_interests', { user_id: `eq.${userId}`, select: '*', order: 'created_at.asc,id.asc' }),
        this.getSubscriptionStatus(userId),
        readPages('membership_acceptances', { user_id: `eq.${userId}`, select: '*', order: 'accepted_at.asc,id.asc' }),
      ]);
      return {
        exportedAt: nowIso(),
        user,
        follows: follows.map((row) => ({ targetUserId: row.target_user_id, createdAt: row.created_at })),
        followers: followers.map((row) => ({ userId: row.user_id, createdAt: row.created_at })),
        interactions: interactions.map((row) => ({ toUserId: row.to_user_id, type: row.type, createdAt: row.created_at })),
        catalogInterests: catalogInterests.map(catalogInterestFromSupabase).map((interest) => ({
          id: interest.id,
          itemId: interest.itemId,
          message: interest.message,
          status: interest.status,
          version: interest.version,
          createdAt: interest.createdAt,
          updatedAt: interest.updatedAt,
        })),
        subscription,
        membershipAcceptances: membershipAcceptances.map(membershipAcceptanceFromSupabase).map(({ userId: _owner, ...acceptance }) => acceptance),
      };
    },
    /* Contract evidence: the service role may insert and read these rows, never change them. Erasing the account
       clears user_id through the profile's foreign key and keeps the rest. */
    async recordMembershipAcceptance(record) {
      await admin.rest('membership_acceptances', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: [{
          id: record.id, user_id: record.userId, email: record.email, full_name: record.fullName, option: record.option,
          terms_version: record.termsVersion, amount_text: record.amountText, authorizations: record.authorizations, accepted_at: record.acceptedAt,
        }],
      });
      return record;
    },
    // Newest first, in pages of 500 until the limit (PostgREST caps a response) or the last row.
    async listMembershipAcceptances({ limit = 500 } = {}) {
      const rows = [];
      while (rows.length < limit) {
        const { rows: page, contentRange } = await admin.rest('membership_acceptances', {
          includeRange: true,
          query: { select: '*', order: 'accepted_at.desc,id.desc', limit: Math.min(500, limit - rows.length), offset: rows.length },
        });
        if (!Array.isArray(page)) throw new Error('Invalid membership acceptances page');
        rows.push(...page);
        // As in readPages: a lower max-rows can shorten a page that is not the last.
        if (!page.length || (!contentRange && page.length < 500)) break;
      }
      return rows.slice(0, limit).map(membershipAcceptanceFromSupabase);
    },
    /* The Founder badge (profiles.founder_since), given and removed only by an administrator. Ids that cannot be a
       profile's are answered without a request. Newest first, in pages of 500 as listMembershipAcceptances reads. */
    async listFounders({ limit = 2000 } = {}) {
      const rows = [];
      while (rows.length < limit) {
        const { rows: page, contentRange } = await admin.rest('profiles', {
          includeRange: true,
          query: { select: FOUNDER_COLUMNS, founder_since: 'not.is.null', order: 'founder_since.desc,id.desc', limit: Math.min(500, limit - rows.length), offset: rows.length },
        });
        if (!Array.isArray(page)) throw new Error('Invalid founders page');
        rows.push(...page);
        if (!page.length || (!contentRange && page.length < 500)) break;
      }
      return rows.slice(0, limit).map(founderFromSupabase);
    },
    // The PATCH fills the date only while it is empty, so a second grant (or two at once) keeps the first.
    async grantFounder(userId, atIso) {
      if (!courseUserId(userId)) return null;
      const at = new Date(atIso).toISOString();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const granted = await first(admin.rest('profiles', {
          method: 'PATCH', query: { id: `eq.${userId}`, founder_since: 'is.null', select: FOUNDER_COLUMNS },
          headers: { Prefer: 'return=representation' }, body: { founder_since: at },
        }));
        if (granted) return { founder: founderFromSupabase(granted), result: 'granted' };
        const current = await first(admin.rest('profiles', { query: { id: `eq.${userId}`, select: FOUNDER_COLUMNS } }));
        if (!current) return null;
        if (current.founder_since) return { founder: founderFromSupabase(current), result: 'already' };
        // Removed between the two requests: the grant is tried once more.
      }
      throw Object.assign(new Error('Founder badge changed during the grant'), { status: 503, expose: false });
    },
    async removeFounder(userId) {
      if (!courseUserId(userId)) return false;
      const rows = await admin.rest('profiles', {
        method: 'PATCH', query: { id: `eq.${userId}`, founder_since: 'not.is.null', select: 'id' },
        headers: { Prefer: 'return=representation' }, body: { founder_since: null },
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    async deleteUserById(userId) {
      await admin.request(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      return true;
    },
    async getSubscriptionStatus(userId) {
      const row = await first(admin.rest('stripe_customers', {
        query: { user_id: `eq.${userId}`, select: '*', order: 'updated_at.desc', limit: 1 },
      }));
      return subscriptionToApi(row);
    },
    async applyStripeEvent({
      eventId,
      eventType,
      eventCreated = 0,
      eventRank = 0,
      userId = null,
      stripeCustomerId = null,
      stripeSubscriptionId = null,
      stripeCheckoutSessionId = null,
      status = 'pending',
      currentPeriodEnd = null,
    }) {
      const nullable = (value, max) => cleanString(value, max) || null;
      const row = await first(admin.request('/rest/v1/rpc/apply_stripe_event', {
        method: 'POST',
        body: {
          p_event_id: cleanString(eventId, 120),
          p_event_type: cleanString(eventType || 'unknown', 120),
          p_event_created: Number(eventCreated) || 0,
          p_event_rank: Number(eventRank) || 0,
          p_user_id: nullable(userId, 80),
          p_stripe_customer_id: nullable(stripeCustomerId, 120),
          p_stripe_subscription_id: nullable(stripeSubscriptionId, 120),
          p_stripe_checkout_session_id: nullable(stripeCheckoutSessionId, 120),
          p_status: cleanStatus(status),
          p_current_period_end: nullable(currentPeriodEnd, 80),
        },
      }));
      return subscriptionToApi(row);
    },
    /* Open state and the cursor are filtered by PostgREST; topic and text
       search, which need case-folding across translations, are filtered here.
       Each request reads at most CATALOG_SCAN_BATCHES batches. When that runs
       out before a full page matches, it returns what it found and a cursor at
       the last row it read, so "load more" continues from there. */
    async listCatalogItems(query = {}, viewer = null) {
      const batchSize = 25;
      const cursor = query.cursor ? decodeCatalogCursor(query.cursor) : null;
      const openAt = query.state !== 'all' ? new Date() : null;
      const { limit, empty } = catalogListQuery(query, viewer, { batchSize });
      if (empty) return { items: [], nextCursor: null };
      let offset = 0;
      let rows;
      let batches = 0;
      let lastRead = null;
      const items = [];
      do {
        const options = catalogListQuery(query, viewer, { offset, batchSize, cursor, openAt });
        rows = await admin.rest('catalog_items', { query: options.query });
        batches += 1;
        for (const item of rows.map(catalogItemFromSupabase)) {
          const tuple = catalogSortTuple(item);
          if (cursor && compareCatalogTuples(tuple, cursor) <= 0) continue;
          lastRead = tuple;
          if (!matchesCatalogList(item, query, null, viewer)) continue;
          items.push(item);
          if (items.length >= limit + 1) break;
        }
        offset += rows.length;
      } while (rows.length === batchSize && items.length < limit + 1 && batches < CATALOG_SCAN_BATCHES);
      const page = items.slice(0, limit);
      let nextCursor = null;
      if (items.length > page.length) nextCursor = encodeCatalogCursor(catalogSortTuple(page.at(-1)));
      else if (rows.length === batchSize && lastRead) nextCursor = encodeCatalogCursor(lastRead);
      return { items: page, nextCursor: query.sort === 'recent' ? null : nextCursor };
    },
    async getCatalogItem(id, viewer = null) {
      // catalog_items.id is a uuid: a guessed slug is missing, without a provider call PostgREST would refuse (22P02).
      if (typeof id !== 'string' || !CATALOG_UUID.test(id)) return null;
      const options = catalogListQuery({ limit: 1 }, viewer, { batchSize: 1 });
      options.query.id = `eq.${id}`;
      const item = catalogItemFromSupabase(await first(admin.rest('catalog_items', { query: options.query })));
      if (!item || (viewer?.permission !== 'admin' && (item.status !== 'published' || (item.visibility === 'members' && !viewer?.id)))) return null;
      return item;
    },
    async createCatalogItem(input, actorId) {
      const row = await first(admin.rest('catalog_items', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        query: {select: CATALOG_SELECT},
        body: [catalogItemPayload(input, actorId)],
      }));
      return catalogItemFromSupabase(row);
    },
    async updateCatalogItem(id, input, version, actorId) {
      const current = await this.getCatalogItem(id, { permission: 'admin' });
      if (!current) return null;
      if (Number(version) !== current.version) throw catalogConflict();
      const row = await first(admin.rest('catalog_items', {
        method: 'PATCH',
        query: { select: CATALOG_SELECT, id: `eq.${id}`, version: `eq.${current.version}` },
        headers: { Prefer: 'return=representation' },
        body: catalogItemPayload(input, actorId, {
          version: current.version,
          currentStatus: current.status,
          publishedAt: current[CATALOG_PUBLISHED_CURSOR_TIMESTAMP] || current.publishedAt,
          publishedBy: current.publishedBy,
        }),
      }));
      if (!row) throw catalogConflict();
      return catalogItemFromSupabase(row);
    },
    async upsertCatalogInterest(itemId, userId, message) {
      const cleanMessage = validateCatalogInterestMessage(message);
      const item = await this.getCatalogItem(itemId, { id: userId, permission: 'member' });
      if (!item || item.actionMode !== 'interest') throw Object.assign(new Error('catalog item does not accept interest'), { status: 404 });
      let lastUniqueError = null;
      for (let attempt = 0; attempt < CATALOG_INTEREST_WRITE_ATTEMPTS; attempt += 1) {
        const existing = await readOwnedCatalogInterest(itemId, userId);
        if (!existing) {
          try {
            const created = catalogInterestFromSupabase(await first(admin.rest('catalog_interests', {
              method: 'POST',
              headers: { Prefer: 'return=representation' },
              body: [{ item_id: itemId, user_id: userId, message: cleanMessage, status: 'new', updated_by: userId }],
            })));
            if (created) return created;
          } catch (err) {
            if (err?.code !== '23505') throw err;
            lastUniqueError = err;
          }
          continue;
        }
        if (existing.status === 'new' && existing.message === cleanMessage) return existing;
        const row = await first(admin.rest('catalog_interests', {
          method: 'PATCH',
          query: { id: `eq.${existing.id}`, version: `eq.${existing.version}` },
          headers: { Prefer: 'return=representation' },
          body: { message: cleanMessage, status: 'new', version: existing.version + 1, updated_by: userId },
        }));
        if (row) return catalogInterestFromSupabase(row);
      }
      const settled = await readOwnedCatalogInterest(itemId, userId);
      if (settled?.status === 'new' && settled.message === cleanMessage) return settled;
      if (!settled && lastUniqueError) throw lastUniqueError;
      throw catalogConflict();
    },
    async withdrawCatalogInterest(itemId, userId) {
      for (let attempt = 0; attempt < CATALOG_INTEREST_WRITE_ATTEMPTS; attempt += 1) {
        const existing = await readOwnedCatalogInterest(itemId, userId);
        if (!existing) return false;
        if (existing.status === 'withdrawn') return true;
        const row = await first(admin.rest('catalog_interests', {
          method: 'PATCH',
          query: { id: `eq.${existing.id}`, version: `eq.${existing.version}` },
          headers: { Prefer: 'return=representation' },
          body: { status: 'withdrawn', version: existing.version + 1, updated_by: userId },
        }));
        if (row) return true;
      }
      if ((await readOwnedCatalogInterest(itemId, userId))?.status === 'withdrawn') return true;
      throw catalogConflict();
    },
    async getCatalogInterest(itemId, userId) {
      return readOwnedCatalogInterest(itemId, userId);
    },
    async getCatalogInterestById(id) {
      // catalog_interests.id is a uuid, as in readOwnedCatalogInterest.
      if (typeof id !== 'string' || !CATALOG_UUID.test(id)) return null;
      return catalogInterestFromSupabase(await first(admin.rest('catalog_interests', {
        query: { id: `eq.${id}`, select: '*' },
      })));
    },
    async listCatalogInterestsForUser(userId, query = {}) {
      return readInterestPage({ user_id: `eq.${userId}` }, query, 'desc');
    },
    async listAdminInterests(query = {}) {
      return readInterestPage(query.status ? { status: `eq.${query.status}` } : {}, query, 'asc');
    },
    async updateCatalogInterest(id, patch = {}, version, actorId) {
      const status = String(patch.status ?? '').trim();
      if (!['new', 'contacted', 'closed', 'withdrawn'].includes(status)) throw new Error('interest status is invalid');
      const current = await this.getCatalogInterestById(id);
      if (!current) return null;
      if (Number(version) !== current.version) throw catalogConflict();
      const row = await first(admin.rest('catalog_interests', {
        method: 'PATCH',
        query: { id: `eq.${id}`, version: `eq.${current.version}` },
        headers: { Prefer: 'return=representation' },
        body: { status, version: current.version + 1, updated_by: actorId },
      }));
      if (!row) throw catalogConflict();
      return catalogInterestFromSupabase(row);
    },
    close() {},
  };
}
