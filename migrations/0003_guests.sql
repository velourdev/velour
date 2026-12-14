CREATE TABLE IF NOT EXISTS guests (
  id          TEXT PRIMARY KEY,
  ip_hash     TEXT NOT NULL,
  messages    INTEGER NOT NULL DEFAULT 0,
  spent_micro INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  last_at     INTEGER
);
CREATE INDEX IF NOT EXISTS guests_ip ON guests (ip_hash, created_at);

-- Per network address, per UTC day: how many guest messages were sent.
CREATE TABLE IF NOT EXISTS guest_ips (
  ip_hash  TEXT NOT NULL,
  day      TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);
