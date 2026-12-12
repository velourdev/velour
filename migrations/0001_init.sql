CREATE TABLE IF NOT EXISTS wallets (
  address      TEXT PRIMARY KEY,
  position     INTEGER NOT NULL,
  whitelisted  INTEGER NOT NULL DEFAULT 0,
  credit_micro INTEGER NOT NULL DEFAULT 0,
  spent_micro  INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wallets_position ON wallets (position);
