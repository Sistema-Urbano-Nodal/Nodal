import { createHash, randomBytes, randomUUID } from 'node:crypto';

const fields = 'id,email,reason,status,created_at,applicant_id,claimed_by';
export const hashInvitation = code => createHash('sha256').update(code).digest('hex');
export const issueInvitation = () => randomBytes(16).toString('hex').toUpperCase();
const duplicate = error => error?.code === '23505' || /UNIQUE constraint failed/.test(error?.message || '');

export function createFounderAdmissions({ db, admin }) {
  if (db) db.exec(`CREATE TABLE IF NOT EXISTS founder_admissions (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('pending','approved','declined')),
    applicant_id TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    claimed_by TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT UNIQUE, created_at TEXT NOT NULL,
    CHECK(length(reason)<=1000), CHECK(status='approved' OR (code_hash IS NULL AND claimed_by IS NULL)))`);
  async function read(column, value) {
    if (db) return db.prepare(`SELECT ${fields} FROM founder_admissions WHERE ${column}=?`).get(value);
    return (await admin.rest('founder_admissions', { query: { select: fields, [column]: 'eq.' + value, limit: 1 } }))[0];
  }
  async function insert(row) {
    const columns = Object.keys(row);
    try {
      if (db) return db.prepare(`INSERT INTO founder_admissions (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')}) RETURNING ${fields}`).get(...Object.values(row));
      return (await admin.rest('founder_admissions', { method:'POST', headers:{ Prefer:'return=representation' }, query:{ select:fields }, body:row }))[0];
    } catch (error) { if (!duplicate(error)) throw error; return null; }
  }
  return {
    claimed: id => read('claimed_by', id),
    application: id => read('applicant_id', id),
    async apply(id, email, reason, at) {
      return await insert({id:randomUUID(),email,reason,applicant_id:id,status:'pending',created_at:at}) || await read('applicant_id',id);
    },
    async invite(email, codeHash, at) {
      const row=await insert({id:randomUUID(),email,status:'approved',code_hash:codeHash,created_at:at});
      if (row) return row;
      /* The email is already listed: until an account claims it, the desk can undo a decline or replace a lost code. The new
         hash overwrites the old one, so the old code stops working; claimed_by IS NULL in the same statement keeps a claim
         that lands meanwhile. */
      if (db) return db.prepare(`UPDATE founder_admissions SET status='approved',code_hash=? WHERE email=? AND claimed_by IS NULL RETURNING ${fields}`).get(codeHash,email);
      return (await admin.rest('founder_admissions',{method:'PATCH',query:{email:'eq.'+email,claimed_by:'is.null',select:fields},headers:{Prefer:'return=representation'},body:{status:'approved',code_hash:codeHash}}))[0];
    },
    async listPending() {
      if (db) return db.prepare(`SELECT ${fields} FROM founder_admissions WHERE status='pending' ORDER BY created_at,id LIMIT 100`).all();
      return admin.rest('founder_admissions',{query:{select:fields,status:'eq.pending',order:'created_at.asc,id.asc',limit:100}});
    },
    async review(id,status,codeHash) {
      if (db) return db.prepare(`UPDATE founder_admissions SET status=?,code_hash=? WHERE id=? AND status='pending' RETURNING ${fields}`).get(status,codeHash,id);
      return (await admin.rest('founder_admissions',{method:'PATCH',query:{id:'eq.'+id,status:'eq.pending',select:fields},headers:{Prefer:'return=representation'},body:{status,code_hash:codeHash}}))[0];
    },
    async claim(id, {codeHash, verifiedEmail}) {
      if (await read('claimed_by',id)) return true;
      if (!codeHash && !verifiedEmail) return false;
      const column=codeHash?'code_hash':'email', value=codeHash||verifiedEmail;
      try {
        if (db) {
          const result=db.prepare(`UPDATE founder_admissions SET claimed_by=?,code_hash=NULL WHERE ${column}=? AND status='approved' AND claimed_by IS NULL AND (applicant_id IS NULL OR applicant_id=?)`).run(id,value,id);
          if (result.changes) return true;
        } else {
          const rows=await admin.rest('founder_admissions',{method:'PATCH',query:{[column]:'eq.'+value,status:'eq.approved',claimed_by:'is.null',or:'(applicant_id.is.null,applicant_id.eq.'+id+')',select:'id'},headers:{Prefer:'return=representation'},body:{claimed_by:id,code_hash:null}});
          if(rows.length) return true;
        }
      } catch(error) { if(!duplicate(error)) throw error; }
      return Boolean(await read('claimed_by',id));
    },
  };
}
