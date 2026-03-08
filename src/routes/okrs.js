// src/routes/okrs.js
const router = require('express').Router();
const { query, withTransaction } = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');

// ── HELPER: pobierz OKR z KR-ami ───────────────────────────
async function fetchOKR(okrId, plantId) {
  const { rows: okrs } = await query(
    `SELECT o.*, u.name AS owner_name, u.ini AS owner_ini, u.color AS owner_color
     FROM okrs o LEFT JOIN users u ON u.id=o.owner_id
     WHERE o.id=$1 AND o.plant_id=$2`, [okrId, plantId]
  );
  if (!okrs.length) return null;
  const okr = okrs[0];

  const { rows: krs } = await query(
    `SELECT kr.*,
       v.name AS verifier_name, v.ini AS verifier_ini,
       COALESCE(
         json_agg(DISTINCT jsonb_build_object('id',u2.id,'name',u2.name,'ini',u2.ini,'color',u2.color))
         FILTER (WHERE u2.id IS NOT NULL), '[]'
       ) AS exec_users,
       (SELECT row_to_json(p) FROM (
         SELECT tp.id, tp.proof_text, tp.pct_at_submit, tp.status,
                tp.submitted_at, tp.approved_at, tp.approver_comment,
                su.name AS submitted_by_name, su.id AS submitted_by,
                au.name AS approved_by_name, au.id AS approved_by
         FROM task_proofs tp
         LEFT JOIN users su ON su.id=tp.submitted_by
         LEFT JOIN users au ON au.id=tp.approved_by
         WHERE tp.kr_id=kr.id AND tp.status != 'rejected'
         ORDER BY tp.submitted_at DESC LIMIT 1
       ) p) AS proof
     FROM key_results kr
     LEFT JOIN users v ON v.id=kr.verifier_id
     LEFT JOIN kr_assignments ka ON ka.kr_id=kr.id
     LEFT JOIN users u2 ON u2.id=ka.user_id
     WHERE kr.okr_id=$1
     GROUP BY kr.id, v.name, v.ini`,
    [okrId]
  );
  okr.krs = krs;
  return okr;
}

