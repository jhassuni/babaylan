// Cloudflare Worker entrypoint for babaylantales.com
// Handles /api/* (D1 Auth, Roles, Invites, Backoffice CMS, Reactions, Comments, Media)
// and /media/* (R2 Image/Asset Delivery).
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
  ADMIN_EMAIL?: string;
}

interface UserRecord {
  id: string;
  handle: string;
  display_name: string;
  email: string;
  password_hash: string;
  path_slug: string;
  role: string;
  is_banned: number;
}

const VALID_PATHS = new Set(['nakhoda', 'pahlawan', 'dukun', 'pandai', 'pemburu', 'raja']);
const VALID_ROLES = new Set(['reader', 'editor', 'admin']);
const VALID_REG_MODES = new Set(['open', 'invite_only', 'closed']);

const PATH_NAMES: Record<string, string> = {
  nakhoda: 'Nakhoda',
  pahlawan: 'Pahlawan',
  dukun: 'Dukun',
  pandai: 'Pandai',
  pemburu: 'Pemburu',
  raja: 'Raja',
};

const REGION_META: Record<string, { name: string; slug: string }> = {
  'region:maharlika': { name: 'Maharlika', slug: 'maharlika' },
  'region:sea-road': { name: 'The Sea Road', slug: 'sea-road' },
  'region:suwarna-wipa': { name: 'Suwarna Wipa', slug: 'suwarna-wipa' },
  'region:nusa-kawa': { name: 'Nusa Kawa', slug: 'nusa-kawa' },
  'region:segara-raya': { name: 'Segara Raya', slug: 'segara-raya' },
  'region:maluku': { name: 'Maluku', slug: 'maluku' },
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
          is_banned INTEGER NOT NULL DEFAULT 0,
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
        `CREATE TABLE IF NOT EXISTS invites (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          email TEXT,
          role TEXT NOT NULL DEFAULT 'editor',
          created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          used_at TEXT,
          expires_at TEXT NOT NULL,
          revoked_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS site_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `INSERT OR IGNORE INTO site_settings (key, value) VALUES ('registration_mode', 'open')`,
        // World Archive & Story Publishing Tables
        `CREATE TABLE IF NOT EXISTS people (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          epithet TEXT,
          path_slug TEXT,
          era_label TEXT,
          veil_only INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL,
          lore_note TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS places (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'harbour',
          veil_only INTEGER NOT NULL DEFAULT 0,
          map_x REAL,
          map_y REAL,
          summary TEXT NOT NULL,
          first_age TEXT,
          second_age TEXT,
          folklore_note TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS dungeons (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'main',
          ilalim_layer TEXT NOT NULL DEFAULT 'Ugat',
          veil_only INTEGER NOT NULL DEFAULT 1,
          map_x REAL,
          map_y REAL,
          summary TEXT NOT NULL,
          first_age TEXT,
          second_age TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS monsters (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          pronunciation TEXT,
          epithet TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT 'spirit',
          veil_only INTEGER NOT NULL DEFAULT 1,
          mortal_rumor TEXT NOT NULL,
          spirit_etiquette TEXT NOT NULL DEFAULT '',
          heritage_credit TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'Coastal Rite',
          season TEXT,
          veil_only INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL,
          lore_note TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS quests (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          title TEXT NOT NULL,
          subtitle TEXT,
          era_label TEXT,
          novel_tie TEXT,
          excerpt TEXT NOT NULL,
          body_md TEXT,
          cover_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          published_at TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          region_id TEXT,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'Relic',
          path_slug TEXT,
          veil_only INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL,
          lore_note TEXT,
          cover_r2_key TEXT,
          model_r2_key TEXT,
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
      ];
      await db.batch(ddl.map((sql) => db.prepare(sql)));

      // Safe upgrade for existing live D1 databases created before is_banned existed
      const cols = await db.prepare(`PRAGMA table_info(users)`).all<{ name: string }>();
      if (!cols.results.some((c) => c.name === 'is_banned')) {
        await db.prepare(`ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0`).run();
      }
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

// -----------------------------------------------------------------------------
// Crypto, Slug & Cookie Utilities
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

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `entry-${randomHex(3)}`
  );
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

function buildCookie(name: string, value: string, maxAge: number, isHttps: boolean): string {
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

function jsonResponse(data: unknown, status = 200, extraCookies: string[] = []): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function isEditorOrAdmin(user: UserRecord | null): boolean {
  return Boolean(user && (user.role === 'admin' || user.role === 'editor'));
}

function isAdmin(user: UserRecord | null): boolean {
  return Boolean(user && user.role === 'admin');
}

function normalizeMediaUrl(r2Key?: string | null): string | null {
  if (!r2Key) return null;
  if (r2Key.startsWith('/media/') || r2Key.startsWith('/images/') || r2Key.startsWith('http')) {
    return r2Key;
  }
  return `/media/${r2Key}`;
}

function stripMediaPrefix(val?: string | null): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/media/')) return trimmed.slice('/media/'.length);
  return trimmed;
}

async function getRegistrationMode(db: D1Database): Promise<string> {
  const row = await db
    .prepare(`SELECT value FROM site_settings WHERE key = 'registration_mode' LIMIT 1`)
    .first<{ value: string }>();
  return row && VALID_REG_MODES.has(row.value) ? row.value : 'open';
}

async function hasAnyAdmin(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_banned = 0`)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0) > 0;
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
      `SELECT u.id, u.handle, u.display_name, u.email, u.password_hash, u.path_slug, u.role, u.is_banned
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.is_banned = 0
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
    if (
      [
        'region',
        'place',
        'dungeon',
        'spirit',
        'monster',
        'event',
        'tale',
        'quest',
        'item',
        'person',
        'novel',
        'path',
        'class',
      ].includes(prefix)
    ) {
      return prefix;
    }
  }
  return fallback;
}

async function getEntitySummary(db: D1Database, entityIds: string[], actorKey: string) {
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
// World Archive & Story Helpers (7 D1 tables)
// -----------------------------------------------------------------------------
const ARCHIVE_TABLES = new Set([
  'quests',
  'people',
  'places',
  'dungeons',
  'monsters',
  'events',
  'items',
]);

async function fetchPublishedCatalog(db: D1Database) {
  const [quests, people, places, dungeons, monsters, events, items] = await Promise.all([
    db.prepare(`SELECT * FROM quests WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM people WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM places WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM dungeons WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM monsters WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM events WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM items WHERE status = 'published' ORDER BY updated_at DESC`).all<Record<string, unknown>>(),
  ]);

  const entries: Array<Record<string, unknown>> = [];

  for (const r of quests.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'tale',
      categoryLabel: 'Chronicles',
      title: r.title,
      subtitle: r.subtitle || '',
      meta: String(r.era_label || 'Chronicle'),
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.excerpt,
      note: r.novel_tie ? `Echoes ${r.novel_tie}` : '',
      veilOnly: false,
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: `/tales/read?slug=${encodeURIComponent(String(r.slug))}`,
      hrefLabel: 'Read Chronicle →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of people.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    const pathLabel = PATH_NAMES[String(r.path_slug || '')] || String(r.path_slug || '');
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'person',
      categoryLabel: 'People',
      title: r.name,
      meta: [r.epithet, pathLabel, r.era_label].filter(Boolean).join(' · ') || 'Figure of Nusantara',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/library',
      hrefLabel: 'Homeland Shore →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of places.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'place',
      categoryLabel: 'Places',
      title: r.name,
      meta: String(r.kind || 'Landmark'),
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.folklore_note || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: 'Region Dossier →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of dungeons.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'dungeon',
      categoryLabel: 'Sanctuaries',
      title: r.name,
      meta: `Ilalim: ${r.ilalim_layer || 'Ugat'} · ${r.kind === 'secret' ? 'Hidden Sanctuary' : 'Root Threshold'}`,
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.first_age || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: 'Locate in Atlas →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of monsters.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'spirit',
      categoryLabel: 'Spirits & Beasts',
      title: r.name,
      meta: [r.epithet, r.pronunciation].filter(Boolean).join(' · ') || 'Entity',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.mortal_rumor,
      note: r.spirit_etiquette || r.heritage_credit || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: '/codex#spirits',
      hrefLabel: 'View in Codex →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of events.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'event',
      categoryLabel: 'Events',
      title: r.name,
      meta: [r.kind, r.season].filter(Boolean).join(' · ') || 'World Event',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: 'Explore Coast →',
      updatedAt: r.updated_at,
    });
  }

  for (const r of items.results) {
    const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
    const pathLabel = PATH_NAMES[String(r.path_slug || '')] || String(r.path_slug || '');
    entries.push({
      id: r.id,
      slug: r.slug,
      category: 'item',
      categoryLabel: 'Relics & Items',
      title: r.name,
      meta: [r.kind, pathLabel].filter(Boolean).join(' · ') || 'Relic',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/codex',
      hrefLabel: 'Origin Shore →',
      updatedAt: r.updated_at,
    });
  }

  return entries;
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

        // Health Check
        if (pathname === '/api/health' && request.method === 'GET') {
          const [registrationMode, hasAdmin] = await Promise.all([
            getRegistrationMode(env.DB),
            hasAnyAdmin(env.DB),
          ]);
          return jsonResponse(
            {
              ok: true,
              d1: true,
              r2: Boolean(env.MEDIA),
              authenticated: Boolean(user),
              role: user?.role ?? null,
              registrationMode,
              hasAdmin,
            },
            200,
            setCookies
          );
        }

        // Auth: Current Reader + Site Flags
        if (pathname === '/api/auth/me' && request.method === 'GET') {
          const [registrationMode, hasAdmin] = await Promise.all([
            getRegistrationMode(env.DB),
            hasAnyAdmin(env.DB),
          ]);
          if (!user) {
            return jsonResponse({ user: null, registrationMode, hasAdmin }, 200, setCookies);
          }
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse(
            { user: serializeUser(user, stats), registrationMode, hasAdmin },
            200,
            setCookies
          );
        }

        // Invites: Check Code Validity (Public)
        if (pathname === '/api/invites/check' && request.method === 'GET') {
          const code = (url.searchParams.get('code') || '').trim();
          if (!code) return jsonResponse({ ok: false, valid: false }, 400);
          const inv = await env.DB.prepare(
            `SELECT id, role, email, expires_at, used_at, revoked_at
             FROM invites WHERE code = ? LIMIT 1`
          )
            .bind(code)
            .first<{
              id: string;
              role: string;
              email: string | null;
              expires_at: string;
              used_at: string | null;
              revoked_at: string | null;
            }>();
          if (!inv || inv.used_at || inv.revoked_at || new Date(inv.expires_at.replace(' ', 'T') + 'Z') < new Date()) {
            return jsonResponse({ ok: true, valid: false });
          }
          return jsonResponse({
            ok: true,
            valid: true,
            role: inv.role,
            emailHint: inv.email || null,
            expiresAt: inv.expires_at,
          });
        }

        // Invites: Redeem Code for Existing Signed-In Account
        if (pathname === '/api/invites/accept' && request.method === 'POST') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in first to redeem an invite.' }, 401);
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const code = (body.code || '').trim();
          if (!code) return jsonResponse({ ok: false, error: 'Invite code required.' }, 400);

          const inv = await env.DB.prepare(
            `SELECT id, role, email, expires_at, used_at, revoked_at
             FROM invites WHERE code = ? LIMIT 1`
          )
            .bind(code)
            .first<{
              id: string;
              role: string;
              email: string | null;
              expires_at: string;
              used_at: string | null;
              revoked_at: string | null;
            }>();

          if (!inv || inv.used_at || inv.revoked_at || new Date(inv.expires_at.replace(' ', 'T') + 'Z') < new Date()) {
            return jsonResponse({ ok: false, error: 'This invite code is invalid or expired.' }, 400);
          }
          if (inv.email && inv.email.toLowerCase() !== user.email.toLowerCase()) {
            return jsonResponse({ ok: false, error: 'This invite is reserved for a different email address.' }, 403);
          }

          const nextRole = user.role === 'admin' ? 'admin' : inv.role;
          await env.DB.batch([
            env.DB.prepare(`UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ?`).bind(
              nextRole,
              user.id
            ),
            env.DB.prepare(`UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE id = ?`).bind(
              user.id,
              inv.id
            ),
          ]);
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse({ ok: true, user: serializeUser({ ...user, role: nextRole }, stats) }, 200, setCookies);
        }

        // Auth: Register (Respects registration_mode + optional inviteCode + env.ADMIN_EMAIL)
        if (pathname === '/api/auth/register' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const name = (body.name || '').trim();
          const email = (body.email || '').trim().toLowerCase();
          const password = body.password || '';
          const path = VALID_PATHS.has(body.path) ? body.path : 'nakhoda';
          const inviteCode = (body.inviteCode || '').trim();

          if (name.length < 2 || name.length > 40) {
            return jsonResponse({ ok: false, error: 'Display name must be 2–40 characters.' }, 400);
          }
          if (!email || !email.includes('@') || email.length > 120) {
            return jsonResponse({ ok: false, error: 'Please provide a valid email address.' }, 400);
          }
          if (password.length < 6 || password.length > 128) {
            return jsonResponse({ ok: false, error: 'Passphrase must be at least 6 characters.' }, 400);
          }

          let inviteRow: {
            id: string;
            role: string;
            email: string | null;
            expires_at: string;
            used_at: string | null;
            revoked_at: string | null;
          } | null = null;

          if (inviteCode) {
            inviteRow = await env.DB.prepare(
              `SELECT id, role, email, expires_at, used_at, revoked_at FROM invites WHERE code = ? LIMIT 1`
            )
              .bind(inviteCode)
              .first();
            if (
              !inviteRow ||
              inviteRow.used_at ||
              inviteRow.revoked_at ||
              new Date(inviteRow.expires_at.replace(' ', 'T') + 'Z') < new Date()
            ) {
              return jsonResponse({ ok: false, error: 'Invite code is invalid or expired.' }, 400);
            }
            if (inviteRow.email && inviteRow.email.toLowerCase() !== email) {
              return jsonResponse(
                { ok: false, error: `This invite is locked to ${inviteRow.email}.` },
                403
              );
            }
          }

          const regMode = await getRegistrationMode(env.DB);
          const isEnvAdmin =
            Boolean(env.ADMIN_EMAIL) && env.ADMIN_EMAIL!.trim().toLowerCase() === email;

          if (!inviteRow && !isEnvAdmin) {
            if (regMode === 'closed') {
              return jsonResponse(
                { ok: false, error: 'New registrations are currently closed by the Sanctuary Admin.' },
                403
              );
            }
            if (regMode === 'invite_only') {
              return jsonResponse(
                { ok: false, error: 'Registration currently requires an invite code.' },
                403
              );
            }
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

          const baseHandle = slugify(name).slice(0, 24) || 'wayfarer';
          const handle = `${baseHandle}-${randomHex(3)}`;
          const userId = `usr_${randomHex(10)}`;
          const passwordHash = await hashPassword(password);
          const assignedRole = isEnvAdmin ? 'admin' : inviteRow ? inviteRow.role : 'reader';

          const stmts: D1PreparedStatement[] = [
            env.DB.prepare(
              `INSERT INTO users (id, handle, display_name, email, password_hash, path_slug, role, is_banned)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
            ).bind(userId, handle, name, email, passwordHash, path, assignedRole),
          ];
          if (inviteRow) {
            stmts.push(
              env.DB.prepare(`UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE id = ?`).bind(
                userId,
                inviteRow.id
              )
            );
          }
          await env.DB.batch(stmts);

          const sessionCookie = await createSessionCookie(env.DB, userId, isHttps);
          setCookies.push(sessionCookie);

          const created: UserRecord = {
            id: userId,
            handle,
            display_name: name,
            email,
            password_hash: '',
            path_slug: path,
            role: assignedRole,
            is_banned: 0,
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
            `SELECT id, handle, display_name, email, password_hash, path_slug, role, is_banned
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
          if (found.is_banned) {
            return jsonResponse(
              { ok: false, error: 'This account has been suspended by the Sanctuary Admin.' },
              403
            );
          }

          // Auto-promote if ADMIN_EMAIL env var matches
          if (
            env.ADMIN_EMAIL &&
            env.ADMIN_EMAIL.trim().toLowerCase() === found.email.toLowerCase() &&
            found.role !== 'admin'
          ) {
            found.role = 'admin';
            await env.DB.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`).bind(found.id).run();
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

        // Public Live Catalog (Published Stories + People + Places + Dungeons + Monsters + Events + Items)
        if (pathname === '/api/catalog' && request.method === 'GET') {
          const entries = await fetchPublishedCatalog(env.DB);
          return jsonResponse({ ok: true, entries }, 200, setCookies);
        }

        // Public Story Reader by Slug (D1-published Chronicles)
        if (pathname.startsWith('/api/stories/') && request.method === 'GET') {
          const slug = decodeURIComponent(pathname.slice('/api/stories/'.length)).trim();
          if (!slug) return jsonResponse({ ok: false, error: 'Slug required' }, 400);
          const row = await env.DB.prepare(`SELECT * FROM quests WHERE slug = ? LIMIT 1`)
            .bind(slug)
            .first<Record<string, unknown>>();
          if (!row || (row.status !== 'published' && !isEditorOrAdmin(user))) {
            return jsonResponse({ ok: false, error: 'Chronicle not found.' }, 404);
          }
          const reg = REGION_META[String(row.region_id || '')] || { name: 'Nusantara', slug: 'all' };
          return jsonResponse(
            {
              ok: true,
              story: {
                id: row.id,
                slug: row.slug,
                title: row.title,
                subtitle: row.subtitle || '',
                eraLabel: row.era_label || 'Chronicle of Nusantara',
                novelTie: row.novel_tie || '',
                regionName: reg.name,
                regionSlug: reg.slug,
                excerpt: row.excerpt,
                bodyMd: row.body_md || '',
                coverUrl: normalizeMediaUrl(row.cover_r2_key as string | null),
                status: row.status,
                publishedAt: row.published_at || row.updated_at,
              },
            },
            200,
            setCookies
          );
        }

        // Social: Batch Summary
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

        // Social: Toggle Reaction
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

        // Social: Get Comments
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
            return jsonResponse({ ok: false, error: 'Comment must be 1–2000 characters.' }, 400);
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

        // Social: Delete Comment (Owner, Editor, or Admin)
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
          if (existing.user_id !== user.id && !isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Not permitted to delete this comment.' }, 403);
          }

          await env.DB.prepare(`UPDATE comments SET deleted_at = datetime('now') WHERE id = ?`)
            .bind(commentId)
            .run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Media: Upload Image / 3D Asset to R2 (LOCKED to Admin & Editor)
        if (pathname === '/api/media/upload' && request.method === 'POST') {
          if (!env.MEDIA) {
            return jsonResponse({ ok: false, error: 'R2 bucket MEDIA is not bound.' }, 503);
          }
          if (!isEditorOrAdmin(user)) {
            return jsonResponse(
              { ok: false, error: 'Media upload is restricted to Admins & Invited Lorekeepers.' },
              403
            );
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
            customMetadata: { entityType, entityId, uploadedBy: user!.id },
          });

          const mediaId = `med_${randomHex(10)}`;
          await env.DB.prepare(
            `INSERT INTO media_assets (id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(mediaId, entityType, entityId, r2Key, file.type, file.size, altText || null, user!.id)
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

        // Media: List Assets (Public Read for Library Thumbnail Hydration)
        if (pathname === '/api/media' && request.method === 'GET') {
          const entityId = (url.searchParams.get('entityId') || '').trim();
          const query = entityId
            ? env.DB.prepare(
                `SELECT id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, created_at
                 FROM media_assets WHERE entity_id = ? ORDER BY created_at DESC LIMIT 80`
              ).bind(entityId)
            : env.DB.prepare(
                `SELECT id, entity_type, entity_id, r2_key, content_type, size_bytes, alt_text, created_at
                 FROM media_assets ORDER BY created_at DESC LIMIT 80`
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

        // Media: Delete Asset (LOCKED to Admin & Editor)
        if (pathname.startsWith('/api/media/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Restricted to Admins & Editors.' }, 403);
          }
          const mediaId = decodeURIComponent(pathname.slice('/api/media/'.length));
          const existing = await env.DB.prepare(`SELECT id, r2_key FROM media_assets WHERE id = ? LIMIT 1`)
            .bind(mediaId)
            .first<{ id: string; r2_key: string }>();
          if (!existing) return jsonResponse({ ok: false, error: 'Media asset not found.' }, 404);
          if (env.MEDIA) await env.MEDIA.delete(existing.r2_key);
          await env.DB.prepare(`DELETE FROM media_assets WHERE id = ?`).bind(mediaId).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // =====================================================================
        // BACKOFFICE ADMIN & EDITOR ENDPOINTS (/api/admin/*)
        // =====================================================================

        // One-Time First Admin Bootstrap (Permanently locks once 1 admin exists)
        if (pathname === '/api/admin/claim' && request.method === 'POST') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in first to claim Admin.' }, 401);
          const alreadyHasAdmin = await hasAnyAdmin(env.DB);
          if (alreadyHasAdmin) {
            return jsonResponse(
              { ok: false, error: 'An Admin already exists. Ask the Admin for an invite link.' },
              403
            );
          }
          await env.DB.prepare(`UPDATE users SET role = 'admin', updated_at = datetime('now') WHERE id = ?`)
            .bind(user.id)
            .run();
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse(
            { ok: true, user: serializeUser({ ...user, role: 'admin' }, stats) },
            200,
            setCookies
          );
        }

        // Backoffice Overview (Editor or Admin)
        if (pathname === '/api/admin/overview' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Backoffice access requires Editor or Admin role.' }, 403);
          }
          const [
            qCnt,
            peoCnt,
            plaCnt,
            dunCnt,
            monCnt,
            evCnt,
            itCnt,
            usrCnt,
            cmtCnt,
            medCnt,
            regMode,
          ] = await Promise.all([
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM quests`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM people`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM places`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM dungeons`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM monsters`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM events`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM items`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comments WHERE deleted_at IS NULL`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM media_assets`).first<{ cnt: number }>(),
            getRegistrationMode(env.DB),
          ]);

          return jsonResponse(
            {
              ok: true,
              registrationMode: regMode,
              r2Configured: Boolean(env.MEDIA),
              counts: {
                quests: Number(qCnt?.cnt ?? 0),
                people: Number(peoCnt?.cnt ?? 0),
                places: Number(plaCnt?.cnt ?? 0),
                dungeons: Number(dunCnt?.cnt ?? 0),
                monsters: Number(monCnt?.cnt ?? 0),
                events: Number(evCnt?.cnt ?? 0),
                items: Number(itCnt?.cnt ?? 0),
                users: Number(usrCnt?.cnt ?? 0),
                comments: Number(cmtCnt?.cnt ?? 0),
                media: Number(medCnt?.cnt ?? 0),
              },
            },
            200,
            setCookies
          );
        }

        // Backoffice: List Entries by Table (includes Drafts & Published)
        if (pathname === '/api/admin/entries' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Editor or Admin access required.' }, 403);
          }
          const table = (url.searchParams.get('type') || 'quests').trim();
          if (!ARCHIVE_TABLES.has(table)) {
            return jsonResponse({ ok: false, error: 'Unknown archive type.' }, 400);
          }
          const rows = await env.DB.prepare(`SELECT * FROM ${table} ORDER BY updated_at DESC LIMIT 200`).all<
            Record<string, unknown>
          >();
          return jsonResponse(
            {
              ok: true,
              type: table,
              entries: rows.results.map((r) => ({
                ...r,
                coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
              })),
            },
            200,
            setCookies
          );
        }

        // Backoffice: Create or Update Entry in Any of the 7 World Tables
        if (pathname === '/api/admin/entries' && request.method === 'POST') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Editor or Admin access required.' }, 403);
          }
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const table = String(body.type || '').trim();
          if (!ARCHIVE_TABLES.has(table)) {
            return jsonResponse({ ok: false, error: 'Unknown archive type.' }, 400);
          }

          const status = body.status === 'draft' ? 'draft' : 'published';
          const regionId = String(body.regionId || 'region:maharlika').trim() || null;
          const veilOnly = body.veilOnly ? 1 : 0;
          const coverKey = stripMediaPrefix(String(body.coverR2Key || ''));

          if (table === 'quests') {
            const title = String(body.title || '').trim();
            const excerpt = String(body.excerpt || '').trim();
            if (!title || !excerpt) {
              return jsonResponse({ ok: false, error: 'Title and Excerpt are required.' }, 400);
            }
            const slug = slugify(String(body.slug || title));
            const id = String(body.id || `tale:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO quests (id, slug, region_id, title, subtitle, era_label, novel_tie, excerpt, body_md, cover_r2_key, status, published_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN datetime('now') ELSE NULL END, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, title=excluded.title, subtitle=excluded.subtitle,
                 era_label=excluded.era_label, novel_tie=excluded.novel_tie, excerpt=excluded.excerpt,
                 body_md=excluded.body_md, cover_r2_key=excluded.cover_r2_key, status=excluded.status,
                 published_at=COALESCE(quests.published_at, excluded.published_at), updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                title,
                String(body.subtitle || '').trim() || null,
                String(body.eraLabel || 'Age of the Waking Drums').trim(),
                String(body.novelTie || '').trim() || null,
                excerpt,
                String(body.bodyMd || '').trim(),
                coverKey,
                status,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          const name = String(body.name || '').trim();
          const summary = String(body.summary || '').trim();
          if (!name || !summary) {
            return jsonResponse({ ok: false, error: 'Name and Summary are required.' }, 400);
          }
          const slug = slugify(String(body.slug || name));

          if (table === 'people') {
            const id = String(body.id || `person:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO people (id, slug, region_id, name, epithet, path_slug, era_label, veil_only, summary, lore_note, cover_r2_key, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, epithet=excluded.epithet,
                 path_slug=excluded.path_slug, era_label=excluded.era_label, veil_only=excluded.veil_only,
                 summary=excluded.summary, lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key,
                 status=excluded.status, updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                name,
                String(body.epithet || '').trim() || null,
                String(body.pathSlug || '').trim() || null,
                String(body.eraLabel || 'Age of the Waking Drums').trim() || null,
                veilOnly,
                summary,
                String(body.loreNote || '').trim() || null,
                coverKey,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'places') {
            const id = String(body.id || `place:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO places (id, slug, region_id, name, kind, veil_only, summary, first_age, second_age, folklore_note, cover_r2_key, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 veil_only=excluded.veil_only, summary=excluded.summary, first_age=excluded.first_age,
                 second_age=excluded.second_age, folklore_note=excluded.folklore_note,
                 cover_r2_key=excluded.cover_r2_key, status=excluded.status, updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                name,
                String(body.kind || 'harbour').trim(),
                veilOnly,
                summary,
                String(body.firstAge || '').trim() || null,
                String(body.secondAge || '').trim() || null,
                String(body.loreNote || '').trim() || null,
                coverKey,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'dungeons') {
            const id = String(body.id || `dungeon:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO dungeons (id, slug, region_id, name, kind, ilalim_layer, veil_only, summary, first_age, second_age, cover_r2_key, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 ilalim_layer=excluded.ilalim_layer, veil_only=excluded.veil_only, summary=excluded.summary,
                 first_age=excluded.first_age, second_age=excluded.second_age, cover_r2_key=excluded.cover_r2_key,
                 status=excluded.status, updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                name,
                String(body.kind || 'main').trim(),
                String(body.ilalimLayer || 'Ugat').trim(),
                veilOnly,
                summary,
                String(body.firstAge || '').trim() || null,
                String(body.secondAge || '').trim() || null,
                coverKey,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'monsters') {
            const id = String(body.id || `spirit:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO monsters (id, slug, region_id, name, pronunciation, epithet, kind, veil_only, mortal_rumor, spirit_etiquette, heritage_credit, cover_r2_key, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, pronunciation=excluded.pronunciation,
                 epithet=excluded.epithet, kind=excluded.kind, veil_only=excluded.veil_only,
                 mortal_rumor=excluded.mortal_rumor, spirit_etiquette=excluded.spirit_etiquette,
                 heritage_credit=excluded.heritage_credit, cover_r2_key=excluded.cover_r2_key,
                 status=excluded.status, updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                name,
                String(body.pronunciation || '').trim() || null,
                String(body.epithet || 'Spirit of Nusantara').trim(),
                String(body.kind || 'spirit').trim(),
                veilOnly,
                summary,
                String(body.loreNote || '').trim(),
                String(body.heritageCredit || '').trim() || null,
                coverKey,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'events') {
            const id = String(body.id || `event:${slug}`).trim();
            await env.DB.prepare(
              `INSERT INTO events (id, slug, region_id, name, kind, season, veil_only, summary, lore_note, cover_r2_key, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 season=excluded.season, veil_only=excluded.veil_only, summary=excluded.summary,
                 lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key, status=excluded.status,
                 updated_at=datetime('now')`
            )
              .bind(
                id,
                slug,
                regionId,
                name,
                String(body.kind || 'Coastal Rite').trim(),
                String(body.season || '').trim() || null,
                veilOnly,
                summary,
                String(body.loreNote || '').trim() || null,
                coverKey,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          // items
          const id = String(body.id || `item:${slug}`).trim();
          await env.DB.prepare(
            `INSERT INTO items (id, slug, region_id, name, kind, path_slug, veil_only, summary, lore_note, cover_r2_key, status, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
               slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
               path_slug=excluded.path_slug, veil_only=excluded.veil_only, summary=excluded.summary,
               lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key, status=excluded.status,
               updated_at=datetime('now')`
          )
            .bind(
              id,
              slug,
              regionId,
              name,
              String(body.kind || 'Relic').trim(),
              String(body.pathSlug || '').trim() || null,
              veilOnly,
              summary,
              String(body.loreNote || '').trim() || null,
              coverKey,
              status
            )
            .run();
          return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
        }

        // Backoffice: Delete Entry
        if (pathname.startsWith('/api/admin/entries/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Editor or Admin access required.' }, 403);
          }
          const rest = pathname.slice('/api/admin/entries/'.length);
          const slash = rest.indexOf('/');
          if (slash === -1) return jsonResponse({ ok: false, error: 'Expected /entries/:type/:id' }, 400);
          const table = rest.slice(0, slash);
          const id = decodeURIComponent(rest.slice(slash + 1));
          if (!ARCHIVE_TABLES.has(table) || !id) {
            return jsonResponse({ ok: false, error: 'Invalid archive type or id.' }, 400);
          }
          await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Backoffice: Recent Comments Stream (Editor or Admin)
        if (pathname === '/api/admin/comments' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Editor or Admin access required.' }, 403);
          }
          const rows = await env.DB.prepare(
            `SELECT c.id, c.entity_type, c.entity_id, c.body, c.created_at, u.display_name, u.email, u.path_slug
             FROM comments c
             JOIN users u ON u.id = c.user_id
             WHERE c.deleted_at IS NULL
             ORDER BY c.created_at DESC
             LIMIT 60`
          ).all<{
            id: string;
            entity_type: string;
            entity_id: string;
            body: string;
            created_at: string;
            display_name: string;
            email: string;
            path_slug: string;
          }>();
          return jsonResponse({ ok: true, comments: rows.results }, 200, setCookies);
        }

        // Backoffice: Invites List & Create (ADMIN ONLY)
        if (pathname === '/api/admin/invites' && request.method === 'GET') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const rows = await env.DB.prepare(
            `SELECT id, code, email, role, used_by, used_at, expires_at, revoked_at, created_at
             FROM invites ORDER BY created_at DESC LIMIT 60`
          ).all();
          return jsonResponse({ ok: true, invites: rows.results }, 200, setCookies);
        }

        if (pathname === '/api/admin/invites' && request.method === 'POST') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const role = VALID_ROLES.has(String(body.role)) ? String(body.role) : 'editor';
          const email = String(body.email || '').trim().toLowerCase() || null;
          const days = Math.min(30, Math.max(1, Number(body.expiresDays || 7)));
          const id = `inv_${randomHex(8)}`;
          const code = `BBL-${randomHex(4).toUpperCase()}-${randomHex(4).toUpperCase()}`;
          const expiresIso = new Date(Date.now() + days * 86400 * 1000)
            .toISOString()
            .replace('T', ' ')
            .slice(0, 19);

          await env.DB.prepare(
            `INSERT INTO invites (id, code, email, role, created_by, expires_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
            .bind(id, code, email, role, user!.id, expiresIso)
            .run();

          return jsonResponse(
            {
              ok: true,
              invite: {
                id,
                code,
                email,
                role,
                expires_at: expiresIso,
                url: `/admin?invite=${encodeURIComponent(code)}`,
              },
            },
            201,
            setCookies
          );
        }

        if (pathname.startsWith('/api/admin/invites/') && request.method === 'DELETE') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const invId = decodeURIComponent(pathname.slice('/api/admin/invites/'.length));
          await env.DB.prepare(`UPDATE invites SET revoked_at = datetime('now') WHERE id = ?`)
            .bind(invId)
            .run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Backoffice: Users List & Role/Ban Control (ADMIN ONLY)
        if (pathname === '/api/admin/users' && request.method === 'GET') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const rows = await env.DB.prepare(
            `SELECT u.id, u.handle, u.display_name, u.email, u.path_slug, u.role, u.is_banned, u.created_at,
                    (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id AND c.deleted_at IS NULL) AS comment_count,
                    (SELECT COUNT(*) FROM reactions r WHERE r.user_id = u.id) AS reaction_count
             FROM users u
             ORDER BY u.created_at DESC
             LIMIT 200`
          ).all();
          return jsonResponse({ ok: true, users: rows.results }, 200, setCookies);
        }

        if (pathname.startsWith('/api/admin/users/') && request.method === 'PATCH') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const targetId = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

          const target = await env.DB.prepare(`SELECT id, role, is_banned FROM users WHERE id = ? LIMIT 1`)
            .bind(targetId)
            .first<{ id: string; role: string; is_banned: number }>();
          if (!target) return jsonResponse({ ok: false, error: 'User not found.' }, 404);

          const nextRole =
            body.role && VALID_ROLES.has(String(body.role)) ? String(body.role) : target.role;
          const nextBanned =
            typeof body.isBanned === 'boolean' ? (body.isBanned ? 1 : 0) : target.is_banned;

          // Prevent demoting or banning the last remaining active Admin
          if (target.role === 'admin' && (nextRole !== 'admin' || nextBanned === 1)) {
            const adminCount = await env.DB.prepare(
              `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_banned = 0`
            ).first<{ cnt: number }>();
            if (Number(adminCount?.cnt ?? 0) <= 1) {
              return jsonResponse(
                { ok: false, error: 'Cannot demote or suspend the last remaining Admin.' },
                400
              );
            }
          }

          const stmts: D1PreparedStatement[] = [
            env.DB.prepare(
              `UPDATE users SET role = ?, is_banned = ?, updated_at = datetime('now') WHERE id = ?`
            ).bind(nextRole, nextBanned, targetId),
          ];
          if (nextBanned === 1) {
            stmts.push(env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(targetId));
          }
          await env.DB.batch(stmts);
          return jsonResponse({ ok: true, id: targetId, role: nextRole, isBanned: Boolean(nextBanned) }, 200, setCookies);
        }

        // Backoffice: Site Settings (ADMIN ONLY)
        if (pathname === '/api/admin/settings' && request.method === 'PUT') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const mode = (body.registrationMode || '').trim();
          if (!VALID_REG_MODES.has(mode)) {
            return jsonResponse({ ok: false, error: 'Invalid registrationMode.' }, 400);
          }
          await env.DB.prepare(
            `INSERT INTO site_settings (key, value, updated_at) VALUES ('registration_mode', ?, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
          )
            .bind(mode)
            .run();
          return jsonResponse({ ok: true, registrationMode: mode }, 200, setCookies);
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
