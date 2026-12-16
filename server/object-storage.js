import { fail } from './courses-domain.js';

/* Supabase Storage REST for one private bucket, always with the server key: browsers never hold Storage credentials
   and every byte passes the application's access checks first. Shared by the course and festival repositories.
   Provider failures surface as our own 502 wording; Storage's text names buckets and policies. */
export function createObjectStorage({ env, fetchImpl = fetch, bucket }) {
  // env is read per call, as the course repository always did, so a store built without credentials fails on use.
  const headers = (type, extra = {}) => ({ apikey: env.serverKey, Authorization: `Bearer ${env.serverKey}`, ...(type ? { 'Content-Type': type } : {}), ...extra });
  // Keep credentials and private uploads on the configured Storage endpoint.
  const request = async (url, options) => {
    const removing = options.method === 'DELETE';
    try {
      const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) });
      // Cleanup is idempotent. Storage may report a missing object as either 200 or 404.
      if (removing && response.status === 404) return;
      if (response.ok) return options.method === 'GET' ? Buffer.from(await response.arrayBuffer()) : undefined;
    } catch { /* Treat a network or body read failure like an unsuccessful Storage response. */ }
    fail(removing ? 'attachment cleanup unavailable' : 'attachment storage unavailable', 502);
  };
  const object = async (path, { method = 'GET', mime, body } = {}) => {
    const url = `${env.url}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
    // x-upsert false: an id names one upload for good, so a retry can never replace bytes someone already checked.
    return request(url, { method, body, headers: headers(mime, { 'x-upsert': 'false' }) });
  };
  return {
    async put(path, mime, bytes) { await object(path, { method: 'POST', mime, body: bytes }); },
    // The course repository sends the stored type on reads too; a GET has no body, so the festival may leave it out.
    async get(path, mime) { return object(path, { mime }); },
    async remove(paths) {
      await request(`${env.url}/storage/v1/object/${bucket}`, { method: 'DELETE', headers: headers('application/json'), body: JSON.stringify({ prefixes: paths }) });
    },
  };
}
