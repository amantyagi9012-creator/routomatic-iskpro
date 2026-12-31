# Routomatic ISKPRO — Transportation Management System

Employee Pick & Drop Route Planner + Employee Portal for **ISKPRO Private Limited**, featuring 5-Seater (4 emp) & 7-Seater (6 emp) cab optimization, live Google Maps traffic & 5-minute ETA sync, real-time Employee Trip Tracking, WhatsApp SOS alerts, and multi-sheet Excel reports.

---

## End-User Documentation

### 1. Admin Portal
- **Login**: Sign in at `/` using your Admin ID (`admin` or `+91-8077483002`) and password.
- **Create Employee Accounts**: Click **Add Employee**, enter Name, Phone, and Address (using instant Google Maps/Photon typeahead or map pin). Leaving **Employee ID** or **Portal Password** blank auto-generates a unique ID (e.g. `ISK-101`) and secure password, shown in a copyable credentials modal. Use the key icon on any employee card to reset/regenerate their password.
- **Generate Night Shift Routes**: Switch to the **Routes** tab, select your fleet strategy (**Auto-Mix**, **7-Seater First**, **5-Seater First**, or **Custom**), and click **Generate Pick & Drop Route Plan** to generate both **Evening Pick-Up** and **Morning Drop-Off** routes with numbered map badges (`1`, `2`, `3` + employee name) and dark high-contrast route lines.
- **Live Tracking & SOS Alerts**: Open the **Live** tab (auto-refreshes every 6 seconds) to monitor active employee trips on the map and respond to / resolve SOS emergency alerts.
- **Excel & Print Reports**: Click **Excel** to download a 5-sheet `.xls` workbook (`Summary and Stock`, `Evening Pick-Up`, `Morning Drop-Off`, `Employee Directory`, `Trip History`), or **Print** for a printable driver manifest.

### 2. Employee Portal
- **Login**: Employees sign in on the same login page using their assigned **Employee ID** (e.g. `ISK-101`) or registered mobile number and password.
- **Pick-Up & Drop-Off Schedule**: Set preferred **Pick-Up Time** and **Drop-Off Time** and click **Save My Timings**.
- **Trip Start & Drop Done**: Choose **Evening Pick-Up** or **Morning Drop-Off**, tap **Trip Start** when boarding (shares live GPS with Admin), and tap **Drop Done** when safely dropped.
- **SOS Emergency**: Tap **SOS EMERGENCY (WhatsApp Admin)** to immediately log an active SOS alert on the Admin Live Map and open WhatsApp with your live Google Maps GPS link pre-filled for the Admin.
- **Trip History**: View **Daily** or **Monthly** trip logs with start/end times, duration, and locations.

---

## Developer Documentation

### Architecture & Tech Stack
- **Backend**: Zero-dependency Node.js HTTP server (`server.js`) with SHA-256 password hashing, bearer session tokens with configurable TTL (`SESSION_TTL_HOURS`), role-based access control (`admin` vs `employee`), and JSON persistence (`DATA_DIR/store.json`).
- **Frontend**: Vanilla JS + HTML5 + CSS3 (`public/index.html`, `public/styles.css`, `public/app.js`) with Leaflet mapping, Google Maps Traffic/Streets/Satellite tile layers, and SpreadsheetML `.xls` export.

### Key API Endpoints
| Method & Path | Role | Purpose |
|---|---|---|
| `GET /healthz` | Public | Health check for load balancers & Railway |
| `POST /api/login` | Public | Authenticates Admin or Employee; returns `{ token, role }` |
| `GET /api/state` | Auth | Returns role-scoped state (Admin full state or Employee profile + trips) |
| `POST /api/employees` | Admin | Creates employee with auto-generated `empCode` & password |
| `POST /api/employees/:id/reset-password` | Admin | Regenerates an employee's portal password |
| `PUT /api/employee/schedule` | Employee | Updates employee's `pickupTime` and `dropoffTime` |
| `POST /api/trips/start` | Auth | Starts an active trip with initial GPS coordinates |
| `POST /api/trips/location` | Auth | Updates live GPS coordinates during an active trip |
| `POST /api/trips/complete` | Auth | Marks active trip as completed (`Drop Done`) |
| `POST /api/sos` | Auth | Logs SOS alert & returns pre-filled Admin WhatsApp link |
| `GET /api/admin/live` | Admin | Polls active trips, active SOS alerts, and recent trip logs |
| `POST /api/sos/:id/resolve` | Admin | Marks an SOS alert as resolved |
| `GET /api/places-autocomplete` | Auth | Google Places / Photon address typeahead |
| `POST /api/live-eta` | Auth | Google Directions live traffic / OSRM road ETA |

### Security & Compliance
- Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`).
- Role-based authorization prevents employees from accessing admin endpoints or other employees' data.
- Employee `passwordHash` values are stripped from all API responses via `sanitizeEmployee()`.
- Production deployment runs over HTTPS on Railway with persistent volume storage at `/app/data`.

### Automated 15m/10m Trip Monitor & Free WhatsApp Integration
- **Rule**: `runTripMonitorCycle()` in `server.js` checks every 60 seconds in IST. If an active employee has not pressed **Trip Start** within **15 minutes** of their scheduled `pickupTime`, it triggers `"Please complete your trip"` and repeats every **10 minutes** until started or dismissed.
- **Admin WhatsApp Number**: Configured as `+91-9058685462` (`ADMIN_WHATSAPP` env var or **Settings -> WhatsApp Trip Monitor**).
- **Free WhatsApp Providers Supported**:
  1. **CallMeBot (Free HTTP API)**: Send `"I allow callmebot to send me messages"` on WhatsApp to `+34 644 71 81 99` to get your free `CALLMEBOT_API_KEY`, then enter it in **Settings -> WhatsApp Trip Monitor**.
  2. **GitHub Open-Source Bot Webhook (`WhiskeySockets/Baileys` or `Evolution API`)**: Set `WHATSAPP_WEBHOOK_URL` to your self-hosted WhatsApp bot's `/send` endpoint (`POST { phone, message, adminPhone }`).
  3. **1-Click `wa.me` Fallback**: Every overdue alert card in the Admin **Live** tab provides a direct **Send WhatsApp** button.

### Running Locally
```bash
npm start
```
Open `http://127.0.0.1:4100`.
