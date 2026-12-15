-- Refusal test results, one row per model. Only models that pass every probe carry the Uncut label.
CREATE TABLE IF NOT EXISTS model_checks (
  id TEXT PRIMARY KEY,
  verdict TEXT NOT NULL,              -- uncut | guarded | dead | unknown
  passed INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL,        -- ms
  detail TEXT
);
