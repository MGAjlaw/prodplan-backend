// src/middleware/auth.js
const jwt = require('jsonwebtoken');
const { query } = require('../db/pool');

async function requireAuth(req, res, next) {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Brak tokenu autoryzacji' });
  }
  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const { rows } = await query(
      'SELECT id, name, role, sys_role, ini, color, plant_id FROM users WHERE id=$1 AND is_active=true',
      [payload.userId]
    );
    if (!rows.length) return res.status(401).json({ error: 'Użytkownik nieaktywny lub usunięty' });
    req.user = rows[0];
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Token wygasł' });
    return res.status(401).json({ error: 'Nieprawidłowy token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.sys_role)) {
      return res.status(403).json({ error: 'Brak uprawnień do tej operacji' });
    }
    next();
  };
}

// Może admin LUB właściciel zasobu
function requireAdminOrSelf(getOwnerId) {
  return async (req, res, next) => {
    if (req.user.sys_role === 'admin') return next();
    const ownerId = await getOwnerId(req);
    if (ownerId === req.user.id) return next();
    return res.status(403).json({ error: 'Brak uprawnień' });
  };
}

module.exports = { requireAuth, requireRole, requireAdminOrSelf };
