// Cloudflare Worker entrypoint for babaylantales.com
// Handles /api/* (D1 Auth, Reactions, Comments, Media Metadata) and /media/* (R2 Image/Asset Delivery).
// All static Astro pages & bundles in ./dist are served directly from Cloudflare Edge Assets.

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean; meta: Record<string, unknown> }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

interface R2HTTPMetadata {
  contentType?: string;
  cacheControl?: string;
}

interface R2ObjectBody {
  body: ReadableStream | null;
  httpEtag?: string;
  size: number;
  httpMetadata?: R2HTTPMetadata;
  writeHttpMetadata(headers: Headers): void;
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
}

interface Fetcher {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  MEDIA?: R2Bucket;
}

interface UserRecord {
  id: string;
  handle: string;
  display_name: string;
  email: string;
  password_hash: string;
  path_slug: string;
  role: string;
}

const VALID_PATHS = new Set(['nakhoda', 'pahlawan', 'dukun', 'pandai', 'pemburu', 'raja']);
const PATH_NAMES: Record<string, string> = {
  nakhoda: 'Nakhoda',
  pahlawan: 'Pahlawan',
  dukun: 'Dukun',
  pandai: 'Pandai',
  pemburu: 'Pemburu',
  raja: 'Raja',
};

const ALLOWED_MEDIA_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'model/gltf-binary': 'glb',
};

const SESSION_COOKIE = 'babaylan_session';
const VISITOR_COOKIE = 'babaylan_vid';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const VISITOR_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

let schemaPromise: Promise<void> | null = null;

