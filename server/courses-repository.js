import { COURSE_TABLES, COURSE_SQLITE_SCHEMA, COURSE_SQLITE_DISCUSSION_SCHEMA, snake } from './courses-schema.js';
import { createSupabaseClients, unavailableError } from './supabase.js';
import { randomUUID } from 'node:crypto';
import { fail, identifier } from './courses-domain.js';
import { createObjectStorage } from './object-storage.js';
import { createTrainingStore } from './training-store.js';

const BUCKET = 'course-attachments';
const uploadAllowanceReached = () => fail('course upload allowance reached; use a link instead',413);
function postAttachmentIds(ids) {
  const unique=[...new Set(ids)];
  if(unique.length>90)throw new Error('discussion attachment batch exceeds page limit');
  return unique.map(identifier);
}
// Storage is shared with festival files. Require the exact object issued for this record before
// reads, uploads and cleanup, including cleanup that runs without a member session.
const storedId = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(value);
function attachmentPath({id, purpose, userId, courseId, moduleId, storagePath}) {
  if (purpose === 'post' && storedId(id) && storedId(userId) && storagePath === `${userId}/${id}`) return storagePath;
  if (purpose === 'material' && userId === null && [courseId,moduleId,id].every(storedId) &&
      storagePath === `courses/${courseId}/${moduleId}/${id}`) return storagePath;
  throw new Error('invalid course attachment path');
}
function certificatePath({id, courseId, userId, storagePath}) {
  if (![courseId,userId,id].every(storedId) || storagePath !== `certificates/${courseId}/${userId}/${id}.pdf`) {
    throw new Error('invalid certificate path');
  }
  return storagePath;
}
function tableInfo(name) { const info = COURSE_TABLES[name]; if (!info) throw new Error('unknown course table'); return info; }
function checkedFields(info, record) {
  for (const field of Object.keys(record)) if (!info.fields.includes(field)) throw new Error(`unknown course field ${field}`);
  return record;
}
function fromRow(info, row) {
  if (!row) return null;
  return Object.fromEntries(info.fields.map(key => {
    let val = row[snake(key)];
    if (info.json.includes(key) && typeof val === 'string') val = JSON.parse(val);
    if (info.bool?.includes(key)) val = Boolean(val);
    return [key, val];
  }));
}
function toRow(info, record, sqlite) {
  checkedFields(info, record);
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [snake(key),
    sqlite && info.json.includes(key) ? JSON.stringify(value) : sqlite && typeof value === 'boolean' ? Number(value) : value,
  ]));
}
function optionsFor(info, options = {}) {
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid course query limit');
  const order = options.order ?? (info.fields.includes('createdAt') ? ['createdAt','id'] : ['id']);
  for (const field of order) if (!info.fields.includes(field)) throw new Error('invalid course sort');
  if (options.after && !['createdAt,id','id'].includes(order.join(','))) throw new Error('cursor requires stable order');
  return { ...options, order, limit };
}

