/* ============================================================
   物业管理台账 · Cloudflare Workers 版
   - 前端：public/index.html（原 PHP 版单页，零改动接口路径）
   - 后端：本文件，等价移植 api.php 的 16 个 action
   - 数据库：Cloudflare D1（SQLite，免费额度）
   - 图片：Cloudflare R2（收款码原图，免费额度）
   ============================================================ */

const PBKDF2_ITER = 60000;
const SESSION_TTL = 30 * 24 * 3600;      // 30 天
const MAX_INPUT = 8 * 1024 * 1024;

const ALL_FEATS = ['bills', 'reports', 'leases', 'rooms', 'tenants', 'properties', 'settings'];

const META = {
  properties: {
    table: 'properties',
    cols: ['name', 'type', 'address', 'managementContact', 'utilityContact', 'note', 'createdAt'],
    int: ['type'], num: [], bool: [],
  },
  rooms: {
    table: 'rooms',
    cols: ['propertyId', 'name', 'area', 'defaultRent', 'note', 'isArchived', 'createdAt'],
    int: ['propertyId'], num: ['area', 'defaultRent'], bool: ['isArchived'],
  },
  tenants: {
    table: 'tenants',
    cols: ['name', 'phone', 'idCard', 'note', 'createdAt'],
    int: [], num: [], bool: [],
  },
  leases: {
    table: 'leases',
    cols: ['roomId', 'tenantId', 'startDate', 'endDate', 'rentAmount', 'houseDeposit', 'utilityDeposit',
      'paymentDay', 'paymentCycle', 'escMode', 'escValue', 'note', 'status', 'createdAt'],
    int: ['roomId', 'tenantId', 'paymentDay', 'paymentCycle', 'escMode', 'status'],
    num: ['rentAmount', 'houseDeposit', 'utilityDeposit', 'escValue'], bool: [],
  },
  bills: {
    table: 'bills',
    cols: ['leaseId', 'roomId', 'tenantId', 'periodStart', 'periodEnd', 'dueDate', 'rentAmount',
      'totalAmount', 'paidAmount', 'status', 'paidAt', 'note', 'isManual', 'createdAt'],
    int: ['leaseId', 'roomId', 'tenantId', 'status'],
    num: ['rentAmount', 'totalAmount', 'paidAmount'], bool: ['isManual'],
  },
  billItems: {
    table: 'bill_items',
    cols: ['billId', 'name', 'amount', 'remark'],
    int: ['billId'], num: ['amount'], bool: [],
  },
  payments: {
    table: 'payments',
    cols: ['billId', 'amount', 'paidAt', 'method', 'note', 'createdAt'],
    int: ['billId', 'method'], num: ['amount'], bool: [],
  },
  knowledge: {
    table: 'knowledge',
    cols: ['title', 'content', 'category', 'leaseId', 'createdAt', 'updatedAt'],
    int: ['category', 'leaseId'], num: [], bool: [],
  },
  users: {
    table: 'users',
    cols: ['userName', 'displayName', 'isAdmin', 'isActive', 'passwordHash', 'features', 'lastLoginAt', 'createdAt'],
    int: [], num: [], bool: ['isAdmin', 'isActive'],
  },
};

/* ---------------- 基础工具 ---------------- */
class Fail extends Error {}

const enc = new TextEncoder();

function jsonResp(data, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(JSON.stringify(data), { status: init.status || 200, headers });
}
const ok = (data = null) => jsonResp({ ok: true, data });
const bad = (msg, status = 200) => jsonResp({ ok: false, error: msg }, { status });

