CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  write_token_hash TEXT NOT NULL UNIQUE,
  read_token_hash TEXT NOT NULL UNIQUE,
  snapshot_json TEXT,
  updated_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_write_hash ON users(write_token_hash);
CREATE INDEX IF NOT EXISTS idx_users_read_hash ON users(read_token_hash);
