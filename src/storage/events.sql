CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL REFERENCES orchestrators,
  objective INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('blocked','integrated','satisfied')),
  message TEXT,
  accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted = 0 OR (accepted = 1 AND message IS NOT NULL)),
  injected INTEGER NOT NULL DEFAULT 0 CHECK (injected = 0 OR (injected = 1 AND message IS NOT NULL))
);
CREATE INDEX pending_wakes ON events(session) WHERE accepted = 0 AND injected = 0;
CREATE INDEX wake_messages ON events(message);
CREATE INDEX pending_context ON events(session) WHERE injected = 0;
