// src/routes/extras.js — Dodatkowe endpointy: reset hasła, check-in, alerty, prezentacja
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { query } = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');

const ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || '12');

// ── RESET HASŁA (admin resetuje dla użytkownika) ─────────
// POST /api/extras/reset-password/:userId
router.post('/reset-password/:userId', requireAuth, requireRole('admin'), async (req, res) => {
  const { newPassword } = req.body;
  if (!newPassword || newPassword.length < 6)
    return res.status(400).json({ error: 'Hasło musi mieć minimum 6 znaków' });

  try {
    const hash = await bcrypt.hash(newPassword, ROUNDS);
    const { rows } = await query(
      `UPDATE users SET password_hash=$1 WHERE id=$2 AND plant_id=$3 RETURNING name`,
      [hash, req.params.userId, req.user.plant_id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Użytkownik nie znaleziony' });

    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,entity_id,action,detail)
       VALUES ($1,$2,$3,'user',$4,'Reset hasła',$5)`,
      [req.user.plant_id, req.user.id, req.user.name, req.params.userId,
       `Admin zresetował hasło dla: ${rows[0].name}`]
    );
    res.json({ ok: true, message: `Hasło zresetowane dla ${rows[0].name}` });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// Użytkownik zmienia własne hasło
// POST /api/extras/change-password
router.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword)
    return res.status(400).json({ error: 'Wymagane: currentPassword i newPassword' });
  if (newPassword.length < 6)
    return res.status(400).json({ error: 'Nowe hasło musi mieć minimum 6 znaków' });

  try {
    const { rows } = await query(
      'SELECT password_hash FROM users WHERE id=$1', [req.user.id]
    );
    const ok = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Nieprawidłowe obecne hasło' });

    const hash = await bcrypt.hash(newPassword, ROUNDS);
    await query('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, req.user.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// ── WEEKLY CHECK-IN ──────────────────────────────────────
// POST /api/extras/checkin
router.post('/checkin', requireAuth, async (req, res) => {
  const { status, comment } = req.body; // status: 'red'|'yellow'|'green'
  if (!['red', 'yellow', 'green'].includes(status))
    return res.status(400).json({ error: 'status musi być: red, yellow lub green' });

  try {
    // Zapisz w change_log jako check-in
    await query(
      `INSERT INTO change_log (plant_id,user_id,user_name,entity_type,action,detail)
       VALUES ($1,$2,$3,'checkin','Check-in tygodniowy',$4)`,
      [req.user.plant_id, req.user.id, req.user.name,
       JSON.stringify({ status, comment: comment || '' })]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// GET /api/extras/checkins — ostatnie check-iny zespołu
router.get('/checkins', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT cl.*, u.ini, u.color FROM change_log cl
       JOIN users u ON u.id = cl.user_id
       WHERE cl.plant_id=$1 AND cl.entity_type='checkin'
       AND cl.created_at > NOW() - INTERVAL '7 days'
       ORDER BY cl.created_at DESC`,
      [req.user.plant_id]
    );
    const checkins = rows.map(r => ({
      ...r,
      data: JSON.parse(r.detail || '{}')
    }));
    res.json(checkins);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// ── ALERTY ───────────────────────────────────────────────
// GET /api/extras/alerts — generuje alerty dla zakładu
router.get('/alerts', requireAuth, async (req, res) => {
  try {
    const alerts = [];

    // 1. Dowody czekające > 48h
    const { rows: waitingProofs } = await query(
      `SELECT tp.id, tp.submitted_at, kr.text AS kr_text,
              su.name AS submitted_by, o.objective
       FROM task_proofs tp
       JOIN key_results kr ON kr.id = tp.kr_id
       JOIN okrs o ON o.id = kr.okr_id
       JOIN users su ON su.id = tp.submitted_by
       WHERE o.plant_id=$1 AND tp.status='waiting'
       AND tp.submitted_at < NOW() - INTERVAL '48 hours'`,
      [req.user.plant_id]
    );
    waitingProofs.forEach(p => alerts.push({
      type: 'waiting_proof',
      severity: 'warning',
      icon: '⚠',
      title: 'Dowód czeka na zatwierdzenie',
      message: `"${p.kr_text}" — zgłoszone przez ${p.submitted_by} ponad 48h temu`,
      krText: p.kr_text,
      objective: p.objective,
      since: p.submitted_at,
    }));

    // 2. KR-y poniżej 30% bez aktualizacji 7 dni
    const { rows: staleKRs } = await query(
      `SELECT kr.id, kr.text, kr.pct, o.objective, o.area
       FROM key_results kr
       JOIN okrs o ON o.id = kr.okr_id
       WHERE o.plant_id=$1 AND kr.pct < 30
       AND kr.updated_at < NOW() - INTERVAL '7 days'`,
      [req.user.plant_id]
    );
    staleKRs.forEach(k => alerts.push({
      type: 'stale_kr',
      severity: 'danger',
      icon: '💤',
      title: 'Nieaktywny Key Result',
      message: `"${k.text}" — ${k.pct}% postępu, brak aktualizacji od 7 dni`,
      krText: k.text,
      objective: k.objective,
      pct: k.pct,
    }));

    // 3. KR-y zagrożone (pct < 40%)
    const { rows: atRiskKRs } = await query(
      `SELECT kr.id, kr.text, kr.pct, o.objective, o.area,
              u.name AS exec_name
       FROM key_results kr
       JOIN okrs o ON o.id = kr.okr_id
       LEFT JOIN kr_assignments ka ON ka.kr_id = kr.id
       LEFT JOIN users u ON u.id = ka.user_id
       WHERE o.plant_id=$1 AND kr.pct < 40
       AND NOT EXISTS (
         SELECT 1 FROM task_proofs tp
         WHERE tp.kr_id = kr.id AND tp.status IN ('waiting','approved')
       )`,
      [req.user.plant_id]
    );
    atRiskKRs.forEach(k => alerts.push({
      type: 'at_risk',
      severity: 'danger',
      icon: '🚨',
      title: 'Key Result zagrożony',
      message: `"${k.text}" — tylko ${k.pct}% postępu`,
      krText: k.text,
      objective: k.objective,
      pct: k.pct,
      execName: k.exec_name,
    }));

    res.json({
      total: alerts.length,
      alerts,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[alerts]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// ── TRYB PREZENTACJI ─────────────────────────────────────
// GET /api/extras/presentation — dane do ekranu prezentacji kwartalnej
router.get('/presentation', requireAuth, async (req, res) => {
  try {
    // Wszystkie OKR z KR-ami
    const { rows: okrs } = await query(
      `SELECT o.*, u.name AS owner_name
       FROM okrs o LEFT JOIN users u ON u.id = o.owner_id
       WHERE o.plant_id=$1 ORDER BY o.area`,
      [req.user.plant_id]
    );

    const { rows: krs } = await query(
      `SELECT kr.*, o.plant_id,
         COALESCE(
           json_agg(DISTINCT jsonb_build_object('name',u2.name,'ini',u2.ini,'color',u2.color))
           FILTER (WHERE u2.id IS NOT NULL), '[]'
         ) AS exec_users,
         (SELECT tp.status FROM task_proofs tp WHERE tp.kr_id=kr.id
          ORDER BY tp.submitted_at DESC LIMIT 1) AS proof_status
       FROM key_results kr
       JOIN okrs o ON o.id = kr.okr_id
       LEFT JOIN kr_assignments ka ON ka.kr_id = kr.id
       LEFT JOIN users u2 ON u2.id = ka.user_id
       WHERE o.plant_id=$1
       GROUP BY kr.id, o.plant_id`,
      [req.user.plant_id]
    );

    // Przypisz KR-y do OKR-ów
    const krsByOkr = {};
    krs.forEach(kr => {
      if (!krsByOkr[kr.okr_id]) krsByOkr[kr.okr_id] = [];
      krsByOkr[kr.okr_id].push(kr);
    });

    const slides = okrs.map(okr => {
      const okrKRs = krsByOkr[okr.id] || [];
      const avg = okrKRs.length
        ? Math.round(okrKRs.reduce((a, k) => a + k.pct, 0) / okrKRs.length)
        : 0;
      const approved = okrKRs.filter(k => k.proof_status === 'approved').length;
      const waiting  = okrKRs.filter(k => k.proof_status === 'waiting').length;
      const atRisk   = okrKRs.filter(k => k.pct < 40).length;

      return {
        okrId: okr.id,
        objective: okr.objective,
        area: okr.area,
        quarter: okr.quarter,
        ownerName: okr.owner_name,
        businessContext: okr.business_context || null,
        avgProgress: avg,
        krs: okrKRs.map(k => ({
          id: k.id,
          text: k.text,
          target: k.target,
          pct: k.pct,
          proofStatus: k.proof_status,
          execUsers: k.exec_users,
        })),
        stats: { total: okrKRs.length, approved, waiting, atRisk },
        status: avg >= 70 ? 'on-track' : avg >= 40 ? 'at-risk' : 'behind',
      };
    });

    // Globalne KPI
    const totalKRs   = krs.length;
    const globalAvg  = okrs.length
      ? Math.round(slides.reduce((a, s) => a + s.avgProgress, 0) / slides.length)
      : 0;
    const approvedTotal = krs.filter(k => k.proof_status === 'approved').length;
    const waitingTotal  = krs.filter(k => k.proof_status === 'waiting').length;

    res.json({
      quarter: okrs[0]?.quarter || 'Q1 2025',
      generatedAt: new Date().toISOString(),
      kpis: { globalAvg, totalKRs, approvedTotal, waitingTotal, okrCount: okrs.length },
      slides,
    });
  } catch (err) {
    console.error('[presentation]', err);
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

// ── STATYSTYKI ZAKŁADU ───────────────────────────────────
// GET /api/extras/stats
router.get('/stats', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT
         COUNT(DISTINCT o.id)  AS okr_count,
         COUNT(DISTINCT kr.id) AS kr_count,
         ROUND(AVG(kr.pct))   AS avg_progress,
         COUNT(DISTINCT u.id)  AS user_count,
         SUM(CASE WHEN tp.status='approved' THEN 1 ELSE 0 END) AS approved_count,
         SUM(CASE WHEN tp.status='waiting'  THEN 1 ELSE 0 END) AS waiting_count
       FROM okrs o
       LEFT JOIN key_results kr ON kr.okr_id = o.id
       LEFT JOIN users u ON u.plant_id = o.plant_id AND u.is_active = true
       LEFT JOIN task_proofs tp ON tp.kr_id = kr.id
       WHERE o.plant_id=$1`,
      [req.user.plant_id]
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Błąd serwera' });
  }
});

module.exports = router;