function b64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}
function unb64(str) {
  const bin = atob(str);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function b64url(bytes) {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function randHex(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return false;
  let r = 0;
  for (let i = 0; i < x.length; i++) r |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return r === 0;
}
function nowStr() {                    // yyyy-MM-dd HH:mm（东八区，与原 PHP 版展示一致）
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}
function localIso() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace('Z', '+08:00').replace(/\.\d{3}/, '');
}

/* ---------------- 密码（PBKDF2-SHA256，格式与 HTML 版完全一致） ---------------- */
async function pbkdf2(password, saltBytes, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' }, key, 256);
  return new Uint8Array(bits);
}
async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const bits = await pbkdf2(password, salt, PBKDF2_ITER);
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${b64(bits)}`;
}
function isLegacyHash(stored) { return /^(pbkdf2|sha256js)\$/.test(String(stored || '')); }
function isBcryptHash(stored) { return /^\$2[aby]\$/.test(String(stored || '')); }

async function verifyPassword(password, stored) {
  stored = String(stored || '');
  const m = /^(pbkdf2|sha256js)\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored);
  if (m) {
    let salt, want;
    try { salt = unb64(m[3]); want = unb64(m[4]); } catch (e) { return false; }
    if (!want.length) return false;
    const iter = Math.max(1, parseInt(m[2], 10) || PBKDF2_ITER);
    const got = await pbkdf2(password, salt, iter);
    return safeEqual(b64(got), b64(want));
  }
  return false;    // bcrypt（PHP 版）不支持，登录时单独提示
}

/* ---------------- 会话（签名 Cookie，无需服务端 session 表） ---------------- */
function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
async function hmac(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}
async function makeSessionCookie(env, request, userId) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  const payload = `${userId}.${exp}`;
  const sig = await hmac(env, payload);
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `PLSESSID=${payload}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}${secure}`;
}
const CLEAR_COOKIE = 'PLSESSID=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

async function sessionUserId(env, request) {
  const v = getCookie(request, 'PLSESSID');
  if (!v) return 0;
  const i = v.lastIndexOf('.');
  if (i < 0) return 0;
  const payload = v.slice(0, i), sig = v.slice(i + 1);
  if (!safeEqual(sig, await hmac(env, payload))) return 0;
  const [uid, exp] = payload.split('.');
  if (!uid || !exp || Number(exp) * 1000 < Date.now()) return 0;
  return parseInt(uid, 10) || 0;
}

/* ---------------- 类型转换 ---------------- */
function typeMap(meta) {
  const t = {};
  for (const c of meta.int) t[c] = 'int';
  for (const c of meta.num) t[c] = 'num';
  for (const c of meta.bool) t[c] = 'bool';
  return t;
}
function castWrite(v, type) {
  if (v === null || v === undefined) return null;
  if (type === 'int') return Math.trunc(Number(v) || 0);
  if (type === 'num') return Number(v) || 0;
  if (type === 'bool') return v ? 1 : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function rowOut(meta, row, stripHash = false) {
  const t = typeMap(meta);
  const o = { id: Math.trunc(Number(row.id) || 0) };
  for (const c of meta.cols) {
    if (stripHash && c === 'passwordHash') continue;
    const v = row[c] === undefined ? null : row[c];
    if (v === null) { o[c] = null; continue; }
    const ty = t[c] || 'str';
    if (ty === 'int') o[c] = Math.trunc(Number(v) || 0);
    else if (ty === 'num') o[c] = Number(v) || 0;
    else if (ty === 'bool') o[c] = Number(v) !== 0;
    else o[c] = v;
  }
  return o;
}

/* ---------------- 数据访问 ---------------- */
function metaOf(store) {
  const m = META[store];
  if (!m) throw new Fail('未知数据表：' + store);
  return m;
}
const RICH_ALLOWED_TAGS = new Set(['P','BR','B','STRONG','I','EM','U','S','STRIKE','OL','UL','LI','BLOCKQUOTE','H1','H2','H3','A','CODE','PRE','SPAN','DIV','HR']);
function sanitizeRichHtmlServer(html) {
  let s = String(html == null ? '' : html);
  if (!s) return s;
  // 1) 注释与 script / style 整块删除（连内容一起）
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<script\b[^>]*\/?>/gi, '');
  s = s.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '').replace(/<style\b[^>]*\/?>/gi, '');
  // 2) 任意标签上的事件属性（含无引号形式）全部移除
  s = s.replace(/\s+on[a-z0-9_\-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // 3) 危险协议：href / xlink:href 上的 javascript|vbscript|data:text|application，src 上的 javascript|vbscript —— 整个属性移除
  s = s.replace(/(\s+(?:href|xlink:href)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, p1, v) => {
    const raw = v.replace(/^["']|["']$/g, '').trim();
    return /^\s*(javascript:|vbscript:|data:\s*(text|application)\s*\/)/i.test(raw) ? '' : m;
  });
  s = s.replace(/(\s+src\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, p1, v) => {
    const raw = v.replace(/^["']|["']$/g, '').trim();
    return /^\s*(javascript:|vbscript:)/i.test(raw) ? '' : m;
  });
  // 4) 白名单之外的标签剥壳（保留内容），迭代处理嵌套
  let prev = null;
  while (prev !== s) {
    prev = s;
    s = s.replace(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:\s|"[^"]*"|'[^']*')*)>/g, (m, name) => {
      return RICH_ALLOWED_TAGS.has(name.toUpperCase()) ? m : '';
    });
  }
  return s;
}


function putValues(meta, rec, forUpdate) {
  // 经验库内容字段：入库前服务端清洗（与前端 DOMParser 清洗构成双保险）
  if (meta.table === 'knowledge' && rec && rec.content != null) {
    rec.content = sanitizeRichHtmlServer(rec.content);
  }
  const t = typeMap(meta);
  let cols = meta.cols;
  if (meta.table === 'users' && forUpdate) cols = cols.filter(c => c !== 'passwordHash');
  const vals = cols.map(c => {
    const v = Object.prototype.hasOwnProperty.call(rec, c) ? rec[c] : null;
    return castWrite(v, t[c] || 'str');
  });
  return { cols, vals };
}
async function putRecord(env, meta, rec) {
  const id = Math.trunc(Number(rec.id) || 0);
  const { cols, vals } = putValues(meta, rec, id > 0);
  if (id > 0) {
    const sql = `UPDATE ${meta.table} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`;
    await env.DB.prepare(sql).bind(...vals, id).run();
    return id;
  }
  const sql = `INSERT INTO ${meta.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  const res = await env.DB.prepare(sql).bind(...vals).run();
  return Math.trunc(Number(res.meta.last_row_id) || 0);
}
async function insertWithId(env, meta, rec) {
  const { cols, vals } = putValues(meta, rec, false);
  const id = Math.trunc(Number(rec.id) || 0);
  if (id > 0) {
    const sql = `INSERT INTO ${meta.table} (id,${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    await env.DB.prepare(sql).bind(id, ...vals).run();
    return id;
  }
  const sql = `INSERT INTO ${meta.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  const res = await env.DB.prepare(sql).bind(...vals).run();
  return Math.trunc(Number(res.meta.last_row_id) || 0);
}
function kvDecode(raw) {
  if (raw === null || raw === undefined) return null;
  raw = String(raw);
  try { return JSON.parse(raw); }
  catch (e) { return raw === 'null' ? null : raw; }
}
async function kvRead(env, key) {
  const r = await env.DB.prepare('SELECT value FROM kv WHERE key = ? LIMIT 1').bind(String(key)).first();
  if (!r) return { found: false, value: null };
  return { found: true, value: kvDecode(r.value) };
}
async function kvWrite(env, key, value) {
  const raw = JSON.stringify(value === undefined ? null : value);
  await env.DB.prepare('INSERT INTO kv (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(String(key), raw).run();
}

/* ---------------- 登录限流 ---------------- */
async function loginAllowed(env, ip) {
  const r = await env.DB.prepare('SELECT cnt, first_at FROM login_fails WHERE ip = ?').bind(ip).first();
  if (!r) return true;
  if (Date.now() / 1000 - Number(r.first_at) > 600) return true;
  return Number(r.cnt) < 10;
}
async function loginFail(env, ip) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO login_fails (ip,cnt,first_at) VALUES (?,1,?)
     ON CONFLICT(ip) DO UPDATE SET
       cnt = CASE WHEN ? - first_at > 600 THEN 1 ELSE cnt + 1 END,
       first_at = CASE WHEN ? - first_at > 600 THEN ? ELSE first_at END`)
    .bind(ip, now, now, now, now).run();
}
async function loginClear(env, ip) {
  await env.DB.prepare('DELETE FROM login_fails WHERE ip = ?').bind(ip).run();
}

/* ---------------- 用户 ---------------- */
async function currentUser(env, request) {
  const uid = await sessionUserId(env, request);
  if (!uid) return null;
  return await env.DB.prepare('SELECT * FROM users WHERE id = ? AND isActive <> 0 LIMIT 1').bind(uid).first();
}
function sessionObj(row) {
  return {
    userId: Number(row.id),
    userName: row.userName,
    displayName: row.displayName,
    isAdmin: Number(row.isAdmin) !== 0,
    features: normFeaturesArr(row.features),
  };
}
function normFeaturesArr(csv) {
  const set = String(csv || '').split(',').map(s => s.trim()).filter(Boolean);
  return ALL_FEATS.filter(k => set.includes(k));
}
function normFeaturesCsv(csv) { return normFeaturesArr(csv).join(','); }

/* ---------------- 快照导入导出 ---------------- */
async function buildSnapshot(env) {
  const snap = { app: 'property-ledger-html', version: '1.4', exportedAt: localIso(), data: {} };
  for (const [store, m] of Object.entries(META)) {
    const rows = (await env.DB.prepare(`SELECT * FROM ${m.table} ORDER BY id`).all()).results || [];
    snap.data[store] = rows.map(r => rowOut(m, r, false));
  }
  const settings = {};
  const kvRows = (await env.DB.prepare('SELECT key,value FROM kv').all()).results || [];
  for (const r of kvRows) settings[r.key] = kvDecode(r.value);
  snap.data.settings = settings;
  return snap;
}

async function doImport(env, snap, currentUserId) {
  const d = snap && typeof snap === 'object' ? snap.data : null;
  if (!d || !Array.isArray(d.users) || d.users.length === 0 || !Array.isArray(d.properties))
    throw new Fail('这不是有效的台账备份文件。');

  const resetUsers = [];
  let tempPassword = null;

  // 预先把不可校验的密码哈希统一重置为同一个随机临时密码（仅 PHP 版 bcrypt 会遇到）
  const users = (d.users || []).map(u => ({ ...u }));
  for (const u of users) {
    if (!u.passwordHash || String(u.passwordHash).trim() === '') {
      u.passwordHash = await hashPassword('admin123');   // 与 PHP 版一致：空哈希重置为 admin123
      resetUsers.push(u.userName || ('#' + u.id));
      if (!tempPassword) tempPassword = 'admin123';
    } else if (isBcryptHash(u.passwordHash)) {
      if (!tempPassword) {
        tempPassword = randHex(5);                      // 10 位随机临时密码
      }
      u.passwordHash = await hashPassword(tempPassword);
      resetUsers.push(u.userName || ('#' + u.id));
    }
  }

  const stmts = [];
  for (const m of Object.values(META)) {
    stmts.push(env.DB.prepare(`DELETE FROM ${m.table}`));
  }
  stmts.push(env.DB.prepare('DELETE FROM kv'));

  const counts = {};
  for (const [store, m] of Object.entries(META)) {
    const rows = Array.isArray(d[store]) ? d[store] : [];
    const list = store === 'users' ? users : rows;
    for (const rec of list) {
      if (!rec || typeof rec !== 'object') continue;
      const { cols, vals } = putValues(m, rec, false);
      const id = Math.trunc(Number(rec.id) || 0);
      if (id > 0) {
        stmts.push(env.DB.prepare(
          `INSERT INTO ${m.table} (id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`)
          .bind(id, ...vals));
      } else {
        stmts.push(env.DB.prepare(
          `INSERT INTO ${m.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
          .bind(...vals));
      }
    }
    counts[store] = list.length;
  }

  if (d.settings && typeof d.settings === 'object') {
    for (const [k, v] of Object.entries(d.settings)) {
      stmts.push(env.DB.prepare(
        'INSERT INTO kv (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(String(k), JSON.stringify(v === undefined ? null : v)));
    }
  }

  // D1 batch 为单事务，失败整体回滚
  await env.DB.batch(stmts);

  return { counts, resetUsers, tempPassword };
}

/* ---------------- 主处理 ---------------- */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/qr/' || path.startsWith('/qr/')) return await serveQr(env, request, path);
      if (path === '/api.php' || path === '/api') return await handleApi(request, env, url);
      if (!env.SESSION_SECRET) return bad('部署未完成：缺少 SESSION_SECRET 环境变量。', 500);
      return await serveStatic(request, env);
    } catch (e) {
      console.error('[property-ledger] UNCAUGHT', e && e.stack || e);
      return bad('服务器内部错误，请稍后重试。', 500);
    }
  },
};

