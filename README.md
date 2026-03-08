# PRODPLAN v5 — Backend API

System OKR dla zakładów produkcyjnych.  
Node.js + Express + PostgreSQL + WebSocket.

---

## ⚡ Szybki start (5 minut)

### Opcja A — Docker (najprostsze, zero konfiguracji)

```bash
# 1. Sklonuj / wypakuj folder prodplan-backend
cd prodplan-backend

# 2. Uruchom całość jedną komendą
docker compose up -d

# 3. Utwórz tabele
docker exec prodplan_api node scripts/migrate.js

# 4. Załaduj dane testowe
docker exec prodplan_api node scripts/seed.js

# 5. Sprawdź czy działa
curl http://localhost:3000/api/health
```

API działa na **http://localhost:3000** 🎉

---

### Opcja B — Lokalnie (bez Dockera)

#### Wymagania
- Node.js 18+
- PostgreSQL 14+

#### Kroki

```bash
# 1. Zainstaluj zależności
npm install

# 2. Skopiuj i uzupełnij konfigurację
cp .env.example .env
# Otwórz .env i uzupełnij DB_PASSWORD, JWT_SECRET itp.

# 3. Utwórz bazę danych w PostgreSQL
psql -U postgres -c "CREATE USER prodplan_user WITH PASSWORD 'twoje_haslo';"
psql -U postgres -c "CREATE DATABASE prodplan OWNER prodplan_user;"

# 4. Uruchom migrację (tworzy tabele)
npm run db:migrate

# 5. Załaduj dane testowe
npm run db:seed

# 6. Uruchom serwer (tryb dev z auto-restart)
npm run dev

# LUB tryb produkcyjny
npm start
```

---

## 📋 Konta testowe

| Login | Hasło | Rola |
|-------|-------|------|
| jan.kowalski | Admin2025 | Admin |
| anna.nowak | Jakosc2025 | Właściciel KR |
| piotr.w | Prod2025 | Realizujący |
| magdalena.c | Prod2025 | Realizujący |
| tomasz.b | UR2025 | Realizujący |
| beata.l | HR2025 | Właściciel KR |

---

## 🔌 API — Dokumentacja endpointów

### Autentykacja

```
POST /api/auth/login          → { login, password } → { accessToken, refreshToken, user }
POST /api/auth/refresh         → { refreshToken }    → { accessToken }
POST /api/auth/logout          → { refreshToken }    → { ok }
GET  /api/auth/me              → (wymaga tokenu)     → { user }
```

### Nagłówek autoryzacji (wszystkie chronione endpointy)
```
Authorization: Bearer <accessToken>
```

### Użytkownicy

```
GET    /api/users              → lista użytkowników zakładu
GET    /api/users/:id          → szczegóły użytkownika
POST   /api/users              → dodaj (admin only)
PATCH  /api/users/:id          → edytuj
DELETE /api/users/:id          → dezaktywuj (admin only)
```

### OKR

```
GET    /api/okrs               → wszystkie OKR + KR-y (opcjonalnie ?quarter=Q1+2025)
GET    /api/okrs/:id           → szczegóły OKR z KR-ami
POST   /api/okrs               → utwórz OKR (admin/owner)
PATCH  /api/okrs/:id           → edytuj OKR
DELETE /api/okrs/:id           → usuń (admin)

POST   /api/okrs/:id/krs       → dodaj Key Result
PATCH  /api/okrs/:id/krs/:krId → aktualizuj KR (postęp, przypisania)
DELETE /api/okrs/:id/krs/:krId → usuń KR (admin)
```

### Dowody realizacji (workflow)

```
POST /api/proofs/:krId/submit  → zgłoś realizację { proofText, pct }
POST /api/proofs/:krId/approve → zatwierdź { comment? }
POST /api/proofs/:krId/reject  → odrzuć { comment? }
GET  /api/proofs/pending       → lista oczekujących na zatwierdzenie
```

### Cele SMART

```
GET    /api/smarts             → lista
POST   /api/smarts             → utwórz
PATCH  /api/smarts/:id         → edytuj
DELETE /api/smarts/:id         → usuń (admin)
```

### Historia zmian

```
GET    /api/log                → historia (?limit=100&offset=0)
DELETE /api/log                → wyczyść (admin only)
```

### Health check

```
GET /api/health               → status serwera i bazy danych
```

---

## 🔄 WebSocket — Real-time (TV + Mobile)

Połącz się z:
```
ws://localhost:3000/ws?token=<accessToken>&plantId=<id>
```

Zdarzenia wysyłane przez serwer:

| Typ | Kiedy |
|-----|-------|
| `CONNECTED` | Po podłączeniu |
| `PROOF_SUBMITTED` | Realizujący zgłosił dowód |
| `PROOF_APPROVED` | Kierownik zatwierdził |
| `PROOF_REJECTED` | Kierownik odrzucił |

---

## 📁 Struktura projektu

```
prodplan-backend/
├── src/
│   ├── index.js          ← Główny serwer + WebSocket
│   ├── db/
│   │   └── pool.js       ← Połączenie PostgreSQL
│   ├── middleware/
│   │   └── auth.js       ← JWT middleware + role guard
│   └── routes/
│       ├── auth.js       ← Login, refresh, logout
│       ├── users.js      ← CRUD użytkownicy
│       ├── okrs.js       ← OKR + Key Results
│       ├── proofs.js     ← Workflow dowodów
│       └── smarts.js     ← SMART goals + log
├── scripts/
│   ├── migrate.js        ← Tworzy tabele w DB
│   └── seed.js           ← Dane testowe
├── .env.example          ← Szablon konfiguracji
├── docker-compose.yml    ← Uruchomienie jedną komendą
├── Dockerfile
└── package.json
```

---

## 🔗 Podłączenie frontendu (prodplan-v5.html)

Dodaj na górze pliku v5.html przed `</head>`:

```html
<script>
const API = 'http://localhost:3000/api';

// Zastąp dotychczasowe funkcje load/save wywołaniami API
async function apiLogin(login, password) {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  localStorage.setItem('pp5_token', data.accessToken);
  localStorage.setItem('pp5_refresh', data.refreshToken);
  return data;
}

async function apiFetch(path, options = {}) {
  const token = localStorage.getItem('pp5_token');
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      ...(options.headers || {})
    }
  });
  if (res.status === 401) {
    // Spróbuj odświeżyć token
    const refreshed = await refreshAccessToken();
    if (refreshed) return apiFetch(path, options);
    doLogout();
    return;
  }
  return res.json();
}
</script>
```

---

## 🔒 Bezpieczeństwo produkcyjne

Przed wdrożeniem na serwer:

1. **Zmień sekrety JWT** w `.env` na losowe ciągi 64+ znaków
2. **Zmień hasło PostgreSQL** na silne
3. **Wyłącz seed** — nie uruchamiaj `seed.js` na produkcji
4. **HTTPS** — postaw nginx/Caddy z TLS przed API
5. **Firewall** — port 5432 tylko lokalnie, 3000 za reverse proxy

Przykładowy nginx config:
```nginx
server {
    listen 443 ssl;
    server_name prodplan.twoj-zaklad.pl;

    location /api/ {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
    }
}
```
