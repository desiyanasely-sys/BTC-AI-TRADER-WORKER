CREATE TABLE IF NOT EXISTS ai_decisions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 generated_at TEXT NOT NULL,
 model TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('LONG','SHORT','WAIT')),
 confidence INTEGER NOT NULL,
 reason TEXT NOT NULL,
 snapshot TEXT NOT NULL,
 result_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_decisions_generated_at ON ai_decisions(generated_at);
