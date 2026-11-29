export const DEFAULT_PART_C = {
  bio: '',
  linkedin: '',
  portfolio: '',
  references: '',
  availability: '',
  consent: false,
};

export const DEFAULT_INDICATORS = { leadership: 'No', transmission: 'No' };

/* String(value), except that a JSON object which cannot become text (one such as {"toString":1}, whose toString is not
   a function, or an array holding one) is no text at all rather than an exception: a request body can send anything. */
export function plainText(value) {
  try { return String(value ?? ''); } catch { return ''; }
}

/* Profile word lists (interests, availability slots, skills) are served to every other member through the directory,
   recommendations and profile tags, so, like topic names (cleanTopics below), each item is plain text of at most 80
   characters; blank and repeated items are dropped and the list keeps its count. Applied on write and again on read,
   so rows stored before the cap are not served whole. */
export const PROFILE_LIST_ITEM_MAX = 80;
export function cleanProfileList(value, count) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (out.length === count) break;
    const text = typeof item === 'string' || typeof item === 'number' ? String(item).trim().slice(0, PROFILE_LIST_ITEM_MAX) : '';
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

const INDICATOR_VALUES = {
  leadership: new Set(['No', 'Once or twice', 'Regularly']),
  transmission: new Set(['No', 'Informally', 'Formally']),
};
const REQUEST_KEYS = new Set(['knowledge', 'project', 'territory', 'community']);

/* Part C is stored as one JSON blob, so whatever the body puts in it is what
   gets written. Spreading the request wholesale meant a member could park
   arbitrary keys and arbitrary-length strings in their own row and have them
   served back to every other member through the directory. Only the fields the
   form actually has are kept, each capped at the length its column expects. */
const PART_C_TEXT_LIMITS = {
  bio: 2000,
  linkedin: 220,
  portfolio: 500,
  references: 500,
  availability: 120,
};

export function normalizePartC(value, current = DEFAULT_PART_C) {
  const incoming = value && typeof value === 'object' ? value : {};
  const merged = { ...DEFAULT_PART_C, ...current, ...incoming };
  const out = {};
  for (const [key, max] of Object.entries(PART_C_TEXT_LIMITS)) {
    out[key] = plainText(merged[key]).slice(0, max);
  }
  out.consent = merged.consent === true;
  /* absent means named — an older profile predates the opt-out and never
     asked to be hidden, so the key is only carried once it has been set */
  if ('listName' in merged) out.listName = merged.listName !== false;
  return out;
}

// Older clients edit the top-level directory link; the profile editor edits the Part C link.
export function withLinkedinAliases(patch) {
  const fromPartC = Object.hasOwn(patch.partC ?? {}, 'linkedin');
  if (!fromPartC && !Object.hasOwn(patch, 'linkedin')) return patch;
  const linkedin = fromPartC ? patch.partC.linkedin : patch.linkedin;
  return { ...patch, linkedin, partC: { ...patch.partC, linkedin } };
}

export function normalizeIndicators(value) {
  return { ...DEFAULT_INDICATORS, ...(value && typeof value === 'object' ? value : {}) };
}

export function cleanIndicators(value, current = DEFAULT_INDICATORS) {
  const merged = { ...current, ...value };
  return Object.fromEntries(Object.entries(DEFAULT_INDICATORS).map(([key, fallback]) => {
    const candidate = plainText(merged[key] ?? fallback);
    return [key, INDICATOR_VALUES[key].has(candidate) ? candidate : fallback];
  }));
}

export function cleanTopics(value, currentTopics = []) {
  const previous = new Map(currentTopics.map((topic) => [String(topic.name || topic).trim().toLowerCase(), topic]));
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).map((item) => {
    const rawName = typeof item === 'object' && item ? item.name : item;
    const name = plainText(rawName).trim().slice(0, 80);
    if (!name) return null;
    const prior = previous.get(name.toLowerCase()) ?? {};
    const priorValidated = Number(prior.validatedAt) || 0;
    const priorEndorsed = Number(prior.endorsedAt) || 0;
    const requestedLevel = Number(typeof item?.level === 'object' ? NaN : item?.level) || 1;
    const maxSelfAssignedLevel = priorValidated >= 4 ? 4 : 3;
    return {
      name,
      level: Math.min(Math.max(1, requestedLevel), maxSelfAssignedLevel),
      validatedAt: priorValidated,
      endorsedAt: priorEndorsed,
    };
  }).filter(Boolean);
}

export function cleanRequests(value, currentRequests = {}, nextPartC = DEFAULT_PART_C) {
  const incoming = value && typeof value === 'object' ? value : {};
  const out = {};
  for (const key of REQUEST_KEYS) {
    const alreadyRequested = currentRequests[key] === true;
    const requested = incoming[key] === true;
    if (key === 'project') {
      const hasDepthProfile = ['bio', 'linkedin', 'portfolio', 'references', 'availability']
        .every((field) => String(nextPartC[field] ?? '').trim() !== '');
      out[key] = alreadyRequested || (requested && hasDepthProfile);
    } else {
      out[key] = alreadyRequested || requested;
    }
  }
  return out;
}

export function canApplyForMentor({ assessed, topics, indicators }) {
  const maxTopicLevel = Math.max(0, ...topics.map((topic) => Number(topic.level) || 0));
  return Boolean(assessed) && maxTopicLevel >= 3 && indicators.transmission !== 'No';
}

// Legacy members have no revision. An image URL is always generated by the server for this account.
export function profilePhotoFields(userId, revision) {
  return revision ? { photoUrl: `/api/users/${encodeURIComponent(userId)}/photo?v=${encodeURIComponent(revision)}` } : {};
}
