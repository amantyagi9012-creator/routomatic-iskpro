// Routomatic ISKPRO - Night Shift Fleet Command
(() => {
  const ROUTE_COLORS = [
    '#0f172a', '#991b1b', '#065f46', '#3730a3',
    '#6b21a8', '#115e59', '#92400e', '#1f2937'
  ];
  const LIVE_REFRESH_SECONDS = 300; // 5 minutes

  const state = {
    token: localStorage.getItem('routomatic_token') || '',
    role: 'admin',
    currentEmployee: null,
    myTrips: [],
    activeTrips: [],
    activeSos: [],
    tripAlerts: [],
    allTrips: [],
    publishedPlan: null,
    notifications: [],
    feedbacks: [],
    company: {
      name: 'ISKPRO Private Limited',
      address: 'Sector 62, Noida, Uttar Pradesh, India',
      lat: 28.6279,
      lng: 77.3649
    },
    settings: {
      googleMapsApiKey: '',
      defaultMode: 'pickup'
    },
    employees: [],
    tripMode: 'pickup',
    reportView: 'both',
    activeTripStatus: null,
    generatedPlan: {
      pickup: [],
      dropoff: [],
      stock: null,
      lastTrafficSync: null
    },
    countdownSec: LIVE_REFRESH_SECONDS,
    mapPickTarget: null
  };

  let map = null;
  let tileLayers = {};
  let currentTileLayer = null;
  let markersLayer = null;
  let routesLayer = null;
  let liveMarkersLayer = null;
  let syncIntervalId = null;
  let adminLivePollId = null;
  let empGpsPingId = null;
  let empWatchId = null;
  let empWakeLock = null;
  let lastGpsSentAt = 0;
  let empHistView = 'daily';
  let empMap = null;
  let empMapLayer = null;

  const $ = (id) => document.getElementById(id);

  function showToast(msg, duration = 3000) {
    const toast = $('toast');
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.add('hidden'), duration);
  }

  async function api(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    const res = await fetch(url, { ...options, headers });
    const data = await res.json();
    if (res.status === 401 && url !== '/api/login') {
      handleLogout();
      throw new Error('Session expired. Please sign in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function enterAuthenticatedShell() {
    $('loginScreen').classList.add('hidden');
    if (state.role === 'employee') {
      $('appShell').classList.add('hidden');
      $('employeeShell').classList.remove('hidden');
      renderEmployeePortal();
    } else {
      $('employeeShell').classList.add('hidden');
      $('appShell').classList.remove('hidden');
      initMap();
      renderAll();
      fitMapToAll();
      startLiveSyncTimer();
      startAdminLivePolling();
    }
  }

  function initIosSupport() {
    const ua = navigator.userAgent || '';
    const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    const banner = $('iosInstallBanner');
    if (banner && isIos && !isStandalone && !localStorage.getItem('routomatic_ios_tip_dismissed')) {
      banner.classList.remove('hidden');
    }
    if ($('iosInstallDismissBtn')) {
      $('iosInstallDismissBtn').addEventListener('click', () => {
        if (banner) banner.classList.add('hidden');
        localStorage.setItem('routomatic_ios_tip_dismissed', '1');
      });
    }
  }
  initIosSupport();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.role === 'employee') {
      const activeTrip = (state.myTrips || []).find((t) => t.status === 'active');
      if (activeTrip && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const { latitude, longitude, speed } = pos.coords;
            const kmh = speed ? Math.round(speed * 3.6) : 0;
            api('/api/trips/location', {
              method: 'POST',
              body: JSON.stringify({ tripId: activeTrip.id, lat: latitude, lng: longitude, speedKmh: kmh })
            }).catch(() => {});
          },
          () => {},
          { enableHighAccuracy: true, maximumAge: 3000, timeout: 8000 }
        );
      }
      if (activeTrip && navigator.wakeLock && !empWakeLock) {
        navigator.wakeLock.request('screen').then((wl) => { empWakeLock = wl; }).catch(() => {});
      }
    }
  });

  async function initAuth() {
    if (!state.token) {
      $('loginScreen').classList.remove('hidden');
      $('appShell').classList.add('hidden');
      $('employeeShell').classList.add('hidden');
      return;
    }
    try {
      await loadAppState();
      enterAuthenticatedShell();
    } catch {
      state.token = '';
      localStorage.removeItem('routomatic_token');
      $('loginScreen').classList.remove('hidden');
      $('appShell').classList.add('hidden');
      $('employeeShell').classList.add('hidden');
    }
  }

  // --- 3D Neumorphic 6-Ring PIN Auth ---
  let loginMode = 'admin';

  function setLoginMode(mode) {
    loginMode = mode === 'employee' ? 'employee' : 'admin';
    document.querySelectorAll('.neu-role-tab').forEach((btn) => {
      const active = btn.dataset.loginRole === loginMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (loginMode === 'employee') {
      $('loginHeadline').textContent = 'Employee Portal';
      $('loginSubtext').textContent = 'Enter your Employee ID or Mobile & 6-digit PIN from Admin.';
      $('loginUsernameLabel').textContent = 'Employee ID or Mobile';
      $('loginUsername').placeholder = 'e.g. ISK-101 or 98XXXXXXXX';
      if ($('loginUsername').value.trim().toLowerCase() === 'admin') {
        $('loginUsername').value = '';
      }
      $('loginPinLabel').textContent = 'Employee 6-Digit PIN';
    } else {
      $('loginHeadline').textContent = 'Open Fleet Command';
      $('loginSubtext').textContent = 'Every digit turns one ring. Line up all six and it opens.';
      $('loginUsernameLabel').textContent = 'Workspace / ID';
      $('loginUsername').placeholder = 'admin';
      if (!$('loginUsername').value.trim()) {
        $('loginUsername').value = 'admin';
      }
      $('loginPinLabel').textContent = 'Admin 6-Digit PIN';
    }
    if ($('empAppDownloadBox')) {
      $('empAppDownloadBox').classList.toggle('hidden', loginMode !== 'employee');
    }
    $('pinInput').value = '';
    $('neuLockWrap').classList.remove('unlocked', 'shake');
    $('neuLockStatus').classList.remove('open');
    $('neuLockStatusText').textContent = 'Locked';
    $('unlockBtn').classList.remove('unlocked');
    $('unlockBtn').textContent = 'Unlock';
    updateLockVisuals('');
  }

  document.querySelectorAll('.neu-role-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLoginMode(btn.dataset.loginRole);
      if (loginMode === 'employee') {
        $('loginUsername').focus();
      } else {
        $('pinInput').focus();
      }
    });
  });

  function updateLockVisuals(pinVal) {
    const keys = $('neuPinKeys').querySelectorAll('.neu-key');
    const rings = $('lockRings').querySelectorAll('.lock-ring');
    for (let i = 0; i < 6; i++) {
      const ch = pinVal[i] || '';
      keys[i].textContent = ch ? '•' : '';
      keys[i].classList.toggle('filled', Boolean(ch));
      const deg = ch ? (parseInt(ch, 10) * 36 + i * 25) : 0;
      rings[i].style.transform = `rotate(${deg}deg)`;
      rings[i].classList.toggle('aligned', Boolean(ch));
    }
    const hint = $('loginError');
    hint.className = 'neu-pin-hint';
    hint.textContent = pinVal.length === 6 ? 'All six rings in line' : `${pinVal.length} of 6 rings in line`;
    $('unlockBtn').classList.toggle('ready', pinVal.length === 6);
  }

  $('neuPinWrap').addEventListener('click', () => {
    $('pinInput').focus();
  });

  $('pinInput').addEventListener('input', (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
    e.target.value = digits;
    $('neuLockWrap').classList.remove('unlocked', 'shake');
    $('neuLockStatus').classList.remove('open');
    $('neuLockStatusText').textContent = 'Locked';
    $('unlockBtn').classList.remove('unlocked');
    $('unlockBtn').textContent = 'Unlock';
    updateLockVisuals(digits);
    if (digits.length === 6) {
      $('loginForm').requestSubmit();
    }
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('pinInput').value.replace(/\D/g, '');
    const hint = $('loginError');
    if (pin.length < 6) {
      $('neuLockWrap').classList.add('shake');
      hint.className = 'neu-pin-hint err';
      hint.textContent = 'Enter all 6 digits to unlock';
      setTimeout(() => $('neuLockWrap').classList.remove('shake'), 450);
      return;
    }
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('loginUsername').value.trim() || (loginMode === 'admin' ? 'admin' : ''),
          pin,
          loginMode
        })
      });
      state.token = data.token;
      localStorage.setItem('routomatic_token', data.token);
      $('neuLockWrap').classList.add('unlocked');
      $('neuLockStatus').classList.add('open');
      $('neuLockStatusText').textContent = 'Open';
      $('unlockBtn').classList.add('unlocked');
      $('unlockBtn').textContent = 'Welcome in';
      hint.className = 'neu-pin-hint ok';
      hint.textContent = data.role === 'employee' ? 'Employee Portal is open' : 'Fleet Command is open';

      setTimeout(async () => {
        await loadAppState();
        enterAuthenticatedShell();
        showToast(state.role === 'employee' ? 'Welcome to Employee Portal' : 'Welcome to Routomatic ISKPRO');
      }, 650);
    } catch (err) {
      $('neuLockWrap').classList.add('shake');
      hint.className = 'neu-pin-hint err';
      hint.textContent = err.message || 'Not yet, the rings are out of line';
      setTimeout(() => $('neuLockWrap').classList.remove('shake'), 450);
    }
  });

  function handleLogout() {
    if (syncIntervalId) clearInterval(syncIntervalId);
    if (adminLivePollId) clearInterval(adminLivePollId);
    if (empGpsPingId) clearInterval(empGpsPingId);
    if (state.token) {
      fetch('/api/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${state.token}` }
      }).catch(() => {});
    }
    state.token = '';
    localStorage.removeItem('routomatic_token');
    $('appShell').classList.add('hidden');
    $('employeeShell').classList.add('hidden');
    $('loginScreen').classList.remove('hidden');
    $('pinInput').value = '';
    $('neuLockWrap').classList.remove('unlocked', 'shake');
    $('neuLockStatus').classList.remove('open');
    $('neuLockStatusText').textContent = 'Locked';
    $('unlockBtn').classList.remove('unlocked');
    $('unlockBtn').textContent = 'Unlock';
    updateLockVisuals('');
  }

  $('logoutBtn').addEventListener('click', handleLogout);
  $('empLogoutBtn').addEventListener('click', handleLogout);

  async function loadAppState() {
    const data = await api('/api/state');
    state.role = data.role || 'admin';
    state.company = data.company;
    if (state.role === 'employee') {
      state.currentEmployee = data.employee;
      state.publishedPlan = data.publishedPlan || null;
      state.notifications = data.notifications || [];
      state.myTrips = data.trips || [];
      return;
    }
    state.settings = data.settings;
    state.employees = data.employees;
    state.publishedPlan = data.publishedPlan || null;
    state.notifications = data.notifications || [];
    state.feedbacks = data.feedbacks || [];
    state.allTrips = data.trips || [];
    state.activeTrips = (data.trips || []).filter((t) => t.status === 'active');
    state.activeSos = (data.sosAlerts || []).filter((a) => a.status === 'active');
    state.tripMode = data.settings.defaultMode || 'pickup';
    syncModeButtons();
  }

  // --- 5-Minute Live Traffic & ETA Auto-Refresh ---
  function formatCountdown(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function startLiveSyncTimer() {
    if (syncIntervalId) clearInterval(syncIntervalId);
    state.countdownSec = LIVE_REFRESH_SECONDS;
    $('liveSyncText').textContent = `Live ETA: ${formatCountdown(state.countdownSec)}`;
    syncIntervalId = setInterval(async () => {
      state.countdownSec -= 1;
      if (state.countdownSec <= 0) {
        state.countdownSec = LIVE_REFRESH_SECONDS;
        if (state.generatedPlan.pickup.length || state.generatedPlan.dropoff.length) {
          await refreshLiveTrafficAndEtas(true);
        }
      }
      $('liveSyncText').textContent = `Live ETA: ${formatCountdown(state.countdownSec)}`;
    }, 1000);
  }

  $('liveSyncPill').addEventListener('click', async () => {
    state.countdownSec = LIVE_REFRESH_SECONDS;
    $('liveSyncText').textContent = 'Syncing...';
    if (state.generatedPlan.pickup.length || state.generatedPlan.dropoff.length) {
      await refreshLiveTrafficAndEtas(false);
    } else {
      showToast('Generate a route plan first to sync live traffic & ETA');
    }
    $('liveSyncText').textContent = `Live ETA: ${formatCountdown(state.countdownSec)}`;
  });

  function formatClockFromNow(addMinutes) {
    const d = new Date(Date.now() + addMinutes * 60000);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function parseHHMMToMinutes(hhmm) {
    const [h, m] = String(hhmm || '18:45').split(':').map((x) => parseInt(x, 10) || 0);
    return h * 60 + m;
  }

  function formatMinutesToClock(totalMins) {
    const norm = ((Math.round(totalMins) % 1440) + 1440) % 1440;
    const h24 = Math.floor(norm / 60);
    const m = norm % 60;
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
  }

  function applyBackwardSchedule(route, legEtas) {
    const targetArrStr = ($('targetArrivalTime') && $('targetArrivalTime').value) || '18:45';
    const earliestStr = ($('earliestStartTime') && $('earliestStartTime').value) || '05:00';
    const targetMins = parseHHMMToMinutes(targetArrStr);
    const earliestMins = parseHHMMToMinutes(earliestStr);
    const n = route.stops.length;

    if (route.mode === 'pickup') {
      // Work backward from Office Arrival (e.g. 6:45 PM = 18:45)
      const stopMins = new Array(n);
      const lastLeg = legEtas && legEtas[n] ? legEtas[n].durationMin : Math.max(5, Math.round((route.estMins || 20) / Math.max(1, n)));
      let cursor = targetMins - lastLeg;
      stopMins[n - 1] = cursor;
      for (let i = n - 2; i >= 0; i--) {
        const legM = legEtas && legEtas[i] ? legEtas[i].durationMin : 6;
        cursor = cursor - 2 - legM; // 2 min dwell + leg travel
        stopMins[i] = cursor;
      }
      route.stopEtas = stopMins.map(formatMinutesToClock);
      route.finalEta = formatMinutesToClock(targetMins);
      route.earliestStopClock = formatMinutesToClock(stopMins[0]);
      route.feasible = stopMins[0] >= earliestMins;
    } else {
      // Morning Drop-Off: starts after office shift (e.g. 05:00 AM or 06:30 AM)
      let cursor = earliestMins;
      const stopMins = [];
      for (let i = 0; i < n; i++) {
        const legM = legEtas && legEtas[i] ? legEtas[i].durationMin : 8;
        cursor += legM + (i > 0 ? 2 : 0);
        stopMins.push(cursor);
      }
      route.stopEtas = stopMins.map(formatMinutesToClock);
      route.finalEta = stopMins.length ? formatMinutesToClock(stopMins[stopMins.length - 1]) : formatMinutesToClock(earliestMins);
      route.feasible = true;
    }
  }

  async function enrichSingleRouteLive(route) {
    const hub = state.company;
    const pts = route.mode === 'pickup' ? [...route.stops, hub] : [hub, ...route.stops];
    try {
      const res = await api('/api/live-eta', {
        method: 'POST',
        body: JSON.stringify({ points: pts.map((p) => ({ lat: p.lat, lng: p.lng })) })
      });
      if (res.ok && res.source !== 'fallback') {
        route.distanceKm = res.distanceKm;
        route.estMins = res.durationMin;
        route.trafficLevel = res.trafficLevel || 'Moderate';
        route.liveSource = res.source;
        if (Array.isArray(res.geometry) && res.geometry.length > 1) {
          route.geometry = res.geometry;
        }
        applyBackwardSchedule(route, res.legEtas || []);
      }
    } catch {
      // Keep baseline Haversine backward schedule
    }
  }

  async function refreshLiveTrafficAndEtas(isAuto = false) {
    const allRoutes = [...state.generatedPlan.pickup, ...state.generatedPlan.dropoff];
    if (!allRoutes.length) return;
    await Promise.all(allRoutes.map((r) => enrichSingleRouteLive(r)));
    state.generatedPlan.lastTrafficSync = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    renderRoutes();
    renderMap();
    showToast(isAuto ? 'Auto-updated live traffic & drop ETAs (5-min sync)' : 'Live Google Maps traffic & ETAs refreshed!');
  }

  // --- Map Setup (Google Maps Traffic Default) ---
  function initMap() {
    if (map) {
      setTimeout(() => map.invalidateSize(), 100);
      return;
    }
    map = L.map('map', { zoomControl: true }).setView(
      [state.company.lat, state.company.lng],
      12
    );

    tileLayers = {
      googleTraffic: L.layerGroup([
        L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
          maxZoom: 20,
          attribution: 'Google Maps'
        }),
        L.tileLayer('https://mt1.google.com/vt?lyrs=h@159000000,traffic|seconds_into_week:-1&style=3&x={x}&y={y}&z={z}', {
          maxZoom: 20,
          opacity: 0.9,
          attribution: 'Google Live Traffic'
        })
      ]),
      googleStreets: L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        attribution: 'Google Maps'
      }),
      googleSatellite: L.tileLayer('https://mt1.google.com/vt/lyrs=s,h&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        attribution: 'Google Satellite'
      }),
      osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
      })
    };

    currentTileLayer = tileLayers.googleTraffic;
    currentTileLayer.addTo(map);

    markersLayer = L.layerGroup().addTo(map);
    routesLayer = L.layerGroup().addTo(map);
    liveMarkersLayer = L.layerGroup().addTo(map);

    map.on('click', (e) => {
      if (!state.mapPickTarget) return;
      const lat = Number(e.latlng.lat.toFixed(6));
      const lng = Number(e.latlng.lng.toFixed(6));
      if (state.mapPickTarget === 'employee') {
        $('empLat').value = lat;
        $('empLng').value = lng;
        if (!$('empAddress').value.trim()) {
          $('empAddress').value = `Pinned Location (${lat}, ${lng})`;
        }
        $('employeeModal').classList.remove('hidden');
        showToast('Employee location pinned from map');
      } else if (state.mapPickTarget === 'company') {
        $('compLat').value = lat;
        $('compLng').value = lng;
        $('settingsModal').classList.remove('hidden');
        showToast('Company hub coordinates updated from map');
      }
      stopMapPick();
    });

    document.querySelectorAll('.layer-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.layer-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const key = btn.dataset.layer;
        if (currentTileLayer) map.removeLayer(currentTileLayer);
        currentTileLayer = tileLayers[key];
        currentTileLayer.addTo(map);
      });
    });
  }

  function fitMapToAll() {
    if (!map) return;
    const pts = [[state.company.lat, state.company.lng]];
    state.employees.filter((e) => e.active).forEach((e) => pts.push([e.lat, e.lng]));
    if (pts.length > 1) {
      map.fitBounds(pts, { padding: [50, 50], maxZoom: 14 });
    } else {
      map.setView(pts[0], 13);
    }
  }

  $('centerMapBtn').addEventListener('click', fitMapToAll);

  function setMobileView(view) {
    const shell = $('appShell');
    document.querySelectorAll('.mnav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mview === view);
    });
    if (view === 'map') {
      shell.classList.add('mobile-map-active');
      if (map) setTimeout(() => map.invalidateSize(), 120);
    } else {
      shell.classList.remove('mobile-map-active');
      const tabId = view === 'routes' ? 'routesTab' : view === 'live' ? 'liveTripsTab' : 'employeesTab';
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === tabId));
    }
  }

  document.querySelectorAll('.mnav-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMobileView(btn.dataset.mview));
  });

  function startMapPick(target) {
    state.mapPickTarget = target;
    $('mapPickBanner').classList.remove('hidden');
    if (target === 'company') $('settingsModal').classList.add('hidden');
    if (target === 'employee') $('employeeModal').classList.add('hidden');
    if (window.innerWidth <= 960) setMobileView('map');
  }

  function stopMapPick() {
    state.mapPickTarget = null;
    $('mapPickBanner').classList.add('hidden');
  }

  $('pickEmpOnMapBtn').addEventListener('click', () => startMapPick('employee'));
  $('pickCompOnMapBtn').addEventListener('click', () => startMapPick('company'));
  $('cancelMapPickBtn').addEventListener('click', () => {
    const wasTarget = state.mapPickTarget;
    stopMapPick();
    if (wasTarget === 'company') $('settingsModal').classList.remove('hidden');
    if (wasTarget === 'employee') $('employeeModal').classList.remove('hidden');
  });

  // --- Tabs & Mode ---
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(btn.dataset.tab).classList.add('active');
    });
  });

  function syncModeButtons() {
    $('modePickupBtn').classList.toggle('active', state.tripMode === 'pickup');
    $('modeDropoffBtn').classList.toggle('active', state.tripMode === 'dropoff');
  }

  function switchActiveTripMode(mode, started = false) {
    state.tripMode = mode;
    if (started) state.activeTripStatus = mode;
    syncModeButtons();
    renderRoutes();
    renderMap();
    fitMapToAll();
  }

  $('modePickupBtn').addEventListener('click', () => switchActiveTripMode('pickup', false));
  $('modeDropoffBtn').addEventListener('click', () => switchActiveTripMode('dropoff', false));

  $('startPickupBtn').addEventListener('click', () => {
    if (!state.generatedPlan.pickup.length) {
      return showToast('No Evening Pick-Up routes available. Generate route plan first.');
    }
    state.reportView = 'pickup';
    syncReportSubtabs();
    switchActiveTripMode('pickup', true);
    showToast('Evening Pick-Up Started! Map & live ETAs active.');
  });

  $('startDropoffBtn').addEventListener('click', () => {
    if (!state.generatedPlan.dropoff.length) {
      return showToast('No Morning Drop-Off routes available. Generate route plan first.');
    }
    state.reportView = 'dropoff';
    syncReportSubtabs();
    switchActiveTripMode('dropoff', true);
    showToast('Morning Drop-Off Started! Map & live ETAs active.');
  });

  function syncReportSubtabs() {
    document.querySelectorAll('.subtab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === state.reportView);
    });
  }

  document.querySelectorAll('.subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reportView = btn.dataset.view;
      syncReportSubtabs();
      if (state.reportView === 'pickup' || state.reportView === 'dropoff') {
        state.tripMode = state.reportView;
        syncModeButtons();
        renderMap();
      }
      renderRoutes();
    });
  });

  // --- Fleet Strategy Cards ---
  document.querySelectorAll('.strategy-card').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.strategy-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      const strat = card.dataset.strategy;
      $('fleetStrategy').value = strat;
      $('customFleetRow').classList.toggle('hidden', strat !== 'custom');
    });
  });

  // --- Google Maps Link Parser & Live Typeahead Address Search ---
  function parseGoogleMapsCoords(text) {
    const patterns = [
      /@(-?\d+\.\d+),(-?\d+\.\d+)/,
      /[?&](?:q|ll|destination)=(-?\d+\.\d+),(-?\d+\.\d+)/,
      /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
    }
    return null;
  }

  async function selectAddressSuggestion(item, inputId, dropdownId, latId, lngId) {
    const dropdown = $(dropdownId);
    dropdown.classList.add('hidden');
    let lat = item.lat;
    let lng = item.lng;
    let fullAddress = item.fullAddress || item.title;

    if (item.source === 'google' && item.placeId) {
      try {
        const det = await api(`/api/place-details?placeId=${encodeURIComponent(item.placeId)}`);
        if (det.ok) {
          lat = det.lat;
          lng = det.lng;
          fullAddress = det.fullAddress || fullAddress;
        }
      } catch {}
    }

    $(inputId).value = fullAddress;
    if (lat !== undefined && lng !== undefined) {
      $(latId).value = Number(lat).toFixed(6);
      $(lngId).value = Number(lng).toFixed(6);
      if (map) map.setView([Number(lat), Number(lng)], 15);
    }
    showToast('Address & coordinates selected!');
  }

  async function runAutocompleteSearch(inputId, dropdownId, latId, lngId) {
    const q = $(inputId).value.trim();
    const dropdown = $(dropdownId);
    if (q.length < 2) {
      dropdown.classList.add('hidden');
      return;
    }

    const coords = parseGoogleMapsCoords(q);
    if (coords) {
      $(latId).value = coords.lat;
      $(lngId).value = coords.lng;
      dropdown.classList.add('hidden');
      return showToast('Extracted coordinates from Google Maps link!');
    }

    dropdown.innerHTML = '<div class="search-item"><div class="search-item-sub">Searching addresses...</div></div>';
    dropdown.classList.remove('hidden');

    try {
      const res = await api(`/api/places-autocomplete?q=${encodeURIComponent(q)}&lat=${state.company.lat}&lng=${state.company.lng}`);
      const results = res.results || [];
      if (!results.length) {
        dropdown.innerHTML = '<div class="search-item"><div class="search-item-sub">No matches found. Keep typing or pin on map.</div></div>';
        return;
      }
      dropdown.innerHTML = '';
      results.forEach((item) => {
        const div = document.createElement('div');
        div.className = 'search-item';
        div.innerHTML = `
          <svg class="search-pin-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s-8-4.5-8-11.8A8 8 0 0 1 12 2a8 8 0 0 1 8 8.2c0 7.3-8 11.8-8 11.8z"/><circle cx="12" cy="10" r="3"/></svg>
          <div class="search-item-text">
            <div class="search-item-title">${escapeHtml(item.title)}</div>
            ${item.subtitle ? `<div class="search-item-sub">${escapeHtml(item.subtitle)}</div>` : ''}
          </div>
        `;
        div.addEventListener('click', () => selectAddressSuggestion(item, inputId, dropdownId, latId, lngId));
        dropdown.appendChild(div);
      });
    } catch {
      dropdown.innerHTML = '<div class="search-item"><div class="search-item-sub">Search failed. Use map pin instead.</div></div>';
    }
  }

  function attachLiveAutocomplete(inputId, dropdownId, latId, lngId) {
    let timer = null;
    $(inputId).addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => runAutocompleteSearch(inputId, dropdownId, latId, lngId), 260);
    });
    $(inputId).addEventListener('keydown', (e) => {
      const dropdown = $(dropdownId);
      if (dropdown.classList.contains('hidden')) return;
      const items = Array.from(dropdown.querySelectorAll('.search-item'));
      if (!items.length) return;
      const activeIdx = items.findIndex((el) => el.classList.contains('active'));
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items.forEach((el) => el.classList.remove('active'));
        const next = items[(activeIdx + 1) % items.length];
        next.classList.add('active');
        next.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items.forEach((el) => el.classList.remove('active'));
        const prev = items[(activeIdx - 1 + items.length) % items.length];
        prev.classList.add('active');
        prev.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && activeIdx >= 0) {
        e.preventDefault();
        items[activeIdx].click();
      } else if (e.key === 'Escape') {
        dropdown.classList.add('hidden');
      }
    });
  }

  attachLiveAutocomplete('empAddress', 'addrSearchResults', 'empLat', 'empLng');
  attachLiveAutocomplete('compAddress', 'compSearchResults', 'compLat', 'compLng');

  $('searchEmpAddrBtn').addEventListener('click', () =>
    runAutocompleteSearch('empAddress', 'addrSearchResults', 'empLat', 'empLng')
  );
  $('searchCompAddrBtn').addEventListener('click', () =>
    runAutocompleteSearch('compAddress', 'compSearchResults', 'compLat', 'compLng')
  );

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.form-group')) {
      $('addrSearchResults').classList.add('hidden');
      $('compSearchResults').classList.add('hidden');
    }
  });

  $('empAddress').addEventListener('paste', (e) => {
    setTimeout(() => {
      const coords = parseGoogleMapsCoords(e.target.value);
      if (coords) {
        $('empLat').value = coords.lat;
        $('empLng').value = coords.lng;
        $('addrSearchResults').classList.add('hidden');
        showToast('Extracted coordinates from Google Maps link!');
      }
    }, 50);
  });

  // --- Employee Modal & CRUD ---
  function showGeneratedCreds(creds) {
    if (!creds) return;
    $('credEmpCode').textContent = creds.empCode;
    $('credPassword').textContent = creds.password;
    $('credsModal').classList.remove('hidden');
  }

  $('closeCredsBtn').addEventListener('click', () => $('credsModal').classList.add('hidden'));
  $('copyCredsBtn').addEventListener('click', async () => {
    const text = `Routomatic ISKPRO Employee Login\nID: ${$('credEmpCode').textContent}\n6-Digit PIN: ${$('credPassword').textContent}\nURL: ${window.location.origin}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Credentials copied to clipboard!');
    } catch {
      showToast('Copy failed; please copy manually.');
    }
  });

  $('openHelpBtn').addEventListener('click', () => $('helpModal').classList.remove('hidden'));
  $('empHelpBtn').addEventListener('click', () => $('helpModal').classList.remove('hidden'));
  $('closeHelpBtn').addEventListener('click', () => $('helpModal').classList.add('hidden'));
  if ($('openIosModalBtn')) $('openIosModalBtn').addEventListener('click', () => $('iosInstallModal').classList.remove('hidden'));
  if ($('empIosInstallBtn')) $('empIosInstallBtn').addEventListener('click', () => $('iosInstallModal').classList.remove('hidden'));
  if ($('closeIosModalBtn')) $('closeIosModalBtn').addEventListener('click', () => $('iosInstallModal').classList.add('hidden'));
  if ($('copyIosUrlBtn')) {
    $('copyIosUrlBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(window.location.origin);
        showToast('App URL copied! Open it in Safari.');
      } catch {
        showToast('Copy failed; copy the browser address bar.');
      }
    });
  }

  function openEmployeeModal(emp = null) {
    resetEmployeeForm();
    if (emp) {
      $('empEditId').value = emp.id;
      $('empName').value = emp.name;
      $('empCode').value = emp.empCode || '';
      $('empPhone').value = emp.phone || '';
      $('empPassword').value = '';
      $('empAddress').value = emp.address;
      $('empLat').value = emp.lat;
      $('empLng').value = emp.lng;
      $('empTripType').value = emp.tripType;
      $('empNotes').value = emp.notes || '';
      $('empFormTitle').textContent = `Edit Employee: ${emp.name}`;
      $('saveEmpBtn').textContent = 'Update Employee';
    } else {
      $('empFormTitle').textContent = 'Add Employee Address';
      $('saveEmpBtn').textContent = 'Save Employee';
    }
    $('employeeModal').classList.remove('hidden');
  }

  function closeEmployeeModal() {
    $('employeeModal').classList.add('hidden');
    resetEmployeeForm();
  }

  $('openAddEmpBtn').addEventListener('click', () => openEmployeeModal(null));
  $('closeEmpModalBtn').addEventListener('click', closeEmployeeModal);
  $('cancelEmpEditBtn').addEventListener('click', closeEmployeeModal);

  $('empPassword').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });

  $('genEmpPinBtn').addEventListener('click', () => {
    $('empPassword').value = String(Math.floor(100000 + Math.random() * 900000));
  });

  $('employeeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = $('empEditId').value;
    const empPin = $('empPassword').value.replace(/\D/g, '').trim();
    if (empPin && empPin.length !== 6) {
      showToast('Employee login PIN must be 6 digits (or leave blank to auto-generate).');
      return;
    }
    const payload = {
      name: $('empName').value.trim(),
      empCode: $('empCode').value.trim(),
      phone: $('empPhone').value.trim(),
      pin: empPin,
      password: empPin,
      address: $('empAddress').value.trim(),
      lat: Number($('empLat').value),
      lng: Number($('empLng').value),
      tripType: $('empTripType').value,
      notes: $('empNotes').value.trim()
    };
    try {
      if (editId) {
        const res = await api(`/api/employees/${editId}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        const idx = state.employees.findIndex((x) => x.id === editId);
        if (idx !== -1) state.employees[idx] = res.employee;
        showToast(empPin ? 'Employee updated & new PIN saved' : 'Employee updated');
        closeEmployeeModal();
        if (res.generatedCredentials) showGeneratedCreds(res.generatedCredentials);
      } else {
        const res = await api('/api/employees', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        state.employees.push(res.employee);
        showToast('Employee added');
        closeEmployeeModal();
        showGeneratedCreds(res.generatedCredentials);
      }
      renderAll();
      fitMapToAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  function resetEmployeeForm() {
    $('employeeForm').reset();
    $('empEditId').value = '';
    $('addrSearchResults').classList.add('hidden');
  }

  $('empFilterInput').addEventListener('input', renderEmployeeList);

  $('loadSampleBtn').addEventListener('click', async () => {
    const baseLat = state.company.lat;
    const baseLng = state.company.lng;
    const samples = [
      { name: 'Aarav Mehta', empCode: 'ISK-101', address: 'Indirapuram, Ghaziabad', dLat: 0.018, dLng: 0.012, tripType: 'both', notes: 'Shipra Mall Gate' },
      { name: 'Priya Verma', empCode: 'ISK-102', address: 'Vaishali Sector 4', dLat: 0.025, dLng: -0.018, tripType: 'both', notes: 'Metro Pillar 14' },
      { name: 'Rohan Kapoor', empCode: 'ISK-103', address: 'Noida Sector 18', dLat: -0.032, dLng: -0.029, tripType: 'both', notes: 'Atta Market' },
      { name: 'Sneha Iyer', empCode: 'ISK-104', address: 'Noida Sector 50', dLat: -0.028, dLng: 0.008, tripType: 'both', notes: 'Central Park' },
      { name: 'Vikram Singh', empCode: 'ISK-105', address: 'Noida Sector 76', dLat: -0.039, dLng: 0.024, tripType: 'both', notes: 'Amrapali Silicon' },
      { name: 'Ananya Gupta', empCode: 'ISK-106', address: 'Crossings Republik', dLat: 0.006, dLng: 0.055, tripType: 'both', notes: 'Tower B' },
      { name: 'Karan Malhotra', empCode: 'ISK-107', address: 'Mayur Vihar Phase 1', dLat: -0.018, dLng: -0.052, tripType: 'pickup', notes: 'Pocket 2' },
      { name: 'Neha Joshi', empCode: 'ISK-108', address: 'Kaushambi Metro', dLat: 0.021, dLng: -0.034, tripType: 'both', notes: 'Near Radisson' },
      { name: 'Arjun Nair', empCode: 'ISK-109', address: 'Noida Sector 137', dLat: -0.072, dLng: 0.041, tripType: 'both', notes: 'Purvanchal Royal' },
      { name: 'Divya Sharma', empCode: 'ISK-110', address: 'Raj Nagar Extension', dLat: 0.058, dLng: 0.032, tripType: 'both', notes: 'Main Gate' }
    ];
    for (const s of samples) {
      const res = await api('/api/employees', {
        method: 'POST',
        body: JSON.stringify({
          name: s.name,
          empCode: s.empCode,
          address: s.address,
          lat: Number((baseLat + s.dLat).toFixed(6)),
          lng: Number((baseLng + s.dLng).toFixed(6)),
          tripType: s.tripType,
          notes: s.notes
        })
      });
      state.employees.push(res.employee);
    }
    renderAll();
    fitMapToAll();
    showToast('Loaded 10 sample employees around ISKPRO hub');
  });

  // --- Route Optimization Engine (5-Seater & 7-Seater) ---
  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function allocateCapacities(totalEmployees, strategy) {
    if (totalEmployees === 0) return [];
    const CAB_5 = { vehicleType: 5, empCapacity: 4 };
    const CAB_7 = { vehicleType: 7, empCapacity: 6 };

    if (strategy === 'custom') {
      const c5 = Math.max(0, parseInt($('custom5Count').value || '0', 10));
      const c7 = Math.max(0, parseInt($('custom7Count').value || '0', 10));
      const caps = [];
      for (let i = 0; i < c7; i++) caps.push({ ...CAB_7 });
      for (let i = 0; i < c5; i++) caps.push({ ...CAB_5 });
      return caps;
    }
    if (strategy === 'prefer7') {
      const caps = [];
      let rem = totalEmployees;
      while (rem > 0) {
        if (rem <= 4 && caps.length > 0) {
          caps.push({ ...CAB_5 });
          rem = 0;
        } else {
          caps.push({ ...CAB_7 });
          rem -= 6;
        }
      }
      return caps;
    }
    if (strategy === 'prefer5') {
      const count = Math.ceil(totalEmployees / 4);
      return Array.from({ length: count }, () => ({ ...CAB_5 }));
    }
    // 'auto': Find (n7, n5) where 6*n7 + 4*n5 >= totalEmployees
    let best = null;
    const max7 = Math.ceil(totalEmployees / 6) + 1;
    for (let n7 = 0; n7 <= max7; n7++) {
      const rem = Math.max(0, totalEmployees - n7 * 6);
      const n5 = Math.ceil(rem / 4);
      const totalCap = n7 * 6 + n5 * 4;
      if (totalCap >= totalEmployees) {
        const vehicles = n7 + n5;
        const waste = totalCap - totalEmployees;
        if (!best || vehicles < best.vehicles || (vehicles === best.vehicles && waste < best.waste)) {
          best = { n7, n5, vehicles, waste };
        }
      }
    }
    const caps = [];
    for (let i = 0; i < best.n7; i++) caps.push({ ...CAB_7 });
    for (let i = 0; i < best.n5; i++) caps.push({ ...CAB_5 });
    return caps;
  }

  function optimizeStopOrder(stops, hub, mode) {
    if (stops.length <= 1) return stops;
    const remaining = [...stops];
    const ordered = [];
    if (mode === 'dropoff') {
      let curr = { lat: hub.lat, lng: hub.lng };
      while (remaining.length) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = haversineKm(curr.lat, curr.lng, remaining[i].lat, remaining[i].lng);
          if (d < bestD) { bestD = d; bestIdx = i; }
        }
        curr = remaining.splice(bestIdx, 1)[0];
        ordered.push(curr);
      }
    } else {
      let startIdx = 0;
      let maxD = -1;
      for (let i = 0; i < remaining.length; i++) {
        const d = haversineKm(hub.lat, hub.lng, remaining[i].lat, remaining[i].lng);
        if (d > maxD) { maxD = d; startIdx = i; }
      }
      let curr = remaining.splice(startIdx, 1)[0];
      ordered.push(curr);
      while (remaining.length) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = haversineKm(curr.lat, curr.lng, remaining[i].lat, remaining[i].lng);
          if (d < bestD) { bestD = d; bestIdx = i; }
        }
        curr = remaining.splice(bestIdx, 1)[0];
        ordered.push(curr);
      }
    }
    return ordered;
  }

  function calcRouteDistance(orderedStops, hub, mode) {
    if (!orderedStops.length) return 0;
    let total = 0;
    const points = mode === 'pickup' ? [...orderedStops, hub] : [hub, ...orderedStops];
    for (let i = 0; i < points.length - 1; i++) {
      total += haversineKm(points[i].lat, points[i].lng, points[i + 1].lat, points[i + 1].lng);
    }
    return total * 1.28;
  }

  function buildGoogleMapsDirUrl(orderedStops, hub, mode) {
    const pts = mode === 'pickup' ? [...orderedStops, hub] : [hub, ...orderedStops];
    const origin = `${pts[0].lat},${pts[0].lng}`;
    const dest = `${pts[pts.length - 1].lat},${pts[pts.length - 1].lng}`;
    const waypoints = pts.slice(1, -1).map((p) => `${p.lat},${p.lng}`).join('|');
    let url = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=driving`;
    if (waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
    return url;
  }

  function buildRoutesForMode(eligible, mode, strategy) {
    if (!eligible.length) return [];
    const capacities = allocateCapacities(eligible.length, strategy);
    const totalCap = capacities.reduce((a, b) => a + b.empCapacity, 0);
    if (totalCap < eligible.length) {
      showToast(`Warning: Custom fleet (${totalCap} emp seats) is smaller than ${eligible.length} ${mode} employees`);
    }

    const hub = state.company;
    const sorted = [...eligible].sort((a, b) => {
      const angA = Math.atan2(a.lat - hub.lat, a.lng - hub.lng);
      const angB = Math.atan2(b.lat - hub.lat, b.lng - hub.lng);
      return angA - angB;
    });

    const routes = [];
    let cursor = 0;
    capacities.forEach((cap, idx) => {
      if (cursor >= sorted.length) return;
      const chunk = sorted.slice(cursor, cursor + cap.empCapacity);
      cursor += cap.empCapacity;
      const ordered = optimizeStopOrder(chunk, hub, mode);
      const distanceKm = calcRouteDistance(ordered, hub, mode);
      const estMins = Math.round((distanceKm / 28) * 60) + ordered.length * 2;
      const rObj = {
        mode,
        cabNumber: idx + 1,
        vehicleType: cap.vehicleType,
        capacity: cap.empCapacity,
        color: ROUTE_COLORS[idx % ROUTE_COLORS.length],
        driverName: `Driver ${idx + 1}`,
        driverPhone: state.company.phone || '+91-8077483002',
        vehicleNumber: `UP-16-ISK-${100 + idx + 1}`,
        driverVerified: true,
        stops: ordered,
        distanceKm: Number(distanceKm.toFixed(1)),
        estMins,
        trafficLevel: 'Moderate',
        stopEtas: [],
        finalEta: '',
        feasible: true,
        geometry: null,
        googleMapsUrl: buildGoogleMapsDirUrl(ordered, hub, mode)
      };
      applyBackwardSchedule(rObj, null);
      routes.push(rObj);
    });
    return routes;
  }

  async function generateRoutePlan() {
    const activeEmps = state.employees.filter((e) => e.active);
    if (!activeEmps.length) {
      state.generatedPlan = { pickup: [], dropoff: [], stock: null, lastTrafficSync: null };
      renderRoutes();
      renderMap();
      return showToast('No active employees found. Add or enable employees first.');
    }

    const pickupEligible = activeEmps.filter((e) => e.tripType === 'both' || e.tripType === 'pickup');
    const dropoffEligible = activeEmps.filter((e) => e.tripType === 'both' || e.tripType === 'dropoff');
    const strategy = $('fleetStrategy').value;

    const pickupRoutes = buildRoutesForMode(pickupEligible, 'pickup', strategy);
    const dropoffRoutes = buildRoutesForMode(dropoffEligible, 'dropoff', strategy);

    state.generatedPlan = {
      pickup: pickupRoutes,
      dropoff: dropoffRoutes,
      stock: {
        totalEmployees: state.employees.length,
        activeEmployees: activeEmps.length,
        inactiveEmployees: state.employees.length - activeEmps.length,
        pickupStaff: pickupEligible.length,
        dropoffStaff: dropoffEligible.length
      },
      lastTrafficSync: null
    };
    state.activeTripStatus = null;
    state.countdownSec = LIVE_REFRESH_SECONDS;

    renderRoutes();
    renderMap();
    fitMapToAll();
    showToast(`Generated Night Shift routes! Fetching live road & traffic ETAs...`);
    await refreshLiveTrafficAndEtas(false);
  }

  $('generateRoutesBtn').addEventListener('click', generateRoutePlan);

  // --- Multi-Sheet Excel Report (.xls SpreadsheetML) ---
  function xmlEsc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function excelCell(val, type = 'String', styleId = '') {
    const st = styleId ? ` ss:StyleID="${styleId}"` : '';
    return `<Cell${st}><Data ss:Type="${type}">${xmlEsc(val)}</Data></Cell>`;
  }

  function excelRow(cells) {
    return `<Row>${cells.join('')}</Row>`;
  }

  $('exportExcelBtn').addEventListener('click', () => {
    const { pickup, dropoff, stock, lastTrafficSync } = state.generatedPlan;
    if (!pickup.length && !dropoff.length) {
      return showToast('Generate a Pick & Drop route plan first before exporting to Excel');
    }

    const pickupKm = pickup.reduce((s, r) => s + r.distanceKm, 0);
    const dropoffKm = dropoff.reduce((s, r) => s + r.distanceKm, 0);
    const pickupStops = pickup.reduce((s, r) => s + r.stops.length, 0);
    const dropoffStops = dropoff.reduce((s, r) => s + r.stops.length, 0);

    const summaryRows = [
      excelRow([excelCell('Routomatic ISKPRO - Night Shift Pick & Drop Report', 'String', 'Title')]),
      excelRow([excelCell('Company Hub', 'String', 'Header'), excelCell(state.company.name, 'String'), excelCell(state.company.address, 'String')]),
      excelRow([excelCell('Generated At', 'String', 'Header'), excelCell(new Date().toLocaleString(), 'String'), excelCell(`Live Traffic Sync: ${lastTrafficSync || 'Initial'}`, 'String')]),
      excelRow([]),
      excelRow([excelCell('Metric', 'String', 'Header'), excelCell('Value', 'String', 'Header'), excelCell('Details', 'String', 'Header')]),
      excelRow([excelCell('Total Combined KM'), excelCell(Number((pickupKm + dropoffKm).toFixed(1)), 'Number'), excelCell(`Evening Pick-Up: ${pickupKm.toFixed(1)} km | Morning Drop-Off: ${dropoffKm.toFixed(1)} km`)]),
      excelRow([excelCell('Total Employee Stops'), excelCell(pickupStops + dropoffStops, 'Number'), excelCell(`Pick-Up Stops: ${pickupStops} | Drop-Off Stops: ${dropoffStops}`)]),
      excelRow([excelCell('Employee Stock (Active / Total)'), excelCell(`${stock.activeEmployees} / ${stock.totalEmployees}`), excelCell(`Inactive: ${stock.inactiveEmployees}`)]),
      excelRow([excelCell('Fleet Trips (Pick + Drop Cabs)'), excelCell(pickup.length + dropoff.length, 'Number'), excelCell(`Evening Pick Cabs: ${pickup.length} | Morning Drop Cabs: ${dropoff.length}`)])
    ].join('');

    const buildRouteSheetRows = (routes, label) => {
      const rows = [
        excelRow([excelCell(`Routomatic ISKPRO - ${label}`, 'String', 'Title')]),
        excelRow([
          excelCell('Cab #', 'String', 'Header'),
          excelCell('Vehicle Capacity', 'String', 'Header'),
          excelCell('Stop #', 'String', 'Header'),
          excelCell('Employee Name', 'String', 'Header'),
          excelCell('Emp ID / Phone', 'String', 'Header'),
          excelCell('Address', 'String', 'Header'),
          excelCell('Notes', 'String', 'Header'),
          excelCell('Est. Arrival', 'String', 'Header'),
          excelCell('Cab Distance (KM)', 'String', 'Header'),
          excelCell('Cab Live ETA (Mins)', 'String', 'Header'),
          excelCell('Traffic', 'String', 'Header')
        ])
      ];
      routes.forEach((r) => {
        r.stops.forEach((s, idx) => {
          rows.push(
            excelRow([
              excelCell(`Cab #${r.cabNumber}`),
              excelCell(`${r.vehicleType || r.capacity}-Seater (Max ${r.capacity} Emp)`),
              excelCell(idx + 1, 'Number'),
              excelCell(s.name),
              excelCell(s.empCode || ''),
              excelCell(s.address),
              excelCell(s.notes || ''),
              excelCell(r.stopEtas && r.stopEtas[idx] ? r.stopEtas[idx] : ''),
              excelCell(r.distanceKm, 'Number'),
              excelCell(r.estMins, 'Number'),
              excelCell(r.trafficLevel || 'Moderate')
            ])
          );
        });
      });
      return rows.join('');
    };

    const empRows = [
      excelRow([excelCell('Employee Stock Directory', 'String', 'Title')]),
      excelRow([
        excelCell('Name', 'String', 'Header'),
        excelCell('Emp ID / Phone', 'String', 'Header'),
        excelCell('Status', 'String', 'Header'),
        excelCell('Service Type', 'String', 'Header'),
        excelCell('Address', 'String', 'Header'),
        excelCell('Latitude', 'String', 'Header'),
        excelCell('Longitude', 'String', 'Header'),
        excelCell('Notes', 'String', 'Header')
      ]),
      ...state.employees.map((e) =>
        excelRow([
          excelCell(e.name),
          excelCell(e.empCode || ''),
          excelCell(e.active ? 'Active' : 'Inactive'),
          excelCell(e.tripType),
          excelCell(e.address),
          excelCell(e.lat, 'Number'),
          excelCell(e.lng, 'Number'),
          excelCell(e.notes || '')
        ])
      )
    ].join('');

    const tripHistRows = [
      excelRow([excelCell('Employee Trip History & Live Logs', 'String', 'Title')]),
      excelRow([
        excelCell('Employee ID', 'String', 'Header'),
        excelCell('Employee Name', 'String', 'Header'),
        excelCell('Direction', 'String', 'Header'),
        excelCell('Scheduled Pick', 'String', 'Header'),
        excelCell('Scheduled Drop', 'String', 'Header'),
        excelCell('Trip Start Time', 'String', 'Header'),
        excelCell('Drop Done Time', 'String', 'Header'),
        excelCell('Duration (Min)', 'String', 'Header'),
        excelCell('Pick-Up Location', 'String', 'Header'),
        excelCell('Drop-Off Location', 'String', 'Header'),
        excelCell('Status', 'String', 'Header'),
        excelCell('SOS Triggered', 'String', 'Header')
      ]),
      ...(state.allTrips || []).map((t) =>
        excelRow([
          excelCell(t.empCode || ''),
          excelCell(t.empName || ''),
          excelCell(t.mode === 'pickup' ? 'Evening Pick-Up' : 'Morning Drop-Off'),
          excelCell(t.scheduledPickupTime || ''),
          excelCell(t.scheduledDropoffTime || ''),
          excelCell(t.startTime ? new Date(t.startTime).toLocaleString() : ''),
          excelCell(t.endTime ? new Date(t.endTime).toLocaleString() : ''),
          excelCell(t.durationMin || 0, 'Number'),
          excelCell(t.pickupLocation || ''),
          excelCell(t.dropoffLocation || ''),
          excelCell(t.status || ''),
          excelCell(t.sosTriggered ? 'YES' : 'No')
        ])
      )
    ].join('');

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="13" ss:Color="#1E3A8A"/></Style>
  <Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E293B" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="Summary and Stock"><Table>${summaryRows}</Table></Worksheet>
 <Worksheet ss:Name="Evening Pick-Up"><Table>${buildRouteSheetRows(pickup, 'Evening Pick-Up (To Office)')}</Table></Worksheet>
 <Worksheet ss:Name="Morning Drop-Off"><Table>${buildRouteSheetRows(dropoff, 'Morning Drop-Off (From Office)')}</Table></Worksheet>
 <Worksheet ss:Name="Employee Directory"><Table>${empRows}</Table></Worksheet>
 <Worksheet ss:Name="Trip History"><Table>${tripHistRows}</Table></Worksheet>
