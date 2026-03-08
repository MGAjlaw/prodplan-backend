// src/index.js — Główny plik serwera PRODPLAN v5
require('dotenv').config();
const express    = require('express');
const http       = require('http');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');
const { WebSocketServer } = require('ws');
const { pool }   = require('./db/pool');

const authRouter   = require('./routes/auth');
const usersRouter  = require('./routes/users');
const okrsRouter   = require('./routes/okrs');
const proofsRouter = require('./routes/proofs');
const smartsRouter = require('./routes/smarts');
const { logRouter } = require('./routes/smarts');
const extrasRouter = require('./routes/extras');

const app    = express();
const server = http.createServer(app);

// ── CORS ────────────────────────────────────────────────────
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173')
  .split(',').map(s => s.trim());

app.use(cors({
  origin: (origin, cb) => {
    // Zezwól na brak origina (curl, Postman, pliki lokalne)
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error(`CORS: ${origin} nie jest na liście`));
  },
  credentials: true,
}));

// ── SECURITY & MIDDLEWARE ────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use(express.json({ limit: '1mb' }));

// Rate limiting — ochrona przed bruteforce
app.use('/api/auth/login', rateLimit({
  windowMs: 15 * 60 * 1000,  // 15 minut
  max: 20,
  message: { error: 'Zbyt wiele prób logowania. Poczekaj 15 minut.' },
  standardHeaders: true,
}));
app.use('/api/', rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: { error: 'Zbyt wiele zapytań. Spróbuj za chwilę.' },
}));

// ── ROUTES ───────────────────────────────────────────────────
app.use('/api/auth',   authRouter);
app.use('/api/users',  usersRouter);
app.use('/api/okrs',   okrsRouter);
app.use('/api/proofs', proofsRouter);
app.use('/api/smarts', smartsRouter);
app.use('/api/log',    logRouter);
app.use('/api/extras', extrasRouter);

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      version: '5.0.0',
      db: 'connected',
      uptime: Math.round(process.uptime()),
      ts: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

// 404
app.use((req, res) => {
  res.status(404).json({ error: `Endpoint ${req.method} ${req.path} nie istnieje` });
});

// Globalny handler błędów
app.use((err, req, res, _next) => {
  console.error('[ERROR]', err.message);
  res.status(err.status || 500).json({ error: err.message || 'Błąd serwera' });
});

// ── WEBSOCKET — real-time dla TV i mobile ────────────────────
const wss = new WebSocketServer({ server, path: '/ws' });

// Mapa połączeń: plantId → Set<ws>
const clients = new Map();

wss.on('connection', (ws, req) => {
  const params = new URLSearchParams(req.url.replace('/ws?', ''));
  const plantId = parseInt(params.get('plantId'));
  const token   = params.get('token');

  // Prosta weryfikacja tokenu
  if (!token || !plantId) { ws.close(4001, 'Brak tokenu'); return; }
  try {
    const jwt = require('jsonwebtoken');
    jwt.verify(token, process.env.JWT_SECRET);
  } catch { ws.close(4001, 'Nieprawidłowy token'); return; }

  if (!clients.has(plantId)) clients.set(plantId, new Set());
  clients.get(plantId).add(ws);

  ws.on('close', () => clients.get(plantId)?.delete(ws));
  ws.on('error', () => clients.get(plantId)?.delete(ws));

  // Potwierdzenie połączenia
  ws.send(JSON.stringify({ type: 'CONNECTED', ts: new Date().toISOString() }));
  console.log(`[WS] Klient podłączony — zakład ${plantId} (łącznie: ${clients.get(plantId).size})`);
});

// Funkcja rozgłaszania — dostępna dla routerów przez app.locals
function broadcast(message) {
  const { plantId, ...rest } = message;
  const plant = clients.get(plantId);
  if (!plant?.size) return;
  const payload = JSON.stringify({ ...rest, ts: new Date().toISOString() });
  plant.forEach(ws => {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  });
}
app.locals.broadcast = broadcast;

// ── START ─────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000');
server.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════════════╗
║         PRODPLAN v5 — Backend API             ║
╠═══════════════════════════════════════════════╣
║  HTTP  : http://localhost:${PORT}                ║
║  WS    : ws://localhost:${PORT}/ws               ║
║  Środow: ${(process.env.NODE_ENV || 'development').padEnd(36)}║
╚═══════════════════════════════════════════════╝
  `);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('[SIGTERM] Zamykam serwer...');
  server.close(async () => {
    await pool.end();
    console.log('[SIGTERM] Gotowe.');
    process.exit(0);
  });
});
