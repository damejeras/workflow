PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS objectives (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  body TEXT NOT NULL CHECK (json_valid(body) AND json_extract(body, '$.phase') IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS orchestrators (
  session TEXT PRIMARY KEY,
  registered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS subscriptions (
  session TEXT REFERENCES orchestrators,
  objective INTEGER REFERENCES objectives ON DELETE CASCADE,
  PRIMARY KEY (session, objective)
);
CREATE TABLE IF NOT EXISTS receipts (
  caller TEXT NOT NULL,
  request TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (caller, request)
);
CREATE TABLE IF NOT EXISTS evaluations (
  digest TEXT NOT NULL,
  session TEXT NOT NULL,
  PRIMARY KEY (digest, session)
);
CREATE TABLE IF NOT EXISTS accounts (
  objective INTEGER PRIMARY KEY,
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cleanup (
  name TEXT PRIMARY KEY,
  commit_id TEXT NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS release_hold (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  reference TEXT NOT NULL,
  reason TEXT NOT NULL
);
