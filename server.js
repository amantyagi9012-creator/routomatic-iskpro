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
    pinHash: hashPassword(process.env.ADMIN_PIN || '901222'),
    passwordHash: hashPassword(process.env.ADMIN_PIN || '901222')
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
    adminWhatsapp: process.env.ADMIN_WHATSAPP || '+91-9058685462',
    callmebotApiKey: process.env.CALLMEBOT_API_KEY || '',
    whatsappWebhookUrl: process.env.WHATSAPP_WEBHOOK_URL || '',
    tripMonitorEnabled: true
  },
  employees: [],
  savedPlans: [],
  publishedPlan: null,
  notifications: [],
  feedbacks: [],
  tripAlerts: [],
  trips: [],
  sosAlerts: []
};

function generateEmpCode(employees) {
  let maxNum = 100;
  employees.forEach((e) => {
    const m = String(e.empCode || '').match(/ISK-(\d+)/i);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  });
  return `ISK-${maxNum + 1}`;
}

function generateTempPassword() {
  return String(crypto.randomInt(100000, 999999));
}

function sanitizeEmployee(emp) {
  const { passwordHash, ...safe } = emp;
  return { ...safe, hasPassword: Boolean(passwordHash) };
}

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
      savedPlans: Array.isArray(parsed.savedPlans) ? parsed.savedPlans : [],
      publishedPlan: parsed.publishedPlan || null,
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      feedbacks: Array.isArray(parsed.feedbacks) ? parsed.feedbacks : [],
      tripAlerts: Array.isArray(parsed.tripAlerts) ? parsed.tripAlerts : [],
      trips: Array.isArray(parsed.trips) ? parsed.trips : [],
      sosAlerts: Array.isArray(parsed.sosAlerts) ? parsed.sosAlerts : []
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

function createSession(username, role = 'admin', employeeId = null) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username, role, employeeId, createdAt: Date.now() });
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

function getIstNowParts() {
  // IST = UTC + 5:30
  const ist = new Date(Date.now() + 330 * 60000);
  const dateStr = ist.toISOString().slice(0, 10);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return { dateStr, mins };
}

