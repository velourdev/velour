-- Credit set aside while a reply is being written. Settled at the real cost, so a wallet cannot spend past its balance.
CREATE TABLE IF NOT EXISTS holds (
  id           TEXT PRIMARY KEY,
  address      TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  gen_id       TEXT,                  -- the reply's id, to look its cost up when the stream was cut short
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS holds_created ON holds (created_at);

-- USDG paid in for credit. One row per signed authorization, so each can only ever be credited once.
CREATE TABLE IF NOT EXISTS topups (
  id           TEXT PRIMARY KEY,      -- payer:nonce, lowercase
  address      TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,      -- USDG has 6 decimals, so this is also the token amount
  treasury     TEXT NOT NULL,
  status       TEXT NOT NULL,         -- sent | credited | failed | review
  auth         TEXT NOT NULL,         -- the signed authorization, to send again if the first try was lost
  valid_before INTEGER NOT NULL,
  from_block   INTEGER NOT NULL,
  tx_hash      TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS topups_status ON topups (status, updated_at);
CREATE INDEX IF NOT EXISTS topups_address ON topups (address, created_at);