export function createCourseStore({ db, env = process.env, fetchImpl = fetch, clients } = {}) {
  if (db) {
    db.exec(COURSE_SQLITE_SCHEMA);
    // CREATE TABLE IF NOT EXISTS does not upgrade already deployed pilot tables.
    // Transactional introspection keeps two local connections from racing ALTER.
    // Rebuilding nullable ownership preserves bytes and restrictive personal-file FKs.
    db.exec('PRAGMA foreign_keys=OFF');
    let upgrading=false;
    try {
      db.exec('BEGIN IMMEDIATE');upgrading=true;
      for (const table of ['pilot_courses','course_modules']) {
        if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'translations')) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN translations TEXT NOT NULL DEFAULT '{}'`);
        }
      }
      const addColumn=(table,name,definition)=>{if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===name))db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);};
      addColumn('course_modules','kind',"TEXT NOT NULL DEFAULT 'session' CHECK(kind IN ('session','discussion'))");
      addColumn('course_modules','posts_revision','INTEGER NOT NULL DEFAULT 0');
      addColumn('course_enrollments',"access_basis","TEXT CHECK(access_basis IN ('founder','independent'))");
      const oldPosts=!db.prepare('PRAGMA table_info(course_posts)').all().some(c=>c.name==='thread_kind');
      addColumn('course_posts','thread_kind',"TEXT NOT NULL DEFAULT 'discussion' CHECK(thread_kind IN ('assignment','discussion'))");
      if(oldPosts)db.exec(`WITH RECURSIVE threads(id,thread_kind) AS (
        SELECT id,CASE WHEN kind='assignment' THEN 'assignment' ELSE 'discussion' END FROM course_posts WHERE parent_id IS NULL
        UNION ALL SELECT p.id,t.thread_kind FROM course_posts p JOIN threads t ON p.parent_id=t.id)
        UPDATE course_posts SET thread_kind=coalesce((SELECT thread_kind FROM threads WHERE threads.id=course_posts.id),'discussion')`);
      if(!db.prepare('PRAGMA table_info(course_attachments)').all().some(c=>c.name==='purpose')) {
        const definition=COURSE_SQLITE_SCHEMA.match(/CREATE TABLE IF NOT EXISTS course_attachments \([\s\S]*?\n\);/)[0].replace('IF NOT EXISTS course_attachments','course_attachments_new');
        db.exec(definition);
        db.exec(`INSERT INTO course_attachments_new(id,course_id,module_id,user_id,name,mime,size,storage_path,status,created_at)
          SELECT id,course_id,module_id,user_id,name,mime,size,storage_path,status,created_at FROM course_attachments;
          DROP TABLE course_attachments; ALTER TABLE course_attachments_new RENAME TO course_attachments;`);
        db.exec(COURSE_SQLITE_SCHEMA);
      }
      db.exec(COURSE_SQLITE_DISCUSSION_SCHEMA);
      for(const course of db.prepare("SELECT * FROM pilot_courses WHERE id NOT IN (SELECT course_id FROM course_modules WHERE kind='discussion')").all()) {
        db.prepare("INSERT INTO course_modules(id,course_id,kind,title,translations,status,position,created_at,updated_at) VALUES (?,?,'discussion','General discussion',?,'published',100,?,?)").run(randomUUID(),course.id,JSON.stringify({es:{title:'Conversación general'},pt:{title:'Conversa geral'}}),course.created_at,course.updated_at);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('course migration violates foreign keys');
      db.exec('COMMIT');
    } catch (error) { if(upgrading)db.exec('ROLLBACK'); throw error; } finally { db.exec('PRAGMA foreign_keys=ON'); }
    const whereSql = (info, filters, options = {}) => {
      checkedFields(info, filters);
      const parts = [], params = [];
      for (const [key,val] of Object.entries(filters)) {
        parts.push(`${snake(key)} ${val === null ? 'IS NULL' : '= ?'}`);
        if (val !== null) params.push(typeof val === 'boolean' ? Number(val) : val);
      }
      if (options.after?.createdAt) { parts.push(`(created_at ${options.desc?'<':'>'} ? OR (created_at = ? AND id ${options.desc?'<':'>'} ?))`); params.push(options.after.createdAt,options.after.createdAt,options.after.id); }
      else if(options.after) { parts.push(`id ${options.desc?'<':'>'} ?`);params.push(options.after.id); }
      return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
    };
    return {
      kind: 'sqlite',
      createTrainingStore: () => createTrainingStore({db}),
      async getPostAttachments({ids,courseId,moduleId}) {
        const unique=postAttachmentIds(ids);if(!unique.length)return [];
        return db.prepare(`SELECT * FROM course_attachments WHERE course_id=? AND module_id=? AND status='ready' AND id IN (${unique.map(()=>'?').join(',')})`).all(courseId,moduleId,...unique).map(row=>fromRow(tableInfo('attachments'),row));
      },
      // staff marks administrators, who organise courses and are never counted as participants.
      async getMembers(ids,{activeOnly=false}={}) { if(!ids.length)return [];return db.prepare(`SELECT id,full_name AS name,email,role FROM users WHERE id IN (${ids.map(()=>'?').join(',')})${activeOnly?" AND account_status='active'":''}`).all(...ids).map(({role,...member})=>({...member,staff:role==='admin'})); },
      // Which of these members hold the Founder badge, read apart from getMembers so nothing else depends on the column.
      async getFounders(ids) { if(!ids.length)return [];return db.prepare(`SELECT id FROM users WHERE founder_since IS NOT NULL AND id IN (${ids.map(()=>'?').join(',')})`).all(...ids).map(row=>row.id); },
      async count(name, filters = {}) { const info=tableInfo(name),where=whereSql(info,filters);return db.prepare(`SELECT count(*) AS n FROM ${info.table}${where.sql}`).get(...where.params).n; },
      async find(name, filters = {}, options = {}) {
        const info = tableInfo(name), opts = optionsFor(info,options), where = whereSql(info,filters,opts);
        return db.prepare(`SELECT * FROM ${info.table}${where.sql} ORDER BY ${opts.order.map(key=>`${snake(key)} ${opts.desc?'DESC':'ASC'}`).join(',')} LIMIT ?`).all(...where.params,opts.limit).map(row => fromRow(info,row));
      },
      async insert(name, record) {
        const info=tableInfo(name), row=toRow(info,record,true), keys=Object.keys(row);
        try { return fromRow(info,db.prepare(`INSERT INTO ${info.table} (${keys.join(',')}) VALUES (${keys.map(()=>'?').join(',')}) RETURNING *`).get(...Object.values(row))); }
        catch(err) { if (String(err.message).includes('UNIQUE constraint')) fail('record already exists',409); throw err; }
      },
      async reserveAttachment(record) {
        const info=tableInfo('attachments'),row=toRow(info,{...record,status:'pending'},true),keys=Object.keys(row);
        // No await between reservation steps: the database write lock also
        // serializes other SQLite connections, not just this application instance.
        db.exec('BEGIN IMMEDIATE');
        try {
          const usage=db.prepare('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM course_attachments WHERE course_id=? AND user_id IS ?').get(record.courseId,record.userId);
          if(usage.count>=100||usage.bytes+record.size>30*1024*1024)uploadAllowanceReached();
          const saved=fromRow(info,db.prepare(`INSERT INTO ${info.table} (${keys.join(',')}) VALUES (${keys.map(()=>'?').join(',')}) RETURNING *`).get(...Object.values(row)));
          db.exec('COMMIT');return saved;
        } catch(error) {
          db.exec('ROLLBACK');
          if(String(error.message).includes('UNIQUE constraint'))fail('record already exists',409);
          throw error;
        }
      },
      async update(name, filters, patch) {
        const info=tableInfo(name), row=toRow(info,patch,true), where=whereSql(info,filters);
        if (!where.sql) throw new Error('scoped update required');
        try { return fromRow(info,db.prepare(`UPDATE ${info.table} SET ${Object.keys(row).map(key=>`${key} = ?`).join(',')}${where.sql} RETURNING *`).get(...Object.values(row),...where.params)); } catch(err) {
          if(/official resource attachment unavailable|remove the material/.test(err.message))fail(err.message,409);
          // A unique index refusing an update (a second 'ready' certificate for one person) is a conflict, not a failure.
          if(String(err.message).includes('UNIQUE constraint'))fail('record already exists',409);
          throw err;
        }
      },
      async editPost({id,courseId,userId,expectedBody,body}) {
        return this.update('posts',{id,courseId,userId,body:expectedBody,deletedAt:null},{body});
      },
      async remove(name, filters) {
        const info=tableInfo(name), where=whereSql(info,filters);
        if (!where.sql) throw new Error('scoped deletion required');
        db.prepare(`DELETE FROM ${info.table}${where.sql}`).run(...where.params);
      },
      async putFile(attachment, bytes) { db.prepare('INSERT INTO course_attachment_bytes (id,bytes) VALUES (?,?)').run(attachment.id,bytes); },
      async getFile(attachment) { const row=db.prepare('SELECT bytes FROM course_attachment_bytes WHERE id=?').get(attachment.id); if(!row) fail('file unavailable',404);return Buffer.from(row.bytes); },
      async deleteFile(attachment) { db.prepare('DELETE FROM course_attachment_bytes WHERE id=?').run(attachment.id); },
      async putCertificate(certificate,bytes) { certificatePath(certificate);db.prepare('INSERT INTO course_certificate_bytes (id,bytes) VALUES (?,?)').run(certificate.id,bytes); },
      async getCertificate(certificate) { certificatePath(certificate);const row=db.prepare('SELECT bytes FROM course_certificate_bytes WHERE id=?').get(certificate.id); if(!row) fail('file unavailable',404);return Buffer.from(row.bytes); },
      async deleteCertificate(certificate) { certificatePath(certificate);db.prepare('DELETE FROM course_certificate_bytes WHERE id=?').run(certificate.id); },
    };
  }
  const supa = clients ?? createSupabaseClients({env,fetchImpl:(url,args)=>fetchImpl(url,{...args,signal:AbortSignal.timeout(15000)})});
  /* Fill a logical page across a smaller project row cap without silently shortening it, as the festival and news
     stores do. The first request asks for the exact count, so the usual short page (fewer rows than the limit exist)
     ends in one round trip instead of a second, empty one. A follow-up is sent only when the count says the provider
     capped the page, and continues after the last row (keyset, never OFFSET, so a write between the two requests
     cannot repeat or skip rows) when the order is the stable (created_at, id) or id order; any other order falls back
     to OFFSET. `and` carries the keyset so it never collides with the caller's own id/or filters. */
  const readPage = async (table, query, order = null, desc = false) => {
    const rows = [], limit = query.limit, op = desc ? 'lt' : 'gt';
    const keyset = row => order === 'createdAt,id' ? {and:`(or(created_at.${op}.${row.created_at},and(created_at.eq.${row.created_at},id.${op}.${row.id})))`}
      : order === 'id' ? {and:`(id.${op}.${row.id})`} : {offset:rows.length};
    let total = null, cursor = {}, first = true;
    const keyed = order === 'createdAt,id' || order === 'id';
    while (rows.length < limit) {
      const want = limit-rows.length, counting = first && want > 1;first = false;
      const page = await supa.admin.rest(table, {query:{...query,...cursor,limit:want},includeRange:true,...(counting?{headers:{Prefer:'count=exact'}}:{})});
      if (!Array.isArray(page.rows)) fail('course data unavailable',502);
      // A provider that ignored the keyset answers the rows already read again: stop instead of repeating them.
      if (keyed && rows.length && page.rows.length && page.rows.at(-1).id === rows.at(-1).id) break;
      rows.push(...page.rows);
      const counted = page.contentRange?.split('/')[1];
      if (counting && /^\d+$/.test(counted ?? '')) total = Number(counted);
      if (page.rows.length === want || !page.rows.length || (total !== null && rows.length >= total)) break;
      cursor = keyset(page.rows.at(-1));
    }
    return rows.slice(0,limit);
  };
  const queryFor = (info,filters,options) => {
    checkedFields(info,filters);
    const opts=optionsFor(info,options);
    const query={select:info.fields.map(snake).join(','),order:opts.order.map(key=>`${snake(key)}.${opts.desc?'desc':'asc'}`).join(','),limit:opts.limit};
    for(const [key,value] of Object.entries(filters)) query[snake(key)] = value === null ? 'is.null' : `eq.${value}`;
    if(opts.after?.createdAt) query.or=`(created_at.${opts.desc?'lt':'gt'}.${opts.after.createdAt},and(created_at.eq.${opts.after.createdAt},id.${opts.desc?'lt':'gt'}.${opts.after.id}))`;
    else if(opts.after)query.id=`${opts.desc?'lt':'gt'}.${opts.after.id}`;
    return query;
  };
  const objects = createObjectStorage({env:supa.env,fetchImpl,bucket:BUCKET});
  return {
    kind:'supabase',
    createTrainingStore: () => createTrainingStore({clients:supa}),
    async getPostAttachments({ids,courseId,moduleId}) {
      const unique=[...new Set(postAttachmentIds(ids).map(id=>id.toLowerCase()))];if(!unique.length)return [];
      const info=tableInfo('attachments'),query=queryFor(info,{courseId,moduleId,status:'ready'},{limit:unique.length,order:['id']});
      query.id=`in.(${unique.join(',')})`;
      return (await readPage(info.table,query,'id')).map(row=>fromRow(info,row));
    },
    async getMembers(ids,{activeOnly=false}={}) { if(!ids.length)return [];return (await readPage('profiles',{id:`in.(${ids.join(',')})`,select:'id,full_name,email,app_role',...(activeOnly?{account_status:'eq.active'}:{}),order:'id.asc',limit:Math.min(500,new Set(ids).size)},'id')).map(row=>({id:row.id,name:row.full_name,email:row.email,staff:row.app_role==='admin'})); },
    async getFounders(ids) { if(!ids.length)return [];return (await readPage('profiles',{id:`in.(${ids.join(',')})`,founder_since:'not.is.null',select:'id',order:'id.asc',limit:Math.min(500,new Set(ids).size)},'id')).map(row=>row.id); },
    async count(name,filters={}) {
      const info=tableInfo(name),query=queryFor(info,filters,{limit:1});query.select='id';delete query.order;
      const credentials=supa.env;
      let response;
      // No answer (the timeout, a dropped connection) is an outage, a 503 as from every other course read, not a 500.
      try { response=await fetchImpl(`${credentials.url}/rest/v1/${info.table}?${new URLSearchParams(query)}`,{method:'HEAD',redirect:'error',headers:{apikey:credentials.serverKey,Authorization:`Bearer ${credentials.serverKey}`,Prefer:'count=exact'},signal:AbortSignal.timeout(15000)}); }
      catch(error) { throw unavailableError(error); }
      const total=response.headers.get('content-range')?.split('/')[1];
      if(!response.ok||!/^\d+$/.test(total??''))fail('course totals unavailable',502);
      return Number(total);
    },
    async find(name,filters={},options={}) {
      const info=tableInfo(name),opts=optionsFor(info,options);
      return (await readPage(info.table,queryFor(info,filters,options),opts.order.join(','),Boolean(opts.desc))).map(row=>fromRow(info,row));
    },
    async insert(name,record) {
      const info=tableInfo(name);
      try { return fromRow(info,(await supa.admin.rest(info.table,{method:'POST',headers:{Prefer:'return=representation'},body:toRow(info,record,false)}))[0]); }
      catch(err) { if(err.code==='23505') fail('record already exists',409);throw err; }
    },
    async reserveAttachment(record) {
      const info=tableInfo('attachments');
      try {
        const rows=await supa.admin.rest('rpc/reserve_course_attachment',{method:'POST',body:{p_attachment:toRow(info,{...record,status:'pending'},false)}});
        if(!rows?.[0])fail('attachment reservation unavailable',502);
        return fromRow(info,rows[0]);
      } catch(error) {
        if(error.code==='PCA01')uploadAllowanceReached();
        if(error.code==='23505')fail('record already exists',409);
        if(['40P01','40001'].includes(error.code))fail('course upload changed; retry the upload',409);
        throw error;
      }
    },
    async update(name,filters,patch) {
      const info=tableInfo(name);if(!Object.keys(filters).length)throw new Error('scoped update required');
      const query=queryFor(info,filters,{});delete query.order;delete query.limit;
      try { return fromRow(info,(await supa.admin.rest(info.table,{method:'PATCH',query,headers:{Prefer:'return=representation'},body:toRow(info,patch,false)}))[0]); } catch(err) {
        if(['23514','40P01','40001'].includes(err.code))fail('course material changed; reload before retrying',409);
        if(err.code==='23505')fail('record already exists',409);
        throw err;
      }
    },
    async editPost({id,courseId,userId,expectedBody,body}) {
      // Full 6000-character Unicode comparisons exceed provider URL limits.
      const rows=await supa.admin.rest('rpc/edit_own_course_post',{method:'POST',body:{p_id:id,p_course_id:courseId,p_user_id:userId,p_expected_body:expectedBody,p_body:body}});
      return fromRow(tableInfo('posts'),rows[0]);
    },
    async remove(name,filters) {
      const info=tableInfo(name);if(!Object.keys(filters).length)throw new Error('scoped deletion required');
      const query=queryFor(info,filters,{});delete query.order;delete query.limit;
      await supa.admin.rest(info.table,{method:'DELETE',query});
    },
    async putFile(attachment,bytes) { await objects.put(attachmentPath(attachment),attachment.mime,bytes); },
    async getFile(attachment) { return objects.get(attachmentPath(attachment),attachment.mime); },
    async deleteFile(attachment) { await objects.remove([attachmentPath(attachment)]); },
    async putCertificate(certificate,bytes) { await objects.put(certificatePath(certificate),'application/pdf',bytes); },
    async getCertificate(certificate) { return objects.get(certificatePath(certificate),'application/pdf'); },
    async deleteCertificate(certificate) { await objects.remove([certificatePath(certificate)]); },
  };
}
