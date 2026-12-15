-- Hold to earn: a ledger of token holders, a daily snapshot, and the credit claimed from it.
CREATE TABLE IF NOT EXISTS earn_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Every address the token has touched, kept in step with its Transfer logs. Addresses are lowercase.
CREATE TABLE IF NOT EXISTS earn_holders (
  address  TEXT PRIMARY KEY,
  balance  TEXT NOT NULL DEFAULT '0',   -- exact, in the token's smallest unit
  units    INTEGER NOT NULL DEFAULT 0,  -- whole tokens, for filtering and ordering
  contract INTEGER                      -- 1 contract, 0 wallet, NULL not checked yet
);
CREATE INDEX IF NOT EXISTS earn_holders_units ON earn_holders (units);

CREATE TABLE IF NOT EXISTS earn_days (
  day           TEXT PRIMARY KEY,       -- UTC date, YYYY-MM-DD
  block         INTEGER NOT NULL,
  pool_micro    INTEGER NOT NULL,       -- revenue share + fee share + rollover
  revenue_micro INTEGER NOT NULL DEFAULT 0,  -- the part from platform revenue
  fees_micro    INTEGER NOT NULL DEFAULT 0,  -- the part from creator trading fees
  eligible      TEXT NOT NULL,          -- total eligible tokens, smallest unit
  wallets       INTEGER NOT NULL,       -- wallets with a share
  claimed_micro INTEGER NOT NULL DEFAULT 0,
  claims        INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS earn_shares (
  day          TEXT NOT NULL,
  address      TEXT NOT NULL,
  balance      TEXT NOT NULL,           -- held at this snapshot
  eligible     TEXT NOT NULL,           -- the lower of this snapshot and the one before
  rank         INTEGER NOT NULL,
  amount_micro INTEGER NOT NULL,
  claim_id     TEXT,
  claimed_at   INTEGER,
  PRIMARY KEY (day, address)
);
CREATE INDEX IF NOT EXISTS earn_shares_rank ON earn_shares (day, rank);

-- Claimed credit, one lot per wallet per day, so it can lapse when unused.
CREATE TABLE IF NOT EXISTS earn_lots (
  address      TEXT NOT NULL,
  day          TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  left_micro   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  PRIMARY KEY (address, day)
);
CREATE INDEX IF NOT EXISTS earn_lots_expiry ON earn_lots (expires_at);

-- How much of a wallet's spending has already been counted against its earned credit.
ALTER TABLE wallets ADD COLUMN earn_mark INTEGER NOT NULL DEFAULT 0;
