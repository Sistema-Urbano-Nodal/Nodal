import {createFounderAdmissions} from './founder-admissions.js';
import {
  addFollowDb,
  applyStripeEvent,
  createCatalogItem,
  createDatabase,
  createUser,
  deleteExpiredSessions,
  deleteUserById,
  exportUserData,
  getSubscriptionStatus,
  getCatalogItem,
  getCatalogInterest,
  getCatalogInterestById,
  getUserByEmail,
  getUserById,
  grantFounder,
  listDirectoryUsers,
  listAdminInterests,
  listCatalogInterestsForUser,
  listCatalogItems,
  listFounders,
  listMembershipAcceptances,
  recordMembershipAcceptance,
  removeFounder,
  setUserLocation,
  acceptUserLocation,
  loadGraphStore,
  recordInteractionDb,
  toApiUser,
  updateUserProfile,
  updateCatalogInterest,
  updateCatalogItem,
  upsertCatalogInterest,
  withdrawCatalogInterest,
} from './db.js';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  getSessionUser,
  hashPassword,
  verifyPassword,
} from './auth.js';
import { createSupabaseRepository, dataBackend } from './supabase.js';

function createSqliteRepository(db, { ownsDb = false } = {}) {
  return {
    kind: 'sqlite',
    admissions: createFounderAdmissions({db}),
    async verifiedMembershipEmail() { return null; }, // Local signup does not verify email. Invitation codes work here.
    database: db,
    cleanupExpiredSessions() {
      deleteExpiredSessions(db);
    },
    async resolveSession(req) {
      return { user: getSessionUser(db, req), cookies: [] };
    },
    async signup({ fullName, email, password, env = process.env }) {
      if (getUserByEmail(db, email)) {
        return { status: 409, error: 'signup could not be completed', cookies: [] };
      }
      const user = createUser(db, { fullName, email, passwordHash: await hashPassword(password) });
      const session = createSession(db, user.id, { env });
      return { status: 201, user: toApiUser(user), cookies: [session.cookie] };
    },
    async login({ email, password, env = process.env }) {
      const user = getUserByEmail(db, email);
      if (!user || user.account_status !== 'active' || !(await verifyPassword(password, user.password_hash))) {
        return { status: 401, error: 'invalid email or password', cookies: [] };
      }
      const session = createSession(db, user.id, { env });
      return { status: 200, user: toApiUser(user), cookies: [session.cookie] };
    },
    async logout(req, env = process.env) {
      destroySession(db, req);
      return { status: 200, cookies: [clearSessionCookie(env)] };
    },
    toApiUser,
    async getUserById(id) {
      return getUserById(db, id);
    },
    async findCourseAccount(value) {
      const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
      const user = getUserByEmail(db, email);
      return user ? { id: user.id, email: user.email.trim().toLowerCase(), name: user.full_name, confirmed: true, active: user.account_status === 'active' } : null;
    },
    async readProfilePhoto(actorId, userId, revision = null) {
      const row = db.prepare(`SELECT i.jpeg FROM member_profile_photos i JOIN users u ON u.id=i.user_id
        WHERE u.id=? AND u.account_status='active'
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND account_status='active')
        AND (u.id=? OR json_type(u.part_c_json,'$.consent')='true')
        AND (? IS NULL OR u.photo_revision=?)`).get(userId, actorId, actorId, revision, revision);
      return row ? Buffer.from(row.jpeg) : null;
    },
    async setProfilePhoto(actorId, revision, jpeg) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = db.prepare("UPDATE users SET photo_revision=? WHERE id=? AND account_status='active'").run(revision, actorId);
        if (result.changes && jpeg) {
          db.prepare(`INSERT INTO member_profile_photos(user_id,jpeg) VALUES (?,?)
            ON CONFLICT(user_id) DO UPDATE SET jpeg=excluded.jpeg`).run(actorId, jpeg);
        } else if (result.changes) {
          db.prepare('DELETE FROM member_profile_photos WHERE user_id=?').run(actorId);
        }
        db.exec('COMMIT');
        return Boolean(result.changes);
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    async updateUserProfile(id, patch) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const user = updateUserProfile(db, id, patch);
        db.exec('COMMIT');
        return user;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    async setUserLocation(id, point, expectedCity) {
      return setUserLocation(db, id, point, expectedCity);
    },
    async acceptUserLocation(id,city,expectedCity) {return acceptUserLocation(db,id,city,expectedCity);},
    async getNetworkRevision() {
      const external = db.prepare("PRAGMA data_version").get().data_version;
      const local = db.prepare("SELECT total_changes() AS n").get().n;
      return `${external}:${local}`;
    },
    async listDirectoryUsers() {
      return listDirectoryUsers(db);
    },
    async loadGraphStore(options = {}) {
      return loadGraphStore(db, options);
    },
    async addFollow(from, to) {
      return addFollowDb(db, from, to);
    },
    async recordInteraction(from, to, type) {
      return recordInteractionDb(db, from, to, type);
    },
    async exportUserData(userId) {
      return exportUserData(db, userId);
    },
    async deleteUserById(userId) {
      return deleteUserById(db, userId);
    },
    async getSubscriptionStatus(userId) {
      return getSubscriptionStatus(db, userId);
    },
    async applyStripeEvent(args) {
      return applyStripeEvent(db, args);
    },
    async recordMembershipAcceptance(record) {
      return recordMembershipAcceptance(db, record);
    },
    async listMembershipAcceptances(query) {
      return listMembershipAcceptances(db, query);
    },
    async listFounders(query) {
      return listFounders(db, query);
    },
    async grantFounder(userId, atIso) {
      return grantFounder(db, userId, atIso);
    },
    async removeFounder(userId) {
      return removeFounder(db, userId);
    },
    async listCatalogItems(query, viewer) {
      return listCatalogItems(db, query, viewer);
    },
    async getCatalogItem(id, viewer) {
      return getCatalogItem(db, id, viewer);
    },
    async createCatalogItem(input, actorId) {
      return createCatalogItem(db, input, actorId);
    },
    async updateCatalogItem(id, input, version, actorId) {
      return updateCatalogItem(db, id, input, version, actorId);
    },
    async upsertCatalogInterest(itemId, userId, message) {
      return upsertCatalogInterest(db, itemId, userId, message);
    },
    async withdrawCatalogInterest(itemId, userId) {
      return withdrawCatalogInterest(db, itemId, userId);
    },
    async getCatalogInterest(itemId, userId) {
      return getCatalogInterest(db, itemId, userId);
    },
    async getCatalogInterestById(id) {
      return getCatalogInterestById(db, id);
    },
    async listCatalogInterestsForUser(userId, query) {
      return listCatalogInterestsForUser(db, userId, query);
    },
    async listAdminInterests(query) {
      return listAdminInterests(db, query);
    },
    async updateCatalogInterest(id, patch, version, actorId) {
      return updateCatalogInterest(db, id, patch, version, actorId);
    },
    close() {
      if (ownsDb) db.close();
    },
  };
}

export function createRepository({ db, store, env = process.env, fetchImpl = fetch } = {}) {
  if (db) return createSqliteRepository(db, { ownsDb: false });
  if (store) return null;
  if (dataBackend(env) === 'supabase') return createSupabaseRepository({ env, fetchImpl });
  return createSqliteRepository(createDatabase(), { ownsDb: true });
}
