// scripts/seed.js — Wypełnia bazę danymi testowymi (jak v5 defaults)
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../src/db/pool');

const ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || '12');

async function seed() {
  console.log('🌱 PRODPLAN — Seedowanie bazy danych...');

  await withTransaction(async (client) => {

    // ── Zakład ──────────────────────────────────────────
    const plantRes = await client.query(`
      INSERT INTO plants (name, location)
      VALUES ('Zakład Główny', 'Linia A/B/C')
      ON CONFLICT DO NOTHING
      RETURNING id
    `);
    const plantId = plantRes.rows[0]?.id ||
      (await client.query('SELECT id FROM plants LIMIT 1')).rows[0].id;
    console.log(`  ✓ Zakład id=${plantId}`);

    // ── Użytkownicy ─────────────────────────────────────
    const users = [
      { name: 'Jan Kowalski',      role: 'Kierownik Produkcji', sys_role: 'admin',  ini: 'JK', color: '#ff6b1a', login: 'jan.kowalski',  pass: 'Admin2025'  },
      { name: 'Anna Nowak',        role: 'Spec. ds. Jakości',   sys_role: 'owner',  ini: 'AN', color: '#4d9eff', login: 'anna.nowak',    pass: 'Jakosc2025' },
      { name: 'Piotr Wiśniewski',  role: 'Brygadzista L.1',     sys_role: 'member', ini: 'PW', color: '#00d68f', login: 'piotr.w',       pass: 'Prod2025'   },
      { name: 'Magdalena Czajka',  role: 'Brygadzista L.2',     sys_role: 'member', ini: 'MC', color: '#a78bfa', login: 'magdalena.c',   pass: 'Prod2025'   },
      { name: 'Tomasz Bąk',        role: 'Kierownik UR',        sys_role: 'member', ini: 'TB', color: '#ffcc00', login: 'tomasz.b',      pass: 'UR2025'     },
      { name: 'Beata Lewandowska', role: 'HR / Personalny',     sys_role: 'owner',  ini: 'BL', color: '#f472b6', login: 'beata.l',       pass: 'HR2025'     },
    ];

    const userIds = {};
    for (const u of users) {
      const hash = await bcrypt.hash(u.pass, ROUNDS);
      const res = await client.query(`
        INSERT INTO users (plant_id, name, role, sys_role, ini, color, login, password_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (login) DO UPDATE SET name=EXCLUDED.name RETURNING id
      `, [plantId, u.name, u.role, u.sys_role, u.ini, u.color, u.login, hash]);
      userIds[u.login] = res.rows[0].id;
      console.log(`  ✓ User: ${u.login} (${u.sys_role})`);
    }

    const jk = userIds['jan.kowalski'];
    const an = userIds['anna.nowak'];
    const pw = userIds['piotr.w'];
    const mc = userIds['magdalena.c'];
    const tb = userIds['tomasz.b'];
    const bl = userIds['beata.l'];

    // ── OKR 1: Produkcja ────────────────────────────────
    const okr1 = await client.query(`
      INSERT INTO okrs (plant_id, objective, area, quarter, owner_id, created_by)
      VALUES ($1,'Wzrost produkcji o 20% w gnieździe montażowym','Produkcja','Q1 2025',$2,$2)
      RETURNING id`, [plantId, jk]);
    const o1 = okr1.rows[0].id;

    // KR1-1
    const kr1 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Usprawnienie podajników w maszynie X','redukcja przestojów 15%',
        'Kierownik UR odpowiada za fizyczne usprawnienie, montaż i testy mechaniczne',65,$2)
      RETURNING id`, [o1, jk]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr1.rows[0].id, tb]);
    // Proof approved
    await client.query(`
      INSERT INTO task_proofs (kr_id,proof_text,pct_at_submit,submitted_by,status,approved_by,approved_at,approver_comment)
      VALUES ($1,'Wymieniono podajniki taśmowe w maszynach X1 i X2. 3 testy wydajnościowe — wyniki powyżej normy.',
        65,$2,'approved',$3,NOW(),'Potwierdzam — wzrost wydajności +22%.')
    `, [kr1.rows[0].id, tb, jk]);

    // KR1-2
    const kr2 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Optymalizacja czasu cyklu na linii A','skrócenie o 18%',
        'Brygadzista L.1 analizuje i wdraża zmiany procesu',40,$2) RETURNING id`, [o1, jk]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr2.rows[0].id, pw]);

    // KR1-3 (waiting)
    const kr3 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Wdrożenie systemu Poka-Yoke na stanowisku 3','0 błędów montażu',
        'Brygadziści projektują i testują zabezpieczenia',25,$2) RETURNING id`, [o1, an]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr3.rows[0].id, pw]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr3.rows[0].id, mc]);
    await client.query(`
      INSERT INTO task_proofs (kr_id,proof_text,pct_at_submit,submitted_by,status)
      VALUES ($1,'Zaprojektowano prowadnice i blokady. Trwają testy na stanowisku 3.',25,$2,'waiting')
    `, [kr3.rows[0].id, pw]);

    // ── OKR 2: Jakość ───────────────────────────────────
    const okr2 = await client.query(`
      INSERT INTO okrs (plant_id,objective,area,quarter,owner_id,created_by)
      VALUES ($1,'Reklamacje klientów poniżej 2%','Jakość','Q1 2025',$2,$2) RETURNING id`, [plantId, an]);
    const o2 = okr2.rows[0].id;

    const kr4 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Wdrożenie kontroli SPC na linii 2','SPC aktywne 100%',
        'Brygadzista L.2 szkoli operatorów i uruchamia system',55,$2) RETURNING id`, [o2, an]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr4.rows[0].id, mc]);

    const kr5 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Audyt dostawców komponentów','3 audyty z raportami',
        'Specjalista jakości przeprowadza i dokumentuje audyty',70,$2) RETURNING id`, [o2, jk]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr5.rows[0].id, an]);

    // ── OKR 3: BHP ──────────────────────────────────────
    const okr3 = await client.query(`
      INSERT INTO okrs (plant_id,objective,area,quarter,owner_id,created_by)
      VALUES ($1,'Zero wypadków — kultura bezpieczeństwa BHP','Bezpieczeństwo','Q1 2025',$2,$2)
      RETURNING id`, [plantId, pw]);
    const o3 = okr3.rows[0].id;

    const kr6 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Szkolenia BHP dla całej załogi','100% przeszkolonych',
        'Kierownik UR organizuje i prowadzi szkolenia',85,$2) RETURNING id`, [o3, jk]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr6.rows[0].id, tb]);

    const kr7 = await client.query(`
      INSERT INTO key_results (okr_id,text,target,scope,pct,verifier_id)
      VALUES ($1,'Audyty 5S — co 2 tygodnie','8 audytów w kwartale',
        'Brygadziści i UR przeprowadzają audyty i dokumentują wyniki',75,$2) RETURNING id`, [o3, jk]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr7.rows[0].id, pw]);
    await client.query('INSERT INTO kr_assignments (kr_id,user_id) VALUES ($1,$2)', [kr7.rows[0].id, tb]);

    // ── Cele SMART ──────────────────────────────────────
    const smarts = [
      { goal: 'Zmniejszyć braki na linii 1 o 40%',       owner: jk, msr: 'z 5% do 3%',       date: '2025-03-31', status: 'on-track', pct: 65 },
      { goal: 'System 5S w magazynie',                    owner: tb, msr: '5 stref ocena A',   date: '2025-02-28', status: 'behind',   pct: 30 },
      { goal: 'Przeszkolić 20 pracowników TPM',           owner: pw, msr: '20 certyfikatów',   date: '2025-03-15', status: 'on-track', pct: 80 },
      { goal: 'Zredukować absencje działu montażu',       owner: bl, msr: 'z 8% do 5%',        date: '2025-04-30', status: 'at-risk',  pct: 45 },
    ];
    for (const s of smarts) {
      await client.query(`
        INSERT INTO smart_goals (plant_id,goal,owner_id,measurable,deadline,status,pct)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [plantId, s.goal, s.owner, s.msr, s.date, s.status, s.pct]);
    }
    console.log(`  ✓ ${smarts.length} cele SMART`);

    // ── Historia zmian ───────────────────────────────────
    await client.query(`
      INSERT INTO change_log (plant_id,user_id,user_name,entity_type,action,detail)
      VALUES ($1,$2,'Jan Kowalski','okr','Seed danych testowych','PRODPLAN v5 — dane startowe')
    `, [plantId, jk]);

    console.log('✅ Seed zakończony pomyślnie!');
    console.log('\n📋 Konta testowe:');
    console.log('   jan.kowalski / Admin2025   (Admin)');
    console.log('   anna.nowak  / Jakosc2025  (Właściciel KR)');
    console.log('   piotr.w     / Prod2025    (Realizujący)');
    console.log('   tomasz.b    / UR2025      (Realizujący)');
  });

  await pool.end();
}

seed().catch(err => {
  console.error('❌', err.message);
  process.exit(1);
});