// GET /api/okrs — wszystkie OKR zakładu
router.get('/', requireAuth, async (req, res) => {
  try {
    const { quarter } = req.query;
    let sql = `SELECT o.id FROM okrs o WHERE o.plant_id=$1`;
    const params = [req.user.plant_id];
    if (quarter) { sql += ` AND o.quarter=$2`; params.push(quarter); }
    sql += ' ORDER BY o.id';

    const { rows } = await query(sql, params);
    const okrs = await Promise.all(rows.map(r => fetchOKR(r.id, req.user.plant_id)));
    res.json(okrs.filter(Boolean));
  } catch (err) {
    console.error('[okrs GET /]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// GET /api/okrs/:id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const okr = await fetchOKR(req.params.id, req.user.plant_id);
    if (!okr) return res.status(404).json({ error: 'OKR nie znaleziony' });
    res.json(okr);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/okrs — utwórz OKR
router.post('/', requireAuth, requireRole('admin', 'owner'), async (req, res) => {
  const { objective, area, quarter, ownerId, krs } = req.body;
  if (!objective) return res.status(400).json({ error: 'objective jest wymagane' });

  try {
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO okrs (plant_id,objective,area,quarter,owner_id,created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [req.user.plant_id, objective,
         area||'Produkcja', quarter||'Q1 2025',
         ownerId||req.user.id, req.user.id]
      );
      const okrId = rows[0].id;

      if (krs && krs.length) {
        for (const kr of krs) {
          const { rows: krRows } = await client.query(
            `INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [okrId, kr.text, kr.target||null, kr.scope||null, kr.pct||0, kr.verifierId||null]
          );
          const krId = krRows[0].id;
          if (kr.execIds?.length) {
            for (const uid of kr.execIds) {
              await client.query(
                'INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
                [krId, uid]
              );
            }
          }
        }
      }
      return okrId;
    });

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'okr',$4,'Dodano OKR',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, result, objective.slice(0,80)]
    );

    const okr = await fetchOKR(result, req.user.plant_id);
    res.status(201).json(okr);
  } catch (err) {
    console.error('[okrs POST]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// PATCH /api/okrs/:id — edycja OKR
router.patch('/:id', requireAuth, requireRole('admin', 'owner'), async (req, res) => {
  const { objective, area, quarter, ownerId } = req.body;
  try {
    const updates = []; const params = []; let i = 1;
    if (objective) { updates.push(`objective=$${i++}`); params.push(objective); }
    if (area)      { updates.push(`area=$${i++}`);      params.push(area); }
    if (quarter)   { updates.push(`quarter=$${i++}`);   params.push(quarter); }
    if (ownerId)   { updates.push(`owner_id=$${i++}`);  params.push(ownerId); }
    if (!updates.length) return res.status(400).json({ error: 'Brak pól do aktualizacji' });

    params.push(req.params.id, req.user.plant_id);
    const { rows } = await query(
      `UPDATE okrs SET ${updates.join(',')} WHERE id=$${i++} AND plant_id=$${i} RETURNING id`,
      params
    );
    if (!rows.length) return res.status(404).json({ error: 'OKR nie znaleziony' });

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action)
       VALUES ($1,$2,$3,'okr',$4,'Edytowano OKR')`,
      [req.user.plant_id, req.user.id, req.user.name, req.params.id]
    );
    res.json(await fetchOKR(req.params.id, req.user.plant_id));
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// DELETE /api/okrs/:id
router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    await query('DELETE FROM okrs WHERE id=$1 AND plant_id=$2', [req.params.id, req.user.plant_id]);
    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action)
       VALUES ($1,$2,$3,'okr',$4,'Usunięto OKR')`,
      [req.user.plant_id, req.user.id, req.user.name, req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// ── KEY RESULTS ─────────────────────────────────────────────

// PATCH /api/okrs/:okrId/krs/:krId — aktualizuj postęp KR
router.patch('/:okrId/krs/:krId', requireAuth, async (req, res) => {
  const { pct, text, target, scope, verifierId, execIds } = req.body;
  const { okrId, krId } = req.params;

  // Sprawdź czy KR należy do OKR tego zakładu
  const { rows: check } = await query(
    `SELECT kr.id FROM key_results kr JOIN okrs o ON o.id=kr.okr_id
     WHERE kr.id=$1 AND kr.okr_id=$2 AND o.plant_id=$3`,
    [krId, okrId, req.user.plant_id]
  );
  if (!check.length) return res.status(404).json({ error: 'Key Result nie znaleziony' });

  // Sprawdź uprawnienia: admin, owner lub realizujący przypisany do KR
  if (req.user.sys_role === 'member' || req.user.sys_role === 'viewer') {
    const { rows: asgn } = await query(
      'SELECT 1 FROM kr_assignments WHERE kr_id=$1 AND user_id=$2',
      [krId, req.user.id]
    );
    if (!asgn.length && req.user.sys_role !== 'owner')
      return res.status(403).json({ error: 'Nie jesteś przypisany do tego Key Result' });
  }

  try {
    const updates = []; const params = []; let i = 1;
    if (pct !== undefined) { updates.push(`pct=$${i++}`);         params.push(Math.min(100, Math.max(0, pct))); }
    if (text)              { updates.push(`text=$${i++}`);        params.push(text); }
    if (target)            { updates.push(`target=$${i++}`);      params.push(target); }
    if (scope)             { updates.push(`scope=$${i++}`);       params.push(scope); }
    if (verifierId)        { updates.push(`verifier_id=$${i++}`); params.push(verifierId); }

    if (updates.length) {
      params.push(krId);
      await query(`UPDATE key_results SET ${updates.join(',')} WHERE id=$${i}`, params);
    }

    // Aktualizuj przypisanych realizujących
    if (execIds !== undefined) {
      await query('DELETE FROM kr_assignments WHERE kr_id=$1', [krId]);
      for (const uid of execIds) {
        await query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [krId, uid]);
      }
    }

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'kr',$4,'Zaktualizowano KR',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, krId,
       pct !== undefined ? `Postęp: ${pct}%` : 'Edycja pól']
    );

    res.json(await fetchOKR(okrId, req.user.plant_id));
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/okrs/:okrId/krs — dodaj KR
router.post('/:okrId/krs', requireAuth, requireRole('admin', 'owner'), async (req, res) => {
  const { text, target, scope, pct, verifierId, execIds } = req.body;
  if (!text) return res.status(400).json({ error: 'text jest wymagane' });

  const { rows: okrCheck } = await query(
    'SELECT id FROM okrs WHERE id=$1 AND plant_id=$2', [req.params.okrId, req.user.plant_id]
  );
  if (!okrCheck.length) return res.status(404).json({ error: 'OKR nie znaleziony' });

  try {
    const { rows } = await query(
      `INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [req.params.okrId, text, target||null, scope||null, pct||0, verifierId||null]
    );
    const krId = rows[0].id;
    if (execIds?.length) {
      for (const uid of execIds) {
        await query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [krId, uid]);
      }
    }
    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'kr',$4,'Dodano Key Result',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, krId, text.slice(0,80)]
    );
    res.status(201).json(await fetchOKR(req.params.okrId, req.user.plant_id));
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// DELETE /api/okrs/:okrId/krs/:krId
router.delete('/:okrId/krs/:krId', requireAuth, requireRole('admin'), async (req, res) => {
  await query('DELETE FROM key_results WHERE id=$1', [req.params.krId]);
  await query(
    `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action)
     VALUES ($1,$2,$3,'kr',$4,'Usunięto Key Result')`,
    [req.user.plant_id, req.user.id, req.user.name, req.params.krId]
  );
  res.json({ ok: true });
});

module.exports = router;
