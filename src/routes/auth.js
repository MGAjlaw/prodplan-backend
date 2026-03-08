// src/routes/auth.js
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const crypto = require('crypto');
const { query } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

function signAccess(userId)  {
  return jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
}
function signRefresh(userId) {
  return jwt.sign({ userId }, process.env.JWT_REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' });
}

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { login, password } = req.body;
  if (!login || !password)
    return res.status(400).json({ error: 'Login i hasło są wymagane' });

  try {
    const { rows } = await query(
      `SELECT u.*, p.name AS plant_name
       FROM users u JOIN plants p ON p.id = u.plant_id
       WHERE u.login = $1 AND u.is_active = true`,
      [login.toLowerCase().trim()]
    );
    if (!rows.length) return res.status(401).json({ error: 'Nieprawidłowy login lub hasło' });

    const user = rows[0];
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Nieprawidłowy login lub hasło' });

    const accessToken  = signAccess(user.id);
    const refreshToken = signRefresh(user.id);

    // Zapisz refresh token (hash)
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2,$3)',
      [user.id, tokenHash, expiresAt]
    );

    // Log
    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,action,detail)
       VALUES ($1,$2,$3,'auth','Logowanie',$4)`,
      [user.plant_id, user.id, user.name, `${user.name} zalogował/a się (${req.ip})`]
    );

    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id, name: user.name, role: user.role,
        sysRole: user.sys_role, ini: user.ini, color: user.color,
        plantId: user.plant_id, plantName: user.plant_name,
        login: user.login,
      }
    });
  } catch (err) {
    console.error('[auth/login]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) return res.status(400).json({ error: 'Brak refresh tokenu' });

  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const { rows } = await query(
      'SELECT * FROM refresh_tokens WHERE token_hash=$1 AND expires_at > NOW()',
      [tokenHash]
    );
    if (!rows.length) return res.status(401).json({ error: 'Refresh token nieważny lub wygasł' });

    const newAccess = signAccess(payload.userId);
    res.json({ accessToken: newAccess });
  } catch {
    res.status(401).json({ error: 'Nieprawidłowy refresh token' });
  }
});

// POST /api/auth/logout
router.post('/logout', requireAuth, async (req, res) => {
  const { refreshToken } = req.body;
  try {
    if (refreshToken) {
      const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
      await query('DELETE FROM refresh_tokens WHERE token_hash=$1', [tokenHash]);
    }
    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,action)
       VALUES ($1,$2,$3,'auth','Wylogowanie')`,
      [req.user.plant_id, req.user.id, req.user.name]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
