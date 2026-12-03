/* Connects the Pixel Bloom Books page to its own server: the database, sign-in and live sync.
   It offers the page the same small interface the Claude-hosted version uses (window.claude.use). */
(() => {
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'pb' };
  const CODES = { 401: 'revoked', 403: 'invalid_argument', 404: 'invalid_argument', 400: 'invalid_argument', 413: 'invalid_argument', 429: 'resource_exhausted' };
  async function api(method, url, body) {
    let r;
    try { r = await fetch(url, { method, headers: H, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch (e) { throw { code: 'unavailable', message: 'Can’t reach the server. Check your internet connection.' }; }
    let j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) {
      if (r.status === 401 && !/\/api\/(login|session|password)$/.test(url)) setTimeout(() => location.reload(), 300);
      throw { code: CODES[r.status] || 'unavailable', status: r.status, message: (j && j.error) || 'Something went wrong.' };
    }
    return j;
  }
  const session = api('GET', '/api/session').catch(e => ({ user: null, offline: true, error: e.message }));
  let users = new Map();
  async function loadUsers() { const j = await api('GET', '/api/users'); users = new Map(j.users.map(u => [u.id, u])); return j.users; }

  /* local copy of each collection the page watches, kept live by server events */
  const cols = new Map(), colL = new Map(), docL = new Map();
  const meta = { fromCache: false, hasPendingWrites: false };
  const clone = d => d == null ? undefined : JSON.parse(JSON.stringify(d));
  const dsnap = (id, d) => ({ id, exists: d != null, data: () => clone(d), metadata: meta });
  const csnap = c => { const docs = [...(cols.get(c) || new Map())].map(([id, d]) => dsnap(id, d)); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta }; };
  const emitCol = c => (colL.get(c) || new Set()).forEach(fn => fn(csnap(c)));
  function apply(c, id, data) {
    if (!cols.has(c)) cols.set(c, new Map());
    const m = cols.get(c); if (data == null) m.delete(id); else m.set(id, data);
    emitCol(c); (docL.get(c + '/' + id) || new Set()).forEach(fn => fn(dsnap(id, data)));
  }
  async function fetchCol(c) { const j = await api('GET', '/api/col?path=' + encodeURIComponent(c)); cols.set(c, new Map(j.docs.map(d => [d.id, d.data]))); emitCol(c); }
  let es = null, opened = false;
  function events() {
    if (es) return;
    es = new EventSource('/api/events');
    es.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'doc') apply(m.col, m.id, m.data);
      else if (m.type === 'users') loadUsers().then(() => window.dispatchEvent(new Event('pb-users'))).catch(() => {});
      else if (m.type === 'signout') location.reload();
    };
    es.onopen = () => { if (opened) for (const c of colL.keys()) fetchCol(c).catch(() => {}); opened = true; window.dispatchEvent(new Event('pb-online')); };
    es.onerror = () => window.dispatchEvent(new Event('pb-offline'));
  }
  const rid = () => { const a = new Uint8Array(15); crypto.getRandomValues(a); return Array.from(a, b => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join(''); };
  function docRef(path) {
    const i = path.lastIndexOf('/'), c = path.slice(0, i), id = path.slice(i + 1), u = '/api/doc?path=' + encodeURIComponent(path);
    return {
      id, path,
      get: async () => { const j = await api('GET', u); return dsnap(id, j.exists ? j.data : null); },
      set: async data => { await api('PUT', u, { data }); apply(c, id, clone(data)); },
      update: async data => { const j = await api('PATCH', u, { data }); apply(c, id, j.data); },
      delete: async () => { await api('DELETE', u); apply(c, id, null); },
      onSnapshot(next, err) {
        if (!docL.has(path)) docL.set(path, new Set()); docL.get(path).add(next); events();
        this.get().then(next, e => err && err(e)); return () => docL.get(path).delete(next);
      },
      collection: sub => colRef(path + '/' + sub),
    };
  }
  function colRef(c) {
    return {
      path: c,
      doc: id => docRef(c + '/' + (id || rid())),
      add: async data => { const r = docRef(c + '/' + rid()); await r.set(data); return r; },
      onSnapshot(next, err) {
        if (!colL.has(c)) colL.set(c, new Set()); colL.get(c).add(next); events();
        fetchCol(c).catch(e => err && err(e)); return () => colL.get(c).delete(next);
      },
    };
  }
  const db = { doc: docRef, collection: colRef };
  const me = async () => (await session).user;
  const user = {
    id: async () => (await me())?.id || null,
    isOwner: async () => (await me())?.role === 'ceo',
    canEdit: async () => (await me())?.role === 'ceo',
    can: async n => n === 'data.write' ? ['ceo', 'officer'].includes((await me())?.role) : null,
    me: async () => { const u = await me(); return { id: u?.id, name: u?.name || '' }; },
    profiles: async ids => { if (!users.size) await loadUsers().catch(() => {}); return Object.fromEntries(ids.map(i => [i, { name: users.get(i)?.name || '' }])); },
  };
  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data]), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
      return { status: 'saved' };
    },
  };
  window.claude = { use: async name => { const s = await session; if (!s.user) return null; return { db, user, downloads }[name] || null; } };
  window.PB_SELF = {
    session, loadUsers, users: () => users,
    login: (username, password) => api('POST', '/api/login', { username, password }),
    logout: () => api('POST', '/api/logout', {}),
    changePassword: (current, next) => api('POST', '/api/password', { current, next }),
    createUser: body => api('POST', '/api/users', body),
    updateUser: (id, body) => api('PATCH', '/api/users/' + encodeURIComponent(id), body),
  };
})();
