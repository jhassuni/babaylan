-- =============================================================================
-- Babaylan: Blood & Spirit — Canonical World & Social Database Schema
-- Target: Cloudflare D1 (SQLite at Edge) + Cloudflare R2 (media keys)
-- Portable standard SQL (cleanly migratable to PostgreSQL if ever needed).
-- =============================================================================

PRAGMA foreign_keys = ON;

-- -----------------------------------------------------------------------------
-- 1. READERS & SESSIONS (Simple Registration + Authenticated Commenting)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  handle        TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  path_slug     TEXT NOT NULL DEFAULT 'nakhoda', -- nakhoda | pahlawan | dukun | pandai | pemburu | raja
  role          TEXT NOT NULL DEFAULT 'reader',  -- reader | editor | admin
  is_banned     INTEGER NOT NULL DEFAULT 0,
  avatar_r2_key TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- -----------------------------------------------------------------------------
-- 2. CANONICAL WORLD LIBRARY TABLES
--    Regions, Places, Dungeons (Sanctuaries), Monsters (Spirits/Beasts),
--    Events, Quests (Chronicles), and Items (Relics)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS regions (
  id            TEXT PRIMARY KEY,              -- e.g. 'region:maharlika'
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  epithet       TEXT NOT NULL,
  compass       TEXT,
  hub_name      TEXT,
  summary       TEXT NOT NULL,
  lesson        TEXT,
  map_x         REAL,
  map_y         REAL,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published', -- draft | published
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS places (
  id            TEXT PRIMARY KEY,              -- e.g. 'place:kampung-sinag'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,                 -- harbour | peak | landmark | drum
  veil_only     INTEGER NOT NULL DEFAULT 0,    -- 0 = Path of Blood (Day), 1 = Path of Spirit (Night)
  map_x         REAL,
  map_y         REAL,
  summary       TEXT NOT NULL,
  first_age     TEXT,
  second_age    TEXT,
  folklore_note TEXT,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dungeons (
  id            TEXT PRIMARY KEY,              -- e.g. 'dungeon:d1-ugat'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'main',  -- main | secret
  ilalim_layer  TEXT NOT NULL,
  veil_only     INTEGER NOT NULL DEFAULT 1,
  map_x         REAL,
  map_y         REAL,
  summary       TEXT NOT NULL,
  first_age     TEXT,
  second_age    TEXT,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS monsters (
  id               TEXT PRIMARY KEY,           -- e.g. 'spirit:kapre'
  slug             TEXT NOT NULL UNIQUE,
  region_id        TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  pronunciation    TEXT,
  epithet          TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'spirit', -- spirit | beast | guardian | mythic
  veil_only        INTEGER NOT NULL DEFAULT 0,
  mortal_rumor     TEXT NOT NULL,
  spirit_etiquette TEXT NOT NULL,
  heritage_credit  TEXT,
  cover_r2_key     TEXT,
  status           TEXT NOT NULL DEFAULT 'published',
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,              -- e.g. 'event:last-moon'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,
  season        TEXT,
  veil_only     INTEGER NOT NULL DEFAULT 0,
  summary       TEXT NOT NULL,
  lore_note     TEXT,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quests (
  id            TEXT PRIMARY KEY,              -- e.g. 'tale:song-on-the-cracked-flute'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  subtitle      TEXT,
  era_label     TEXT,
  novel_tie     TEXT,
  excerpt       TEXT NOT NULL,
  body_md       TEXT,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published',
  published_at  TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id            TEXT PRIMARY KEY,              -- e.g. 'item:cracked-sea-flute'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,                 -- relic | heirloom | instrument | charm
  path_slug     TEXT,
  veil_only     INTEGER NOT NULL DEFAULT 0,
  summary       TEXT NOT NULL,
  lore_note     TEXT,
  cover_r2_key  TEXT,
  model_r2_key  TEXT,                          -- Future Blender .glb stored in Cloudflare R2
  status        TEXT NOT NULL DEFAULT 'published',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- -----------------------------------------------------------------------------
-- 3. SOCIAL INTERACTIONS (Polymorphic across ALL items, posts & lists)
--    entity_type: 'region' | 'place' | 'dungeon' | 'monster' | 'event' | 'quest' | 'item' | 'novel' | 'path'
--    entity_id:   canonical id (e.g. 'place:kampung-sinag', 'tale:song-on-the-cracked-flute')
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reactions (
  id            TEXT PRIMARY KEY,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  actor_key     TEXT NOT NULL,                 -- user_id (logged in) or hashed visitor key
  user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
  reaction_type TEXT NOT NULL CHECK (reaction_type IN ('heart', 'like', 'dislike')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(entity_type, entity_id, actor_key, reaction_type)
);

CREATE INDEX IF NOT EXISTS idx_reactions_entity ON reactions(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_reactions_user   ON reactions(user_id);

CREATE TABLE IF NOT EXISTS comments (
  id            TEXT PRIMARY KEY,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id     TEXT REFERENCES comments(id) ON DELETE CASCADE,
  body          TEXT NOT NULL CHECK (length(trim(body)) >= 1 AND length(body) <= 2000),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_type, entity_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_user   ON comments(user_id);

-- -----------------------------------------------------------------------------
-- 4. MEDIA ASSETS (Cloudflare R2 images & future Blender .glb 3D assets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media_assets (
  id           TEXT PRIMARY KEY,
  entity_type  TEXT NOT NULL,                 -- post | tale | place | dungeon | monster | event | item | avatar
  entity_id    TEXT NOT NULL,
  r2_key       TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  alt_text     TEXT,
  uploaded_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_media_entity ON media_assets(entity_type, entity_id);

-- -----------------------------------------------------------------------------
-- 5. PEOPLE (Characters, Captains, Elders & Figures)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS people (
  id            TEXT PRIMARY KEY,              -- e.g. 'person:captain-awang'
  slug          TEXT NOT NULL UNIQUE,
  region_id     TEXT REFERENCES regions(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  epithet       TEXT,
  path_slug     TEXT,
  era_label     TEXT,
  veil_only     INTEGER NOT NULL DEFAULT 0,
  summary       TEXT NOT NULL,
  lore_note     TEXT,
  cover_r2_key  TEXT,
  status        TEXT NOT NULL DEFAULT 'published', -- draft | published
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- -----------------------------------------------------------------------------
-- 6. BACKOFFICE INVITES & SITE SETTINGS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invites (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  email       TEXT,                            -- Optional: restrict invite to specific email
  role        TEXT NOT NULL DEFAULT 'editor',  -- editor | admin | reader
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  used_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  used_at     TEXT,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO site_settings (key, value) VALUES ('registration_mode', 'open');
