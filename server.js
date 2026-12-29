const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '4100', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_TTL_MS =
  parseInt(process.env.SESSION_TTL_HOURS || '24', 10) * 60 * 60 * 1000;

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

function normalizeMobile(num) {
  const digits = String(num || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

const DEFAULT_DATA = {
  admin: {
    username: process.env.ADMIN_USERNAME || 'admin',
    mobile: process.env.ADMIN_MOBILE || '+91-8077483002',
    passwordHash: hashPassword(process.env.ADMIN_PASSWORD || 'iskpro@2026')
  },
  company: {
    name: 'ISKPRO Private Limited',
    address: 'Sector 62, Noida, Uttar Pradesh, India',
    lat: 28.6279,
    lng: 77.3649
  },
  settings: {
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
    defaultMode: 'pickup',
    ntfyTopic: process.env.NTFY_TOPIC || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    fast2smsApiKey: process.env.FAST2SMS_API_KEY || '',
    textbeltKey: process.env.TEXTBELT_KEY || ''
  },
  employees: [],
  savedPlans: []
};

function loadStore() {
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_DATA, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const mergedSettings = { ...DEFAULT_DATA.settings };
    if (parsed.settings) {
      for (const [k, v] of Object.entries(parsed.settings)) {
        if (v !== '' && v !== null && v !== undefined) {
          mergedSettings[k] = v;
        }
      }
    }
    return {
      ...DEFAULT_DATA,
      ...parsed,
      admin: { ...DEFAULT_DATA.admin, ...(parsed.admin || {}) },
      company: { ...DEFAULT_DATA.company, ...(parsed.company || {}) },
      settings: mergedSettings,
      employees: Array.isArray(parsed.employees) ? parsed.employees : [],
      savedPlans: Array.isArray(parsed.savedPlans) ? parsed.savedPlans : []
    };
  } catch (err) {
    console.error('Error reading store.json, using default:', err);
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }
}

function saveStore(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

// Session store with TTL
const sessions = new Map();
// Free OTP store keyed by normalized 10-digit mobile
const otpStore = new Map();

function createSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username, createdAt: Date.now() });
  return token;
}

function getSession(req) {
  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const sess = sessions.get(token);
  if (!sess) return null;
  if (Date.now() - sess.createdAt > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  return sess;
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  setSecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function postJsonUrl(targetUrl, payload, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const client = u.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'Routomatic-ISKPRO/1.0',
          ...extraHeaders
        }
      },
      (resp) => {
        let data = '';
        resp.on('data', (c) => (data += c));
        resp.on('end', () => resolve({ status: resp.statusCode, body: data }));
      }
    );
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('OTP gateway timeout')));
    req.write(body);
    req.end();
  });
}

async function deliverOtpToMobile(store, code) {
  const s = store.settings || {};
  const msg = `Routomatic ISKPRO Admin OTP: ${code} (Valid 5 mins)`;
  const mobile10 = normalizeMobile(store.admin.mobile);

  // 1. Fast2SMS (India +91 SMS)
  if (s.fast2smsApiKey) {
    try {
      const resp = await postJsonUrl(
        'https://www.fast2sms.com/dev/bulkV2',
        { route: 'otp', variables_values: code, numbers: mobile10 },
        { authorization: s.fast2smsApiKey }
      );
      const parsed = JSON.parse(resp.body || '{}');
      if (resp.status >= 200 && resp.status < 300 && parsed.return === true) {
        return { channel: 'Fast2SMS' };
      }
    } catch {}
  }

  // 2. Telegram Bot (Free, Instant)
  if (s.telegramBotToken && s.telegramChatId) {
    try {
      const resp = await postJsonUrl(
        `https://api.telegram.org/bot${s.telegramBotToken}/sendMessage`,
        { chat_id: s.telegramChatId, text: msg }
      );
      const parsed = JSON.parse(resp.body || '{}');
      if (resp.status >= 200 && resp.status < 300 && parsed.ok === true) {
        return { channel: 'Telegram' };
      }
    } catch {}
  }

  // 3. TextBelt SMS (try configured key first)
  if (s.textbeltKey) {
    try {
      const resp = await postJsonUrl('https://textbelt.com/text', {
        phone: store.admin.mobile,
        message: msg,
        key: s.textbeltKey
      });
      const parsed = JSON.parse(resp.body || '{}');
      if (resp.status >= 200 && resp.status < 300 && parsed.success === true) {
        return { channel: 'TextBelt SMS' };
      }
    } catch {}
  }

  // 4. ntfy.sh (100% Free Mobile Push Notification fallback)
  if (s.ntfyTopic) {
    try {
      const resp = await postJsonUrl(
        `https://ntfy.sh/${encodeURIComponent(s.ntfyTopic)}`,
        msg,
        { 'Content-Type': 'text/plain', Title: 'ISKPRO Admin OTP', Priority: 'high' }
      );
      if (resp.status >= 200 && resp.status < 300) return { channel: 'ntfy Mobile Push' };
    } catch {}
  }

  return null;
}

