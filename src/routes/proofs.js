// src/routes/proofs.js — Workflow dowodów realizacji
const router = require('express').Router();
const { query } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

// Sprawdź czy KR należy do zakładu użytkownika
async function getKR(krId, plantId) {
  const { rows } = await query(
    `SELECT kr.*, o.plant_id, o.objective, o.id AS okr_id
     FROM key_results kr JOIN okrs o ON o.id=kr.okr_id
     WHERE kr.id=$1 AND o.plant_id=$2`,
    [krId, plantId]
  );
  return rows[0] || null;
}

// POST /api/proofs/:krId/submit — realizujący zgłasza dowód
router.post('/:krId/submit', requireAuth, async (req, res) => {
  const { proofText, pct } = req.body;
  if (!proofText?.trim()) return res.status(400).json({ error: 'Opis dowodu jest wymagany' });

  const kr = await getKR(req.params.krId, req.user.plant_id);
  if (!kr) return res.status(404).json({ error: 'Key Result nie znaleziony' });

  // Sprawdź czy jest przypisany (admin i owner mogą wszystko)
  if (req.user.sys_role === 'member') {
    const { rows } = await query(
      'SELECT 1 FROM kr_assignments WHERE kr_id=$1 AND user_id=$2',
      [req.params.krId, req.user.id]
    );
    if (!rows.length) return res.status(403).json({ error: 'Nie jesteś przypisany do tego zadania' });
  }

  // Sprawdź czy nie ma już aktywnego dowodu
  const { rows: existing } = await query(
    `SELECT id FROM task_proofs WHERE kr_id=$1 AND status='waiting'`,
    [req.params.krId]
  );
  if (existing.length) return res.status(409).json({ error: 'Istnieje już dowód oczekujący na zatwierdzenie' });

  try {
    // Aktualizuj postęp KR
    const newPct = Math.min(100, Math.max(0, parseInt(pct) || kr.pct));
    await query('UPDATE key_results SET pct=$1 WHERE id=$2', [newPct, req.params.krId]);

    // Zapisz dowód
    const { rows } = await query(
      `INSERT INTO task_proofs (kr_id, proof_text, pct_at_submit, submitted_by, status)
       VALUES ($1,$2,$3,$4,'waiting') RETURNING *`,
      [req.params.krId, proofText.trim(), newPct, req.user.id]
    );

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'proof',$4,'Zgłoszono realizację',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, rows[0].id, kr.text?.slice(0, 80)]
    );

    // Wyślij powiadomienie WebSocket
    req.app.locals.broadcast?.({
      type: 'PROOF_SUBMITTED',
      plantId: req.user.plant_id,
      krId: req.params.krId,
      submittedBy: req.user.name,
    });

    res.status(201).json({ ok: true, proof: rows[0] });
  } catch (err) {
    console.error('[proofs/submit]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/proofs/:krId/approve — kierownik zatwierdza
router.post('/:krId/approve', requireAuth, async (req, res) => {
  const { comment } = req.body;

  const kr = await getKR(req.params.krId, req.user.plant_id);
  if (!kr) return res.status(404).json({ error: 'Key Result nie znaleziony' });

  // Tylko weryfikator, właściciel OKR lub admin mogą zatwierdzać
  if (req.user.sys_role === 'member') {
    return res.status(403).json({ error: 'Brak uprawnień do zatwierdzania' });
  }
  if (req.user.sys_role === 'owner' && kr.verifier_id !== req.user.id) {
    // Sprawdź czy jest właścicielem OKR
    const { rows: ownerCheck } = await query(
      'SELECT 1 FROM okrs WHERE id=$1 AND owner_id=$2', [kr.okr_id, req.user.id]
    );
    if (!ownerCheck.length)
      return res.status(403).json({ error: 'Tylko weryfikator lub właściciel OKR może zatwierdzać' });
  }

  const { rows: pending } = await query(
    `SELECT id FROM task_proofs WHERE kr_id=$1 AND status='waiting'`,
    [req.params.krId]
  );
  if (!pending.length) return res.status(404).json({ error: 'Brak dowodu oczekującego na zatwierdzenie' });

  try {
    await query(
      `UPDATE task_proofs SET status='approved', approved_by=$1, approved_at=NOW(), approver_comment=$2
       WHERE id=$3`,
      [req.user.id, comment?.trim() || null, pending[0].id]
    );

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'proof',$4,'Zatwierdzono realizację',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, pending[0].id,
       comment ? `Komentarz: ${comment.slice(0,80)}` : kr.text?.slice(0,80)]
    );

    req.app.locals.broadcast?.({
      type: 'PROOF_APPROVED',
      plantId: req.user.plant_id,
      krId: req.params.krId,
      approvedBy: req.user.name,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// POST /api/proofs/:krId/reject — kierownik odrzuca
router.post('/:krId/reject', requireAuth, async (req, res) => {
  const { comment } = req.body;

  const kr = await getKR(req.params.krId, req.user.plant_id);
  if (!kr) return res.status(404).json({ error: 'Key Result nie znaleziony' });

  if (req.user.sys_role === 'member')
    return res.status(403).json({ error: 'Brak uprawnień do odrzucania' });

  const { rows: pending } = await query(
    `SELECT id FROM task_proofs WHERE kr_id=$1 AND status='waiting'`,
    [req.params.krId]
  );
  if (!pending.length) return res.status(404).json({ error: 'Brak dowodu oczekującego' });

  try {
    await query(
      `UPDATE task_proofs SET status='rejected', approved_by=$1, approved_at=NOW(), approver_comment=$2
       WHERE id=$3`,
      [req.user.id, comment?.trim() || null, pending[0].id]
    );

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'proof',$4,'Odrzucono dowód',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, pending[0].id,
       comment || 'Brak komentarza']
    );

    req.app.locals.broadcast?.({
      type: 'PROOF_REJECTED',
      plantId: req.user.plant_id,
      krId: req.params.krId,
      rejectedBy: req.user.name,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// GET /api/proofs/pending — wszystkie oczekujące dla bieżącego użytkownika
router.get('/pending', requireAuth, async (req, res) => {
  try {
    let sql, params;
    if (req.user.sys_role === 'admin') {
      // Admin widzi wszystko
      sql = `SELECT tp.*, kr.text AS kr_text, o.objective, o.area,
               su.name AS submitted_by_name
             FROM task_proofs tp
             JOIN key_results kr ON kr.id=tp.kr_id
             JOIN okrs o ON o.id=kr.okr_id
             JOIN users su ON su.id=tp.submitted_by
             WHERE o.plant_id=$1 AND tp.status='waiting'
             ORDER BY tp.submitted_at`;
      params = [req.user.plant_id];
    } else {
      // Owner/weryfikator widzi tylko swoje
      sql = `SELECT tp.*, kr.text AS kr_text, o.objective, o.area,
               su.name AS submitted_by_name
             FROM task_proofs tp
             JOIN key_results kr ON kr.id=tp.kr_id
             JOIN okrs o ON o.id=kr.okr_id
             JOIN users su ON su.id=tp.submitted_by
             WHERE o.plant_id=$1 AND tp.status='waiting'
               AND (kr.verifier_id=$2 OR o.owner_id=$2)
             ORDER BY tp.submitted_at`;
      params = [req.user.plant_id, req.user.id];
    }
    const { rows } = await query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

module.exports = router;
