-- ============================================================================
-- 001_initial_schema.sql · Rippling 校园论坛核心表结构（MySQL 8.4 LTS）
-- ============================================================================

CREATE TABLE IF NOT EXISTS site_config (
  `key`       VARCHAR(64) PRIMARY KEY,
  value       LONGTEXT NOT NULL,
  initialized TINYINT(1) NOT NULL DEFAULT 0,
  updated_at  VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user (
  id            VARCHAR(64) PRIMARY KEY,
  student_id    VARCHAR(64) NOT NULL UNIQUE,
  email         VARCHAR(191) NOT NULL UNIQUE,
  name          VARCHAR(128) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role          VARCHAR(32) NOT NULL DEFAULT 'user',
  level         INT NOT NULL DEFAULT 1,
  name_color    VARCHAR(32) NOT NULL DEFAULT '#8A5A00',
  badge         VARCHAR(64) DEFAULT NULL,
  permissions   VARCHAR(64) NOT NULL DEFAULT '31',
  is_banned     TINYINT(1) NOT NULL DEFAULT 0,
  created_at    VARCHAR(64) NOT NULL,
  updated_at    VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS session (
  id         VARCHAR(64) PRIMARY KEY,
  token      VARCHAR(191) NOT NULL UNIQUE,
  user_id    VARCHAR(64) NOT NULL,
  ip_address VARCHAR(64) DEFAULT NULL,
  user_agent VARCHAR(512) DEFAULT NULL,
  expires_at VARCHAR(64) NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  CONSTRAINT fk_session_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS block (
  id           VARCHAR(64) PRIMARY KEY,
  slug         VARCHAR(64) NOT NULL UNIQUE,
  name         VARCHAR(128) NOT NULL,
  description  VARCHAR(500) NOT NULL DEFAULT '',
  is_anonymous TINYINT(1) NOT NULL DEFAULT 0,
  is_private   TINYINT(1) NOT NULL DEFAULT 0,
  sort_order   INT NOT NULL DEFAULT 0,
  created_at   VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS block_member (
  block_id    VARCHAR(64) NOT NULL,
  user_id     VARCHAR(64) NOT NULL,
  permissions VARCHAR(64) NOT NULL DEFAULT '1',
  created_at  VARCHAR(64) NOT NULL,
  PRIMARY KEY (block_id, user_id),
  CONSTRAINT fk_block_member_block FOREIGN KEY (block_id) REFERENCES block(id) ON DELETE CASCADE,
  CONSTRAINT fk_block_member_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS post (
  id            VARCHAR(64) PRIMARY KEY,
  author_id     VARCHAR(64) NOT NULL,
  block_id      VARCHAR(64) DEFAULT NULL,
  parent_id     VARCHAR(64) DEFAULT NULL,
  title         VARCHAR(255) NOT NULL DEFAULT '',
  content       LONGTEXT NOT NULL,
  media_json    LONGTEXT DEFAULT NULL,
  poll_json     LONGTEXT DEFAULT NULL,
  is_anonymous  TINYINT(1) NOT NULL DEFAULT 0,
  visibility    VARCHAR(32) NOT NULL DEFAULT 'public',
  is_pinned     TINYINT(1) NOT NULL DEFAULT 0,
  status        VARCHAR(32) NOT NULL DEFAULT 'published',
  like_count    INT NOT NULL DEFAULT 0,
  comment_count INT NOT NULL DEFAULT 0,
  is_deleted    TINYINT(1) NOT NULL DEFAULT 0,
  is_archived   TINYINT(1) NOT NULL DEFAULT 0,
  created_at    VARCHAR(64) NOT NULL,
  updated_at    VARCHAR(64) NOT NULL,
  CONSTRAINT fk_post_author FOREIGN KEY (author_id) REFERENCES user(id) ON DELETE CASCADE,
  CONSTRAINT fk_post_block FOREIGN KEY (block_id) REFERENCES block(id) ON DELETE SET NULL,
  CONSTRAINT fk_post_parent FOREIGN KEY (parent_id) REFERENCES post(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS post_visibility_allow (
  post_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (post_id, user_id),
  CONSTRAINT fk_pva_post FOREIGN KEY (post_id) REFERENCES post(id) ON DELETE CASCADE,
  CONSTRAINT fk_pva_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS post_like (
  user_id     VARCHAR(64) NOT NULL,
  target_type VARCHAR(32) NOT NULL DEFAULT 'post',
  target_id   VARCHAR(64) NOT NULL,
  created_at  VARCHAR(64) NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id),
  CONSTRAINT fk_post_like_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bookmark (
  user_id    VARCHAR(64) NOT NULL,
  post_id    VARCHAR(64) NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  PRIMARY KEY (user_id, post_id),
  CONSTRAINT fk_bookmark_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
  CONSTRAINT fk_bookmark_post FOREIGN KEY (post_id) REFERENCES post(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS follow (
  follower_id  VARCHAR(64) NOT NULL,
  following_id VARCHAR(64) NOT NULL,
  created_at   VARCHAR(64) NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CONSTRAINT fk_follow_follower FOREIGN KEY (follower_id) REFERENCES user(id) ON DELETE CASCADE,
  CONSTRAINT fk_follow_following FOREIGN KEY (following_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vote (
  id           VARCHAR(64) PRIMARY KEY,
  author_id    VARCHAR(64) NOT NULL,
  post_id      VARCHAR(64) DEFAULT NULL,
  title        VARCHAR(255) NOT NULL,
  options_json LONGTEXT NOT NULL,
  expires_at   VARCHAR(64) DEFAULT NULL,
  is_deleted   TINYINT(1) NOT NULL DEFAULT 0,
  is_archived  TINYINT(1) NOT NULL DEFAULT 0,
  created_at   VARCHAR(64) NOT NULL,
  CONSTRAINT fk_vote_author FOREIGN KEY (author_id) REFERENCES user(id) ON DELETE CASCADE,
  CONSTRAINT fk_vote_post FOREIGN KEY (post_id) REFERENCES post(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vote_record (
  vote_id      VARCHAR(64) NOT NULL,
  user_id      VARCHAR(64) NOT NULL,
  option_index INT NOT NULL,
  created_at   VARCHAR(64) NOT NULL,
  PRIMARY KEY (vote_id, user_id),
  CONSTRAINT fk_vote_record_vote FOREIGN KEY (vote_id) REFERENCES vote(id) ON DELETE CASCADE,
  CONSTRAINT fk_vote_record_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS timeline (
  id            VARCHAR(64) PRIMARY KEY,
  author_id     VARCHAR(64) NOT NULL,
  title         VARCHAR(255) NOT NULL,
  content       LONGTEXT NOT NULL,
  event_date    VARCHAR(64) NOT NULL,
  status        VARCHAR(32) NOT NULL DEFAULT 'approved',
  like_count    INT NOT NULL DEFAULT 0,
  comment_count INT NOT NULL DEFAULT 0,
  is_archived   TINYINT(1) NOT NULL DEFAULT 0,
  created_at    VARCHAR(64) NOT NULL,
  CONSTRAINT fk_timeline_author FOREIGN KEY (author_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS confession (
  id            VARCHAR(64) PRIMARY KEY,
  author_id     VARCHAR(64) NOT NULL,
  content       LONGTEXT NOT NULL,
  is_anonymous  TINYINT(1) NOT NULL DEFAULT 1,
  like_count    INT NOT NULL DEFAULT 0,
  comment_count INT NOT NULL DEFAULT 0,
  is_archived   TINYINT(1) NOT NULL DEFAULT 0,
  created_at    VARCHAR(64) NOT NULL,
  CONSTRAINT fk_confession_author FOREIGN KEY (author_id) REFERENCES user(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pinned_item (
  id          VARCHAR(64) PRIMARY KEY,
  target_type VARCHAR(32) NOT NULL,
  target_id   VARCHAR(64) NOT NULL,
  pinned_by   VARCHAR(64) DEFAULT NULL,
  expires_at  VARCHAR(64) DEFAULT NULL,
  created_at  VARCHAR(64) NOT NULL,
  UNIQUE KEY uq_pinned_target (target_type, target_id),
  CONSTRAINT fk_pinned_by FOREIGN KEY (pinned_by) REFERENCES user(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id          VARCHAR(64) PRIMARY KEY,
  actor_id    VARCHAR(64) DEFAULT NULL,
  actor_name  VARCHAR(128) NOT NULL DEFAULT '系统',
  action      VARCHAR(64) NOT NULL,
  target_type VARCHAR(64) NOT NULL,
  target_id   VARCHAR(64) DEFAULT NULL,
  detail      TEXT NOT NULL,
  created_at  VARCHAR(64) NOT NULL,
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_id) REFERENCES user(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