function fetchJsonUrl(targetUrl) {
  return new Promise((resolve, reject) => {
    const client = targetUrl.startsWith('https') ? https : http;
    const req = client.get(targetUrl, { headers: { 'User-Agent': 'Routomatic-ISKPRO/1.0' } }, (resp) => {
      let body = '';
      resp.on('data', (chunk) => (body += chunk));
      resp.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('Invalid upstream JSON'));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy(new Error('Upstream timeout'));
    });
  });
}

function getTrafficMultiplierByHour() {
  // IST-friendly or local server hour heuristic when no Google API key is set
  const hr = new Date().getHours();
  if ((hr >= 8 && hr <= 11) || (hr >= 17 && hr <= 21)) {
    return { factor: 1.32, level: 'Moderate-Heavy' };
  }
  if (hr >= 22 || hr <= 6) {
    return { factor: 1.05, level: 'Light (Night)' };
  }
  return { factor: 1.18, level: 'Moderate' };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.kml': 'application/vnd.google-earth.kml+xml'
};

function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath.split('?')[0];
  if (cleanPath === '/') cleanPath = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(cleanPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js', '.css'].includes(ext)
        ? 'no-cache, must-revalidate'
        : 'public, max-age=3600'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = req.url.split('?')[0];

  // Health check for domains, load balancers, Docker, Railway/Render
  if (req.method === 'GET' && (urlPath === '/healthz' || urlPath === '/api/health')) {
    return sendJson(res, 200, {
      ok: true,
      service: 'routomatic-iskpro',
      uptimeSec: Math.round(process.uptime())
    });
  }

  // API routes
  if (urlPath.startsWith('/api/')) {
    try {
      if (req.method === 'POST' && urlPath === '/api/login') {
        const body = await readBody(req);
        const store = loadStore();
        const identifier = String(body.username || body.mobile || '').trim();
        const password = String(body.password || '');
        const normId = normalizeMobile(identifier);
        const normAdminMobile = normalizeMobile(store.admin.mobile);
        const isUserMatch =
          identifier === store.admin.username ||
          (normId.length === 10 && normId === normAdminMobile);

        if (isUserMatch && hashPassword(password) === store.admin.passwordHash) {
          const token = createSession(store.admin.username);
          return sendJson(res, 200, { ok: true, token, username: store.admin.username, mobile: store.admin.mobile });
        }
        return sendJson(res, 401, { ok: false, error: 'Invalid admin username/mobile or password' });
      }

      if (req.method === 'POST' && (urlPath === '/api/otp/send' || urlPath === '/api/otp/resend')) {
        const body = await readBody(req);
        const store = loadStore();
        const normInput = normalizeMobile(body.mobile || '');
        const normAdmin = normalizeMobile(store.admin.mobile);
        if (!normInput || normInput !== normAdmin) {
          return sendJson(res, 403, { ok: false, error: 'Invalid admin mobile number' });
        }
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const delivery = await deliverOtpToMobile(store, code);
        if (!delivery) {
          return sendJson(res, 400, {
            ok: false,
            error: 'No mobile OTP sender configured. Log in with password and configure ntfy / Telegram / Fast2SMS in Settings.'
          });
        }
        otpStore.set(normAdmin, {
          code,
          attemptsLeft: 3,
          expiresAt: Date.now() + 5 * 60 * 1000
        });
        return sendJson(res, 200, {
          ok: true,
          destination: store.admin.mobile,
          channel: delivery.channel,
          resendAfter: 30
        });
      }

      if (req.method === 'POST' && urlPath === '/api/otp/verify') {
        const body = await readBody(req);
        const store = loadStore();
        const normInput = normalizeMobile(body.mobile || store.admin.mobile);
        const normAdmin = normalizeMobile(store.admin.mobile);
        const code = String(body.code || '').replace(/\D/g, '');
        if (normInput !== normAdmin) {
          return sendJson(res, 403, { ok: false, attemptsLeft: 0, error: 'Unauthorized mobile number' });
        }
        const entry = otpStore.get(normAdmin);
        if (!entry || Date.now() > entry.expiresAt) {
          return sendJson(res, 200, { ok: false, attemptsLeft: 0, error: 'OTP expired. Request a new code.' });
        }
        if (entry.attemptsLeft <= 0) {
          return sendJson(res, 200, { ok: false, attemptsLeft: 0, error: 'No attempts left. Resend OTP.' });
        }
        if (code === entry.code) {
          otpStore.delete(normAdmin);
          const token = createSession(store.admin.username);
          return sendJson(res, 200, { ok: true, attemptsLeft: entry.attemptsLeft, token, username: store.admin.username, mobile: store.admin.mobile });
        }
        entry.attemptsLeft -= 1;
        return sendJson(res, 200, { ok: false, attemptsLeft: entry.attemptsLeft });
      }

      if (req.method === 'POST' && urlPath === '/api/logout') {
        const authHeader = req.headers['authorization'] || '';
        if (authHeader.startsWith('Bearer ')) {
          sessions.delete(authHeader.slice(7).trim());
        }
        return sendJson(res, 200, { ok: true });
      }

      const session = getSession(req);
      if (!session) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized. Please log in.' });
      }

      if (req.method === 'GET' && urlPath === '/api/state') {
        const store = loadStore();
        return sendJson(res, 200, {
          ok: true,
          company: store.company,
          settings: store.settings,
          employees: store.employees,
          savedPlans: store.savedPlans,
          adminUsername: store.admin.username
        });
      }

      if (req.method === 'PUT' && urlPath === '/api/company') {
        const body = await readBody(req);
        const store = loadStore();
        store.company = {
          name: String(body.name || 'ISKPRO Private Limited').trim(),
          address: String(body.address || '').trim(),
          lat: Number(body.lat),
          lng: Number(body.lng)
        };
        saveStore(store);
        return sendJson(res, 200, { ok: true, company: store.company });
      }

      if (req.method === 'PUT' && urlPath === '/api/settings') {
        const body = await readBody(req);
        const store = loadStore();
        const strFields = [
          'googleMapsApiKey',
          'ntfyTopic',
          'telegramBotToken',
          'telegramChatId',
          'fast2smsApiKey',
          'textbeltKey'
        ];
        strFields.forEach((f) => {
          if (typeof body[f] === 'string') {
            store.settings[f] = body[f].trim();
          }
        });
        if (body.defaultMode === 'pickup' || body.defaultMode === 'dropoff') {
          store.settings.defaultMode = body.defaultMode;
        }
        saveStore(store);
        return sendJson(res, 200, { ok: true, settings: store.settings });
      }

      if (req.method === 'PUT' && urlPath === '/api/admin/password') {
        const body = await readBody(req);
        const store = loadStore();
        const currentPassword = String(body.currentPassword || '');
        const newPassword = String(body.newPassword || '');
        if (hashPassword(currentPassword) !== store.admin.passwordHash) {
          return sendJson(res, 400, { ok: false, error: 'Current password is incorrect' });
        }
        if (newPassword.length < 4) {
          return sendJson(res, 400, { ok: false, error: 'New password must be at least 4 characters' });
        }
        store.admin.passwordHash = hashPassword(newPassword);
        saveStore(store);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && urlPath === '/api/employees') {
        const body = await readBody(req);
        const store = loadStore();
        const employee = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          name: String(body.name || '').trim(),
          empCode: String(body.empCode || '').trim(),
          phone: String(body.phone || '').trim(),
          address: String(body.address || '').trim(),
          lat: Number(body.lat),
          lng: Number(body.lng),
          tripType: ['both', 'pickup', 'dropoff'].includes(body.tripType) ? body.tripType : 'both',
          active: body.active !== false,
          notes: String(body.notes || '').trim(),
          createdAt: new Date().toISOString()
        };
        if (!employee.name || Number.isNaN(employee.lat) || Number.isNaN(employee.lng)) {
          return sendJson(res, 400, { ok: false, error: 'Name and valid coordinates are required' });
        }
        store.employees.push(employee);
        saveStore(store);
        return sendJson(res, 201, { ok: true, employee });
      }

      if (req.method === 'PUT' && urlPath.startsWith('/api/employees/')) {
        const id = urlPath.slice('/api/employees/'.length);
        const body = await readBody(req);
        const store = loadStore();
        const idx = store.employees.findIndex((e) => e.id === id);
        if (idx === -1) {
          return sendJson(res, 404, { ok: false, error: 'Employee not found' });
        }
        const existing = store.employees[idx];
        store.employees[idx] = {
          ...existing,
          name: body.name !== undefined ? String(body.name).trim() : existing.name,
          empCode: body.empCode !== undefined ? String(body.empCode).trim() : existing.empCode,
          phone: body.phone !== undefined ? String(body.phone).trim() : existing.phone,
          address: body.address !== undefined ? String(body.address).trim() : existing.address,
          lat: body.lat !== undefined ? Number(body.lat) : existing.lat,
          lng: body.lng !== undefined ? Number(body.lng) : existing.lng,
          tripType: ['both', 'pickup', 'dropoff'].includes(body.tripType) ? body.tripType : existing.tripType,
          active: body.active !== undefined ? Boolean(body.active) : existing.active,
          notes: body.notes !== undefined ? String(body.notes).trim() : existing.notes
        };
        saveStore(store);
        return sendJson(res, 200, { ok: true, employee: store.employees[idx] });
      }

      if (req.method === 'DELETE' && urlPath.startsWith('/api/employees/')) {
        const id = urlPath.slice('/api/employees/'.length);
        const store = loadStore();
        store.employees = store.employees.filter((e) => e.id !== id);
        saveStore(store);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && urlPath === '/api/live-eta') {
        const body = await readBody(req);
        const points = Array.isArray(body.points) ? body.points : [];
        if (points.length < 2) {
          return sendJson(res, 400, { ok: false, error: 'At least 2 points required' });
        }
        const store = loadStore();
        const apiKey = store.settings.googleMapsApiKey;

        // 1. Try Google Maps Directions API with live traffic if API key is configured
        if (apiKey) {
          try {
            const origin = `${points[0].lat},${points[0].lng}`;
            const dest = `${points[points.length - 1].lat},${points[points.length - 1].lng}`;
            const waypoints = points
              .slice(1, -1)
              .map((p) => `${p.lat},${p.lng}`)
              .join('|');
            let gUrl = `https://maps.googleapis.com/maps/api/directions/json?origin=${origin}&destination=${dest}&departure_time=now&traffic_model=best_guess&key=${encodeURIComponent(apiKey)}`;
            if (waypoints) gUrl += `&waypoints=${encodeURIComponent(waypoints)}`;
            const gData = await fetchJsonUrl(gUrl);
            if (gData.status === 'OK' && gData.routes && gData.routes[0]) {
              const legs = gData.routes[0].legs || [];
              let totalMeters = 0;
              let totalTrafficSec = 0;
              let totalBaseSec = 0;
              const legEtas = legs.map((leg) => {
                const distM = leg.distance ? leg.distance.value : 0;
                const baseS = leg.duration ? leg.duration.value : 0;
                const trafS = leg.duration_in_traffic ? leg.duration_in_traffic.value : baseS;
                totalMeters += distM;
                totalBaseSec += baseS;
                totalTrafficSec += trafS;
                return { distanceKm: Number((distM / 1000).toFixed(2)), durationMin: Math.max(1, Math.round(trafS / 60)) };
              });
              const ratio = totalBaseSec > 0 ? totalTrafficSec / totalBaseSec : 1;
              const trafficLevel = ratio > 1.3 ? 'Heavy' : ratio > 1.12 ? 'Moderate' : 'Light';
              return sendJson(res, 200, {
                ok: true,
                source: 'google-maps-live',
                distanceKm: Number((totalMeters / 1000).toFixed(1)),
                durationMin: Math.max(1, Math.round(totalTrafficSec / 60)),
                trafficLevel,
                legEtas,
                geometry: null
              });
            }
          } catch {
            // Fall through to OSRM road routing
          }
        }

        // 2. Fallback: OSRM real road routing + live time-of-day traffic factor
        try {
          const coordsStr = points.map((p) => `${p.lng},${p.lat}`).join(';');
          const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`;
          const oData = await fetchJsonUrl(osrmUrl);
          if (oData.code === 'Ok' && oData.routes && oData.routes[0]) {
            const route = oData.routes[0];
            const traf = getTrafficMultiplierByHour();
            const distKm = Number((route.distance / 1000).toFixed(1));
            const legs = (route.legs || []).map((l) => ({
              distanceKm: Number((l.distance / 1000).toFixed(2)),
              durationMin: Math.max(1, Math.round((l.duration * traf.factor) / 60))
            }));
            const durationMin = legs.reduce((s, l) => s + l.durationMin, 0);
            const geometry = route.geometry && route.geometry.coordinates
              ? route.geometry.coordinates.map(([lng, lat]) => [lat, lng])
              : null;
            return sendJson(res, 200, {
              ok: true,
              source: 'road-live-estimate',
              distanceKm: distKm,
              durationMin,
              trafficLevel: traf.level,
              legEtas: legs,
              geometry
            });
          }
        } catch {
          // Fall through to basic response
        }

        return sendJson(res, 200, { ok: true, source: 'fallback', geometry: null });
      }

      if (req.method === 'POST' && urlPath === '/api/plans') {
        const body = await readBody(req);
        const store = loadStore();
        const plan = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          createdAt: new Date().toISOString(),
          ...body
        };
        store.savedPlans.unshift(plan);
        store.savedPlans = store.savedPlans.slice(0, 20);
        saveStore(store);
        return sendJson(res, 201, { ok: true, plan });
      }

      return sendJson(res, 404, { ok: false, error: 'API endpoint not found' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message || 'Server error' });
    }
  }

  return serveStatic(req, res, urlPath);
});

server.listen(PORT, HOST, () => {
  console.log(`Routomatic ISKPRO server running at http://${HOST}:${PORT}`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(() => process.exit(0));
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
