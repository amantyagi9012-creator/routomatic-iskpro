// Routomatic ISKPRO - Night Shift Fleet Command
(() => {
  const ROUTE_COLORS = [
    '#c8f53c', '#38bdf8', '#fb923c', '#e879f9',
    '#34d399', '#facc15', '#f472b6', '#60a5fa'
  ];
  const LIVE_REFRESH_SECONDS = 300; // 5 minutes

  const state = {
    token: localStorage.getItem('routomatic_token') || '',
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
  let syncIntervalId = null;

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

  // --- Auth (Password + OTP Twofold) ---
  $('togglePwdBtn').addEventListener('click', () => {
    const pwd = $('loginPassword');
    pwd.type = pwd.type === 'password' ? 'text' : 'password';
  });

  $('authPwdTab').addEventListener('click', () => {
    $('authPwdTab').classList.add('active');
    $('authOtpTab').classList.remove('active');
    $('loginForm').classList.remove('hidden');
    $('otpLoginPanel').classList.add('hidden');
  });

  $('authOtpTab').addEventListener('click', () => {
    $('authOtpTab').classList.add('active');
    $('authPwdTab').classList.remove('active');
    $('loginForm').classList.add('hidden');
    $('otpLoginPanel').classList.remove('hidden');
  });

  // OTP Twofold Controller
  let otpResendTimer = null;

  function startOtpResendCountdown(seconds = 30) {
    clearInterval(otpResendTimer);
    let rem = seconds;
    const btn = $('tfResendBtn');
    btn.disabled = true;
    btn.textContent = `Resend in ${rem}s`;
    otpResendTimer = setInterval(() => {
      rem -= 1;
      if (rem <= 0) {
        clearInterval(otpResendTimer);
        btn.disabled = false;
        btn.textContent = 'Resend OTP';
      } else {
        btn.textContent = `Resend in ${rem}s`;
      }
    }, 1000);
  }

  function renderTwofoldDigits(val) {
    const leftSpans = $('tfLeft').querySelectorAll('span');
    const rightSpans = $('tfRight').querySelectorAll('span');
    for (let i = 0; i < 3; i++) {
      const ch = val[i] || '';
      leftSpans[i].textContent = ch;
      leftSpans[i].classList.toggle('filled', Boolean(ch));
    }
    for (let i = 0; i < 3; i++) {
      const ch = val[i + 3] || '';
      rightSpans[i].textContent = ch;
      rightSpans[i].classList.toggle('filled', Boolean(ch));
    }
  }

  async function requestFreeOtp(isResend = false) {
    const errEl = $('otpPhoneError');
    errEl.classList.add('hidden');
    const mobile = $('otpMobileInput').value.trim();
    try {
      const endpoint = isResend ? '/api/otp/resend' : '/api/otp/send';
      const data = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({ mobile })
      });
      $('otpPhoneStep').classList.add('hidden');
      $('otpTwofoldStep').classList.remove('hidden');
      $('otpTwofoldStep').dataset.state = 'idle';
      $('tfDest').textContent = `Sent via ${data.channel || 'Mobile'} to ${data.destination}`;
      $('tfStatus').className = 'tf-status';
      $('tfStatus').textContent = 'Enter 6-digit code sent to your mobile';
      $('tfInput').value = '';
      renderTwofoldDigits('');
      startOtpResendCountdown(data.resendAfter || 30);
      setTimeout(() => $('tfInput').focus(), 80);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  $('sendOtpBtn').addEventListener('click', () => requestFreeOtp(false));
  $('tfResendBtn').addEventListener('click', () => requestFreeOtp(true));
  $('tfChangeNumBtn').addEventListener('click', () => {
    clearInterval(otpResendTimer);
    $('otpTwofoldStep').classList.add('hidden');
    $('otpPhoneStep').classList.remove('hidden');
  });

  $('tfInput').addEventListener('input', async (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
    e.target.value = digits;
    renderTwofoldDigits(digits);

    if (digits.length === 6) {
      const wrap = $('otpTwofoldStep');
      const status = $('tfStatus');
      wrap.dataset.state = 'checking';
      status.className = 'tf-status';
      status.textContent = 'Checking code...';
      try {
        const res = await api('/api/otp/verify', {
          method: 'POST',
          body: JSON.stringify({
            mobile: $('otpMobileInput').value.trim(),
            code: digits
          })
        });
        if (res.ok && res.token) {
          wrap.dataset.state = 'ok';
          status.className = 'tf-status ok';
          status.textContent = 'Verified! Signing in...';
          state.token = res.token;
          localStorage.setItem('routomatic_token', res.token);
          setTimeout(async () => {
            await loadAppState();
            $('loginScreen').classList.add('hidden');
            $('appShell').classList.remove('hidden');
            initMap();
            renderAll();
            fitMapToAll();
            startLiveSyncTimer();
            showToast('Signed in via OTP Twofold!');
          }, 650);
        } else {
          wrap.dataset.state = 'err';
          status.className = 'tf-status err';
          status.innerHTML = `<del>${digits.slice(0, 3)}·${digits.slice(3)}</del> — ${res.error || `Wrong code (${res.attemptsLeft} tries left)`}`;
          setTimeout(() => {
            if (wrap.dataset.state === 'err') {
              wrap.dataset.state = 'idle';
              $('tfInput').value = '';
              renderTwofoldDigits('');
            }
          }, 1100);
        }
      } catch (err) {
        wrap.dataset.state = 'err';
        status.className = 'tf-status err';
        status.textContent = err.message || "Couldn't check the code · Try again";
      }
    }
  });

  async function initAuth() {
    if (!state.token) {
      $('loginScreen').classList.remove('hidden');
      $('appShell').classList.add('hidden');
      return;
    }
    try {
      await loadAppState();
      $('loginScreen').classList.add('hidden');
      $('appShell').classList.remove('hidden');
      initMap();
      renderAll();
      fitMapToAll();
      startLiveSyncTimer();
    } catch {
      state.token = '';
      localStorage.removeItem('routomatic_token');
      $('loginScreen').classList.remove('hidden');
      $('appShell').classList.add('hidden');
    }
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('loginError');
    errEl.classList.add('hidden');
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('loginUsername').value.trim(),
          password: $('loginPassword').value
        })
      });
      state.token = data.token;
      localStorage.setItem('routomatic_token', data.token);
      await loadAppState();
      $('loginScreen').classList.add('hidden');
      $('appShell').classList.remove('hidden');
      initMap();
      renderAll();
      fitMapToAll();
      startLiveSyncTimer();
      showToast('Welcome to Routomatic ISKPRO');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  function handleLogout() {
    if (syncIntervalId) clearInterval(syncIntervalId);
    if (state.token) {
      fetch('/api/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${state.token}` }
      }).catch(() => {});
    }
    state.token = '';
    localStorage.removeItem('routomatic_token');
    $('appShell').classList.add('hidden');
    $('loginScreen').classList.remove('hidden');
    $('loginPassword').value = '';
  }

  $('logoutBtn').addEventListener('click', handleLogout);

  async function loadAppState() {
    const data = await api('/api/state');
    state.company = data.company;
    state.settings = data.settings;
    state.employees = data.employees;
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
        // Compute cumulative ETA clock times per stop + hub
        let cumMin = 0;
        const legs = res.legEtas || [];
        if (route.mode === 'dropoff') {
          route.stopEtas = route.stops.map((_, i) => {
            cumMin += (legs[i] ? legs[i].durationMin : 5) + 2;
            return formatClockFromNow(cumMin);
          });
          route.finalEta = route.stopEtas[route.stopEtas.length - 1] || formatClockFromNow(res.durationMin);
        } else {
          route.stopEtas = route.stops.map((_, i) => {
            if (i > 0) cumMin += (legs[i - 1] ? legs[i - 1].durationMin : 5) + 2;
            return formatClockFromNow(cumMin);
          });
          const lastLeg = legs[legs.length - 1] ? legs[legs.length - 1].durationMin : 8;
          route.finalEta = formatClockFromNow(cumMin + lastLeg);
        }
      }
    } catch {
      // Keep baseline Haversine estimates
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
      const tabId = view === 'routes' ? 'routesTab' : 'employeesTab';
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

  // --- Google Maps Link Parser & Geocoding ---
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

  async function geocodeQuery(query) {
    const coords = parseGoogleMapsCoords(query);
    if (coords) {
      return [{ display_name: `Coordinates (${coords.lat}, ${coords.lng})`, lat: coords.lat, lon: coords.lng }];
    }
    if (state.settings.googleMapsApiKey) {
      try {
        const gRes = await fetch(
          `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${encodeURIComponent(state.settings.googleMapsApiKey)}`
        );
        const gData = await gRes.json();
        if (gData.status === 'OK' && gData.results.length) {
          return gData.results.map((r) => ({
            display_name: r.formatted_address,
            lat: r.geometry.location.lat,
            lon: r.geometry.location.lng
          }));
        }
      } catch {
        // fallback to Nominatim
      }
    }
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
    return res.json();
  }

  async function handleAddressSearch(inputId, dropdownId, latId, lngId) {
    const q = $(inputId).value.trim();
    if (!q) return showToast('Enter an address or Google Maps link first');
    const dropdown = $(dropdownId);
    dropdown.innerHTML = '<div class="search-item">Searching...</div>';
    dropdown.classList.remove('hidden');
    try {
      const results = await geocodeQuery(q);
      if (!results.length) {
        dropdown.innerHTML = '<div class="search-item">No matches found. Try pinning on map.</div>';
        return;
      }
      dropdown.innerHTML = '';
      results.forEach((item) => {
        const div = document.createElement('div');
        div.className = 'search-item';
        div.textContent = item.display_name;
        div.addEventListener('click', () => {
          $(inputId).value = item.display_name;
          $(latId).value = Number(item.lat).toFixed(6);
          $(lngId).value = Number(item.lon).toFixed(6);
          dropdown.classList.add('hidden');
          if (map) map.setView([Number(item.lat), Number(item.lon)], 14);
        });
        dropdown.appendChild(div);
      });
    } catch {
      dropdown.innerHTML = '<div class="search-item">Search failed. Use map pin instead.</div>';
    }
  }

  $('searchEmpAddrBtn').addEventListener('click', () =>
    handleAddressSearch('empAddress', 'addrSearchResults', 'empLat', 'empLng')
  );
  $('searchCompAddrBtn').addEventListener('click', () =>
    handleAddressSearch('compAddress', 'compSearchResults', 'compLat', 'compLng')
  );

  $('empAddress').addEventListener('paste', (e) => {
    setTimeout(() => {
      const coords = parseGoogleMapsCoords(e.target.value);
      if (coords) {
        $('empLat').value = coords.lat;
        $('empLng').value = coords.lng;
        showToast('Extracted coordinates from Google Maps link!');
      }
    }, 50);
  });

  // --- Employee Modal & CRUD ---
  function openEmployeeModal(emp = null) {
    resetEmployeeForm();
    if (emp) {
      $('empEditId').value = emp.id;
      $('empName').value = emp.name;
      $('empCode').value = emp.empCode || '';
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

  $('employeeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = $('empEditId').value;
    const payload = {
      name: $('empName').value.trim(),
      empCode: $('empCode').value.trim(),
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
        showToast('Employee updated');
      } else {
        const res = await api('/api/employees', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        state.employees.push(res.employee);
        showToast('Employee added');
      }
      closeEmployeeModal();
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
      routes.push({
        mode,
        cabNumber: idx + 1,
        vehicleType: cap.vehicleType,
        capacity: cap.empCapacity,
        color: ROUTE_COLORS[idx % ROUTE_COLORS.length],
        stops: ordered,
        distanceKm: Number(distanceKm.toFixed(1)),
        estMins,
        trafficLevel: 'Moderate',
        stopEtas: ordered.map((_, i) => formatClockFromNow((i + 1) * 8)),
        finalEta: formatClockFromNow(estMins),
        geometry: null,
        googleMapsUrl: buildGoogleMapsDirUrl(ordered, hub, mode)
      });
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
          <button type="button" class="icon-action locate-btn" title="Locate on Map">📍</button>
          <button type="button" class="icon-action edit-btn" title="Edit">✏️</button>
          <button type="button" class="icon-action toggle-btn" title="${emp.active ? 'Disable' : 'Enable'}">${emp.active ? '⏸️' : '▶️'}</button>
          <button type="button" class="icon-action danger del-btn" title="Delete">🗑️</button>
        </div>
      `;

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
        <span class="traffic-badge ${trafficClass(route.trafficLevel)}">🚦 ${escapeHtml(route.trafficLevel || 'Moderate')}</span>
      </div>
      <div class="occupancy-bar"><div class="occupancy-fill" style="width:${pct}%;background:${route.color};"></div></div>
      <div class="route-stats">
        <span>📏 ~${route.distanceKm} km • 📍 ${route.stops.length}/${route.capacity} emp seats</span>
        <span>⏱️ ~${route.estMins}m (Drop: <strong>${route.finalEta || ''}</strong>)</span>
      </div>
      <ul class="stop-list">${stopsHtml.join('')}</ul>
      <div class="route-card-actions">
        <button type="button" class="btn btn-secondary btn-sm focus-cab-btn">🎯 Focus</button>
        <a href="${route.googleMapsUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">▶ Start in Google Maps</a>
      </div>
    `;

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
      container.innerHTML =
        '<div class="empty-state"><div class="empty-icon">🗺️</div><p>Click <strong>Generate Pick &amp; Drop Route Plan</strong> to generate Night Shift routes with live Google Maps traffic ETA, total KM, total stops, and Excel reports.</p></div>';
      return;
    }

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
          weight: 5,
          opacity: 0.9
        }).addTo(routesLayer);

        route.stops.forEach((s, i) => {
          const pinIcon = L.divIcon({
            className: 'emp-pin',
            html: `${i + 1}`,
            iconSize: [24, 24],
            iconAnchor: [12, 12]
          });
          const eta = route.stopEtas && route.stopEtas[i] ? `<br/>ETA: <strong>${route.stopEtas[i]}</strong>` : '';
          const marker = L.marker([s.lat, s.lng], { icon: pinIcon })
            .bindPopup(
              `<strong>${route.mode === 'pickup' ? 'Evening Pick-Up' : 'Morning Drop-Off'} Cab #${route.cabNumber} (${route.vehicleType || route.capacity}-Seater) — Stop ${i + 1}</strong><br/>${escapeHtml(s.name)}<br/>${escapeHtml(s.address)}${eta}`
            )
            .addTo(markersLayer);
          const el = marker.getElement();
          if (el) el.style.background = route.color;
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
    $('ntfyTopic').value = state.settings.ntfyTopic || '';
    $('telegramBotToken').value = state.settings.telegramBotToken || '';
    $('telegramChatId').value = state.settings.telegramChatId || '';
    $('fast2smsApiKey').value = state.settings.fast2smsApiKey || '';
    $('textbeltKey').value = state.settings.textbeltKey || '';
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

  $('otpSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ntfyTopic: $('ntfyTopic').value.trim(),
          telegramBotToken: $('telegramBotToken').value.trim(),
          telegramChatId: $('telegramChatId').value.trim(),
          fast2smsApiKey: $('fast2smsApiKey').value.trim(),
          textbeltKey: $('textbeltKey').value.trim()
        })
      });
      state.settings = res.settings;
      showToast('Mobile OTP delivery settings saved!');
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

  initAuth();
})();