function ensureSchema(db: D1Database): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const ddl = [
        `CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          path_slug TEXT NOT NULL DEFAULT 'nakhoda',
          role TEXT NOT NULL DEFAULT 'reader',
          avatar_r2_key TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
        `CREATE TABLE IF NOT EXISTS reactions (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          actor_key TEXT NOT NULL,
          user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          reaction_type TEXT NOT NULL CHECK (reaction_type IN ('heart', 'like', 'dislike')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(entity_type, entity_id, actor_key, reaction_type)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_reactions_entity ON reactions(entity_type, entity_id)`,
        `CREATE INDEX IF NOT EXISTS idx_reactions_user ON reactions(user_id)`,
        `CREATE TABLE IF NOT EXISTS comments (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
          body TEXT NOT NULL CHECK (length(trim(body)) >= 1 AND length(body) <= 2000),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_type, entity_id, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id)`,
        `CREATE TABLE IF NOT EXISTS media_assets (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          r2_key TEXT NOT NULL UNIQUE,
          content_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          alt_text TEXT,
          uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE INDEX IF NOT EXISTS idx_media_entity ON media_assets(entity_type, entity_id)`,
      ];
      await db.batch(ddl.map((sql) => db.prepare(sql)));
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

// -----------------------------------------------------------------------------
// Crypto & Cookie Utilities (Native Web Crypto API)
// -----------------------------------------------------------------------------
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(new Uint8Array(digest));
}

async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 },
    keyMaterial,
    256
  );
  return `pbkdf2$100000$${toHex(salt)}$${toHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const salt = fromHex(parts[2]);
  const expected = fromHex(parts[3]);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    256
  );
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) {
    diff |= actual[i] ^ expected[i];
  }
  return diff === 0;
}

function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get('Cookie') || '';
  const map: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function buildCookie(
  name: string,
  value: string,
  maxAge: number,
  isHttps: boolean
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraCookies: string[] = []
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function getAuthenticatedUser(
  db: D1Database,
  cookies: Record<string, string>
): Promise<UserRecord | null> {
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.id, u.handle, u.display_name, u.email, u.password_hash, u.path_slug, u.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')
       LIMIT 1`
    )
    .bind(tokenHash)
    .first<UserRecord>();
  return row ?? null;
}

async function getUserStats(db: D1Database, userId: string) {
  const [reactRow, cmtRow] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM reactions WHERE user_id = ?`)
      .bind(userId)
      .first<{ cnt: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM comments WHERE user_id = ? AND deleted_at IS NULL`)
      .bind(userId)
      .first<{ cnt: number }>(),
  ]);
  return {
    reactions: Number(reactRow?.cnt ?? 0),
    comments: Number(cmtRow?.cnt ?? 0),
  };
}

function serializeUser(u: UserRecord, stats?: { reactions: number; comments: number }) {
  return {
    id: u.id,
    handle: u.handle,
    name: u.display_name,
    email: u.email,
    path: u.path_slug,
    role: u.role,
    stats: stats ?? { reactions: 0, comments: 0 },
  };
}

async function createSessionCookie(
  db: D1Database,
  userId: string,
  isHttps: boolean
): Promise<string> {
  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const sessionId = `ses_${randomHex(12)}`;
  const expiresIso = new Date(Date.now() + SESSION_TTL_SECONDS * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  await db
    .prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(sessionId, userId, tokenHash, expiresIso)
    .run();

  return buildCookie(SESSION_COOKIE, rawToken, SESSION_TTL_SECONDS, isHttps);
}

function inferEntityType(entityId: string, fallback = 'item'): string {
  const idx = entityId.indexOf(':');
  if (idx > 0) {
    const prefix = entityId.slice(0, idx).toLowerCase();
    if (['region', 'place', 'dungeon', 'spirit', 'monster', 'event', 'tale', 'quest', 'item', 'novel', 'path', 'class'].includes(prefix)) {
      return prefix;
    }
  }
  return fallback;
}

async function getEntitySummary(
  db: D1Database,
  entityIds: string[],
  actorKey: string
) {
  const result: Record<
    string,
    {
      counts: { heart: number; like: number; dislike: number; comments: number };
      mine: { heart: boolean; like: boolean; dislike: boolean };
    }
  > = {};

  for (const id of entityIds) {
    result[id] = {
      counts: { heart: 0, like: 0, dislike: 0, comments: 0 },
      mine: { heart: false, like: false, dislike: false },
    };
  }

  if (entityIds.length === 0) return result;

  const placeholders = entityIds.map(() => '?').join(',');

  const [reactCounts, mineRows, commentCounts] = await Promise.all([
    db
      .prepare(
        `SELECT entity_id, reaction_type, COUNT(*) AS cnt
         FROM reactions
         WHERE entity_id IN (${placeholders})
         GROUP BY entity_id, reaction_type`
      )
      .bind(...entityIds)
      .all<{ entity_id: string; reaction_type: 'heart' | 'like' | 'dislike'; cnt: number }>(),
    db
      .prepare(
        `SELECT entity_id, reaction_type
         FROM reactions
         WHERE actor_key = ? AND entity_id IN (${placeholders})`
      )
      .bind(actorKey, ...entityIds)
      .all<{ entity_id: string; reaction_type: 'heart' | 'like' | 'dislike' }>(),
    db
      .prepare(
        `SELECT entity_id, COUNT(*) AS cnt
         FROM comments
         WHERE deleted_at IS NULL AND entity_id IN (${placeholders})
         GROUP BY entity_id`
      )
      .bind(...entityIds)
      .all<{ entity_id: string; cnt: number }>(),
  ]);

  for (const row of reactCounts.results) {
    if (result[row.entity_id]) {
      result[row.entity_id].counts[row.reaction_type] = Number(row.cnt);
    }
  }
  for (const row of mineRows.results) {
    if (result[row.entity_id]) {
      result[row.entity_id].mine[row.reaction_type] = true;
    }
  }
  for (const row of commentCounts.results) {
    if (result[row.entity_id]) {
      result[row.entity_id].counts.comments = Number(row.cnt);
    }
  }

  return result;
}

// -----------------------------------------------------------------------------
// Main Fetch Handler
// -----------------------------------------------------------------------------
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const isHttps = url.protocol === 'https:';

    // 1. Public R2 Media Delivery (/media/*)
    if (pathname.startsWith('/media/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      if (!env.MEDIA) {
        return new Response('Media storage (R2) is not configured yet.', { status: 404 });
      }
      const key = decodeURIComponent(pathname.slice('/media/'.length));
      if (!key || key.includes('..')) {
        return new Response('Invalid media key', { status: 400 });
      }
      const obj = await env.MEDIA.get(key);
      if (!obj) {
        return new Response('Media asset not found', { status: 404 });
      }
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/octet-stream');
      }
      if (obj.httpEtag) headers.set('ETag', obj.httpEtag);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
    }

    // 2. Dynamic API Routes (/api/*)
    if (pathname.startsWith('/api/')) {
      try {
        if (!env.DB) {
          return jsonResponse({ error: 'D1 database binding DB is missing.' }, 500);
        }
        await ensureSchema(env.DB);

        const cookies = parseCookies(request);
        const setCookies: string[] = [];
        const user = await getAuthenticatedUser(env.DB, cookies);

        let visitorId = cookies[VISITOR_COOKIE];
        if (!visitorId) {
          visitorId = `v_${randomHex(12)}`;
          setCookies.push(buildCookie(VISITOR_COOKIE, visitorId, VISITOR_TTL_SECONDS, isHttps));
        }
        const actorKey = user ? user.id : `anon:${visitorId}`;

        // Health check
        if (pathname === '/api/health' && request.method === 'GET') {
          return jsonResponse(
            { ok: true, d1: true, r2: Boolean(env.MEDIA), authenticated: Boolean(user) },
            200,
            setCookies
          );
        }

        // Auth: Current Reader
        if (pathname === '/api/auth/me' && request.method === 'GET') {
          if (!user) return jsonResponse({ user: null }, 200, setCookies);
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse({ user: serializeUser(user, stats) }, 200, setCookies);
        }

        // Auth: Register
        if (pathname === '/api/auth/register' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const name = (body.name || '').trim();
          const email = (body.email || '').trim().toLowerCase();
          const password = body.password || '';
          const path = VALID_PATHS.has(body.path) ? body.path : 'nakhoda';

          if (name.length < 2 || name.length > 40) {
            return jsonResponse({ ok: false, error: 'Display name must be 2–40 characters.' }, 400);
          }
          if (!email || !email.includes('@') || email.length > 120) {
            return jsonResponse({ ok: false, error: 'Please provide a valid email address.' }, 400);
          }
          if (password.length < 6 || password.length > 128) {
            return jsonResponse({ ok: false, error: 'Passphrase must be at least 6 characters.' }, 400);
          }

          const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ? LIMIT 1`)
            .bind(email)
            .first<{ id: string }>();
          if (existing) {
            return jsonResponse(
              { ok: false, error: 'An account with this email is already registered.' },
              409
            );
          }

          const baseHandle =
            name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 24) || 'wayfarer';
          const handle = `${baseHandle}-${randomHex(3)}`;
          const userId = `usr_${randomHex(10)}`;
          const passwordHash = await hashPassword(password);

          await env.DB.prepare(
            `INSERT INTO users (id, handle, display_name, email, password_hash, path_slug, role)
             VALUES (?, ?, ?, ?, ?, ?, 'reader')`
          )
            .bind(userId, handle, name, email, passwordHash, path)
            .run();

          const sessionCookie = await createSessionCookie(env.DB, userId, isHttps);
          setCookies.push(sessionCookie);

          const created: UserRecord = {
            id: userId,
            handle,
            display_name: name,
            email,
            password_hash: '',
            path_slug: path,
            role: 'reader',
          };
          return jsonResponse({ ok: true, user: serializeUser(created) }, 201, setCookies);
        }

        // Auth: Sign In
        if (pathname === '/api/auth/login' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const identifier = (body.identifier || '').trim().toLowerCase();
          const password = body.password || '';

          if (!identifier || !password) {
            return jsonResponse({ ok: false, error: 'Enter your email/name and passphrase.' }, 400);
          }

          const found = await env.DB.prepare(
            `SELECT id, handle, display_name, email, password_hash, path_slug, role
             FROM users
             WHERE lower(email) = ? OR lower(display_name) = ? OR lower(handle) = ?
             LIMIT 1`
          )
            .bind(identifier, identifier, identifier)
            .first<UserRecord>();

          if (!found || !(await verifyPassword(password, found.password_hash))) {
            return jsonResponse(
              { ok: false, error: 'No matching reader account or passphrase found.' },
              401
            );
          }

          const sessionCookie = await createSessionCookie(env.DB, found.id, isHttps);
          setCookies.push(sessionCookie);
          const stats = await getUserStats(env.DB, found.id);
          return jsonResponse({ ok: true, user: serializeUser(found, stats) }, 200, setCookies);
        }

        // Auth: Sign Out
        if (pathname === '/api/auth/logout' && request.method === 'POST') {
          const token = cookies[SESSION_COOKIE];
          if (token) {
            const tokenHash = await sha256Hex(token);
            await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
          }
          setCookies.push(buildCookie(SESSION_COOKIE, '', 0, isHttps));
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Social: Batch Summary (?ids=id1,id2,...)
        if (pathname === '/api/social/summary' && request.method === 'GET') {
          const rawIds = (url.searchParams.get('ids') || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 120);
          const uniqueIds = Array.from(new Set(rawIds));
          const items = await getEntitySummary(env.DB, uniqueIds, actorKey);
          return jsonResponse({ ok: true, items }, 200, setCookies);
        }

        // Social: Toggle Reaction (Heart, Like, Dislike)
        if (pathname === '/api/social/react' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const entityId = (body.entityId || '').trim();
          const reactionType = body.reactionType as 'heart' | 'like' | 'dislike';
          const entityType = (body.entityType || inferEntityType(entityId)).trim();

          if (!entityId || entityId.length > 140) {
            return jsonResponse({ ok: false, error: 'Invalid entityId.' }, 400);
          }
          if (!['heart', 'like', 'dislike'].includes(reactionType)) {
            return jsonResponse({ ok: false, error: 'Invalid reactionType.' }, 400);
          }

          const existing = await env.DB.prepare(
            `SELECT id FROM reactions WHERE entity_id = ? AND actor_key = ? AND reaction_type = ? LIMIT 1`
          )
            .bind(entityId, actorKey, reactionType)
            .first<{ id: string }>();

          if (existing) {
            await env.DB.prepare(`DELETE FROM reactions WHERE id = ?`).bind(existing.id).run();
          } else {
            const statements: D1PreparedStatement[] = [];
            if (reactionType === 'like') {
              statements.push(
                env.DB.prepare(
                  `DELETE FROM reactions WHERE entity_id = ? AND actor_key = ? AND reaction_type = 'dislike'`
                ).bind(entityId, actorKey)
              );
            } else if (reactionType === 'dislike') {
              statements.push(
                env.DB.prepare(
                  `DELETE FROM reactions WHERE entity_id = ? AND actor_key = ? AND reaction_type = 'like'`
                ).bind(entityId, actorKey)
              );
            }
            statements.push(
              env.DB.prepare(
                `INSERT OR IGNORE INTO reactions (id, entity_type, entity_id, actor_key, user_id, reaction_type)
                 VALUES (?, ?, ?, ?, ?, ?)`
              ).bind(`rct_${randomHex(10)}`, entityType, entityId, actorKey, user?.id ?? null, reactionType)
            );
            await env.DB.batch(statements);
          }

          const summary = await getEntitySummary(env.DB, [entityId], actorKey);
          return jsonResponse({ ok: true, entityId, state: summary[entityId] }, 200, setCookies);
        }

        // Social: Get Comments for an Entity
        if (pathname === '/api/social/comments' && request.method === 'GET') {
          const entityId = (url.searchParams.get('entityId') || '').trim();
          if (!entityId) return jsonResponse({ ok: false, error: 'entityId required' }, 400);

          const rows = await env.DB.prepare(
            `SELECT c.id, c.user_id, c.body, c.created_at, u.display_name, u.path_slug
             FROM comments c
             JOIN users u ON u.id = c.user_id
             WHERE c.entity_id = ? AND c.deleted_at IS NULL
             ORDER BY c.created_at DESC
             LIMIT 100`
          )
            .bind(entityId)
            .all<{
              id: string;
              user_id: string;
              body: string;
              created_at: string;
              display_name: string;
              path_slug: string;
            }>();

          const comments = rows.results.map((r) => ({
            id: r.id,
            userId: r.user_id,
            authorName: r.display_name,
            authorPath: PATH_NAMES[r.path_slug] || 'Wayfarer',
            body: r.body,
            createdAt: r.created_at.includes('T') ? r.created_at : `${r.created_at.replace(' ', 'T')}Z`,
          }));

          return jsonResponse({ ok: true, comments }, 200, setCookies);
        }

        // Social: Post Comment (Auth Required)
        if (pathname === '/api/social/comments' && request.method === 'POST') {
          if (!user) {
            return jsonResponse({ ok: false, error: 'Please register or sign in to comment.' }, 401);
          }
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const entityId = (body.entityId || '').trim();
          const entityType = (body.entityType || inferEntityType(entityId)).trim();
          const text = (body.body || '').trim();

          if (!entityId || entityId.length > 140) {
            return jsonResponse({ ok: false, error: 'Invalid entityId.' }, 400);
          }
          if (!text || text.length > 2000) {
            return jsonResponse(
              { ok: false, error: 'Comment must be between 1 and 2000 characters.' },
              400
            );
          }

          const commentId = `cmt_${randomHex(10)}`;
          await env.DB.prepare(
            `INSERT INTO comments (id, entity_type, entity_id, user_id, body)
             VALUES (?, ?, ?, ?, ?)`
          )
            .bind(commentId, entityType, entityId, user.id, text)
            .run();

          return jsonResponse(
            {
              ok: true,
              comment: {
                id: commentId,
                userId: user.id,
                authorName: user.display_name,
                authorPath: PATH_NAMES[user.path_slug] || 'Wayfarer',
                body: text,
                createdAt: new Date().toISOString(),
              },
            },
            201,
            setCookies
          );
        }

        // Social: Delete Comment (Owner or Admin)
        if (pathname.startsWith('/api/social/comments/') && request.method === 'DELETE') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in required.' }, 401);
          const commentId = decodeURIComponent(pathname.slice('/api/social/comments/'.length));
          if (!commentId) return jsonResponse({ ok: false, error: 'Comment ID required.' }, 400);

          const existing = await env.DB.prepare(
            `SELECT id, user_id FROM comments WHERE id = ? AND deleted_at IS NULL LIMIT 1`
          )
            .bind(commentId)
            .first<{ id: string; user_id: string }>();

          if (!existing) return jsonResponse({ ok: false, error: 'Comment not found.' }, 404);
          if (existing.user_id !== user.id && user.role !== 'admin') {
            return jsonResponse({ ok: false, error: 'Not permitted to delete this comment.' }, 403);
          }

          await env.DB.prepare(`UPDATE comments SET deleted_at = datetime('now') WHERE id = ?`)
            .bind(commentId)
            .run();

          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Media: Upload Image / 3D Asset to R2
        if (pathname === '/api/media/upload' && request.method === 'POST') {
          if (!env.MEDIA) {
            return jsonResponse(
              {
                ok: false,
                error:
                  'R2 bucket MEDIA is not bound yet. Create a Cloudflare R2 bucket and uncomment r2_buckets in wrangler.jsonc.',
              },
              503
            );
          }
          if (!user) {
            return jsonResponse({ ok: false, error: 'Sign in required to upload media.' }, 401);
          }

          const form = await request.formData();
          const file = form.get('file');
          const entityType = String(form.get('entityType') || 'post').replace(/[^a-z0-9_-]/gi, '');
          const entityId = String(form.get('entityId') || 'general').slice(0, 120);
          const altText = String(form.get('altText') || '').slice(0, 300);

          if (!(file instanceof File)) {
            return jsonResponse({ ok: false, error: 'Missing file field.' }, 400);
          }

          const ext = ALLOWED_MEDIA_TYPES[file.type];
          if (!ext) {
            return jsonResponse(
              { ok: false, error: 'Unsupported file type. Allowed: JPG, PNG, WebP, AVIF, GIF, GLB.' },
              400
            );
          }

          const maxBytes = ext === 'glb' ? 25 * 1024 * 1024 : 10 * 1024 * 1024;
          if (file.size > maxBytes) {
            return jsonResponse({ ok: false, error: 'File exceeds size limit.' }, 413);
          }

          const safeSlug = entityId.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'item';
          const r2Key = `${entityType || 'post'}/${safeSlug}/${Date.now()}-${randomHex(4)}.${ext}`;

          await env.MEDIA.put(r2Key, file.stream(), {
            httpMetadata: { contentType: file.type },
            customMetadata: { entityType, entityId, uploadedBy: user.id },
          });

          const mediaId = `med_${randomHex(10)}`;
          await env.DB.prepare(
            `INSERT INTO media_assets (id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(mediaId, entityType, entityId, r2Key, file.type, file.size, altText || null, user.id)
            .run();

          return jsonResponse(
            {
              ok: true,
              asset: {
                id: mediaId,
                key: r2Key,
                url: `/media/${r2Key}`,
                contentType: file.type,
                sizeBytes: file.size,
                altText,
              },
            },
            201,
            setCookies
          );
        }

        // Media: List Uploaded Assets for an Entity
        if (pathname === '/api/media' && request.method === 'GET') {
          const entityId = (url.searchParams.get('entityId') || '').trim();
          const query = entityId
            ? env.DB.prepare(
                `SELECT id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, created_at
                 FROM media_assets WHERE entity_id = ? ORDER BY created_at DESC LIMIT 50`
              ).bind(entityId)
            : env.DB.prepare(
                `SELECT id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, created_at
                 FROM media_assets ORDER BY created_at DESC LIMIT 50`
              );
          const rows = await query.all<{
            id: string;
            entity_type: string;
            entity_id: string;
            r2_key: string;
            content_type: string;
            size_bytes: number;
            alt_text: string | null;
            created_at: string;
          }>();
          return jsonResponse(
            {
              ok: true,
              r2Configured: Boolean(env.MEDIA),
              assets: rows.results.map((r) => ({
                id: r.id,
                entityType: r.entity_type,
                entityId: r.entity_id,
                key: r.r2_key,
                url: `/media/${r.r2_key}`,
                contentType: r.content_type,
                sizeBytes: r.size_bytes,
                altText: r.alt_text,
                createdAt: r.created_at,
              })),
            },
            200,
            setCookies
          );
        }

        // Media: Delete Uploaded Asset (Owner or Admin)
        if (pathname.startsWith('/api/media/') && request.method === 'DELETE') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in required.' }, 401);
          const mediaId = decodeURIComponent(pathname.slice('/api/media/'.length));
          if (!mediaId) return jsonResponse({ ok: false, error: 'Media ID required.' }, 400);

          const existing = await env.DB.prepare(
            `SELECT id, r2_key, uploaded_by FROM media_assets WHERE id = ? LIMIT 1`
          )
            .bind(mediaId)
            .first<{ id: string; r2_key: string; uploaded_by: string | null }>();

          if (!existing) return jsonResponse({ ok: false, error: 'Media asset not found.' }, 404);
          if (existing.uploaded_by && existing.uploaded_by !== user.id && user.role !== 'admin') {
            return jsonResponse({ ok: false, error: 'Not permitted to delete this media asset.' }, 403);
          }

          if (env.MEDIA) {
            await env.MEDIA.delete(existing.r2_key);
          }
          await env.DB.prepare(`DELETE FROM media_assets WHERE id = ?`).bind(mediaId).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        return jsonResponse({ ok: false, error: 'API endpoint not found.' }, 404, setCookies);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unexpected server error';
        return jsonResponse({ ok: false, error: message }, 500);
      }
    }

    // 3. Static Assets Fallback (Astro ./dist)
    return env.ASSETS.fetch(request);
  },
};
