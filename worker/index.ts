// Cloudflare Worker entrypoint for babaylantales.com
// Handles /api/* (D1 Auth, Roles, Invites, World/Tales/Novels CMS, Taxonomies, Reactions, Comments, Media)
// and /media/* (R2 Image/Asset Delivery).
// Static Astro pages & bundles in ./dist are served from Cloudflare Edge Assets.

import { seedInitialCms } from './seed';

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

interface LinkedEntryRef {
  id: string;
  type: string;
  title: string;
  href: string;
}

const VALID_PATHS = new Set(['nakhoda', 'pahlawan', 'dukun', 'pandai', 'pemburu', 'raja']);
const VALID_ROLES = new Set(['reader', 'editor', 'admin']);
const VALID_REG_MODES = new Set(['open', 'invite_only', 'closed']);
const VALID_STATUSES = new Set(['published', 'draft', 'hidden']);

const PAGE_SETTING_KEYS = [
  'library_title',
  'library_subtitle',
  'tales_title',
  'tales_subtitle',
  'novels_title',
  'novels_subtitle',
] as const;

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
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const VISITOR_TTL_SECONDS = 60 * 60 * 24 * 365;

const WORLD_TABLES = [
  'people',
  'places',
  'dungeons',
  'monsters',
  'events',
  'items',
  'world_entries',
] as const;

const ARCHIVE_TABLES = new Set([
  'quests',
  'people',
  'places',
  'dungeons',
  'monsters',
  'events',
  'items',
  'world_entries',
]);

let schemaPromise: Promise<void> | null = null;

async function ensureColumns(
  db: D1Database,
  table: string,
  required: Array<{ name: string; ddl: string }>
): Promise<void> {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  const existing = new Set(cols.results.map((c) => c.name));
  for (const col of required) {
    if (!existing.has(col.name)) {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col.ddl}`).run();
    }
  }
}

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
        `CREATE TABLE IF NOT EXISTS taxonomies (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('category', 'tag')),
          scope TEXT NOT NULL DEFAULT 'library',
          slug TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT,
          sort_order INTEGER NOT NULL DEFAULT 100,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(kind, slug)
        )`,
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
          category_slug TEXT DEFAULT 'people',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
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
          category_slug TEXT DEFAULT 'places',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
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
          category_slug TEXT DEFAULT 'dungeons',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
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
          category_slug TEXT DEFAULT 'monsters',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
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
          category_slug TEXT DEFAULT 'events',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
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
          category_slug TEXT DEFAULT 'items',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS world_entries (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          category_slug TEXT NOT NULL,
          region_id TEXT,
          name TEXT NOT NULL,
          subtitle TEXT,
          veil_only INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL,
          lore_note TEXT,
          cover_r2_key TEXT,
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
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
          category_slug TEXT DEFAULT 'chronicle',
          tags TEXT NOT NULL DEFAULT '[]',
          linked_entries TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
          published_at TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS novels (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          volume_number INTEGER NOT NULL DEFAULT 1,
          series_label TEXT DEFAULT 'Babaylan: Blood & Spirit',
          title TEXT NOT NULL,
          subtitle TEXT,
          description TEXT NOT NULL,
          status_badge TEXT DEFAULT 'Serializing',
          cover_r2_key TEXT,
          primary_platform_name TEXT DEFAULT 'Royal Road',
          primary_platform_url TEXT,
          secondary_platform_name TEXT,
          secondary_platform_url TEXT,
          release_note TEXT,
          category_slug TEXT DEFAULT 'main-series',
          tags TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
          sort_order INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS novel_chapters (
          id TEXT PRIMARY KEY,
          novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
          chapter_number INTEGER NOT NULL DEFAULT 1,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          summary TEXT,
          body_md TEXT NOT NULL DEFAULT '',
          author_note TEXT,
          external_url TEXT,
          tags TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
          published_at TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(novel_id, slug)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_chapters_novel ON novel_chapters(novel_id, chapter_number)`,
      ];
      await db.batch(ddl.map((sql) => db.prepare(sql)));

      await ensureColumns(db, 'users', [{ name: 'is_banned', ddl: 'is_banned INTEGER NOT NULL DEFAULT 0' }]);
      for (const [tbl, defCat] of [
        ['people', "'people'"],
        ['places', "'places'"],
        ['dungeons', "'dungeons'"],
        ['monsters', "'monsters'"],
        ['events', "'events'"],
        ['items', "'items'"],
        ['quests', "'chronicle'"],
      ]) {
        await ensureColumns(db, tbl, [
          { name: 'category_slug', ddl: `category_slug TEXT DEFAULT ${defCat}` },
          { name: 'tags', ddl: `tags TEXT NOT NULL DEFAULT '[]'` },
          { name: 'linked_entries', ddl: `linked_entries TEXT NOT NULL DEFAULT '[]'` },
        ]);
      }

      await seedInitialCms(db);
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

// -----------------------------------------------------------------------------
// Helpers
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

function normalizeStatus(val: unknown): 'published' | 'draft' | 'hidden' {
  const s = String(val || '').trim().toLowerCase();
  if (VALID_STATUSES.has(s)) return s as 'published' | 'draft' | 'hidden';
  return 'published';
}

function parseJsonArray<T = unknown>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function cleanTagsInput(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const out = new Set<string>();
  for (const item of arr) {
    const s = slugify(String(item || ''));
    if (s && !s.startsWith('entry-')) out.add(s);
  }
  return Array.from(out);
}