</Workbook>`;

    const blob = new Blob([workbookXml], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'routomatic-iskpro-night-shift-report.xls';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Downloaded Multi-Sheet Excel Report (.xls)!');
  });

  // --- Print Combined Driver Route Sheet (In-Page Print, No Popup Blocker) ---
  $('printPlanBtn').addEventListener('click', () => {
    const { pickup, dropoff, stock } = state.generatedPlan;
    if (!pickup.length && !dropoff.length) {
      return showToast('Generate a Pick & Drop route plan first before printing');
    }

    const renderSection = (title, routes, mode) => {
      if (!routes.length) return '';
      const totalKm = routes.reduce((s, r) => s + r.distanceKm, 0).toFixed(1);
      const totalStops = routes.reduce((s, r) => s + r.stops.length, 0);
      return `
        <h2 style="margin:22px 0 8px 0;border-bottom:2px solid #cbd5e1;padding-bottom:4px;">${title} (${routes.length} Cabs • ${totalStops} Employee Stops • ${totalKm} km)</h2>
        ${routes
          .map(
            (r) => `
          <div style="border:1px solid #cbd5e1;border-radius:8px;padding:12px;margin-bottom:12px;page-break-inside:avoid;">
            <h3 style="margin:0 0 6px 0;">Cab #${r.cabNumber} — ${r.vehicleType || r.capacity}-Seater (${r.stops.length}/${r.capacity} Emp Seats) | ~${r.distanceKm} km | Live ETA: ~${r.estMins} mins (Drop: ${r.finalEta || ''})</h3>
            <ol style="margin:6px 0 0 20px;line-height:1.55;">
              ${mode === 'dropoff' ? `<li><strong>[START] ${escapeHtml(state.company.name)}</strong> — ${escapeHtml(state.company.address)}</li>` : ''}
              ${r.stops.map((s, idx) => `<li><strong>${escapeHtml(s.name)}</strong> (${escapeHtml(s.empCode || 'Staff')}) — ${escapeHtml(s.address)} <strong>[ETA: ${r.stopEtas && r.stopEtas[idx] ? r.stopEtas[idx] : ''}]</strong></li>`).join('')}
              ${mode === 'pickup' ? `<li><strong>[DROP HUB] ${escapeHtml(state.company.name)}</strong> — ${escapeHtml(state.company.address)} (ETA: ${r.finalEta || ''})</li>` : ''}
            </ol>
          </div>`
          )
          .join('')}`;
    };

    const pickupKm = pickup.reduce((s, r) => s + r.distanceKm, 0);
    const dropoffKm = dropoff.reduce((s, r) => s + r.distanceKm, 0);
    const totalStops = pickup.reduce((s, r) => s + r.stops.length, 0) + dropoff.reduce((s, r) => s + r.stops.length, 0);

    $('printArea').innerHTML = `
      <h1 style="margin:0;">Routomatic ISKPRO — Night Shift Pick &amp; Drop Report</h1>
      <p style="color:#475569;margin:4px 0 14px 0;">${escapeHtml(state.company.name)} | Generated ${new Date().toLocaleString()}</p>
      <div style="display:flex;gap:14px;background:#f1f5f9;padding:12px;border-radius:8px;margin-bottom:16px;">
        <div><strong>Combined KM:</strong> ${(pickupKm + dropoffKm).toFixed(1)} km</div>
        <div><strong>Total Employee Stops:</strong> ${totalStops}</div>
        <div><strong>Employee Stock:</strong> ${stock.activeEmployees} Active / ${stock.totalEmployees} Total</div>
      </div>
      ${renderSection('Evening Pick-Up Routes (To Office)', pickup, 'pickup')}
      ${renderSection('Morning Drop-Off Routes (From Office)', dropoff, 'dropoff')}
    `;
    window.print();
  });

  // --- Rendering ---
  function renderAll() {
    $('companyBadge').textContent = state.company.name;
    $('hudCompanyName').textContent = state.company.name;
    $('hudCompanyAddr').textContent = state.company.address;
    $('empCountBadge').textContent = state.employees.length;
    const totalCabs = state.generatedPlan.pickup.length + state.generatedPlan.dropoff.length;
    $('cabCountBadge').textContent = totalCabs;
    renderEmployeeList();
    renderRoutes();
    renderMap();
  }

  function initials(name) {
    return String(name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('');
  }

  function renderEmployeeList() {
    const container = $('employeeList');
    const q = $('empFilterInput').value.trim().toLowerCase();
    const list = state.employees.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.address.toLowerCase().includes(q) ||
        (e.empCode || '').toLowerCase().includes(q)
    );
    $('empCountBadge').textContent = state.employees.length;

    if (!list.length) {
      container.innerHTML =
        '<div class="empty-state"><div class="empty-icon">👥</div><p>No employees added yet. Click <strong>+ Add Employee</strong> or load sample data.</p></div>';
      return;
    }

    container.innerHTML = '';
    list.forEach((emp) => {
      const card = document.createElement('div');
      card.className = `emp-item ${emp.active ? '' : 'inactive'}`;
      card.innerHTML = `
        <div class="emp-avatar">${escapeHtml(initials(emp.name))}</div>
        <div class="emp-info">
          <h4>${escapeHtml(emp.name)} <span class="emp-badge">${emp.tripType}</span></h4>
          <div class="emp-meta">${escapeHtml(emp.address)}</div>
          <div class="emp-meta">${emp.empCode ? escapeHtml(emp.empCode) + ' • ' : ''}${emp.lat.toFixed(4)}, ${emp.lng.toFixed(4)}</div>
        </div>
        <div class="emp-actions">
          <button type="button" class="icon-action reset-pwd-btn" aria-label="Reset 6-Digit Login PIN" title="Reset 6-Digit Login PIN">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>
          </button>
          <button type="button" class="icon-action locate-btn" aria-label="Locate on Map" title="Locate on Map">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s-8-4.5-8-11.8A8 8 0 0 1 12 2a8 8 0 0 1 8 8.2c0 7.3-8 11.8-8 11.8z"/><circle cx="12" cy="10" r="3"/></svg>
          </button>
          <button type="button" class="icon-action edit-btn" aria-label="Edit employee" title="Edit">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          </button>
          <button type="button" class="icon-action toggle-btn" aria-label="${emp.active ? 'Disable employee' : 'Enable employee'}" title="${emp.active ? 'Disable' : 'Enable'}">
            ${emp.active
              ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
              : '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>'}
          </button>
          <button type="button" class="icon-action danger del-btn" aria-label="Delete employee" title="Delete">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>
      `;

      card.querySelector('.reset-pwd-btn').addEventListener('click', async () => {
        try {
          const res = await api(`/api/employees/${emp.id}/reset-password`, { method: 'POST', body: '{}' });
          showGeneratedCreds(res.generatedCredentials);
        } catch (err) {
          showToast(err.message);
        }
      });
      card.querySelector('.locate-btn').addEventListener('click', () => {
        if (window.innerWidth <= 960) setMobileView('map');
        if (map) setTimeout(() => map.setView([emp.lat, emp.lng], 15), 140);
      });
      card.querySelector('.edit-btn').addEventListener('click', () => openEmployeeModal(emp));
      card.querySelector('.toggle-btn').addEventListener('click', async () => {
        const res = await api(`/api/employees/${emp.id}`, {
          method: 'PUT',
          body: JSON.stringify({ active: !emp.active })
        });
        const idx = state.employees.findIndex((x) => x.id === emp.id);
        if (idx !== -1) state.employees[idx] = res.employee;
        renderAll();
      });
      card.querySelector('.del-btn').addEventListener('click', async () => {
        await api(`/api/employees/${emp.id}`, { method: 'DELETE' });
        state.employees = state.employees.filter((x) => x.id !== emp.id);
        renderAll();
        showToast('Employee removed');
      });

      container.appendChild(card);
    });
  }

  function focusCabOnMap(route) {
    if (!map) return;
    if (window.innerWidth <= 960) setMobileView('map');
    if (state.tripMode !== route.mode) {
      state.tripMode = route.mode;
      syncModeButtons();
      renderMap();
    }
    const pts = [[state.company.lat, state.company.lng], ...route.stops.map((s) => [s.lat, s.lng])];
    setTimeout(() => map.fitBounds(pts, { padding: [50, 50], maxZoom: 15 }), 140);
  }

  function trafficClass(level) {
    const l = String(level || '').toLowerCase();
    if (l.includes('heavy')) return 'traffic-heavy';
    if (l.includes('light')) return 'traffic-light';
    return 'traffic-moderate';
  }

  function createCabCardElement(route) {
    const card = document.createElement('div');
    card.className = 'route-card';
    card.style.borderLeftColor = route.color;
    const pct = Math.round((route.stops.length / route.capacity) * 100);
    const modeLabel = route.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off';

    const stopsHtml = [];
    if (route.mode === 'dropoff') {
      stopsHtml.push(`<li class="hub-stop"><span>🏢 ${escapeHtml(state.company.name)}</span><span class="eta-chip">Start Hub</span></li>`);
    }
    route.stops.forEach((s, i) => {
      const eta = route.stopEtas && route.stopEtas[i] ? route.stopEtas[i] : '';
      stopsHtml.push(`<li><span>${i + 1}. ${escapeHtml(s.name)} — ${escapeHtml(s.address)}</span><span class="eta-chip">${eta}</span></li>`);
    });
    if (route.mode === 'pickup') {
      stopsHtml.push(`<li class="hub-stop"><span>🏢 ${escapeHtml(state.company.name)}</span><span class="eta-chip">Drop ${route.finalEta || ''}</span></li>`);
    }

    card.innerHTML = `
      <div class="route-card-head">
        <div class="cab-title">
          <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${route.color};"></span>
          ${modeLabel} Cab #${route.cabNumber}
          <span class="seat-pill cab-${route.vehicleType || route.capacity}">${route.vehicleType || route.capacity}-Seater</span>
        </div>
        <span class="traffic-badge ${trafficClass(route.trafficLevel)}">${escapeHtml(route.trafficLevel || 'Moderate')}</span>
      </div>
      <div class="occupancy-bar"><div class="occupancy-fill" style="width:${pct}%;background:${route.color};"></div></div>
      <div class="route-stats">
        <span>${route.distanceKm} km • ${route.stops.length}/${route.capacity} emp seats</span>
        <span>~${route.estMins}m (Drop: <strong>${route.finalEta || ''}</strong>)</span>
      </div>
      <div class="driver-box">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>Driver: ${escapeHtml(route.driverName || 'Assigned Driver')}</strong>
          <span class="driver-verified-pill">Verified ID</span>
        </div>
        <div class="form-row-2">
          <input type="text" class="drv-name-inp" value="${escapeHtml(route.driverName || '')}" placeholder="Driver Name" style="padding:5px 8px;font-size:0.75rem;" />
          <input type="text" class="drv-plate-inp" value="${escapeHtml(route.vehicleNumber || '')}" placeholder="Cab Plate #" style="padding:5px 8px;font-size:0.75rem;" />
        </div>
        <input type="tel" class="drv-phone-inp" value="${escapeHtml(route.driverPhone || '')}" placeholder="Driver Phone" style="padding:5px 8px;font-size:0.75rem;" />
      </div>
      <ul class="stop-list">${stopsHtml.join('')}</ul>
      <div class="route-card-actions">
        <button type="button" class="btn btn-secondary btn-sm focus-cab-btn">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>
          Focus
        </button>
        <a href="${route.googleMapsUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          Start in Google Maps
        </a>
      </div>
    `;

    card.querySelector('.drv-name-inp').addEventListener('change', (e) => { route.driverName = e.target.value.trim(); });
    card.querySelector('.drv-plate-inp').addEventListener('change', (e) => { route.vehicleNumber = e.target.value.trim(); });
    card.querySelector('.drv-phone-inp').addEventListener('change', (e) => { route.driverPhone = e.target.value.trim(); });
    card.querySelector('.focus-cab-btn').addEventListener('click', () => focusCabOnMap(route));
    return card;
  }

  function renderRoutes() {
    const container = $('routeCardsContainer');
    const summaryBar = $('routeSummaryBar');
    const tripLaunchBar = $('tripLaunchBar');
    const reportTabs = $('reportSectionTabs');
    const legend = $('mapLegend');

    const { pickup, dropoff, stock, lastTrafficSync } = state.generatedPlan;
    const totalCabs = pickup.length + dropoff.length;
    $('cabCountBadge').textContent = totalCabs;
    $('pickupCabCount').textContent = pickup.length;
    $('dropoffCabCount').textContent = dropoff.length;

    if (!totalCabs) {
      summaryBar.classList.add('hidden');
      tripLaunchBar.classList.add('hidden');
      reportTabs.classList.add('hidden');
      legend.classList.add('hidden');
      if ($('publishPlanBtn')) $('publishPlanBtn').classList.add('hidden');
      container.innerHTML =
        '<div class="empty-state"><div class="empty-icon">🗺️</div><p>Click <strong>Generate Pick &amp; Drop Route Plan</strong> to generate Night Shift routes with live Google Maps traffic ETA, total KM, total stops, and Excel reports.</p></div>';
      return;
    }
    if ($('publishPlanBtn')) $('publishPlanBtn').classList.remove('hidden');

    const pickupKm = pickup.reduce((s, r) => s + r.distanceKm, 0);
    const dropoffKm = dropoff.reduce((s, r) => s + r.distanceKm, 0);
    const totalKm = (pickupKm + dropoffKm).toFixed(1);
    const pickupStops = pickup.reduce((s, r) => s + r.stops.length, 0);
    const dropoffStops = dropoff.reduce((s, r) => s + r.stops.length, 0);
    const totalStops = pickupStops + dropoffStops;

    const statusBadge =
      state.activeTripStatus === 'pickup'
        ? '<span class="live-trip-pill">🟢 Evening Pick-Up Live</span>'
        : state.activeTripStatus === 'dropoff'
        ? '<span class="live-trip-pill">🟣 Morning Drop-Off Live</span>'
        : `<span class="hint-text">${lastTrafficSync ? 'Synced ' + lastTrafficSync : 'Night Shift Ready'}</span>`;

    summaryBar.classList.remove('hidden');
    summaryBar.innerHTML = `
      <div class="report-head-row">
        <span>🌙 Night Shift Pick &amp; Drop Report</span>
        ${statusBadge}
      </div>
      <div class="summary-bar">
        <div class="summary-stat">
          <div class="val">${totalKm} km</div>
          <div class="subval">Pick: ${pickupKm.toFixed(1)} | Drop: ${dropoffKm.toFixed(1)}</div>
          <div class="lbl">Total KM</div>
        </div>
        <div class="summary-stat">
          <div class="val">${totalStops} Stops</div>
          <div class="subval">Pick: ${pickupStops} | Drop: ${dropoffStops}</div>
          <div class="lbl">Total Stops</div>
        </div>
        <div class="summary-stat">
          <div class="val">${stock.activeEmployees} / ${stock.totalEmployees}</div>
          <div class="subval">${stock.inactiveEmployees} Inactive</div>
          <div class="lbl">Employee Stock</div>
        </div>
        <div class="summary-stat">
          <div class="val">${pickup.length} + ${dropoff.length}</div>
          <div class="subval">Pick Cabs + Drop Cabs</div>
          <div class="lbl">Fleet Trips</div>
        </div>
      </div>
    `;

    tripLaunchBar.classList.remove('hidden');
    $('startPickupBtn').classList.toggle('active-trip', state.activeTripStatus === 'pickup');
    $('startDropoffBtn').classList.toggle('active-trip', state.activeTripStatus === 'dropoff');

    reportTabs.classList.remove('hidden');
    syncReportSubtabs();

    const activeMapRoutes = state.tripMode === 'pickup' ? pickup : dropoff;
    if (activeMapRoutes.length) {
      legend.classList.remove('hidden');
      legend.innerHTML = '';
      activeMapRoutes.forEach((route) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'legend-item';
        btn.innerHTML = `<span class="legend-dot" style="background:${route.color};"></span> ${route.mode === 'pickup' ? 'Pick' : 'Drop'} #${route.cabNumber} (${route.vehicleType || route.capacity}S)`;
        btn.addEventListener('click', () => focusCabOnMap(route));
        legend.appendChild(btn);
      });
    } else {
      legend.classList.add('hidden');
    }

    container.innerHTML = '';

    if ((state.reportView === 'both' || state.reportView === 'pickup') && pickup.length) {
      const hdr = document.createElement('div');
      hdr.className = 'report-section-header';
      hdr.innerHTML = `<span>🌆 Evening Pick-Up (${pickup.length} Cabs)</span><span>${pickupStops} Stops • ${pickupKm.toFixed(1)} km</span>`;
      container.appendChild(hdr);
      pickup.forEach((r) => container.appendChild(createCabCardElement(r)));
    }

    if ((state.reportView === 'both' || state.reportView === 'dropoff') && dropoff.length) {
      const hdr = document.createElement('div');
      hdr.className = 'report-section-header dropoff';
      hdr.innerHTML = `<span>🌅 Morning Drop-Off (${dropoff.length} Cabs)</span><span>${dropoffStops} Stops • ${dropoffKm.toFixed(1)} km</span>`;
      container.appendChild(hdr);
      dropoff.forEach((r) => container.appendChild(createCabCardElement(r)));
    }
  }

  function renderMap() {
    if (!map) return;
    markersLayer.clearLayers();
    routesLayer.clearLayers();

    const hub = state.company;
    const hubIcon = L.divIcon({
      className: 'hub-marker',
      html: 'HQ',
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });
    L.marker([hub.lat, hub.lng], { icon: hubIcon })
      .bindPopup(`<strong>${escapeHtml(hub.name)}</strong><br/>${escapeHtml(hub.address)}`)
      .addTo(markersLayer);

    const activeRoutes = state.tripMode === 'pickup' ? state.generatedPlan.pickup : state.generatedPlan.dropoff;

    if (activeRoutes && activeRoutes.length) {
      activeRoutes.forEach((route) => {
        const pts =
          route.geometry && route.geometry.length > 1
            ? route.geometry
            : route.mode === 'pickup'
            ? [...route.stops.map((s) => [s.lat, s.lng]), [hub.lat, hub.lng]]
            : [[hub.lat, hub.lng], ...route.stops.map((s) => [s.lat, s.lng])];

        L.polyline(pts, {
          color: route.color,
          weight: 6,
          opacity: 0.95
        }).addTo(routesLayer);

        route.stops.forEach((s, i) => {
          const pinIcon = L.divIcon({
            className: 'emp-stop-badge',
            html: `<span class="stop-num" style="background:${route.color};">${i + 1}</span><span class="stop-name">${escapeHtml(s.name)}</span>`,
            iconSize: null,
            iconAnchor: [14, 14]
          });
          const eta = route.stopEtas && route.stopEtas[i] ? `<br/>ETA: <strong>${route.stopEtas[i]}</strong>` : '';
          L.marker([s.lat, s.lng], { icon: pinIcon })
            .bindPopup(
              `<strong>${route.mode === 'pickup' ? 'Evening Pick-Up' : 'Morning Drop-Off'} Cab #${route.cabNumber} (${route.vehicleType || route.capacity}-Seater) — Stop ${i + 1}</strong><br/>${escapeHtml(s.name)}<br/>${escapeHtml(s.address)}${eta}`
            )
            .addTo(markersLayer);
        });
      });
    } else {
      state.employees.forEach((emp) => {
        if (!emp.active) return;
        const pinIcon = L.divIcon({
          className: 'emp-pin',
          html: '•',
          iconSize: [20, 20],
          iconAnchor: [10, 10]
        });
        const marker = L.marker([emp.lat, emp.lng], { icon: pinIcon })
          .bindPopup(`<strong>${escapeHtml(emp.name)}</strong><br/>${escapeHtml(emp.address)}`)
          .addTo(markersLayer);
        const el = marker.getElement();
        if (el) el.style.background = '#3b82f6';
      });
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // --- Settings Modal ---
  function openSettings() {
    $('compName').value = state.company.name;
    $('compAddress').value = state.company.address;
    $('compLat').value = state.company.lat;
    $('compLng').value = state.company.lng;
    $('googleApiKey').value = state.settings.googleMapsApiKey || '';
    $('adminWhatsappInput').value = state.settings.adminWhatsapp || '+91-9058685462';
    $('callmebotApiKeyInput').value = state.settings.callmebotApiKey || '';
    $('whatsappWebhookInput').value = state.settings.whatsappWebhookUrl || '';
    $('settingsModal').classList.remove('hidden');
  }

  $('openSettingsBtn').addEventListener('click', openSettings);
  $('hubQuickBtn').addEventListener('click', openSettings);
  $('closeSettingsBtn').addEventListener('click', () => {
    $('settingsModal').classList.add('hidden');
  });

  $('companyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/company', {
        method: 'PUT',
        body: JSON.stringify({
          name: $('compName').value.trim(),
          address: $('compAddress').value.trim(),
          lat: Number($('compLat').value),
          lng: Number($('compLng').value)
        })
      });
      state.company = res.company;
      renderAll();
      fitMapToAll();
      showToast('Company hub updated');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('apiSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          googleMapsApiKey: $('googleApiKey').value.trim()
        })
      });
      state.settings = res.settings;
      showToast('Google Maps settings saved');
      if (state.generatedPlan.pickup.length || state.generatedPlan.dropoff.length) {
        await refreshLiveTrafficAndEtas(false);
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $('whatsappSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          adminWhatsapp: $('adminWhatsappInput').value.trim(),
          callmebotApiKey: $('callmebotApiKeyInput').value.trim(),
          whatsappWebhookUrl: $('whatsappWebhookInput').value.trim(),
          tripMonitorEnabled: true
        })
      });
      state.settings = res.settings;
      showToast('WhatsApp & Trip Monitor settings saved!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('testWhatsappBtn').addEventListener('click', async () => {
    try {
      const res = await api('/api/whatsapp/test', {
        method: 'POST',
        body: JSON.stringify({
          phone: $('adminWhatsappInput').value.trim(),
          message: 'Please complete your trip'
        })
      });
      if (res.ok && res.channel !== 'wa-link-fallback') {
        showToast(`WhatsApp sent via ${res.channel}!`);
      } else if (res.waUrl) {
        showToast('Opening WhatsApp Web/App for manual send...');
        window.open(res.waUrl, '_blank', 'noopener');
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/password', {
        method: 'PUT',
        body: JSON.stringify({
          currentPassword: $('currentPwd').value,
          newPassword: $('newPwd').value
        })
      });
      $('passwordForm').reset();
      showToast('Admin password updated successfully');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('publishPlanBtn').addEventListener('click', async () => {
    const { pickup, dropoff } = state.generatedPlan;
    if (!pickup.length && !dropoff.length) {
      return showToast('Generate a route plan first');
    }
    try {
      const res = await api('/api/plans/publish', {
        method: 'POST',
        body: JSON.stringify({
          targetArrivalTime: $('targetArrivalTime').value || '18:45',
          earliestStartTime: $('earliestStartTime').value || '05:00',
          pickup,
          dropoff
        })
      });
      state.publishedPlan = res.publishedPlan;
      showToast('Published schedule & driver details to all Employees!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('adminNotifForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/notifications', {
        method: 'POST',
        body: JSON.stringify({
          title: $('adminNotifTitle').value.trim(),
          message: $('adminNotifMsg').value.trim()
        })
      });
      $('adminNotifForm').reset();
      showToast('Notification sent to all Employees!');
    } catch (err) {
      showToast(err.message);
    }
  });

  function renderAdminFeedback() {
    const container = $('adminFeedbackList');
    if (!container) return;
    if (!state.feedbacks || !state.feedbacks.length) {
      container.innerHTML = '<div class="empty-state"><p>No feedback submitted yet.</p></div>';
      return;
    }
    container.innerHTML = '';
    state.feedbacks.slice(0, 20).forEach((fb) => {
      const card = document.createElement('div');
      card.className = 'route-card';
      card.innerHTML = `
        <div class="route-card-head">
          <strong>${escapeHtml(fb.empName)} (${escapeHtml(fb.empCode || 'Staff')})</strong>
          <span class="seat-pill cab-7">${fb.rating}/5 Stars</span>
        </div>
        <div class="hint-text">${escapeHtml(fb.comment)}</div>
      `;
      container.appendChild(card);
    });
  }

  // --- Admin Live Trips & SOS Polling ---
  function startAdminLivePolling() {
    if (adminLivePollId) clearInterval(adminLivePollId);
    pollAdminLive();
    renderAdminFeedback();
    adminLivePollId = setInterval(pollAdminLive, 6000);
  }

  async function pollAdminLive() {
    if (state.role !== 'admin' || !state.token) return;
    try {
      const data = await api('/api/admin/live');
      state.activeTrips = data.activeTrips || [];
      state.activeSos = data.activeSos || [];
      state.tripAlerts = data.tripAlerts || [];
      state.allTrips = data.recentTrips || [];
      renderAdminLive();
      renderLiveMarkersOnMap();
    } catch {}
  }

  $('refreshLiveBtn').addEventListener('click', pollAdminLive);

  function renderAdminLive() {
    $('liveTripCountBadge').textContent = state.activeTrips.length + state.activeSos.length + state.tripAlerts.length;
    const alertsBox = $('adminTripAlertsList');
    if (alertsBox) {
      if (!state.tripAlerts.length) {
        alertsBox.innerHTML = '<div class="empty-state"><p>All scheduled employees are on time.</p></div>';
      } else {
        alertsBox.innerHTML = '';
        state.tripAlerts.forEach((al) => {
          const card = document.createElement('div');
          card.className = 'route-card';
          card.innerHTML = `
            <div class="route-card-head">
              <strong>${escapeHtml(al.empName)} (${escapeHtml(al.empCode || 'Staff')})</strong>
              <span class="traffic-badge traffic-heavy">Reminder #${al.reminderCount}</span>
            </div>
            <div class="hint-text">Scheduled: ${escapeHtml(al.scheduledTime)} • &quot;${escapeHtml(al.message)}&quot; • Via: ${escapeHtml(al.deliveryChannel)}</div>
            <div class="route-card-actions" style="margin-top:8px;">
              <a href="${al.waUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">Send WhatsApp</a>
              <button type="button" class="btn btn-secondary btn-sm dismiss-alert-btn">Dismiss</button>
            </div>
          `;
          card.querySelector('.dismiss-alert-btn').addEventListener('click', async () => {
            await api(`/api/trip-alerts/${al.id}/dismiss`, { method: 'POST', body: '{}' });
            pollAdminLive();
          });
          alertsBox.appendChild(card);
        });
      }
    }
    const sosContainer = $('adminSosContainer');
    sosContainer.innerHTML = '';
    state.activeSos.forEach((a) => {
      const div = document.createElement('div');
      div.className = 'sos-alert-card';
      div.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="color:#fecaca;">SOS ALERT: ${escapeHtml(a.empName)} (${escapeHtml(a.empCode || 'Staff')})</strong>
          <span class="hint-text">${new Date(a.createdAt).toLocaleTimeString()}</span>
        </div>
        <div class="hint-text">${escapeHtml(a.note)} • Phone: ${escapeHtml(a.phone || 'N/A')}</div>
        <div class="form-actions">
          <a href="${a.mapsLink}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">Open GPS in Maps</a>
          <button type="button" class="btn btn-secondary btn-sm resolve-sos-btn">Resolve SOS</button>
        </div>
      `;
      div.querySelector('.resolve-sos-btn').addEventListener('click', async () => {
        await api(`/api/sos/${a.id}/resolve`, { method: 'POST', body: '{}' });
        showToast('SOS Alert resolved');
        pollAdminLive();
      });
      sosContainer.appendChild(div);
    });

    const list = $('adminLiveTripsList');
    if (!state.activeTrips.length) {
      list.innerHTML = '<div class="empty-state"><p>No employees are currently on an active trip.</p></div>';
      return;
    }
    list.innerHTML = '';
    state.activeTrips.forEach((t) => {
      const card = document.createElement('div');
      card.className = 'route-card';
      card.innerHTML = `
        <div class="route-card-head">
          <div class="cab-title">${escapeHtml(t.empName)} <span class="emp-badge">${escapeHtml(t.empCode || 'Staff')}</span></div>
          <span class="live-trip-pill">Live (${t.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off'})</span>
        </div>
        <div class="route-stats">
          <span>Started: ${new Date(t.startTime).toLocaleTimeString()}</span>
          <span>Sched: ${escapeHtml(t.scheduledPickupTime)} / ${escapeHtml(t.scheduledDropoffTime)}</span>
        </div>
        <div class="route-card-actions">
          <button type="button" class="btn btn-secondary btn-sm focus-live-btn">Track on Map</button>
          <a href="https://www.google.com/maps?q=${t.currentLat},${t.currentLng}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">Open Maps</a>
        </div>
      `;
      card.querySelector('.focus-live-btn').addEventListener('click', () => {
        if (window.innerWidth <= 960) setMobileView('map');
        if (map) setTimeout(() => map.setView([t.currentLat, t.currentLng], 15), 140);
      });
      list.appendChild(card);
    });
  }

  function renderLiveMarkersOnMap() {
    if (!map || !liveMarkersLayer) return;
    liveMarkersLayer.clearLayers();
    state.activeTrips.forEach((t) => {
      if (Array.isArray(t.trail) && t.trail.length > 1) {
        L.polyline(t.trail, {
          color: '#2563eb',
          weight: 4,
          dashArray: '8 6',
          opacity: 0.9
        }).addTo(liveMarkersLayer);
      }
      const speedTxt = t.speedKmh ? ` • ${t.speedKmh} km/h` : '';
      const srcTxt = t.gpsSource ? ` (${t.gpsSource})` : '';
      const icon = L.divIcon({
        className: 'emp-stop-badge',
        html: `<span class="stop-num" style="background:#2563eb;">LIVE</span><span class="stop-name">${escapeHtml(t.empName)}${escapeHtml(speedTxt)}</span>`,
        iconSize: null,
        iconAnchor: [16, 14]
      });
      L.marker([t.currentLat, t.currentLng], { icon })
        .bindPopup(`<strong>LIVE TRIP: ${escapeHtml(t.empName)}${escapeHtml(srcTxt)}</strong><br/>Mode: ${t.mode}${speedTxt}<br/>Last Ping: ${new Date(t.lastPingAt || t.startTime).toLocaleTimeString()}`)
        .addTo(liveMarkersLayer);
    });
    state.activeSos.forEach((a) => {
      const icon = L.divIcon({
        className: 'emp-stop-badge',
        html: `<span class="stop-num" style="background:#ef4444;">SOS</span><span class="stop-name">${escapeHtml(a.empName)}</span>`,
        iconSize: null,
        iconAnchor: [16, 14]
      });
      L.marker([a.lat, a.lng], { icon })
        .bindPopup(`<strong>SOS EMERGENCY: ${escapeHtml(a.empName)}</strong><br/><a href="${a.mapsLink}" target="_blank">Open Google Maps</a>`)
        .addTo(liveMarkersLayer);
    });
  }

  // --- Employee Portal Controller ---
  function getDevicePosition() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        return resolve({
          lat: state.currentEmployee ? state.currentEmployee.lat : state.company.lat,
          lng: state.currentEmployee ? state.currentEmployee.lng : state.company.lng
        });
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve({
          lat: state.currentEmployee ? state.currentEmployee.lat : state.company.lat,
          lng: state.currentEmployee ? state.currentEmployee.lng : state.company.lng
        }),
        { enableHighAccuracy: true, timeout: 4500 }
      );
    });
  }

  function renderEmployeeAssignedRouteAndMap() {
    const emp = state.currentEmployee;
    const box = $('empAssignedRouteBox');
    const pill = $('empAssignedTimePill');
    const notifStack = $('empNotifBanner');

    // Notifications
    if (notifStack) {
      notifStack.innerHTML = '';
      (state.notifications || []).slice(0, 3).forEach((n) => {
        const div = document.createElement('div');
        div.className = 'emp-notif-item';
        div.innerHTML = `<strong>${escapeHtml(n.title)}:</strong> ${escapeHtml(n.message)} <span class="hint-text">(${new Date(n.createdAt).toLocaleTimeString()})</span>`;
        notifStack.appendChild(div);
      });
    }

    // Find assigned route in publishedPlan
    const plan = state.publishedPlan;
    let assignedRoute = null;
    let stopIdx = -1;
    if (plan && Array.isArray(plan.pickup)) {
      for (const r of plan.pickup) {
        const idx = (r.stops || []).findIndex((s) => s.id === emp.id || (emp.empCode && s.empCode === emp.empCode));
        if (idx !== -1) {
          assignedRoute = r;
          stopIdx = idx;
          break;
        }
      }
    }

    if (assignedRoute && stopIdx !== -1) {
      const myPickTime = (assignedRoute.stopEtas && assignedRoute.stopEtas[stopIdx]) || emp.pickupTime || '06:15 PM';
      pill.textContent = `Pick-Up ${myPickTime} -> ${assignedRoute.finalEta || '6:45 PM'}`;
      box.innerHTML = `
        <div class="driver-box">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>Cab #${assignedRoute.cabNumber} (${assignedRoute.vehicleType || 5}-Seater) • ${escapeHtml(assignedRoute.vehicleNumber || '')}</strong>
            <span class="driver-verified-pill">Verified Driver</span>
          </div>
          <div>Driver: <strong>${escapeHtml(assignedRoute.driverName || 'Assigned Driver')}</strong> • <a href="tel:${escapeHtml(assignedRoute.driverPhone || '')}" style="color:#93c5fd;">${escapeHtml(assignedRoute.driverPhone || '')}</a></div>
          <div>Your Latest Pick-Up: <strong style="color:#86efac;">${escapeHtml(myPickTime)}</strong> • Office Arrival: <strong>${escapeHtml(assignedRoute.finalEta || '06:45 PM')}</strong></div>
        </div>
        <div class="hint-text">Stop #${stopIdx + 1} of ${assignedRoute.stops.length} • ${escapeHtml(emp.address)}</div>
      `;
    } else {
      pill.textContent = '6:45 PM Office';
      box.innerHTML = `<div class="hint-text">Awaiting Admin route publish. Your home pin (${escapeHtml(emp.address)}) and Office (${escapeHtml(state.company.name)}) are shown below.</div>`;
    }

    // Render Employee Route Map
    setTimeout(() => {
      if (!empMap) {
        empMap = L.map('empRouteMap', { zoomControl: true }).setView([emp.lat, emp.lng], 12);
        L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', { maxZoom: 20 }).addTo(empMap);
        empMapLayer = L.layerGroup().addTo(empMap);
      } else {
        empMap.invalidateSize();
      }
      empMapLayer.clearLayers();
      const hub = state.company;
      L.marker([hub.lat, hub.lng], {
        icon: L.divIcon({ className: 'hub-marker', html: 'HQ', iconSize: [30, 30], iconAnchor: [15, 15] })
      }).bindPopup(`<strong>${escapeHtml(hub.name)}</strong>`).addTo(empMapLayer);

      const pts = [];
      if (assignedRoute && assignedRoute.stops) {
        const linePts = assignedRoute.geometry && assignedRoute.geometry.length > 1
          ? assignedRoute.geometry
          : [...assignedRoute.stops.map((s) => [s.lat, s.lng]), [hub.lat, hub.lng]];
        L.polyline(linePts, { color: assignedRoute.color || '#0f172a', weight: 5 }).addTo(empMapLayer);
        assignedRoute.stops.forEach((s, i) => {
          pts.push([s.lat, s.lng]);
          L.marker([s.lat, s.lng], {
            icon: L.divIcon({
              className: 'emp-stop-badge',
              html: `<span class="stop-num" style="background:${i === stopIdx ? '#0ea5e9' : '#0f172a'};">${i + 1}</span><span class="stop-name">${escapeHtml(s.name)}</span>`,
              iconSize: null,
              iconAnchor: [14, 14]
            })
          }).addTo(empMapLayer);
        });
      } else {
        pts.push([emp.lat, emp.lng]);
        L.marker([emp.lat, emp.lng], {
          icon: L.divIcon({
            className: 'emp-stop-badge',
            html: `<span class="stop-num" style="background:#0ea5e9;">1</span><span class="stop-name">${escapeHtml(emp.name)}</span>`,
            iconSize: null,
            iconAnchor: [14, 14]
          })
        }).addTo(empMapLayer);
      }
      pts.push([hub.lat, hub.lng]);
      empMap.fitBounds(pts, { padding: [30, 30], maxZoom: 14 });
    }, 120);
  }

  function renderEmployeePortal() {
    const emp = state.currentEmployee;
    if (!emp) return;
    $('empPortalSub').textContent = `${emp.name} (${emp.empCode || 'Staff'}) • ${state.company.name}`;
    $('empMyPickupTime').value = emp.pickupTime || '18:15';
    $('empMyDropoffTime').value = emp.dropoffTime || '06:30';
    renderEmployeeAssignedRouteAndMap();

    const today = new Date().toISOString().slice(0, 10);
    if (!$('empHistDateFilter').value) $('empHistDateFilter').value = today;
    if (!$('empHistMonthFilter').value) $('empHistMonthFilter').value = today.slice(0, 7);

    const activeTrip = state.myTrips.find((t) => t.status === 'active');
    if (activeTrip) {
      $('empTripStatusPill').textContent = `Active (${activeTrip.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off'})`;
      $('empTripStartBtn').disabled = true;
      $('empDropDoneBtn').disabled = false;
      $('empActiveTripInfo').textContent = `Trip started at ${new Date(activeTrip.startTime).toLocaleTimeString()} — Acquiring live mobile GPS...`;
      if (navigator.wakeLock && !empWakeLock) {
        navigator.wakeLock.request('screen').then((wl) => { empWakeLock = wl; }).catch(() => {});
      }
      if (navigator.geolocation && empWatchId === null) {
        empWatchId = navigator.geolocation.watchPosition(
          (pos) => {
            const { latitude, longitude, accuracy, speed } = pos.coords;
            const kmh = speed ? Math.round(speed * 3.6) : 0;
            $('empActiveTripInfo').textContent = `Live GPS: ${latitude.toFixed(5)}, ${longitude.toFixed(5)} (±${Math.round(accuracy || 0)}m${kmh ? ' • ' + kmh + ' km/h' : ''})`;
            const now = Date.now();
            if (now - lastGpsSentAt >= 5000) {
              lastGpsSentAt = now;
              api('/api/trips/location', {
                method: 'POST',
                body: JSON.stringify({ tripId: activeTrip.id, lat: latitude, lng: longitude, speedKmh: kmh })
              }).catch(() => {});
            }
          },
          () => {
            $('empActiveTripInfo').textContent = `Trip active (started ${new Date(activeTrip.startTime).toLocaleTimeString()}) — Enable phone GPS for live tracking.`;
          },
          { enableHighAccuracy: true, maximumAge: 4000, timeout: 10000 }
        );
      }
    } else {
      $('empTripStatusPill').textContent = 'Ready';
      $('empTripStartBtn').disabled = false;
      $('empDropDoneBtn').disabled = true;
      $('empActiveTripInfo').textContent = 'Press Trip Start when your cab journey begins.';
      if (empWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(empWatchId);
        empWatchId = null;
      }
      if (empWakeLock) {
        empWakeLock.release().catch(() => {});
        empWakeLock = null;
      }
      if (empGpsPingId) {
        clearInterval(empGpsPingId);
        empGpsPingId = null;
      }
    }
    renderEmployeeTripHistory();
  }

  $('empScheduleForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/employee/schedule', {
        method: 'PUT',
        body: JSON.stringify({
          pickupTime: $('empMyPickupTime').value,
          dropoffTime: $('empMyDropoffTime').value
        })
      });
      state.currentEmployee = res.employee;
      showToast('Pick-Up & Drop-Off times saved!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('empTripStartBtn').addEventListener('click', async () => {
    try {
      showToast('Starting trip & acquiring GPS...');
      const pos = await getDevicePosition();
      const res = await api('/api/trips/start', {
        method: 'POST',
        body: JSON.stringify({
          mode: $('empActiveTripMode').value,
          lat: pos.lat,
          lng: pos.lng
        })
      });
      state.myTrips.unshift(res.trip);
      renderEmployeePortal();
      showToast('Trip Started! Admin can now track your trip live.');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('empDropDoneBtn').addEventListener('click', async () => {
    const activeTrip = state.myTrips.find((t) => t.status === 'active');
    if (!activeTrip) return;
    try {
      const pos = await getDevicePosition();
      const res = await api('/api/trips/complete', {
        method: 'POST',
        body: JSON.stringify({ tripId: activeTrip.id, lat: pos.lat, lng: pos.lng })
      });
      const idx = state.myTrips.findIndex((t) => t.id === activeTrip.id);
      if (idx !== -1) state.myTrips[idx] = res.trip;
      renderEmployeePortal();
      showToast('Drop Done! Trip completed and saved to history.');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('empSosBtn').addEventListener('click', async () => {
    try {
      showToast('Triggering SOS Alert...');
      const pos = await getDevicePosition();
      const res = await api('/api/sos', {
        method: 'POST',
        body: JSON.stringify({ lat: pos.lat, lng: pos.lng, note: 'Employee pressed SOS button' })
      });
      showToast('SOS Alert sent to Admin! Opening WhatsApp...');
      if (res.whatsappUrl) {
        window.open(res.whatsappUrl, '_blank', 'noopener');
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $('empHistDailyBtn').addEventListener('click', () => {
    empHistView = 'daily';
    $('empHistDailyBtn').classList.add('active');
    $('empHistMonthlyBtn').classList.remove('active');
    $('empHistDateFilter').classList.remove('hidden');
    $('empHistMonthFilter').classList.add('hidden');
    renderEmployeeTripHistory();
  });

  $('empHistMonthlyBtn').addEventListener('click', () => {
    empHistView = 'monthly';
    $('empHistMonthlyBtn').classList.add('active');
    $('empHistDailyBtn').classList.remove('active');
    $('empHistMonthFilter').classList.remove('hidden');
    $('empHistDateFilter').classList.add('hidden');
    renderEmployeeTripHistory();
  });

  $('empHistDateFilter').addEventListener('change', renderEmployeeTripHistory);
  $('empHistMonthFilter').addEventListener('change', renderEmployeeTripHistory);

  function renderEmployeeTripHistory() {
    const container = $('empTripHistoryList');
    const filterVal = empHistView === 'daily' ? $('empHistDateFilter').value : $('empHistMonthFilter').value;
    const filtered = state.myTrips.filter((t) => {
      if (!filterVal) return true;
      const d = (t.startTime || '').slice(0, empHistView === 'daily' ? 10 : 7);
      return d === filterVal;
    });
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><p>No trips found for this ${empHistView === 'daily' ? 'day' : 'month'}.</p></div>`;
      return;
    }
    container.innerHTML = '';
    filtered.forEach((t) => {
      const card = document.createElement('div');
      card.className = 'route-card';
      card.innerHTML = `
        <div class="route-card-head">
          <div class="cab-title">${t.mode === 'pickup' ? 'Evening Pick-Up' : 'Morning Drop-Off'}</div>
          <span class="seat-pill ${t.status === 'active' ? 'cab-5' : 'cab-7'}">${escapeHtml(t.status)}</span>
        </div>
        <div class="route-stats">
          <span>Start: ${new Date(t.startTime).toLocaleString()}</span>
          <span>${t.endTime ? 'End: ' + new Date(t.endTime).toLocaleTimeString() + ' (' + (t.durationMin || 1) + 'm)' : 'In Progress'}</span>
        </div>
        <div class="hint-text">${escapeHtml(t.pickupLocation)} &rarr; ${escapeHtml(t.dropoffLocation)}</div>
      `;
      container.appendChild(card);
    });
  }

  $('empFeedbackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          rating: Number($('empFeedbackRating').value),
          comment: $('empFeedbackComment').value.trim()
        })
      });
      $('empFeedbackForm').reset();
      showToast('Thank you! Feedback submitted to Admin.');
    } catch (err) {
      showToast(err.message);
    }
  });

  initAuth();
})();
