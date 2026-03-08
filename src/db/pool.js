// src/db/pool.js — Połączenie z PostgreSQL
const { Pool } = require('pg');

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME     || 'prodplan',
  user:     process.env.DB_USER     || 'prodplan_user',
  password: process.env.DB_PASSWORD || '',
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

pool.on('error', (err) => {
  console.error('[DB] Nieoczekiwany błąd połączenia:', err.message);
});

// Wrapper z logowaniem
async function query(text, params) {
  const start = Date.now();
  try {
    const res = await pool.query(text, params);
    if (process.env.NODE_ENV === 'development') {
      console.log(`[DB] ${Date.now() - start}ms — ${text.slice(0, 60).replace(/\s+/g, ' ')}`);
    }
    return res;
  } catch (err) {
    console.error('[DB] Błąd zapytania:', err.message, '\nSQL:', text);
    throw err;
  }
}

// Transakcja pomocnicza
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
