CREATE TABLE IF NOT EXISTS paper_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  balance REAL NOT NULL DEFAULT 10000
);
INSERT OR IGNORE INTO paper_account (id, balance) VALUES (1, 10000);
CREATE TABLE IF NOT EXISTS paper_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
  entry_price REAL NOT NULL,
  exit_price REAL,
  margin REAL NOT NULL,
  leverage INTEGER NOT NULL,
  quantity REAL NOT NULL,
  pnl REAL,
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_paper_trades_status ON paper_trades(status);
