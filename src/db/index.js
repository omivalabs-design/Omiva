import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Safely add a column to an existing SQLite table if it does not yet exist.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 * @param {string} column
 * @param {string} definition
 */
function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * Initialize SQLite database connection and apply schema migrations.
 * @param {string} dbPath
 * @returns {import('better-sqlite3').Database}
 */
export function initDatabase(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ig_user_id TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL,
      access_token TEXT NOT NULL,
      token_type TEXT NOT NULL DEFAULT 'bearer',
      scopes TEXT NOT NULL DEFAULT '',
      obtained_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_refreshed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS media_items (
      id TEXT PRIMARY KEY,
      ig_user_id TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'VIDEO',
      media_product_type TEXT,
      caption TEXT NOT NULL DEFAULT '',
      media_url TEXT,
      thumbnail_url TEXT,
      permalink TEXT,
      timestamp TEXT,
      comments_count INTEGER NOT NULL DEFAULT 0,
      like_count INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_media_items_user_ts
      ON media_items(ig_user_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS keyword_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      media_id TEXT,
      name TEXT NOT NULL DEFAULT '',
      keyword TEXT NOT NULL,
      match_mode TEXT NOT NULL DEFAULT 'contains',
      public_reply_text TEXT NOT NULL,
      consent_prompt_text TEXT NOT NULL DEFAULT 'Hey there! 👋 So glad you stopped by — tap below and I''ll send the link straight to you!',
      consent_button_title TEXT NOT NULL DEFAULT 'Yes, send it! 🙌',
      dm_link_url TEXT NOT NULL,
      dm_success_text TEXT NOT NULL,
      dm_button_title TEXT NOT NULL DEFAULT 'Open Link',
      telegram_url TEXT NOT NULL DEFAULT '',
      require_follow INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      comments_matched INTEGER NOT NULL DEFAULT 0,
      consent_taps INTEGER NOT NULL DEFAULT 0,
      follow_checks_passed INTEGER NOT NULL DEFAULT 0,
      dms_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_keyword_rules_media
      ON keyword_rules(media_id, is_active);

    CREATE TABLE IF NOT EXISTS processed_events (
      event_key TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS webhook_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      event_id TEXT,
      sender_id TEXT,
      sender_username TEXT,
      media_id TEXT,
      comment_text TEXT,
      matched_rule_id INTEGER,
      follow_status TEXT,
      action_taken TEXT NOT NULL,
      status TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_webhook_logs_created
      ON webhook_logs(id DESC);

    CREATE TABLE IF NOT EXISTS publish_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_name TEXT NOT NULL,
      ig_user_id TEXT,
      container_id TEXT,
      media_id TEXT,
      dm_rule_id INTEGER,
      status TEXT NOT NULL,
      error_message TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS data_deletion_requests (
      confirmation_code TEXT PRIMARY KEY,
      ig_user_id TEXT,
      status TEXT NOT NULL,
      requested_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS dm_sessions (
      igsid TEXT PRIMARY KEY,
      rule_id INTEGER NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Non-destructive migrations for databases created prior to Connected Workflows
  ensureColumn(db, 'keyword_rules', 'name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'keyword_rules', 'match_mode', "TEXT NOT NULL DEFAULT 'contains'");
  ensureColumn(
    db,
    'keyword_rules',
    'consent_prompt_text',
    "TEXT NOT NULL DEFAULT 'Tap below and I will send your link right over 👇'"
  );
  ensureColumn(
    db,
    'keyword_rules',
    'consent_button_title',
    "TEXT NOT NULL DEFAULT 'Send me the link 👇'"
  );
  ensureColumn(
    db,
    'keyword_rules',
    'dm_button_title',
    "TEXT NOT NULL DEFAULT 'Open Link'"
  );
  ensureColumn(db, 'keyword_rules', 'telegram_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'keyword_rules', 'comments_matched', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'keyword_rules', 'consent_taps', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'keyword_rules', 'follow_checks_passed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'keyword_rules', 'dms_sent', 'INTEGER NOT NULL DEFAULT 0');

  return db;
}
