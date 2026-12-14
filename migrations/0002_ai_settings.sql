CREATE TABLE IF NOT EXISTS ai_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'assisted',
  allowed_directions TEXT NOT NULL DEFAULT 'LONG,SHORT',
  min_confidence INTEGER NOT NULL DEFAULT 70,
  max_leverage INTEGER NOT NULL DEFAULT 3,
  risk_per_trade_pct REAL NOT NULL DEFAULT 1,
  require_news_confirmation INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ai_settings (id, updated_at) VALUES (1, datetime('now'));
