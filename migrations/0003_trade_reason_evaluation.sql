ALTER TABLE paper_trades ADD COLUMN reason TEXT NOT NULL DEFAULT 'Legacy trade; no rationale recorded';
ALTER TABLE paper_trades ADD COLUMN analysis_snapshot TEXT;
ALTER TABLE paper_trades ADD COLUMN strategy_version TEXT NOT NULL DEFAULT 'legacy-v1';
ALTER TABLE paper_trades ADD COLUMN evaluation TEXT;
