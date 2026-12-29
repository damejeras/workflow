-- Keep identifiers and digests, never completed contracts or session text.
CREATE TABLE teams (
  id INTEGER PRIMARY KEY,
  caller TEXT NOT NULL,
  invocation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  waiter TEXT,
  listener TEXT NOT NULL,
  notice TEXT NOT NULL,
  deadline INTEGER,
  observed INTEGER NOT NULL DEFAULT 0,
  started INTEGER NOT NULL DEFAULT 0,
  superseded INTEGER NOT NULL DEFAULT 0,
  retire TEXT,
  outcome TEXT,
  UNIQUE(caller, invocation)
);
CREATE TABLE rejections (
  caller TEXT NOT NULL,
  invocation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  concerns TEXT NOT NULL,
  PRIMARY KEY(caller, invocation)
);
CREATE TABLE reservations (
  digest TEXT PRIMARY KEY,
  id INTEGER NOT NULL REFERENCES teams
);
