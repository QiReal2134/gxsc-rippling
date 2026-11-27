-- ============================================================================
-- 001_initial_schema.sql · Rippling 校园论坛核心表结构（Cloudflare D1 / SQLite）
-- ============================================================================

CREATE TABLE IF NOT EXISTS site_config (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  initialized INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user (
  id            TEXT PRIMARY KEY,
  student_id    TEXT NOT NULL UNIQUE,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user',
  level         INTEGER NOT NULL DEFAULT 1,
  name_color    TEXT NOT NULL DEFAULT '#8A5A00',
  badge         TEXT DEFAULT NULL,
  permissions   TEXT NOT NULL DEFAULT '31',
  is_banned     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id         TEXT PRIMARY KEY,
  token      TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  ip_address TEXT DEFAULT NULL,
  user_agent TEXT DEFAULT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS block (
  id           TEXT PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  is_private   INTEGER NOT NULL DEFAULT 0,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS block_member (
  block_id    TEXT NOT NULL REFERENCES block(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  permissions TEXT NOT NULL DEFAULT '1',
  created_at  TEXT NOT NULL,
  PRIMARY KEY (block_id, user_id)
);

CREATE TABLE IF NOT EXISTS post (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  block_id      TEXT REFERENCES block(id) ON DELETE SET NULL,
  parent_id     TEXT REFERENCES post(id) ON DELETE CASCADE,
  title         TEXT NOT NULL DEFAULT '',
  content       TEXT NOT NULL,
  media_json    TEXT DEFAULT NULL,
  poll_json     TEXT DEFAULT NULL,
  is_anonymous  INTEGER NOT NULL DEFAULT 0,
  visibility    TEXT NOT NULL DEFAULT 'public',
  is_pinned     INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'published',
  like_count    INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  is_deleted    INTEGER NOT NULL DEFAULT 0,
  is_archived   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_visibility_allow (
  post_id TEXT NOT NULL REFERENCES post(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS post_like (
  user_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL DEFAULT 'post',
  target_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS bookmark (
  user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  post_id    TEXT NOT NULL REFERENCES post(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE IF NOT EXISTS follow (
  follower_id  TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);

CREATE TABLE IF NOT EXISTS vote (
  id          TEXT PRIMARY KEY,
  author_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  post_id     TEXT REFERENCES post(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  options_json TEXT NOT NULL,
  expires_at  TEXT DEFAULT NULL,
  is_deleted  INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vote_record (
  vote_id      TEXT NOT NULL REFERENCES vote(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  option_index INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (vote_id, user_id)
);

CREATE TABLE IF NOT EXISTS timeline (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  content       TEXT NOT NULL,
  event_date    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'approved',
  like_count    INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  is_archived   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS confession (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  content       TEXT NOT NULL,
  is_anonymous  INTEGER NOT NULL DEFAULT 1,
  like_count    INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  is_archived   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pinned_item (
  id          TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  pinned_by   TEXT REFERENCES user(id) ON DELETE SET NULL,
  expires_at  TEXT DEFAULT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (target_type, target_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT REFERENCES user(id) ON DELETE SET NULL,
  actor_name  TEXT NOT NULL DEFAULT '系统',
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT DEFAULT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
