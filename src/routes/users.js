// src/routes/users.js
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { query } = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');

const ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || '12');

// GET /api/users — wszyscy użytkownicy zakładu
router.get('/', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, name, role, sys_role, ini, color, login, is_active, created_at
       FROM users WHERE plant_id=$1 AND is_active=true ORDER BY name`,
      [req.user.plant_id]
    );
    // Admin widzi loginy, reszta nie
    const data = rows.map(u => ({
      ...u,
      login: req.user.sys_role === 'admin' ? u.login : undefined,
    }));
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// GET /api/users/:id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, name, role, sys_role, ini, color, login, created_at
       FROM users WHERE id=$1 AND plant_id=$2`,
      [req.params.id, req.user.plant_id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Użytkownik nie znaleziony' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/users — tworzenie (admin only)
router.post('/', requireAuth, requireRole('admin'), async (req, res) => {
  const { name, role, sysRole, ini, color, login, password } = req.body;
  if (!name || !login || !password)
    return res.status(400).json({ error: 'name, login i password są wymagane' });

  try {
    const hash = await bcrypt.hash(password, ROUNDS);
    const { rows } = await query(
      `INSERT INTO users (plant_id,name,role,sys_role,ini,color,login,password_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,name,role,sys_role,ini,color,login`,
      [req.user.plant_id, name, role||'Pracownik', sysRole||'member',
       ini||(name.split(' ').map(w=>w[0]).join('').slice(0,3).toUpperCase()),
       color||'#ff6b1a', login.toLowerCase().trim(), hash]
    );
    await _log(req, 'users', rows[0].id, 'Dodano użytkownika', rows[0].name);
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Login już zajęty' });
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// PATCH /api/users/:id — edycja
router.patch('/:id', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.id);
  // Tylko admin może edytować innych
  if (req.user.sys_role !== 'admin' && req.user.id !== targetId)
    return res.status(403).json({ error: 'Brak uprawnień' });

  const { name, role, sysRole, ini, color, password } = req.body;
  // Tylko admin może zmienić sys_role
  if (sysRole && req.user.sys_role !== 'admin')
    return res.status(403).json({ error: 'Tylko admin może zmieniać rolę systemową' });

  try {
    const updates = [];
    const params = [];
    let i = 1;
    if (name)    { updates.push(`name=$${i++}`);     params.push(name); }
    if (role)    { updates.push(`role=$${i++}`);     params.push(role); }
    if (sysRole) { updates.push(`sys_role=$${i++}`); params.push(sysRole); }
    if (ini)     { updates.push(`ini=$${i++}`);      params.push(ini); }
    if (color)   { updates.push(`color=$${i++}`);    params.push(color); }
    if (password) {
      const hash = await bcrypt.hash(password, ROUNDS);
      updates.push(`password_hash=$${i++}`);
      params.push(hash);
    }
    if (!updates.length) return res.status(400).json({ error: 'Brak pól do aktualizacji' });

    params.push(targetId, req.user.plant_id);
    const { rows } = await query(
      `UPDATE users SET ${updates.join(',')} WHERE id=$${i++} AND plant_id=$${i}
       RETURNING id,name,role,sys_role,ini,color,login`,
      params
    );
    if (!rows.length) return res.status(404).json({ error: 'Użytkownik nie znaleziony' });
    await _log(req, 'users', targetId, 'Edytowano użytkownika', rows[0].name);
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// DELETE /api/users/:id — soft delete (admin only)
router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  if (parseInt(req.params.id) === req.user.id)
    return res.status(400).json({ error: 'Nie możesz usunąć własnego konta' });
  try {
    await query(
      'UPDATE users SET is_active=false WHERE id=$1 AND plant_id=$2',
      [req.params.id, req.user.plant_id]
    );
    await _log(req, 'users', req.params.id, 'Dezaktywowano użytkownika');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

async function _log(req, entity, id, action, detail = '') {
  await query(
    `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.plant_id, req.user.id, req.user.name, entity, id, action, detail]
  );
}

module.exports = router;