async function serveStatic(request, env) {
  if (!env.ASSETS) return new Response('Not Found', { status: 404 });
  const res = await env.ASSETS.fetch(request);
  const h = new Headers(res.headers);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'SAMEORIGIN');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  return new Response(res.body, { status: res.status, headers: h });
}

async function serveQr(env, request, path) {
  const key = decodeURIComponent(path.replace(/^\/qr\//, ''));
  if (!/^pay_qrcode\.(png|jpg|jpeg|webp|gif)$/i.test(key)) return new Response('Not Found', { status: 404 });
  const obj = await env.BUCKET.get(key);
  if (!obj) return new Response('Not Found', { status: 404 });
  return new Response(obj.body, {
    headers: {
      'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/png',
      'Cache-Control': 'public, max-age=86400',
      'ETag': obj.httpEtag || '',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function handleApi(request, env, url) {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Max-Age': '86400' } });
  if (method !== 'GET' && method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, error: '方法不被允许' }), {
      status: 405, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Allow': 'GET, POST, OPTIONS' },
    });
  }

  const action = url.searchParams.get('action') || '';
  let raw = '';
  if (method === 'POST') raw = await request.text();
  if (raw.length > MAX_INPUT) return bad('请求体过大', 413);
  let input = {};
  if (raw) {
    try { input = JSON.parse(raw); } catch (e) { input = {}; }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  const inObj = input;

  try {
    if (!env.SESSION_SECRET) return bad('部署未完成：缺少 SESSION_SECRET 环境变量。', 500);

    switch (action) {
      case 'login': {
        const u = String(inObj.userName || '').trim();
        const p = String(inObj.password || '');
        if (!u || !p) return bad('请输入登录名和密码。');
        const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
        if (!(await loginAllowed(env, ip))) return bad('登录尝试过于频繁，请稍后再试。');
        const row = await env.DB.prepare('SELECT * FROM users WHERE LOWER(userName) = LOWER(?) LIMIT 1').bind(u).first();
        if (!row || !Number(row.isActive)) { await loginFail(env, ip); return bad('账号不存在或已停用。'); }
        if (isBcryptHash(row.passwordHash)) {
          return bad('该账号密码来自 PHP 版（bcrypt），Cloudflare 版无法校验，请让管理员在「设置」中重建账号。');
        }
        if (!(await verifyPassword(p, row.passwordHash))) { await loginFail(env, ip); return bad('密码错误，请重试。'); }
        await loginClear(env, ip);
        if (isLegacyHash(row.passwordHash) && String(row.passwordHash).startsWith('sha256js$')) {
          await env.DB.prepare('UPDATE users SET passwordHash = ? WHERE id = ?')
            .bind(await hashPassword(p), Number(row.id)).run();
        }
        await env.DB.prepare('UPDATE users SET lastLoginAt = ? WHERE id = ?').bind(nowStr(), Number(row.id)).run();
        const s = sessionObj(row);
        return jsonResp({ ok: true, data: s }, { headers: { 'Set-Cookie': await makeSessionCookie(env, request, Number(row.id)) } });
      }

      case 'logout':
        return jsonResp({ ok: true, data: null }, { headers: { 'Set-Cookie': CLEAR_COOKIE } });

      case 'session': {
        const row = await currentUser(env, request);
        return ok(row ? sessionObj(row) : null);
      }

      case 'list': {
        await requireLogin(env, request);
        const store = String(inObj.store || '');
        if (store === 'kv') {
          const rows = (await env.DB.prepare('SELECT key,value FROM kv').all()).results || [];
          return ok(rows.map(r => ({ key: r.key, value: kvDecode(r.value) })));
        }
        const m = metaOf(store);
        const rows = (await env.DB.prepare(`SELECT * FROM ${m.table} ORDER BY id`).all()).results || [];
        const strip = m.table === 'users';
        return ok(rows.map(r => rowOut(m, r, strip)));
      }

      case 'get': {
        await requireLogin(env, request);
        const m = metaOf(String(inObj.store || ''));
        const id = Math.trunc(Number(inObj.id) || 0);
        const row = await env.DB.prepare(`SELECT * FROM ${m.table} WHERE id = ? LIMIT 1`).bind(id).first();
        return ok(row ? rowOut(m, row, m.table === 'users') : null);
      }

      case 'put': {
        const store = String(inObj.store || '');
        if (store === 'users') await requireAdmin(env, request); else await requireLogin(env, request);
        if (store === 'kv') {
          const rec = inObj.record;
          if (!rec || typeof rec !== 'object' || !('key' in rec)) return bad('kv 记录须包含 key。');
          await kvWrite(env, rec.key, rec.value === undefined ? null : rec.value);
          return ok(rec.key);
        }
        const rec = inObj.record;
        if (!rec || typeof rec !== 'object') return bad('缺少记录数据。');
        return ok(await putRecord(env, metaOf(store), rec));
      }

      case 'delete': {
        const store = String(inObj.store || '');
        if (store === 'users') await requireAdmin(env, request); else await requireLogin(env, request);
        if (store === 'kv') {
          await env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(String(inObj.id || '')).run();
          return ok(null);
        }
        const m = metaOf(store);
        await env.DB.prepare(`DELETE FROM ${m.table} WHERE id = ?`).bind(Math.trunc(Number(inObj.id) || 0)).run();
        return ok(null);
      }

      case 'clear': {
        const store = String(inObj.store || '');
        if (store === 'users' || store === 'kv') await requireAdmin(env, request); else await requireLogin(env, request);
        if (store === 'kv') { await env.DB.prepare('DELETE FROM kv').run(); return ok(null); }
        const m = metaOf(store);
        await env.DB.prepare(`DELETE FROM ${m.table}`).run();
        return ok(null);
      }

      case 'kv_get': {
        await requireLogin(env, request);
        return ok(await kvRead(env, String(inObj.key || '')));
      }

      case 'kv_set': {
        await requireLogin(env, request);
        await kvWrite(env, String(inObj.key || ''), inObj.value === undefined ? null : inObj.value);
        return ok(null);
      }

      case 'bulk_put': {
        const store = String(inObj.store || '');
        if (store === 'users') await requireAdmin(env, request); else await requireLogin(env, request);
        const recs = Array.isArray(inObj.records) ? inObj.records : [];
        let n = 0;
        if (store === 'kv') {
          for (const r of recs) {
            if (r && typeof r === 'object' && 'key' in r) { await kvWrite(env, r.key, r.value); n++; }
          }
          return ok(n);
        }
        const m = metaOf(store);
        for (const r of recs) {
          if (r && typeof r === 'object') { await putRecord(env, m, r); n++; }
        }
        return ok(n);
      }

      case 'clear_all': {
        await requireAdmin(env, request);
        for (const m of Object.values(META)) await env.DB.prepare(`DELETE FROM ${m.table}`).run();
        await env.DB.prepare('DELETE FROM kv').run();
        return ok(null);
      }

      case 'export': {
        await requireAdmin(env, request);
        return ok(await buildSnapshot(env));
      }

      case 'import': {
        await requireAdmin(env, request);
        const counts = await doImport(env, inObj.snapshot, null);
        return ok(counts);
      }

      case 'change_password': {
        const me = await requireLogin(env, request);
        const oldP = String(inObj.oldPassword || ''), newP = String(inObj.newPassword || '');
        if (!oldP || !newP) return bad('请填写原密码与新密码。');
        if (newP.length < 6) return bad('新密码至少 6 位。');
        if (isBcryptHash(me.passwordHash)) return bad('当前账号密码为 PHP bcrypt 格式，无法在此修改，请联系管理员重建。');
        if (!(await verifyPassword(oldP, me.passwordHash))) return bad('原密码不正确。');
        await env.DB.prepare('UPDATE users SET passwordHash = ? WHERE id = ?')
          .bind(await hashPassword(newP), Number(me.id)).run();
        return ok(null);
      }

      case 'user_create': {
        await requireAdmin(env, request);
        const u = String(inObj.userName || '').trim();
        let disp = String(inObj.displayName || '').trim();
        if (!disp) disp = u;
        const pass = String(inObj.password || '');
        const featCsv = normFeaturesCsv(inObj.features || '');
        if (!u) return bad('请填写登录名。');
        if (/\s/u.test(u)) return bad('登录名不能包含空格。');
        if (pass.length < 6) return bad('初始密码至少 6 位。');
        const exists = await env.DB.prepare('SELECT id FROM users WHERE LOWER(userName) = LOWER(?) LIMIT 1').bind(u).first();
        if (exists) return bad('登录名已存在。');
        const res = await env.DB.prepare(
          'INSERT INTO users (userName,displayName,isAdmin,isActive,passwordHash,features,createdAt) VALUES (?,?,0,1,?,?,?)')
          .bind(u, disp, await hashPassword(pass), featCsv, nowStr()).run();
        return ok(Math.trunc(Number(res.meta.last_row_id) || 0));
      }

      case 'upload_qr': {
        await requireLogin(env, request);
        const dataUrl = String(inObj.dataUrl || '');
        const m = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
        if (!m) return bad('图片格式不支持，请上传 PNG/JPG/WEBP 图片。');
        let bytes;
        try { bytes = unb64(m[3]); } catch (e) { return bad('图片数据损坏，请重新上传。'); }
        if (bytes.length > 3 * 1024 * 1024) return bad('图片过大（超过 3MB），请压缩后再上传。');
        if (!env.BUCKET) return bad('未配置 R2 存储桶。', 500);
        const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
        const key = `pay_qrcode.${ext}`;
        await env.BUCKET.put(key, bytes, {
          httpMetadata: { contentType: m[1], cacheControl: 'public, max-age=86400' },
          customMetadata: { uploadedAt: localIso() },
        });
        const url = `/qr/${key}?v=${Date.now()}`;
        await kvWrite(env, 'pay_qrcode', url);
        return ok(url);
      }

      default:
        return bad('未知操作：' + action);
    }
  } catch (e) {
    if (e instanceof Fail) return bad(e.message);
    console.error('[property-ledger] API error', action, e && e.stack || e);
    return bad('数据库暂时不可用，请稍后重试。');
  }
}

async function requireLogin(env, request) {
  const u = await currentUser(env, request);
  if (!u) throw new Fail('未登录或会话已过期，请重新登录。');
  return u;
}
async function requireAdmin(env, request) {
  const u = await requireLogin(env, request);
  if (!Number(u.isAdmin)) throw new Fail('仅总管理员可执行此操作。');
  return u;
}