async function sendWhatsAppMessage(store, phone, text) {
  const s = store.settings || {};
  const digits = String(phone || '').replace(/\D/g, '');
  const fullPhone = digits.length === 10 ? `91${digits}` : digits;
  if (!fullPhone) return { ok: false, channel: 'none', error: 'No phone number' };

  // 1. Custom GitHub Baileys / Evolution API Webhook
  if (s.whatsappWebhookUrl) {
    try {
      const u = new URL(s.whatsappWebhookUrl);
      const body = JSON.stringify({ phone: fullPhone, message: text, adminPhone: s.adminWhatsapp });
      const client = u.protocol === 'https:' ? https : http;
      const status = await new Promise((resolve) => {
        const req = client.request(
          {
            hostname: u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
          },
          (resp) => resolve(resp.statusCode)
        );
        req.on('error', () => resolve(0));
        req.setTimeout(6000, () => { req.destroy(); resolve(0); });
        req.write(body);
        req.end();
      });
      if (status >= 200 && status < 300) return { ok: true, channel: 'whatsapp-webhook' };
    } catch {}
  }

  // 2. CallMeBot Free WhatsApp API
  if (s.callmebotApiKey) {
    try {
      const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent('+' + fullPhone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(s.callmebotApiKey)}`;
      const ok = await new Promise((resolve) => {
        https.get(url, (resp) => resolve(resp.statusCode >= 200 && resp.statusCode < 300)).on('error', () => resolve(false));
      });
      if (ok) return { ok: true, channel: 'callmebot' };
    } catch {}
  }

  return {
    ok: false,
    channel: 'wa-link-fallback',
    waUrl: `https://wa.me/${fullPhone}?text=${encodeURIComponent(text)}`
  };
}

// Automated 15-min grace / 10-min repeat Trip Start monitor
async function runTripMonitorCycle() {
  const store = loadStore();
  if (!store.settings.tripMonitorEnabled) return;
  const { dateStr, mins: nowMins } = getIstNowParts();
  let changed = false;

  for (const emp of store.employees) {
    if (!emp.active) continue;
    const schedStr = emp.pickupTime || '18:15';
    const [hh, mm] = schedStr.split(':').map((x) => parseInt(x, 10) || 0);
    const schedMins = hh * 60 + mm;
    const overdueMins = nowMins - schedMins;

    // Only trigger if >= 15 mins past scheduled pickup and within 4 hours window
    if (overdueMins < 15 || overdueMins > 240) continue;

    // Check if employee already started/completed a trip today
    const hasTripToday = store.trips.some(
      (t) => t.employeeId === emp.id && (t.startTime || '').slice(0, 10) === dateStr
    );
    if (hasTripToday) continue;

    let alert = store.tripAlerts.find(
      (a) => a.employeeId === emp.id && a.date === dateStr && a.status === 'pending'
    );

    const tenMinMs = 10 * 60 * 1000;
    const shouldSend = !alert || (Date.now() - new Date(alert.lastSentAt).getTime() >= tenMinMs);
    if (!shouldSend) continue;

    const msgText = 'Please complete your trip';
    const targetPhone = emp.phone || store.settings.adminWhatsapp || '9058685462';
    const waRes = await sendWhatsAppMessage(store, targetPhone, msgText);
    const digits = String(targetPhone).replace(/\D/g, '');
    const fullPhone = digits.length === 10 ? `91${digits}` : digits;

    if (!alert) {
      alert = {
        id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
        employeeId: emp.id,
        empCode: emp.empCode,
        empName: emp.name,
        phone: emp.phone || '',
        scheduledTime: schedStr,
        date: dateStr,
        message: msgText,
        reminderCount: 1,
        deliveryChannel: waRes.channel,
        waUrl: `https://wa.me/${fullPhone}?text=${encodeURIComponent(msgText)}`,
        status: 'pending',
        createdAt: new Date().toISOString(),
        lastSentAt: new Date().toISOString()
      };
      store.tripAlerts.unshift(alert);
    } else {
      alert.reminderCount += 1;
      alert.lastSentAt = new Date().toISOString();
      alert.deliveryChannel = waRes.channel;
    }

    // Also push in-app notification for the employee
    store.notifications.unshift({
      id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
      employeeId: emp.id,
      title: 'Trip Start Reminder',
      message: `${msgText} (Scheduled: ${schedStr}, Reminder #${alert.reminderCount})`,
      createdAt: new Date().toISOString()
    });
    store.notifications = store.notifications.slice(0, 50);
    store.tripAlerts = store.tripAlerts.slice(0, 100);
    changed = true;
  }

  if (changed) saveStore(store);
}

setInterval(() => {
  runTripMonitorCycle().catch(() => {});
}, 60 * 1000);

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
  '.kml': 'application/vnd.google-earth.kml+xml',
  '.apk': 'application/vnd.android.package-archive',
  '.mobileconfig': 'application/x-apple-aspen-config'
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
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js', '.css'].includes(ext)
        ? 'no-cache, must-revalidate'
        : 'public, max-age=3600'
    };
    if (ext === '.apk') {
      headers['Content-Disposition'] = 'attachment; filename="Routomatic-ISKPRO.apk"';
      headers['Content-Length'] = content.length;
    } else if (ext === '.mobileconfig') {
      headers['Content-Disposition'] = 'attachment; filename="Routomatic-ISKPRO-iOS.mobileconfig"';
      headers['Content-Length'] = content.length;
    }
    res.writeHead(200, headers);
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

  // Open-Source GitHub GPS Trackers: OwnTracks & Traccar Client (OsmAnd)
  if (urlPath === '/api/gps/owntracks' && req.method === 'POST') {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const body = await readBody(req);
      if (body._type && body._type !== 'location') {
        return sendJson(res, 200, []);
      }
      const empCode = (u.searchParams.get('emp') || body.tid || '').trim();
      const lat = Number(body.lat);
      const lng = Number(body.lon);
      const speedKmh = Number.isFinite(Number(body.vel)) ? Math.round(Number(body.vel)) : 0;
      const battery = Number.isFinite(Number(body.batt)) ? Number(body.batt) : null;
      if (empCode && Number.isFinite(lat) && Number.isFinite(lng)) {
        const store = loadStore();
        const emp = store.employees.find((e) => (e.empCode || '').toLowerCase() === empCode.toLowerCase());
        if (emp) {
          let trip = store.trips.find((t) => t.employeeId === emp.id && t.status === 'active');
          if (!trip) {
            trip = {
              id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
              employeeId: emp.id,
              empCode: emp.empCode,
              empName: emp.name,
              phone: emp.phone,
              mode: 'pickup',
              scheduledPickupTime: emp.pickupTime || '18:15',
              scheduledDropoffTime: emp.dropoffTime || '06:30',
              pickupLocation: emp.address,
              dropoffLocation: store.company.address,
              startLat: lat,
              startLng: lng,
              currentLat: lat,
              currentLng: lng,
              trail: [[lat, lng]],
              speedKmh,
              battery,
              gpsSource: 'owntracks',
              startTime: new Date().toISOString(),
              lastPingAt: new Date().toISOString(),
              endTime: null,
              durationMin: null,
              status: 'active',
              sosTriggered: false
            };
            store.trips.unshift(trip);
          } else {
            trip.currentLat = lat;
            trip.currentLng = lng;
            trip.speedKmh = speedKmh;
            if (battery !== null) trip.battery = battery;
            trip.gpsSource = 'owntracks';
            trip.lastPingAt = new Date().toISOString();
            trip.trail = Array.isArray(trip.trail) ? trip.trail : [];
            trip.trail.push([lat, lng]);
            if (trip.trail.length > 200) trip.trail = trip.trail.slice(-200);
          }
          saveStore(store);
        }
      }
      return sendJson(res, 200, []);
    } catch {
      return sendJson(res, 200, []);
    }
  }

  if (urlPath === '/api/gps/traccar' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const empCode = (u.searchParams.get('id') || u.searchParams.get('emp') || '').trim();
      const lat = Number(u.searchParams.get('lat'));
      const lng = Number(u.searchParams.get('lon'));
      const speedKmh = Number.isFinite(Number(u.searchParams.get('speed')))
        ? Math.round(Number(u.searchParams.get('speed')) * 1.852)
        : 0;
      if (empCode && Number.isFinite(lat) && Number.isFinite(lng)) {
        const store = loadStore();
        const emp = store.employees.find((e) => (e.empCode || '').toLowerCase() === empCode.toLowerCase());
        if (emp) {
          let trip = store.trips.find((t) => t.employeeId === emp.id && t.status === 'active');
          if (!trip) {
            trip = {
              id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
              employeeId: emp.id,
              empCode: emp.empCode,
              empName: emp.name,
              phone: emp.phone,
              mode: 'pickup',
              scheduledPickupTime: emp.pickupTime || '18:15',
              scheduledDropoffTime: emp.dropoffTime || '06:30',
              pickupLocation: emp.address,
              dropoffLocation: store.company.address,
              startLat: lat,
              startLng: lng,
              currentLat: lat,
              currentLng: lng,
              trail: [[lat, lng]],
              speedKmh,
              gpsSource: 'traccar',
              startTime: new Date().toISOString(),
              lastPingAt: new Date().toISOString(),
              endTime: null,
              durationMin: null,
              status: 'active',
              sosTriggered: false
            };
            store.trips.unshift(trip);
          } else {
            trip.currentLat = lat;
            trip.currentLng = lng;
            trip.speedKmh = speedKmh;
            trip.gpsSource = 'traccar';
            trip.lastPingAt = new Date().toISOString();
            trip.trail = Array.isArray(trip.trail) ? trip.trail : [];
            trip.trail.push([lat, lng]);
            if (trip.trail.length > 200) trip.trail = trip.trail.slice(-200);
          }
          saveStore(store);
        }
      }
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 200, { ok: true });
    }
  }

  // API routes
  if (urlPath.startsWith('/api/')) {
    try {
      if (req.method === 'POST' && urlPath === '/api/login') {
        const body = await readBody(req);
        const store = loadStore();
        const identifier = String(body.username || body.mobile || 'admin').trim() || 'admin';
        const pin = String(body.pin || body.password || '').trim();
        const loginMode = String(body.loginMode || '').trim().toLowerCase();
        const normId = normalizeMobile(identifier);
        const normAdminMobile = normalizeMobile(store.admin.mobile);
        const isAdminMatch =
          loginMode !== 'employee' &&
          (identifier.toLowerCase() === store.admin.username.toLowerCase() ||
            identifier.toLowerCase() === 'iskpro' ||
            (normId.length === 10 && normId === normAdminMobile));

        const adminPinHash = store.admin.pinHash || hashPassword(process.env.ADMIN_PIN || '901222');
        if (isAdminMatch && hashPassword(pin) === adminPinHash) {
          const token = createSession(store.admin.username, 'admin', null);
          return sendJson(res, 200, {
            ok: true,
            role: 'admin',
            token,
            username: store.admin.username,
            mobile: store.admin.mobile
          });
        }

        // Check Employee Portal credentials (by empCode or 10-digit phone + 6-digit PIN)
        const emp = store.employees.find((e) => {
          const codeMatch = e.empCode && e.empCode.toLowerCase() === identifier.toLowerCase();
          const phoneMatch = normId.length === 10 && normalizeMobile(e.phone || '') === normId;
          return (codeMatch || phoneMatch) && e.passwordHash && hashPassword(pin) === e.passwordHash;
        });

        if (emp) {
          if (!emp.active) {
            return sendJson(res, 403, { ok: false, error: 'Your employee account is currently disabled. Contact Admin.' });
          }
          const token = createSession(emp.empCode || emp.name, 'employee', emp.id);
          return sendJson(res, 200, {
            ok: true,
            role: 'employee',
            token,
            employee: sanitizeEmployee(emp),
            company: store.company,
            adminMobile: store.admin.mobile
          });
        }

        return sendJson(res, 401, { ok: false, error: 'Not yet, the rings are out of line' });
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
        if (session.role === 'employee') {
          const emp = store.employees.find((e) => e.id === session.employeeId);
          if (!emp) return sendJson(res, 404, { ok: false, error: 'Employee not found' });
          const myTrips = store.trips.filter((t) => t.employeeId === emp.id);
          const myNotifs = store.notifications.filter(
            (n) => !n.employeeId || n.employeeId === emp.id
          ).slice(0, 10);
          return sendJson(res, 200, {
            ok: true,
            role: 'employee',
            employee: sanitizeEmployee(emp),
            company: store.company,
            adminMobile: store.admin.mobile,
            publishedPlan: store.publishedPlan,
            notifications: myNotifs,
            trips: myTrips
          });
        }
        return sendJson(res, 200, {
          ok: true,
          role: 'admin',
          company: store.company,
          settings: store.settings,
          employees: store.employees.map(sanitizeEmployee),
          savedPlans: store.savedPlans,
          publishedPlan: store.publishedPlan,
          notifications: store.notifications.slice(0, 20),
          feedbacks: store.feedbacks.slice(0, 50),
          trips: store.trips,
          sosAlerts: store.sosAlerts,
          adminUsername: store.admin.username,
          adminMobile: store.admin.mobile
        });
      }

      if (req.method === 'POST' && urlPath === '/api/plans/publish') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        store.publishedPlan = {
          publishedAt: new Date().toISOString(),
          targetArrivalTime: String(body.targetArrivalTime || '18:45'),
          earliestStartTime: String(body.earliestStartTime || '05:00'),
          pickup: Array.isArray(body.pickup) ? body.pickup : [],
          dropoff: Array.isArray(body.dropoff) ? body.dropoff : []
        };
        store.notifications.unshift({
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          employeeId: null,
          title: 'Route Schedule Published',
          message: `New Pick & Drop schedule published (Office Arrival: ${store.publishedPlan.targetArrivalTime}). Check your personalized pick-up time.`,
          createdAt: new Date().toISOString()
        });
        store.notifications = store.notifications.slice(0, 50);
        saveStore(store);
        return sendJson(res, 200, { ok: true, publishedPlan: store.publishedPlan });
      }

      if (req.method === 'POST' && urlPath === '/api/notifications') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        const notif = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          employeeId: body.employeeId || null,
          title: String(body.title || 'Schedule / Traffic Update').trim(),
          message: String(body.message || '').trim(),
          createdAt: new Date().toISOString()
        };
        if (!notif.message) return sendJson(res, 400, { ok: false, error: 'Message is required' });
        store.notifications.unshift(notif);
        store.notifications = store.notifications.slice(0, 50);
        saveStore(store);
        return sendJson(res, 201, { ok: true, notification: notif });
      }

      if (req.method === 'POST' && urlPath === '/api/feedback') {
        const body = await readBody(req);
        const store = loadStore();
        const emp = session.role === 'employee'
          ? store.employees.find((e) => e.id === session.employeeId)
          : null;
        const fb = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          employeeId: emp ? emp.id : null,
          empCode: emp ? emp.empCode : 'ADMIN',
          empName: emp ? emp.name : 'Admin',
          rating: Math.min(5, Math.max(1, parseInt(body.rating || '5', 10))),
          comment: String(body.comment || '').trim(),
          createdAt: new Date().toISOString()
        };
        store.feedbacks.unshift(fb);
        store.feedbacks = store.feedbacks.slice(0, 100);
        saveStore(store);
        return sendJson(res, 201, { ok: true, feedback: fb });
      }

      // --- Employee Portal Endpoints ---
      if (req.method === 'PUT' && urlPath === '/api/employee/schedule') {
        if (session.role !== 'employee') return sendJson(res, 403, { ok: false, error: 'Employee access only' });
        const body = await readBody(req);
        const store = loadStore();
        const idx = store.employees.findIndex((e) => e.id === session.employeeId);
        if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Employee not found' });
        store.employees[idx].pickupTime = String(body.pickupTime || '20:30').trim();
        store.employees[idx].dropoffTime = String(body.dropoffTime || '06:30').trim();
        saveStore(store);
        return sendJson(res, 200, { ok: true, employee: sanitizeEmployee(store.employees[idx]) });
      }

      if (req.method === 'POST' && urlPath === '/api/trips/start') {
        const body = await readBody(req);
        const store = loadStore();
        const empId = session.role === 'employee' ? session.employeeId : body.employeeId;
        const emp = store.employees.find((e) => e.id === empId);
        if (!emp) return sendJson(res, 404, { ok: false, error: 'Employee not found' });

        // Close any leftover active trip for this employee
        store.trips.forEach((t) => {
          if (t.employeeId === emp.id && t.status === 'active') {
            t.status = 'completed';
            t.endTime = new Date().toISOString();
          }
        });

        const mode = body.mode === 'dropoff' ? 'dropoff' : 'pickup';
        const lat = Number.isFinite(Number(body.lat)) ? Number(body.lat) : emp.lat;
        const lng = Number.isFinite(Number(body.lng)) ? Number(body.lng) : emp.lng;
        const trip = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          employeeId: emp.id,
          empCode: emp.empCode,
          empName: emp.name,
          phone: emp.phone,
          mode,
          scheduledPickupTime: emp.pickupTime || '20:30',
          scheduledDropoffTime: emp.dropoffTime || '06:30',
          pickupLocation: mode === 'pickup' ? emp.address : store.company.address,
          dropoffLocation: mode === 'pickup' ? store.company.address : emp.address,
          startLat: lat,
          startLng: lng,
          currentLat: lat,
          currentLng: lng,
          trail: [[lat, lng]],
          speedKmh: Number.isFinite(Number(body.speedKmh)) ? Number(body.speedKmh) : 0,
          gpsSource: 'routomatic-app',
          startTime: new Date().toISOString(),
          lastPingAt: new Date().toISOString(),
          endTime: null,
          durationMin: null,
          status: 'active',
          sosTriggered: false
        };
        store.trips.unshift(trip);
        store.trips = store.trips.slice(0, 500);
        saveStore(store);
        return sendJson(res, 201, { ok: true, trip });
      }

      if (req.method === 'POST' && urlPath === '/api/trips/location') {
        const body = await readBody(req);
        const store = loadStore();
        const trip = store.trips.find((t) => t.id === body.tripId && t.status === 'active');
        if (!trip) return sendJson(res, 404, { ok: false, error: 'Active trip not found' });
        if (session.role === 'employee' && trip.employeeId !== session.employeeId) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden' });
        }
        if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng))) {
          const nLat = Number(body.lat);
          const nLng = Number(body.lng);
          trip.currentLat = nLat;
          trip.currentLng = nLng;
          if (Number.isFinite(Number(body.speedKmh))) trip.speedKmh = Number(body.speedKmh);
          trip.trail = Array.isArray(trip.trail) ? trip.trail : [];
          trip.trail.push([nLat, nLng]);
          if (trip.trail.length > 200) trip.trail = trip.trail.slice(-200);
          trip.lastPingAt = new Date().toISOString();
          saveStore(store);
        }
        return sendJson(res, 200, { ok: true, trip });
      }

      if (req.method === 'POST' && urlPath === '/api/trips/complete') {
        const body = await readBody(req);
        const store = loadStore();
        const trip = store.trips.find((t) => t.id === body.tripId && t.status === 'active');
        if (!trip) return sendJson(res, 404, { ok: false, error: 'Active trip not found' });
        if (session.role === 'employee' && trip.employeeId !== session.employeeId) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden' });
        }
        trip.status = 'completed';
        trip.endTime = new Date().toISOString();
        if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng))) {
          trip.currentLat = Number(body.lat);
          trip.currentLng = Number(body.lng);
        }
        trip.durationMin = Math.max(1, Math.round((new Date(trip.endTime) - new Date(trip.startTime)) / 60000));
        saveStore(store);
        return sendJson(res, 200, { ok: true, trip });
      }

      if (req.method === 'GET' && urlPath === '/api/trips') {
        const store = loadStore();
        const list = session.role === 'employee'
          ? store.trips.filter((t) => t.employeeId === session.employeeId)
          : store.trips;
        return sendJson(res, 200, { ok: true, trips: list });
      }

      if (req.method === 'POST' && urlPath === '/api/sos') {
        const body = await readBody(req);
        const store = loadStore();
        const empId = session.role === 'employee' ? session.employeeId : body.employeeId;
        const emp = store.employees.find((e) => e.id === empId);
        if (!emp) return sendJson(res, 404, { ok: false, error: 'Employee not found' });
        const lat = Number.isFinite(Number(body.lat)) ? Number(body.lat) : emp.lat;
        const lng = Number.isFinite(Number(body.lng)) ? Number(body.lng) : emp.lng;
        const mapsLink = `https://www.google.com/maps?q=${lat},${lng}`;
        const alert = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          employeeId: emp.id,
          empCode: emp.empCode,
          empName: emp.name,
          phone: emp.phone,
          lat,
          lng,
          mapsLink,
          note: String(body.note || 'Emergency SOS triggered during trip').trim(),
          status: 'active',
          createdAt: new Date().toISOString()
        };
        store.sosAlerts.unshift(alert);
        store.sosAlerts = store.sosAlerts.slice(0, 100);
        // Flag active trip if one exists
        const activeTrip = store.trips.find((t) => t.employeeId === emp.id && t.status === 'active');
        if (activeTrip) {
          activeTrip.sosTriggered = true;
          activeTrip.currentLat = lat;
          activeTrip.currentLng = lng;
        }
        saveStore(store);

        const waDigits = String(store.settings.adminWhatsapp || store.admin.mobile || '919058685462').replace(/\D/g, '');
        const fullAdminWa = waDigits.length === 10 ? `91${waDigits}` : waDigits;
        const waText = `🚨 SOS EMERGENCY ALERT - Routomatic ISKPRO!\nEmployee: ${emp.name} (${emp.empCode || 'Staff'})\nPhone: ${emp.phone || 'N/A'}\nLive Location: ${mapsLink}\nTime: ${new Date().toLocaleString()}`;
        const whatsappUrl = `https://wa.me/${fullAdminWa}?text=${encodeURIComponent(waText)}`;
        // Also attempt automated WhatsApp delivery to Admin if CallMeBot/Webhook is set
        sendWhatsAppMessage(store, fullAdminWa, waText).catch(() => {});
        return sendJson(res, 201, { ok: true, alert, whatsappUrl });
      }

      if (req.method === 'GET' && urlPath === '/api/admin/live') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        await runTripMonitorCycle();
        const store = loadStore();
        return sendJson(res, 200, {
          ok: true,
          activeTrips: store.trips.filter((t) => t.status === 'active'),
          activeSos: store.sosAlerts.filter((a) => a.status === 'active'),
          tripAlerts: store.tripAlerts.filter((a) => a.status === 'pending'),
          recentTrips: store.trips.slice(0, 50)
        });
      }

      if (req.method === 'POST' && urlPath === '/api/whatsapp/test') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        const phone = String(body.phone || store.settings.adminWhatsapp || '9058685462');
        const text = String(body.message || 'Please complete your trip');
        const result = await sendWhatsAppMessage(store, phone, text);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === 'POST' && urlPath.startsWith('/api/trip-alerts/') && urlPath.endsWith('/dismiss')) {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const id = urlPath.slice('/api/trip-alerts/'.length, -'/dismiss'.length);
        const store = loadStore();
        const alert = store.tripAlerts.find((a) => a.id === id);
        if (alert) {
          alert.status = 'dismissed';
          saveStore(store);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && urlPath.startsWith('/api/sos/') && urlPath.endsWith('/resolve')) {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const id = urlPath.slice('/api/sos/'.length, -'/resolve'.length);
        const store = loadStore();
        const alert = store.sosAlerts.find((a) => a.id === id);
        if (!alert) return sendJson(res, 404, { ok: false, error: 'SOS alert not found' });
        alert.status = 'resolved';
        alert.resolvedAt = new Date().toISOString();
        saveStore(store);
        return sendJson(res, 200, { ok: true, alert });
      }

      if (req.method === 'PUT' && urlPath === '/api/company') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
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
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        if (typeof body.googleMapsApiKey === 'string') {
          store.settings.googleMapsApiKey = body.googleMapsApiKey.trim();
        }
        if (typeof body.adminWhatsapp === 'string') {
          store.settings.adminWhatsapp = body.adminWhatsapp.trim();
        }
        if (typeof body.callmebotApiKey === 'string') {
          store.settings.callmebotApiKey = body.callmebotApiKey.trim();
        }
        if (typeof body.whatsappWebhookUrl === 'string') {
          store.settings.whatsappWebhookUrl = body.whatsappWebhookUrl.trim();
        }
        if (typeof body.tripMonitorEnabled === 'boolean') {
          store.settings.tripMonitorEnabled = body.tripMonitorEnabled;
        }
        if (body.defaultMode === 'pickup' || body.defaultMode === 'dropoff') {
          store.settings.defaultMode = body.defaultMode;
        }
        saveStore(store);
        return sendJson(res, 200, { ok: true, settings: store.settings });
      }

      if (req.method === 'PUT' && urlPath === '/api/admin/password') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        const currentPin = String(body.currentPassword || '');
        const newPin = String(body.newPassword || '').trim();
        const activeHash = store.admin.pinHash || hashPassword(process.env.ADMIN_PIN || '901222');
        if (hashPassword(currentPin) !== activeHash) {
          return sendJson(res, 400, { ok: false, error: 'Current PIN is incorrect' });
        }
        if (!/^\d{6}$/.test(newPin)) {
          return sendJson(res, 400, { ok: false, error: 'New PIN must be 6 digits' });
        }
        store.admin.pinHash = hashPassword(newPin);
        store.admin.passwordHash = store.admin.pinHash;
        saveStore(store);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && urlPath === '/api/employees') {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const body = await readBody(req);
        const store = loadStore();
        const empCode = String(body.empCode || '').trim() || generateEmpCode(store.employees);
        const rawPin = String(body.pin || body.password || '').trim();
        if (rawPin && !/^\d{6}$/.test(rawPin)) {
          return sendJson(res, 400, { ok: false, error: 'Employee login PIN must be exactly 6 digits' });
        }
        const plainPassword = rawPin || generateTempPassword();
        const employee = {
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          name: String(body.name || '').trim(),
          empCode,
          phone: String(body.phone || '').trim(),
          address: String(body.address || '').trim(),
          lat: Number(body.lat),
          lng: Number(body.lng),
          tripType: ['both', 'pickup', 'dropoff'].includes(body.tripType) ? body.tripType : 'both',
          pickupTime: String(body.pickupTime || '20:30').trim(),
          dropoffTime: String(body.dropoffTime || '06:30').trim(),
          active: body.active !== false,
          notes: String(body.notes || '').trim(),
          passwordHash: hashPassword(plainPassword),
          createdAt: new Date().toISOString()
        };
        if (!employee.name || Number.isNaN(employee.lat) || Number.isNaN(employee.lng)) {
          return sendJson(res, 400, { ok: false, error: 'Name and valid coordinates are required' });
        }
        store.employees.push(employee);
        saveStore(store);
        return sendJson(res, 201, {
          ok: true,
          employee: sanitizeEmployee(employee),
          generatedCredentials: { empCode, pin: plainPassword, password: plainPassword }
        });
      }

      if (req.method === 'POST' && urlPath.startsWith('/api/employees/') && urlPath.endsWith('/reset-password')) {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const id = urlPath.slice('/api/employees/'.length, -'/reset-password'.length);
        const body = await readBody(req);
        const store = loadStore();
        const idx = store.employees.findIndex((e) => e.id === id);
        if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Employee not found' });
        const newPwd = String(body.pin || body.password || '').trim() || generateTempPassword();
        if (!/^\d{6}$/.test(newPwd)) {
          return sendJson(res, 400, { ok: false, error: 'Employee login PIN must be exactly 6 digits' });
        }
        if (!store.employees[idx].empCode) {
          store.employees[idx].empCode = generateEmpCode(store.employees);
        }
        store.employees[idx].passwordHash = hashPassword(newPwd);
        saveStore(store);
        return sendJson(res, 200, {
          ok: true,
          employee: sanitizeEmployee(store.employees[idx]),
          generatedCredentials: { empCode: store.employees[idx].empCode, pin: newPwd, password: newPwd }
        });
      }

      if (req.method === 'PUT' && urlPath.startsWith('/api/employees/')) {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const id = urlPath.slice('/api/employees/'.length);
        const body = await readBody(req);
        const store = loadStore();
        const idx = store.employees.findIndex((e) => e.id === id);
        if (idx === -1) {
          return sendJson(res, 404, { ok: false, error: 'Employee not found' });
        }
        const existing = store.employees[idx];
        const rawEditPin = String(body.pin || body.password || '').trim();
        if (rawEditPin && !/^\d{6}$/.test(rawEditPin)) {
          return sendJson(res, 400, { ok: false, error: 'Employee login PIN must be exactly 6 digits' });
        }
        store.employees[idx] = {
          ...existing,
          name: body.name !== undefined ? String(body.name).trim() : existing.name,
          empCode: body.empCode !== undefined ? String(body.empCode).trim() : existing.empCode,
          phone: body.phone !== undefined ? String(body.phone).trim() : existing.phone,
          address: body.address !== undefined ? String(body.address).trim() : existing.address,
          lat: body.lat !== undefined ? Number(body.lat) : existing.lat,
          lng: body.lng !== undefined ? Number(body.lng) : existing.lng,
          tripType: ['both', 'pickup', 'dropoff'].includes(body.tripType) ? body.tripType : existing.tripType,
          pickupTime: body.pickupTime !== undefined ? String(body.pickupTime).trim() : existing.pickupTime,
          dropoffTime: body.dropoffTime !== undefined ? String(body.dropoffTime).trim() : existing.dropoffTime,
          active: body.active !== undefined ? Boolean(body.active) : existing.active,
          notes: body.notes !== undefined ? String(body.notes).trim() : existing.notes,
          passwordHash: rawEditPin ? hashPassword(rawEditPin) : existing.passwordHash
        };
        saveStore(store);
        return sendJson(res, 200, {
          ok: true,
          employee: sanitizeEmployee(store.employees[idx]),
          generatedCredentials: rawEditPin
            ? { empCode: store.employees[idx].empCode, pin: rawEditPin, password: rawEditPin }
            : null
        });
      }

      if (req.method === 'DELETE' && urlPath.startsWith('/api/employees/')) {
        if (session.role !== 'admin') return sendJson(res, 403, { ok: false, error: 'Admin access only' });
        const id = urlPath.slice('/api/employees/'.length);
        const store = loadStore();
        store.employees = store.employees.filter((e) => e.id !== id);
        saveStore(store);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && urlPath === '/api/places-autocomplete') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const q = (u.searchParams.get('q') || '').trim();
        if (q.length < 2) {
          return sendJson(res, 200, { ok: true, results: [] });
        }
        const store = loadStore();
        const hubLat = u.searchParams.get('lat') || store.company.lat || 28.6279;
        const hubLng = u.searchParams.get('lng') || store.company.lng || 77.3649;
        const apiKey = store.settings.googleMapsApiKey;

        // 1. Google Maps Places Autocomplete when API key is configured
        if (apiKey) {
          try {
            const gUrl = `https://maps.googleapis.com/maps/api/place/autocomplete/json?input=${encodeURIComponent(q)}&location=${hubLat},${hubLng}&radius=50000&key=${encodeURIComponent(apiKey)}`;
            const gData = await fetchJsonUrl(gUrl);
            if (gData.status === 'OK' && Array.isArray(gData.predictions)) {
              const results = gData.predictions.slice(0, 6).map((p) => ({
                source: 'google',
                placeId: p.place_id,
                title: p.structured_formatting ? p.structured_formatting.main_text : p.description,
                subtitle: p.structured_formatting ? p.structured_formatting.secondary_text || '' : '',
                fullAddress: p.description
              }));
              return sendJson(res, 200, { ok: true, source: 'google-places', results });
            }
          } catch {}
        }

        // 2. Photon (fast OSM typeahead biased around company hub)
        try {
          const pUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${hubLat}&lon=${hubLng}&limit=6&lang=en`;
          const pData = await fetchJsonUrl(pUrl);
          if (pData && Array.isArray(pData.features) && pData.features.length) {
            const results = pData.features.map((f) => {
              const props = f.properties || {};
              const coords = (f.geometry && f.geometry.coordinates) || [0, 0];
              const parts = [props.name, props.street, props.district, props.city || props.town || props.county, props.state, props.country].filter(Boolean);
              const uniqueParts = [...new Set(parts)];
              const title = props.name || uniqueParts[0] || q;
              const subtitle = uniqueParts.slice(1).join(', ');
              return {
                source: 'photon',
                title,
                subtitle,
                fullAddress: uniqueParts.join(', '),
                lat: Number(coords[1]),
                lng: Number(coords[0])
              };
            });
            return sendJson(res, 200, { ok: true, source: 'photon', results });
          }
        } catch {}

        // 3. Nominatim fallback
        try {
          const nUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}`;
          const nData = await fetchJsonUrl(nUrl);
          if (Array.isArray(nData)) {
            const results = nData.map((item) => {
              const parts = String(item.display_name || '').split(',').map((s) => s.trim());
              return {
                source: 'nominatim',
                title: parts[0] || item.display_name,
                subtitle: parts.slice(1, 4).join(', '),
                fullAddress: item.display_name,
                lat: Number(item.lat),
                lng: Number(item.lon)
              };
            });
            return sendJson(res, 200, { ok: true, source: 'nominatim', results });
          }
        } catch {}

        return sendJson(res, 200, { ok: true, results: [] });
      }

      if (req.method === 'GET' && urlPath === '/api/place-details') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const placeId = (u.searchParams.get('placeId') || '').trim();
        const store = loadStore();
        const apiKey = store.settings.googleMapsApiKey;
        if (!placeId || !apiKey) {
          return sendJson(res, 400, { ok: false, error: 'Missing placeId or Google Maps API key' });
        }
        const dUrl = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(placeId)}&fields=formatted_address,geometry&key=${encodeURIComponent(apiKey)}`;
        const dData = await fetchJsonUrl(dUrl);
        if (dData.status === 'OK' && dData.result && dData.result.geometry) {
          return sendJson(res, 200, {
            ok: true,
            fullAddress: dData.result.formatted_address,
            lat: dData.result.geometry.location.lat,
            lng: dData.result.geometry.location.lng
          });
        }
        return sendJson(res, 400, { ok: false, error: 'Could not resolve place details' });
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
