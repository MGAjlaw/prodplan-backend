// src/routes/smarts.js
const router = require('express').Router();
const { query } = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');

// GET /api/smarts
router.get('/', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT s.*, u.name AS owner_name, u.ini AS owner_ini, u.color AS owner_color
     FROM smart_goals s LEFT JOIN users u ON u.id=s.owner_id
     WHERE s.plant_id=$1 ORDER BY s.created_at DESC`,
    [req.user.plant_id]
  );
  res.json(rows);
});

// POST /api/smarts
router.post('/', requireAuth, requireRole('admin', 'owner'), async (req, res) => {
  const { goal, ownerId, measurable, deadline, status, pct } = req.body;
  if (!goal) return res.status(400).json({ error: 'goal jest wymagane' });
  try {
    const { rows } = await query(
      `INSERT INTO smart_goals (plant_id,goal,owner_id,measurable,deadline,status,pct)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user.plant_id, goal, ownerId||req.user.id,
       measurable||null, deadline||null, status||'on-track', pct||0]
    );
    await _log(req, rows[0].id, 'Dodano cel SMART', goal.slice(0,80));
    res.status(201).json(rows[0]);
  } catch (err) { res.status(500).json({ error: 'Błąd serwera' }); }
});

// PATCH /api/smarts/:id
router.patch('/:id', requireAuth, async (req, res) => {
  const { goal, ownerId, measurable, deadline, status, pct } = req.body;
  const updates = []; const params = []; let i = 1;
  if (goal)       { updates.push(`goal=$${i++}`);        params.push(goal); }
  if (ownerId)    { updates.push(`owner_id=$${i++}`);    params.push(ownerId); }
  if (measurable) { updates.push(`measurable=$${i++}`);  params.push(measurable); }
  if (deadline)   { updates.push(`deadline=$${i++}`);    params.push(deadline); }
  if (status)     { updates.push(`status=$${i++}`);      params.push(status); }
  if (pct !== undefined) { updates.push(`pct=$${i++}`);  params.push(Math.min(100, Math.max(0, pct))); }
  if (!updates.length) return res.status(400).json({ error: 'Brak pól' });
  params.push(req.params.id, req.user.plant_id);
  const { rows } = await query(
    `UPDATE smart_goals SET ${updates.join(',')} WHERE id=$${i++} AND plant_id=$${i} RETURNING *`,
    params
  );
  if (!rows.length) return res.status(404).json({ error: 'Cel SMART nie znaleziony' });
  await _log(req, req.params.id, 'Zaktualizowano cel SMART');
  res.json(rows[0]);
});

// DELETE /api/smarts/:id
router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  await query('DELETE FROM smart_goals WHERE id=$1 AND plant_id=$2', [req.params.id, req.user.plant_id]);
  await _log(req, req.params.id, 'Usunięto cel SMART');
  res.json({ ok: true });
});

async function _log(req, id, action, detail = '') {
  await query(
    `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
     VALUES ($1,$2,$3,'smart',$4,$5,$6)`,
    [req.user.plant_id, req.user.id, req.user.name, id, action, detail]
  );
}

module.exports = router;


// ══════════════════════════════════════════
// src/routes/log.js — Historia zmian
// ══════════════════════════════════════════
const logRouter = require('express').Router();

logRouter.get('/', requireAuth, async (req, res) => {
  const limit  = Math.min(parseInt(req.query.limit)  || 100, 500);
  const offset = parseInt(req.query.offset) || 0;
  const { rows } = await query(
    `SELECT * FROM change_log WHERE plant_id=$1
     ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [req.user.plant_id, limit, offset]
  );
  res.json(rows);
});

logRouter.delete('/', requireAuth, requireRole('admin'), async (req, res) => {
  await query('DELETE FROM change_log WHERE plant_id=$1', [req.user.plant_id]);
  res.json({ ok: true });
});

module.exports.logRouter = logRouter;