function cleanLinkedEntriesInput(raw: unknown): LinkedEntryRef[] {
  const arr = parseJsonArray<Record<string, unknown>>(raw);
  const out: LinkedEntryRef[] = [];
  for (const x of arr) {
    const id = String(x.id || '').trim();
    const title = String(x.title || '').trim();
    if (!id || !title) continue;
    const type = String(x.type || inferEntityType(id)).trim();
    const href =
      String(x.href || '').trim() ||
      (type === 'tale' || type === 'quest'
        ? `/tales/read?slug=${encodeURIComponent(id.replace(/^tale:/, ''))}`
        : `/library#entry=${encodeURIComponent(id)}`);
    out.push({ id, type, title, href });
  }
  return out;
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

async function getPageSettings(db: D1Database): Promise<Record<string, string>> {
  const rows = await db
    .prepare(
      `SELECT key, value FROM site_settings WHERE key IN (${PAGE_SETTING_KEYS.map(() => '?').join(',')})`
    )
    .bind(...PAGE_SETTING_KEYS)
    .all<{ key: string; value: string }>();
  const out: Record<string, string> = {};
  for (const r of rows.results) out[r.key] = r.value;
  return out;
}

async function getAuthFlags(db: D1Database) {
  const [regMode, adminCnt, userCnt] = await Promise.all([
    getRegistrationMode(db),
    db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_banned = 0`).first<{ cnt: number }>(),
    db.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{ cnt: number }>(),
  ]);
  return {
    registrationMode: regMode,
    hasAdmin: Number(adminCnt?.cnt ?? 0) > 0,
    hasAnyUser: Number(userCnt?.cnt ?? 0) > 0,
  };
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
    db.prepare(`SELECT COUNT(*) AS cnt FROM reactions WHERE user_id = ?`).bind(userId).first<{ cnt: number }>(),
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
        'world',
        'novel',
        'chapter',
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
// Catalog Serialization Helpers
// -----------------------------------------------------------------------------
interface TaxonomyRow {
  id: string;
  kind: 'category' | 'tag';
  scope: string;
  slug: string;
  name: string;
  description: string | null;
  sort_order: number;
}

const BUILT_IN_LIBRARY_CATEGORY_SLUGS = new Set(['people', 'places', 'dungeons', 'monsters', 'events', 'items', 'glossary']);

function categoryTablesForScope(scope: string): string[] {
  const library = ['people', 'places', 'dungeons', 'monsters', 'events', 'items', 'world_entries'];
  const tales = ['quests'];
  const novels = ['novels', 'novel_chapters'];
  if (scope === 'library') return library;
  if (scope === 'tales') return tales;
  if (scope === 'novels') return novels;
  return [...library, ...tales, ...novels];
}

async function fetchTaxonomies(db: D1Database): Promise<{ categories: TaxonomyRow[]; tags: TaxonomyRow[] }> {
  const rows = await db
    .prepare(`SELECT id, kind, scope, slug, name, description, sort_order FROM taxonomies ORDER BY sort_order ASC, name ASC`)
    .all<TaxonomyRow>();
  return {
    categories: rows.results.filter((r) => r.kind === 'category'),
    tags: rows.results.filter((r) => r.kind === 'tag'),
  };
}

function serializeWorldRow(
  table: string,
  r: Record<string, unknown>,
  catNameMap: Map<string, string>
) {
  const reg = REGION_META[String(r.region_id || '')] || { name: 'Nusantara', slug: 'all' };
  const tags = parseJsonArray<string>(r.tags);
  const linkedEntries = parseJsonArray<LinkedEntryRef>(r.linked_entries);
  const coverUrl = normalizeMediaUrl(r.cover_r2_key as string | null);

  if (table === 'quests') {
    const catSlug = String(r.category_slug || 'chronicle');
    return {
      id: r.id,
      _table: 'quests',
      slug: r.slug,
      category: 'tale',
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Chronicle',
      title: r.title,
      subtitle: r.subtitle || '',
      meta: String(r.era_label || 'Chronicle'),
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.excerpt,
      note: '',
      bodyMd: r.body_md || '',
      veilOnly: false,
      tags,
      linkedEntries,
      coverUrl,
      href: `/tales/read?slug=${encodeURIComponent(String(r.slug))}`,
      hrefLabel: 'Read Chronicle →',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'people') {
    const catSlug = String(r.category_slug || 'people');
    const pathLabel = PATH_NAMES[String(r.path_slug || '')] || String(r.path_slug || '');
    return {
      id: r.id,
      _table: 'people',
      slug: r.slug,
      category: catSlug === 'people' ? 'person' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'People',
      title: r.name,
      meta: [r.epithet, pathLabel, r.era_label].filter(Boolean).join(' · ') || 'Figure of Nusantara',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '',
      hrefLabel: reg.slug !== 'all' ? 'Homeland Shore →' : '',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'places') {
    const catSlug = String(r.category_slug || 'places');
    return {
      id: r.id,
      _table: 'places',
      slug: r.slug,
      category: catSlug === 'places' ? 'place' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Places',
      title: r.name,
      meta: String(r.kind || 'Landmark'),
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.folklore_note || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: `Visit ${reg.name} →`,
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'dungeons') {
    const catSlug = String(r.category_slug || 'dungeons');
    return {
      id: r.id,
      _table: 'dungeons',
      slug: r.slug,
      category: catSlug === 'dungeons' ? 'dungeon' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Sanctuaries',
      title: r.name,
      meta: r.kind === 'secret' ? 'A hidden sanctuary' : 'Below the veil',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.first_age || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: 'Locate in Atlas →',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'monsters') {
    const catSlug = String(r.category_slug || 'monsters');
    return {
      id: r.id,
      _table: 'monsters',
      slug: r.slug,
      category: catSlug === 'monsters' ? 'spirit' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Spirits & Beasts',
      title: r.name,
      meta: [r.epithet, r.pronunciation].filter(Boolean).join(' · ') || 'Entity',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.mortal_rumor,
      note: r.spirit_etiquette || r.heritage_credit || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '',
      hrefLabel: reg.slug !== 'all' ? `Explore ${reg.name} →` : '',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'events') {
    const catSlug = String(r.category_slug || 'events');
    return {
      id: r.id,
      _table: 'events',
      slug: r.slug,
      category: catSlug === 'events' ? 'event' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Events',
      title: r.name,
      meta: [r.kind, r.season].filter(Boolean).join(' · ') || 'World Event',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '/atlas',
      hrefLabel: 'Explore Coast →',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  if (table === 'items') {
    const catSlug = String(r.category_slug || 'items');
    const pathLabel = PATH_NAMES[String(r.path_slug || '')] || String(r.path_slug || '');
    return {
      id: r.id,
      _table: 'items',
      slug: r.slug,
      category: catSlug === 'items' ? 'item' : catSlug,
      categorySlug: catSlug,
      categoryLabel: catNameMap.get(catSlug) || 'Relics & Items',
      title: r.name,
      meta: [r.kind, pathLabel].filter(Boolean).join(' · ') || 'Relic',
      regionId: r.region_id || '',
      regionName: reg.name,
      regionSlug: reg.slug,
      summary: r.summary,
      note: r.lore_note || '',
      veilOnly: Boolean(r.veil_only),
      tags,
      linkedEntries,
      coverUrl,
      href: reg.slug !== 'all' ? `/atlas/${reg.slug}` : '',
      hrefLabel: reg.slug !== 'all' ? 'Origin Shore →' : '',
      status: r.status || 'published',
      updatedAt: r.updated_at,
    };
  }

  // world_entries (custom library categories + glossary)
  const catSlug = String(r.category_slug || 'lore');
  const subtitle = String(r.subtitle || '');
  const hasShore = catSlug !== 'glossary' && reg.slug !== 'all';
  return {
    id: r.id,
    _table: 'world_entries',
    slug: r.slug,
    category: catSlug,
    categorySlug: catSlug,
    categoryLabel: catNameMap.get(catSlug) || catSlug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    title: r.name,
    subtitle,
    meta: subtitle,
    regionId: r.region_id || '',
    regionName: reg.name,
    regionSlug: reg.slug,
    summary: r.summary,
    note: r.lore_note || '',
    veilOnly: Boolean(r.veil_only),
    tags,
    linkedEntries,
    coverUrl,
    href: hasShore ? `/atlas/${reg.slug}` : '',
    hrefLabel: hasShore ? 'Explore Shore →' : '',
    status: r.status || 'published',
    updatedAt: r.updated_at,
  };
}

async function fetchPublicCatalog(db: D1Database, scope: string) {
  const [{ categories, tags }, pageSettings] = await Promise.all([
    fetchTaxonomies(db),
    getPageSettings(db),
  ]);
  const catNameMap = new Map(categories.map((c) => [c.slug, c.name]));

  const tablesToQuery: string[] =
    scope === 'library'
      ? [...WORLD_TABLES]
      : scope === 'tales'
        ? ['quests']
        : [...WORLD_TABLES, 'quests'];

  const results = await Promise.all(
    tablesToQuery.map(async (tbl) => {
      const q = await db
        .prepare(`SELECT * FROM ${tbl} WHERE status = 'published' ORDER BY updated_at DESC`)
        .all<Record<string, unknown>>();
      return q.results.map((row) => serializeWorldRow(tbl, row, catNameMap));
    })
  );

  const entries = results.flat();
  const filteredCats = categories.filter((c) => scope === 'all' || c.scope === scope || c.scope === 'all');
  const filteredTags = tags.filter((t) => scope === 'all' || t.scope === scope || t.scope === 'all');

  return {
    entries,
    categories: filteredCats,
    tags: filteredTags,
    pageSettings,
  };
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
          const flags = await getAuthFlags(env.DB);
          return jsonResponse(
            {
              ok: true,
              d1: true,
              r2: Boolean(env.MEDIA),
              authenticated: Boolean(user),
              role: user?.role ?? null,
              ...flags,
            },
            200,
            setCookies
          );
        }

        // Auth: Current User + Site Flags
        if (pathname === '/api/auth/me' && request.method === 'GET') {
          const flags = await getAuthFlags(env.DB);
          if (!user) {
            return jsonResponse({ user: null, ...flags }, 200, setCookies);
          }
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse({ user: serializeUser(user, stats), ...flags }, 200, setCookies);
        }

        // Invites: Check Code Validity
        if (pathname === '/api/invites/check' && request.method === 'GET') {
          const code = (url.searchParams.get('code') || '').trim();
          if (!code) return jsonResponse({ ok: false, valid: false }, 400);
          const inv = await env.DB.prepare(
            `SELECT id, role, email, expires_at, used_at, revoked_at FROM invites WHERE code = ? LIMIT 1`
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

        // Invites: Redeem Code
        if (pathname === '/api/invites/accept' && request.method === 'POST') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in first to redeem an invite.' }, 401);
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const code = (body.code || '').trim();
          if (!code) return jsonResponse({ ok: false, error: 'Invite code required.' }, 400);

          const inv = await env.DB.prepare(
            `SELECT id, role, email, expires_at, used_at, revoked_at FROM invites WHERE code = ? LIMIT 1`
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
            env.DB.prepare(`UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ?`).bind(nextRole, user.id),
            env.DB.prepare(`UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE id = ?`).bind(user.id, inv.id),
          ]);
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse({ ok: true, user: serializeUser({ ...user, role: nextRole }, stats) }, 200, setCookies);
        }

        // Auth: Register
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
              return jsonResponse({ ok: false, error: `This invite is locked to ${inviteRow.email}.` }, 403);
            }
          }

          const flags = await getAuthFlags(env.DB);
          const isEnvAdmin = Boolean(env.ADMIN_EMAIL) && env.ADMIN_EMAIL!.trim().toLowerCase() === email;

          if (!inviteRow && !isEnvAdmin && flags.hasAnyUser) {
            if (flags.registrationMode === 'closed') {
              return jsonResponse({ ok: false, error: 'New registrations are currently closed.' }, 403);
            }
            if (flags.registrationMode === 'invite_only') {
              return jsonResponse({ ok: false, error: 'Registration currently requires an invite code.' }, 403);
            }
          }

          const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ? LIMIT 1`)
            .bind(email)
            .first<{ id: string }>();
          if (existing) {
            return jsonResponse({ ok: false, error: 'An account with this email is already registered.' }, 409);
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
            return jsonResponse({ ok: false, error: 'Invalid credentials.' }, 401);
          }
          if (found.is_banned) {
            return jsonResponse({ ok: false, error: 'This account has been suspended.' }, 403);
          }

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

        // Public Live Catalog (?scope=library|tales|all)
        if (pathname === '/api/catalog' && request.method === 'GET') {
          const scope = (url.searchParams.get('scope') || 'all').trim();
          const validScope = scope === 'library' || scope === 'tales' ? scope : 'all';
          const catalog = await fetchPublicCatalog(env.DB, validScope);
          return jsonResponse({ ok: true, scope: validScope, ...catalog }, 200, setCookies);
        }

        // Public Novels Showcase & Delayed Serialized Chapters
        if (pathname === '/api/novels' && request.method === 'GET') {
          const [novelsRes, chaptersRes, taxRes, pageSettings] = await Promise.all([
            dbQueryNovels(env.DB, true),
            env.DB.prepare(
              `SELECT id, novel_id, chapter_number, slug, title, summary, external_url, published_at, tags
               FROM novel_chapters
               WHERE status = 'published'
               ORDER BY chapter_number ASC, published_at ASC`
            ).all<Record<string, unknown>>(),
            fetchTaxonomies(env.DB),
            getPageSettings(env.DB),
          ]);

          const chaptersByNovel = new Map<string, Array<Record<string, unknown>>>();
          for (const ch of chaptersRes.results) {
            const nid = String(ch.novel_id);
            const arr = chaptersByNovel.get(nid) || [];
            arr.push({
              id: ch.id,
              novelId: nid,
              chapterNumber: Number(ch.chapter_number),
              slug: ch.slug,
              title: ch.title,
              summary: ch.summary || '',
              externalUrl: ch.external_url || '',
              publishedAt: ch.published_at || '',
              tags: parseJsonArray<string>(ch.tags),
            });
            chaptersByNovel.set(nid, arr);
          }

          const novels = novelsRes.map((n) => ({
            ...n,
            chapters: chaptersByNovel.get(String(n.id)) || [],
          }));

          return jsonResponse(
            {
              ok: true,
              novels,
              categories: taxRes.categories.filter((c) => c.scope === 'novels' || c.scope === 'all'),
              tags: taxRes.tags.filter((t) => t.scope === 'novels' || t.scope === 'all'),
              pageSettings,
            },
            200,
            setCookies
          );
        }

        // Public Novel Chapter Reader (/api/novels/:novelSlug/chapters/:chapterSlug)
        const chMatch = pathname.match(/^\/api\/novels\/([^/]+)\/chapters\/([^/]+)$/);
        if (chMatch && request.method === 'GET') {
          const novelSlug = decodeURIComponent(chMatch[1]);
          const chSlug = decodeURIComponent(chMatch[2]);

          const novelRow = await env.DB.prepare(
            `SELECT * FROM novels WHERE slug = ? OR id = ? LIMIT 1`
          )
            .bind(novelSlug, novelSlug)
            .first<Record<string, unknown>>();
          if (!novelRow || (novelRow.status !== 'published' && !isEditorOrAdmin(user))) {
            return jsonResponse({ ok: false, error: 'Novel not found.' }, 404);
          }

          const chRow = await env.DB.prepare(
            `SELECT * FROM novel_chapters WHERE novel_id = ? AND slug = ? LIMIT 1`
          )
            .bind(String(novelRow.id), chSlug)
            .first<Record<string, unknown>>();
          if (!chRow || (chRow.status !== 'published' && !isEditorOrAdmin(user))) {
            return jsonResponse({ ok: false, error: 'Chapter not found.' }, 404);
          }

          const siblings = await env.DB.prepare(
            `SELECT id, chapter_number, slug, title FROM novel_chapters
             WHERE novel_id = ? AND status = 'published'
             ORDER BY chapter_number ASC, published_at ASC`
          )
            .bind(String(novelRow.id))
            .all<{ id: string; chapter_number: number; slug: string; title: string }>();

          const idx = siblings.results.findIndex((s) => s.slug === chRow.slug);
          const prevChapter = idx > 0 ? siblings.results[idx - 1] : null;
          const nextChapter = idx >= 0 && idx < siblings.results.length - 1 ? siblings.results[idx + 1] : null;

          return jsonResponse(
            {
              ok: true,
              novel: serializeNovel(novelRow),
              chapter: {
                id: chRow.id,
                novelId: chRow.novel_id,
                chapterNumber: Number(chRow.chapter_number),
                slug: chRow.slug,
                title: chRow.title,
                summary: chRow.summary || '',
                bodyMd: chRow.body_md || '',
                authorNote: chRow.author_note || '',
                externalUrl: chRow.external_url || '',
                tags: parseJsonArray<string>(chRow.tags),
                status: chRow.status,
                publishedAt: chRow.published_at || chRow.updated_at,
              },
              prevChapter,
              nextChapter,
            },
            200,
            setCookies
          );
        }

        // Public Story Reader by Slug
        if (pathname.startsWith('/api/stories/') && request.method === 'GET') {
          const slug = decodeURIComponent(pathname.slice('/api/stories/'.length)).trim();
          if (!slug) return jsonResponse({ ok: false, error: 'Slug required' }, 400);
          const row = await env.DB.prepare(`SELECT * FROM quests WHERE slug = ? OR id = ? LIMIT 1`)
            .bind(slug, `tale:${slug}`)
            .first<Record<string, unknown>>();
          if (!row || (row.status !== 'published' && !isEditorOrAdmin(user))) {
            return jsonResponse({ ok: false, error: 'Story not found.' }, 404);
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
                regionId: row.region_id || '',
                regionName: reg.name,
                regionSlug: reg.slug,
                excerpt: row.excerpt,
                bodyMd: row.body_md || '',
                coverUrl: normalizeMediaUrl(row.cover_r2_key as string | null),
                categorySlug: row.category_slug || 'chronicle',
                tags: parseJsonArray<string>(row.tags),
                linkedEntries: parseJsonArray<LinkedEntryRef>(row.linked_entries),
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
            .slice(0, 150);
          const uniqueIds = Array.from(new Set(rawIds));
          const items = await getEntitySummary(env.DB, uniqueIds, actorKey);
          return jsonResponse({ ok: true, items }, 200, setCookies);
        }

        // Social: Toggle Reaction (Guests + Users)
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

        // Social: Post Comment (Registered Users Only)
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

        // Social: Delete Comment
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

        // Media Upload (Admin / Editor Only)
        if (pathname === '/api/media/upload' && request.method === 'POST') {
          if (!env.MEDIA) {
            return jsonResponse({ ok: false, error: 'R2 bucket MEDIA is not bound.' }, 503);
          }
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Media upload requires Admin or Editor access.' }, 403);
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

        // Media List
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

        // Media Delete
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
        // ADMIN CMS ENDPOINTS (/api/admin/*)
        // =====================================================================

        // One-Time First Admin Bootstrap
        if (pathname === '/api/admin/claim' && request.method === 'POST') {
          if (!user) return jsonResponse({ ok: false, error: 'Sign in first to initialize Admin.' }, 401);
          const flags = await getAuthFlags(env.DB);
          if (flags.hasAdmin) {
            return jsonResponse({ ok: false, error: 'An Admin account already exists.' }, 403);
          }
          await env.DB.prepare(`UPDATE users SET role = 'admin', updated_at = datetime('now') WHERE id = ?`)
            .bind(user.id)
            .run();
          const stats = await getUserStats(env.DB, user.id);
          return jsonResponse({ ok: true, user: serializeUser({ ...user, role: 'admin' }, stats) }, 200, setCookies);
        }

        // Admin Overview
        if (pathname === '/api/admin/overview' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const [
            qCnt,
            peoCnt,
            plaCnt,
            dunCnt,
            monCnt,
            evCnt,
            itCnt,
            weCnt,
            novCnt,
            chCnt,
            taxCnt,
            usrCnt,
            cmtCnt,
            medCnt,
            regMode,
            pageSettings,
          ] = await Promise.all([
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM quests`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM people`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM places`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM dungeons`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM monsters`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM events`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM items`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM world_entries`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM novels`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM novel_chapters`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM taxonomies`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comments WHERE deleted_at IS NULL`).first<{ cnt: number }>(),
            env.DB.prepare(`SELECT COUNT(*) AS cnt FROM media_assets`).first<{ cnt: number }>(),
            getRegistrationMode(env.DB),
            getPageSettings(env.DB),
          ]);

          const worldTotal =
            Number(peoCnt?.cnt ?? 0) +
            Number(plaCnt?.cnt ?? 0) +
            Number(dunCnt?.cnt ?? 0) +
            Number(monCnt?.cnt ?? 0) +
            Number(evCnt?.cnt ?? 0) +
            Number(itCnt?.cnt ?? 0) +
            Number(weCnt?.cnt ?? 0);

          return jsonResponse(
            {
              ok: true,
              registrationMode: regMode,
              pageSettings,
              r2Configured: Boolean(env.MEDIA),
              counts: {
                world: worldTotal,
                quests: Number(qCnt?.cnt ?? 0),
                people: Number(peoCnt?.cnt ?? 0),
                places: Number(plaCnt?.cnt ?? 0),
                dungeons: Number(dunCnt?.cnt ?? 0),
                monsters: Number(monCnt?.cnt ?? 0),
                events: Number(evCnt?.cnt ?? 0),
                items: Number(itCnt?.cnt ?? 0),
                world_entries: Number(weCnt?.cnt ?? 0),
                novels: Number(novCnt?.cnt ?? 0),
                chapters: Number(chCnt?.cnt ?? 0),
                taxonomies: Number(taxCnt?.cnt ?? 0),
                users: Number(usrCnt?.cnt ?? 0),
                comments: Number(cmtCnt?.cnt ?? 0),
                media: Number(medCnt?.cnt ?? 0),
              },
            },
            200,
            setCookies
          );
        }

        // Admin Entries List (supports type = all_world or any ARCHIVE_TABLES)
        if (pathname === '/api/admin/entries' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const reqType = (url.searchParams.get('type') || 'quests').trim();
          const { categories } = await fetchTaxonomies(env.DB);
          const catNameMap = new Map(categories.map((c) => [c.slug, c.name]));

          if (reqType === 'all_world') {
            const results = await Promise.all(
              WORLD_TABLES.map(async (tbl) => {
                const q = await env.DB.prepare(`SELECT * FROM ${tbl} ORDER BY updated_at DESC LIMIT 200`).all<
                  Record<string, unknown>
                >();
                return q.results.map((r) => ({
                  ...r,
                  _table: tbl,
                  normalized: serializeWorldRow(tbl, r, catNameMap),
                  tags: parseJsonArray<string>(r.tags),
                  linkedEntries: parseJsonArray<LinkedEntryRef>(r.linked_entries),
                  coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
                }));
              })
            );
            return jsonResponse({ ok: true, type: 'all_world', entries: results.flat() }, 200, setCookies);
          }

          if (!ARCHIVE_TABLES.has(reqType)) {
            return jsonResponse({ ok: false, error: 'Unknown archive type.' }, 400);
          }
          const rows = await env.DB.prepare(`SELECT * FROM ${reqType} ORDER BY updated_at DESC LIMIT 250`).all<
            Record<string, unknown>
          >();
          return jsonResponse(
            {
              ok: true,
              type: reqType,
              entries: rows.results.map((r) => ({
                ...r,
                _table: reqType,
                normalized: serializeWorldRow(reqType, r, catNameMap),
                tags: parseJsonArray<string>(r.tags),
                linkedEntries: parseJsonArray<LinkedEntryRef>(r.linked_entries),
                coverUrl: normalizeMediaUrl(r.cover_r2_key as string | null),
              })),
            },
            200,
            setCookies
          );
        }

        // Admin Entries Save (Create or Update any of the 8 CMS entry tables)
        if (pathname === '/api/admin/entries' && request.method === 'POST') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const table = String(body.type || '').trim();
          if (!ARCHIVE_TABLES.has(table)) {
            return jsonResponse({ ok: false, error: 'Unknown archive type.' }, 400);
          }

          const status = normalizeStatus(body.status);
          const rawRegion = String(body.regionId ?? 'region:maharlika').trim();
          const regionId = !rawRegion || rawRegion === 'all' ? null : rawRegion;
          const veilOnly = body.veilOnly ? 1 : 0;
          const coverKey = stripMediaPrefix(String(body.coverR2Key || ''));
          const tagsJson = JSON.stringify(cleanTagsInput(body.tags));
          const linkedJson = JSON.stringify(cleanLinkedEntriesInput(body.linkedEntries));

          if (table === 'quests') {
            const title = String(body.title || '').trim();
            const excerpt = String(body.excerpt || '').trim();
            if (!title || !excerpt) {
              return jsonResponse({ ok: false, error: 'Title and Excerpt are required.' }, 400);
            }
            const slug = slugify(String(body.slug || title));
            const id = String(body.id || `tale:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'chronicle').trim() || 'chronicle';
            await env.DB.prepare(
              `INSERT INTO quests (id, slug, region_id, title, subtitle, era_label, novel_tie, excerpt, body_md, cover_r2_key, category_slug, tags, linked_entries, status, published_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN datetime('now') ELSE NULL END, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, title=excluded.title, subtitle=excluded.subtitle,
                 era_label=excluded.era_label, novel_tie=excluded.novel_tie, excerpt=excluded.excerpt,
                 body_md=excluded.body_md, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
                 status=excluded.status, published_at=COALESCE(quests.published_at, excluded.published_at), updated_at=datetime('now')`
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
                catSlug,
                tagsJson,
                linkedJson,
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
            const catSlug = String(body.categorySlug || 'people').trim() || 'people';
            await env.DB.prepare(
              `INSERT INTO people (id, slug, region_id, name, epithet, path_slug, era_label, veil_only, summary, lore_note, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, epithet=excluded.epithet,
                 path_slug=excluded.path_slug, era_label=excluded.era_label, veil_only=excluded.veil_only,
                 summary=excluded.summary, lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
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
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'places') {
            const id = String(body.id || `place:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'places').trim() || 'places';
            await env.DB.prepare(
              `INSERT INTO places (id, slug, region_id, name, kind, veil_only, summary, first_age, second_age, folklore_note, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 veil_only=excluded.veil_only, summary=excluded.summary, first_age=excluded.first_age,
                 second_age=excluded.second_age, folklore_note=excluded.folklore_note, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
                 status=excluded.status, updated_at=datetime('now')`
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
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'dungeons') {
            const id = String(body.id || `dungeon:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'dungeons').trim() || 'dungeons';
            await env.DB.prepare(
              `INSERT INTO dungeons (id, slug, region_id, name, kind, ilalim_layer, veil_only, summary, first_age, second_age, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 ilalim_layer=excluded.ilalim_layer, veil_only=excluded.veil_only, summary=excluded.summary,
                 first_age=excluded.first_age, second_age=excluded.second_age, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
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
                String(body.firstAge || body.loreNote || '').trim() || null,
                String(body.secondAge || '').trim() || null,
                coverKey,
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'monsters') {
            const id = String(body.id || `spirit:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'monsters').trim() || 'monsters';
            await env.DB.prepare(
              `INSERT INTO monsters (id, slug, region_id, name, pronunciation, epithet, kind, veil_only, mortal_rumor, spirit_etiquette, heritage_credit, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, pronunciation=excluded.pronunciation,
                 epithet=excluded.epithet, kind=excluded.kind, veil_only=excluded.veil_only,
                 mortal_rumor=excluded.mortal_rumor, spirit_etiquette=excluded.spirit_etiquette,
                 heritage_credit=excluded.heritage_credit, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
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
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'events') {
            const id = String(body.id || `event:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'events').trim() || 'events';
            await env.DB.prepare(
              `INSERT INTO events (id, slug, region_id, name, kind, season, veil_only, summary, lore_note, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 season=excluded.season, veil_only=excluded.veil_only, summary=excluded.summary,
                 lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
                 status=excluded.status, updated_at=datetime('now')`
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
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          if (table === 'items') {
            const id = String(body.id || `item:${slug}`).trim();
            const catSlug = String(body.categorySlug || 'items').trim() || 'items';
            await env.DB.prepare(
              `INSERT INTO items (id, slug, region_id, name, kind, path_slug, veil_only, summary, lore_note, cover_r2_key, category_slug, tags, linked_entries, status, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 slug=excluded.slug, region_id=excluded.region_id, name=excluded.name, kind=excluded.kind,
                 path_slug=excluded.path_slug, veil_only=excluded.veil_only, summary=excluded.summary,
                 lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key,
                 category_slug=excluded.category_slug, tags=excluded.tags, linked_entries=excluded.linked_entries,
                 status=excluded.status, updated_at=datetime('now')`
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
                catSlug,
                tagsJson,
                linkedJson,
                status
              )
              .run();
            return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
          }

          // world_entries (custom library categories)
          const id = String(body.id || `world:${slug}`).trim();
          const catSlug = slugify(String(body.categorySlug || 'lore'));
          await env.DB.prepare(
            `INSERT INTO world_entries (id, slug, category_slug, region_id, name, subtitle, veil_only, summary, lore_note, cover_r2_key, tags, linked_entries, status, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
               slug=excluded.slug, category_slug=excluded.category_slug, region_id=excluded.region_id,
               name=excluded.name, subtitle=excluded.subtitle, veil_only=excluded.veil_only,
               summary=excluded.summary, lore_note=excluded.lore_note, cover_r2_key=excluded.cover_r2_key,
               tags=excluded.tags, linked_entries=excluded.linked_entries, status=excluded.status, updated_at=datetime('now')`
          )
            .bind(
              id,
              slug,
              catSlug,
              regionId,
              name,
              String(body.subtitle || body.kind || '').trim() || null,
              veilOnly,
              summary,
              String(body.loreNote || '').trim() || null,
              coverKey,
              tagsJson,
              linkedJson,
              status
            )
            .run();
          return jsonResponse({ ok: true, id, slug, table }, 200, setCookies);
        }

        // Quick 1-click Hide / Publish / Draft status toggle
        const stMatch = pathname.match(/^\/api\/admin\/entries\/([^/]+)\/(.+)\/status$/);
        if (stMatch && request.method === 'PATCH') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const table = decodeURIComponent(stMatch[1]);
          const id = decodeURIComponent(stMatch[2]);
          if (!ARCHIVE_TABLES.has(table) || !id) {
            return jsonResponse({ ok: false, error: 'Invalid entry target.' }, 400);
          }
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const nextStatus = normalizeStatus(body.status);
          await env.DB.prepare(`UPDATE ${table} SET status = ?, updated_at = datetime('now') WHERE id = ?`)
            .bind(nextStatus, id)
            .run();
          return jsonResponse({ ok: true, id, table, status: nextStatus }, 200, setCookies);
        }

        // Delete World/Tale Entry
        if (pathname.startsWith('/api/admin/entries/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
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

        // =====================================================================
        // ADMIN NOVELS & CHAPTERS CRUD
        // =====================================================================
        if (pathname === '/api/admin/novels' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const novels = await dbQueryNovels(env.DB, false);
          return jsonResponse({ ok: true, novels }, 200, setCookies);
        }

        if (pathname === '/api/admin/novels' && request.method === 'POST') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
          }
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const title = String(body.title || '').trim();
          const description = String(body.description || '').trim();
          if (!title || !description) {
            return jsonResponse({ ok: false, error: 'Novel title and description are required.' }, 400);
          }
          const volumeNumber = Math.max(1, Number(body.volumeNumber || 1));
          const slug = slugify(String(body.slug || title));
          const id = String(body.id || `novel:vol-${volumeNumber}-${slug.slice(0, 18)}`).trim();
          const status = normalizeStatus(body.status);
          const coverKey = stripMediaPrefix(String(body.coverR2Key || ''));
          const tagsJson = JSON.stringify(cleanTagsInput(body.tags));

          await env.DB.prepare(
            `INSERT INTO novels
             (id, slug, volume_number, series_label, title, subtitle, description, status_badge, cover_r2_key,
              primary_platform_name, primary_platform_url, secondary_platform_name, secondary_platform_url,
              release_note, category_slug, tags, status, sort_order, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
               slug=excluded.slug, volume_number=excluded.volume_number, series_label=excluded.series_label,
               title=excluded.title, subtitle=excluded.subtitle, description=excluded.description,
               status_badge=excluded.status_badge, cover_r2_key=excluded.cover_r2_key,
               primary_platform_name=excluded.primary_platform_name, primary_platform_url=excluded.primary_platform_url,
               secondary_platform_name=excluded.secondary_platform_name, secondary_platform_url=excluded.secondary_platform_url,
               release_note=excluded.release_note, category_slug=excluded.category_slug, tags=excluded.tags,
               status=excluded.status, sort_order=excluded.sort_order, updated_at=datetime('now')`
          )
            .bind(
              id,
              slug,
              volumeNumber,
              String(body.seriesLabel || 'Babaylan: Blood & Spirit').trim(),
              title,
              String(body.subtitle || '').trim() || null,
              description,
              String(body.statusBadge || 'Serializing').trim(),
              coverKey,
              String(body.primaryPlatformName || '').trim() || null,
              String(body.primaryPlatformUrl || '').trim() || null,
              String(body.secondaryPlatformName || '').trim() || null,
              String(body.secondaryPlatformUrl || '').trim() || null,
              String(body.releaseNote || '').trim() || null,
              String(body.categorySlug || 'main-series').trim(),
              tagsJson,
              status,
              Number(body.sortOrder || volumeNumber)
            )
            .run();

          return jsonResponse({ ok: true, id, slug }, 200, setCookies);
        }

        const novStMatch = pathname.match(/^\/api\/admin\/novels\/([^/]+)\/status$/);
        if (novStMatch && request.method === 'PATCH') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const id = decodeURIComponent(novStMatch[1]);
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const nextStatus = normalizeStatus(body.status);
          await env.DB.prepare(`UPDATE novels SET status = ?, updated_at = datetime('now') WHERE id = ?`)
            .bind(nextStatus, id)
            .run();
          return jsonResponse({ ok: true, id, status: nextStatus }, 200, setCookies);
        }

        if (pathname.startsWith('/api/admin/novels/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const id = decodeURIComponent(pathname.slice('/api/admin/novels/'.length));
          await env.DB.prepare(`DELETE FROM novels WHERE id = ?`).bind(id).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Chapters CRUD
        if (pathname === '/api/admin/chapters' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const novelId = (url.searchParams.get('novelId') || '').trim();
          const q = novelId
            ? env.DB.prepare(
                `SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY chapter_number ASC, updated_at DESC`
              ).bind(novelId)
            : env.DB.prepare(`SELECT * FROM novel_chapters ORDER BY chapter_number ASC, updated_at DESC`);
          const rows = await q.all<Record<string, unknown>>();
          return jsonResponse(
            {
              ok: true,
              chapters: rows.results.map((r) => ({
                id: r.id,
                novelId: r.novel_id,
                chapterNumber: Number(r.chapter_number),
                slug: r.slug,
                title: r.title,
                summary: r.summary || '',
                bodyMd: r.body_md || '',
                authorNote: r.author_note || '',
                externalUrl: r.external_url || '',
                tags: parseJsonArray<string>(r.tags),
                status: r.status || 'published',
                publishedAt: r.published_at || '',
                updatedAt: r.updated_at,
              })),
            },
            200,
            setCookies
          );
        }

        if (pathname === '/api/admin/chapters' && request.method === 'POST') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const novelId = String(body.novelId || '').trim();
          const title = String(body.title || '').trim();
          if (!novelId || !title) {
            return jsonResponse({ ok: false, error: 'Novel and Chapter Title are required.' }, 400);
          }
          const chNum = Math.max(1, Number(body.chapterNumber || 1));
          const slug = slugify(String(body.slug || `ch-${chNum}-${title}`));
          const id = String(body.id || `ch_${randomHex(8)}`).trim();
          const status = normalizeStatus(body.status);
          const tagsJson = JSON.stringify(cleanTagsInput(body.tags));

          await env.DB.prepare(
            `INSERT INTO novel_chapters
             (id, novel_id, chapter_number, slug, title, summary, body_md, author_note, external_url, tags, status, published_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN datetime('now') ELSE NULL END, datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
               novel_id=excluded.novel_id, chapter_number=excluded.chapter_number, slug=excluded.slug,
               title=excluded.title, summary=excluded.summary, body_md=excluded.body_md,
               author_note=excluded.author_note, external_url=excluded.external_url, tags=excluded.tags,
               status=excluded.status, published_at=COALESCE(novel_chapters.published_at, excluded.published_at), updated_at=datetime('now')`
          )
            .bind(
              id,
              novelId,
              chNum,
              slug,
              title,
              String(body.summary || '').trim() || null,
              String(body.bodyMd || ''),
              String(body.authorNote || '').trim() || null,
              String(body.externalUrl || '').trim() || null,
              tagsJson,
              status,
              status
            )
            .run();
          return jsonResponse({ ok: true, id, slug, novelId }, 200, setCookies);
        }

        const chStMatch = pathname.match(/^\/api\/admin\/chapters\/([^/]+)\/status$/);
        if (chStMatch && request.method === 'PATCH') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const id = decodeURIComponent(chStMatch[1]);
          const body = (await request.json().catch(() => ({}))) as Record<string, string>;
          const nextStatus = normalizeStatus(body.status);
          await env.DB.prepare(`UPDATE novel_chapters SET status = ?, updated_at = datetime('now') WHERE id = ?`)
            .bind(nextStatus, id)
            .run();
          return jsonResponse({ ok: true, id, status: nextStatus }, 200, setCookies);
        }

        if (pathname.startsWith('/api/admin/chapters/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const id = decodeURIComponent(pathname.slice('/api/admin/chapters/'.length));
          await env.DB.prepare(`DELETE FROM novel_chapters WHERE id = ?`).bind(id).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // =====================================================================
        // TAXONOMIES (CATEGORIES & TAGS CRUD)
        // =====================================================================
        if (pathname === '/api/admin/taxonomies' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const tax = await fetchTaxonomies(env.DB);
          return jsonResponse({ ok: true, ...tax }, 200, setCookies);
        }

        if (pathname === '/api/admin/taxonomies' && request.method === 'POST') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const kind = body.kind === 'tag' ? 'tag' : 'category';
          const scope = ['library', 'tales', 'novels', 'all'].includes(String(body.scope))
            ? String(body.scope)
            : 'library';
          const name = String(body.name || '').trim();
          if (!name) return jsonResponse({ ok: false, error: 'Name is required.' }, 400);
          let slug = slugify(String(body.slug || name));
          if (!slug) return jsonResponse({ ok: false, error: 'Please give the category a name with letters or numbers.' }, 400);
          const description = String(body.description || '').trim() || null;
          const sortOrderRaw = Number(body.sortOrder);
          const sortOrder = Number.isFinite(sortOrderRaw) ? Math.round(sortOrderRaw) : 80;

          // Editing an existing category or tag (found by its id)
          const editId = String(body.id || '').trim();
          const existing = editId
            ? await env.DB.prepare(`SELECT id, kind, scope, slug FROM taxonomies WHERE id = ?`)
                .bind(editId)
                .first<{ id: string; kind: string; scope: string; slug: string }>()
            : null;

          if (existing) {
            // The built-in Library shelves keep their address so entries stay on the right shelf.
            if (existing.kind === 'category' && BUILT_IN_LIBRARY_CATEGORY_SLUGS.has(existing.slug)) {
              slug = existing.slug;
            }
            if (slug !== existing.slug) {
              const clash = await env.DB.prepare(`SELECT id FROM taxonomies WHERE kind = ? AND slug = ? AND id != ?`)
                .bind(existing.kind, slug, existing.id)
                .first();
              if (clash) {
                return jsonResponse({ ok: false, error: `Another ${existing.kind} already uses the short name "${slug}".` }, 409);
              }
            }

            const stmts: D1PreparedStatement[] = [
              env.DB.prepare(
                `UPDATE taxonomies SET scope = ?, slug = ?, name = ?, description = ?, sort_order = ? WHERE id = ?`
              ).bind(scope, slug, name, description, sortOrder, existing.id),
            ];
            // Move every entry filed under the old category to the new short name
            if (existing.kind === 'category' && slug !== existing.slug) {
              for (const table of categoryTablesForScope(existing.scope === 'all' || scope === 'all' ? 'all' : existing.scope)) {
                stmts.push(
                  env.DB.prepare(`UPDATE ${table} SET category_slug = ? WHERE category_slug = ?`).bind(slug, existing.slug)
                );
              }
            }
            await env.DB.batch(stmts);
            return jsonResponse({ ok: true, id: existing.id, slug, kind: existing.kind, scope, name, updated: true }, 200, setCookies);
          }

          const id = `tax_${kind}_${slug}`;
          await env.DB.prepare(
            `INSERT INTO taxonomies (id, kind, scope, slug, name, description, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(kind, slug) DO UPDATE SET
               scope=excluded.scope, name=excluded.name, description=excluded.description, sort_order=excluded.sort_order`
          )
            .bind(id, kind, scope, slug, name, description, sortOrder)
            .run();

          return jsonResponse({ ok: true, id, slug, kind, scope, name }, 200, setCookies);
        }

        if (pathname.startsWith('/api/admin/taxonomies/') && request.method === 'DELETE') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const id = decodeURIComponent(pathname.slice('/api/admin/taxonomies/'.length));
          const row = await env.DB.prepare(`SELECT id, kind, scope, slug, name FROM taxonomies WHERE id = ?`)
            .bind(id)
            .first<{ id: string; kind: string; scope: string; slug: string; name: string }>();
          if (!row) return jsonResponse({ ok: true }, 200, setCookies);

          // A category that still holds entries can't be removed; move the entries first.
          if (row.kind === 'category') {
            let inUse = 0;
            for (const table of categoryTablesForScope(row.scope)) {
              const c = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE category_slug = ?`)
                .bind(row.slug)
                .first<{ n: number }>();
              inUse += Number(c?.n || 0);
            }
            if (inUse > 0) {
              return jsonResponse(
                {
                  ok: false,
                  error: `"${row.name}" still holds ${inUse} ${inUse === 1 ? 'entry' : 'entries'}. Move them to another category first, then remove it.`,
                  inUse,
                },
                409,
                setCookies
              );
            }
          }

          await env.DB.prepare(`DELETE FROM taxonomies WHERE id = ?`).bind(id).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Recent Comments Moderation
        if (pathname === '/api/admin/comments' && request.method === 'GET') {
          if (!isEditorOrAdmin(user)) {
            return jsonResponse({ ok: false, error: 'Admin or Editor access required.' }, 403);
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

        // Invites (Admin Only)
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
              invite: { id, code, email, role, expires_at: expiresIso, url: `/admin?invite=${encodeURIComponent(code)}` },
            },
            201,
            setCookies
          );
        }

        if (pathname.startsWith('/api/admin/invites/') && request.method === 'DELETE') {
          if (!isAdmin(user)) return jsonResponse({ ok: false, error: 'Admin access required.' }, 403);
          const invId = decodeURIComponent(pathname.slice('/api/admin/invites/'.length));
          await env.DB.prepare(`UPDATE invites SET revoked_at = datetime('now') WHERE id = ?`).bind(invId).run();
          return jsonResponse({ ok: true }, 200, setCookies);
        }

        // Users (Admin Only)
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

          const nextRole = body.role && VALID_ROLES.has(String(body.role)) ? String(body.role) : target.role;
          const nextBanned = typeof body.isBanned === 'boolean' ? (body.isBanned ? 1 : 0) : target.is_banned;

          if (target.role === 'admin' && (nextRole !== 'admin' || nextBanned === 1)) {
            const adminCount = await env.DB.prepare(
              `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_banned = 0`
            ).first<{ cnt: number }>();
            if (Number(adminCount?.cnt ?? 0) <= 1) {
              return jsonResponse({ ok: false, error: 'Cannot demote or suspend the last remaining Admin.' }, 400);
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

        // Site & Page Settings (Registration mode + Page Headers)
        if (pathname === '/api/admin/settings' && request.method === 'PUT') {
          if (!isEditorOrAdmin(user)) return jsonResponse({ ok: false, error: 'Restricted.' }, 403);
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const stmts: D1PreparedStatement[] = [];

          if (typeof body.registrationMode === 'string') {
            if (!isAdmin(user)) {
              return jsonResponse({ ok: false, error: 'Only Admins can change registration policy.' }, 403);
            }
            const mode = body.registrationMode.trim();
            if (!VALID_REG_MODES.has(mode)) {
              return jsonResponse({ ok: false, error: 'Invalid registrationMode.' }, 400);
            }
            stmts.push(
              env.DB.prepare(
                `INSERT INTO site_settings (key, value, updated_at) VALUES ('registration_mode', ?, datetime('now'))
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
              ).bind(mode)
            );
          }

          if (body.pageSettings && typeof body.pageSettings === 'object') {
            const ps = body.pageSettings as Record<string, unknown>;
            for (const key of PAGE_SETTING_KEYS) {
              if (typeof ps[key] === 'string') {
                stmts.push(
                  env.DB.prepare(
                    `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
                     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
                  ).bind(key, String(ps[key]).trim())
                );
              }
            }
          }

          if (stmts.length > 0) await env.DB.batch(stmts);
          const [registrationMode, pageSettings] = await Promise.all([
            getRegistrationMode(env.DB),
            getPageSettings(env.DB),
          ]);
          return jsonResponse({ ok: true, registrationMode, pageSettings }, 200, setCookies);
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

function serializeNovel(n: Record<string, unknown>) {
  return {
    id: n.id,
    slug: n.slug,
    volumeNumber: Number(n.volume_number || 1),
    seriesLabel: n.series_label || 'Babaylan: Blood & Spirit',
    title: n.title,
    subtitle: n.subtitle || '',
    description: n.description || '',
    statusBadge: n.status_badge || 'Serializing',
    coverUrl: normalizeMediaUrl(n.cover_r2_key as string | null) || '/images/vol1-cover.jpg',
    primaryPlatformName: n.primary_platform_name || '',
    primaryPlatformUrl: n.primary_platform_url || '',
    secondaryPlatformName: n.secondary_platform_name || '',
    secondaryPlatformUrl: n.secondary_platform_url || '',
    releaseNote: n.release_note || '',
    categorySlug: n.category_slug || 'main-series',
    tags: parseJsonArray<string>(n.tags),
    status: n.status || 'published',
    sortOrder: Number(n.sort_order || 1),
    updatedAt: n.updated_at,
  };
}

async function dbQueryNovels(db: D1Database, publishedOnly: boolean) {
  const sql = publishedOnly
    ? `SELECT * FROM novels WHERE status = 'published' ORDER BY sort_order ASC, volume_number ASC`
    : `SELECT * FROM novels ORDER BY sort_order ASC, volume_number ASC`;
  const res = await db.prepare(sql).all<Record<string, unknown>>();
  return res.results.map(serializeNovel);
}
