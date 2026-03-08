// scripts/migrate.js — Tworzy wszystkie tabele w PostgreSQL
require('dotenv').config();
const { pool } = require('../src/db/pool');

const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS plants (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(200) NOT NULL,
  location    VARCHAR(200),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  plant_id      INT REFERENCES plants(id) ON DELETE CASCADE,
  name          VARCHAR(200) NOT NULL,
  role          VARCHAR(200) NOT NULL DEFAULT 'Pracownik',
  sys_role      VARCHAR(20)  NOT NULL DEFAULT 'member'
                CHECK (sys_role IN ('admin','owner','member','viewer')),
  ini           VARCHAR(3)   NOT NULL,
  color         VARCHAR(7)   NOT NULL DEFAULT '#ff6b1a',
  login         VARCHAR(100) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  is_active     BOOLEAN      DEFAULT TRUE,
  created_at    TIMESTAMPTZ  DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_plant ON users(plant_id);
CREATE INDEX IF NOT EXISTS idx_users_login ON users(login);

CREATE TABLE IF NOT EXISTS okrs (
  id                SERIAL PRIMARY KEY,
  plant_id          INT REFERENCES plants(id) ON DELETE CASCADE,
  objective         TEXT        NOT NULL,
  area              VARCHAR(50) NOT NULL DEFAULT 'Produkcja',
  quarter           VARCHAR(10) NOT NULL DEFAULT 'Q1 2025',
  owner_id          INT REFERENCES users(id) ON DELETE SET NULL,
  created_by        INT REFERENCES users(id) ON DELETE SET NULL,
  business_context  TEXT,
  value_score       SMALLINT DEFAULT 5 CHECK (value_score BETWEEN 1 AND 10),
  confidence_score  SMALLINT DEFAULT 5 CHECK (confidence_score BETWEEN 1 AND 10),
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_okrs_plant   ON okrs(plant_id);
CREATE INDEX IF NOT EXISTS idx_okrs_quarter ON okrs(quarter);

CREATE TABLE IF NOT EXISTS key_results (
  id           SERIAL PRIMARY KEY,
  okr_id       INT REFERENCES okrs(id) ON DELETE CASCADE,
  text         TEXT        NOT NULL,
  target       VARCHAR(300),
  scope        TEXT,
  pct          SMALLINT    NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
  verifier_id  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kr_okr ON key_results(okr_id);

CREATE TABLE IF NOT EXISTS kr_assignments (
  kr_id   INT REFERENCES key_results(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id)       ON DELETE CASCADE,
  PRIMARY KEY (kr_id, user_id)
);

CREATE TABLE IF NOT EXISTS task_proofs (
  id               SERIAL PRIMARY KEY,
  kr_id            INT REFERENCES key_results(id) ON DELETE CASCADE,
  proof_text       TEXT        NOT NULL,
  pct_at_submit    SMALLINT    DEFAULT 100,
  submitted_by     INT REFERENCES users(id) ON DELETE SET NULL,
  submitted_at     TIMESTAMPTZ DEFAULT NOW(),
  status           VARCHAR(20) NOT NULL DEFAULT 'waiting'
                   CHECK (status IN ('waiting','approved','rejected')),
  approved_by      INT REFERENCES users(id) ON DELETE SET NULL,
  approved_at      TIMESTAMPTZ,
  approver_comment TEXT
);
CREATE INDEX IF NOT EXISTS idx_proofs_kr     ON task_proofs(kr_id);
CREATE INDEX IF NOT EXISTS idx_proofs_status ON task_proofs(status);

CREATE TABLE IF NOT EXISTS smart_goals (
  id         SERIAL PRIMARY KEY,
  plant_id   INT REFERENCES plants(id) ON DELETE CASCADE,
  goal       TEXT        NOT NULL,
  owner_id   INT REFERENCES users(id) ON DELETE SET NULL,
  measurable VARCHAR(300),
  deadline   DATE,
  status     VARCHAR(20) NOT NULL DEFAULT 'on-track'
             CHECK (status IN ('on-track','at-risk','behind','done')),
  pct        SMALLINT    NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_smart_plant ON smart_goals(plant_id);

CREATE TABLE IF NOT EXISTS change_log (
  id          SERIAL PRIMARY KEY,
  plant_id    INT REFERENCES plants(id) ON DELETE CASCADE,
  user_id     INT REFERENCES users(id)  ON DELETE SET NULL,
  user_name   VARCHAR(200),
  entity_type VARCHAR(50),
  entity_id   INT,
  action      VARCHAR(200) NOT NULL,
  detail      TEXT,
  created_at  TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_log_plant ON change_log(plant_id);
CREATE INDEX IF NOT EXISTS idx_log_time  ON change_log(created_at DESC);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         SERIAL PRIMARY KEY,
  user_id    INT REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rt_user ON refresh_tokens(user_id);

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS \$\$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
\$\$ LANGUAGE plpgsql;

DO \$\$ BEGIN
  EXECUTE 'CREATE TRIGGER trg_users_upd BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION update_updated_at()';
  EXECUTE 'CREATE TRIGGER trg_okrs_upd  BEFORE UPDATE ON okrs  FOR EACH ROW EXECUTE FUNCTION update_updated_at()';
  EXECUTE 'CREATE TRIGGER trg_kr_upd    BEFORE UPDATE ON key_results FOR EACH ROW EXECUTE FUNCTION update_updated_at()';
  EXECUTE 'CREATE TRIGGER trg_smart_upd BEFORE UPDATE ON smart_goals FOR EACH ROW EXECUTE FUNCTION update_updated_at()';
EXCEPTION WHEN duplicate_object THEN NULL;
END \$\$;
`;

async function migrate() {
  console.log('🔧 PRODPLAN — Migracja bazy danych...');
  try {
    await pool.query(SCHEMA);
    console.log('✅ Tabele utworzone pomyślnie');
  } catch (err) {
    console.error('❌ Błąd migracji:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

migrate();
