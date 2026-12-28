// Routomatic ISKPRO - Frontend Application
(() => {
  const ROUTE_COLORS = [
    '#3b82f6', '#10b981', '#f59e0b', '#ec4899',
    '#8b5cf6', '#06b6d4', '#f97316', '#84cc16'
  ];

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
    tripMode: 'pickup', // active map/trip mode: 'pickup' | 'dropoff'
    reportView: 'both', // 'both' | 'pickup' | 'dropoff'
    activeTripStatus: null, // null | 'pickup' | 'dropoff'
    generatedPlan: {
      pickup: [],
      dropoff: [],
      stock: null
    },
    mapPickTarget: null
  };

  let map = null;
  let tileLayers = {};
  let currentTileLayer = null;
  let markersLayer = null;
  let routesLayer = null;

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
    if (!res.ok) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  // --- Auth ---
  $('togglePwdBtn').addEventListener('click', () => {
    const pwd = $('loginPassword');
    pwd.type = pwd.type === 'password' ? 'text' : 'password';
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
      showToast('Welcome to Routomatic ISKPRO');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  function handleLogout() {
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

  // --- Map Setup ---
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
      googleHybrid: L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        attribution: 'Google Satellite Hybrid'
      }),
      googleStreets: L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        attribution: 'Google Maps'
      }),
      osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
      })
    };

    currentTileLayer = tileLayers.googleHybrid;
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

  function startMapPick(target) {
    state.mapPickTarget = target;
    $('mapPickBanner').classList.remove('hidden');
    if (target === 'company') $('settingsModal').classList.add('hidden');
    if (target === 'employee') $('employeeModal').classList.add('hidden');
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
    showToast('Evening Pick-Up Started! Map & cabs switched to Evening Pick-Up.');
  });

  $('startDropoffBtn').addEventListener('click', () => {
    if (!state.generatedPlan.dropoff.length) {
      return showToast('No Morning Drop-Off routes available. Generate route plan first.');
    }
    state.reportView = 'dropoff';
    syncReportSubtabs();
    switchActiveTripMode('dropoff', true);
    showToast('Morning Drop-Off Started! Map & cabs switched to Morning Drop-Off.');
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

  // --- Google Maps Link Parser & Address Geocoding ---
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
    if (strategy === 'custom') {
      const c5 = Math.max(0, parseInt($('custom5Count').value || '0', 10));
      const c7 = Math.max(0, parseInt($('custom7Count').value || '0', 10));
      const caps = [];
      for (let i = 0; i < c7; i++) caps.push(7);
      for (let i = 0; i < c5; i++) caps.push(5);
      return caps;
    }
    if (strategy === 'prefer7') {
      const caps = [];
      let rem = totalEmployees;
      while (rem > 0) {
        if (rem <= 5 && caps.length > 0) {
          caps.push(5);
          rem = 0;
        } else {
          caps.push(7);
          rem -= 7;
        }
      }
      return caps;
    }
    if (strategy === 'prefer5') {
      return Array(Math.ceil(totalEmployees / 5)).fill(5);
    }
    let best = null;
    const max7 = Math.ceil(totalEmployees / 7) + 1;
    for (let n7 = 0; n7 <= max7; n7++) {
      const rem = Math.max(0, totalEmployees - n7 * 7);
      const n5 = Math.ceil(rem / 5);
      const totalCap = n7 * 7 + n5 * 5;
      if (totalCap >= totalEmployees) {
        const vehicles = n7 + n5;
        const waste = totalCap - totalEmployees;
        if (!best || vehicles < best.vehicles || (vehicles === best.vehicles && waste < best.waste)) {
          best = { n7, n5, vehicles, waste };
        }
      }
    }
    const caps = [];
    for (let i = 0; i < best.n7; i++) caps.push(7);
    for (let i = 0; i < best.n5; i++) caps.push(5);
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
    const totalCap = capacities.reduce((a, b) => a + b, 0);
    if (totalCap < eligible.length) {
      showToast(`Warning: Custom fleet (${totalCap} seats) is smaller than ${eligible.length} ${mode} employees`);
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
      const chunk = sorted.slice(cursor, cursor + cap);
      cursor += cap;
      const ordered = optimizeStopOrder(chunk, hub, mode);
      const distanceKm = calcRouteDistance(ordered, hub, mode);
      const estMins = Math.round((distanceKm / 28) * 60) + ordered.length * 2;
      routes.push({
        mode,
        cabNumber: idx + 1,
        capacity: cap,
        color: ROUTE_COLORS[idx % ROUTE_COLORS.length],
        stops: ordered,
        totalStopsWithHub: ordered.length + 1,
        distanceKm: Number(distanceKm.toFixed(1)),
        estMins,
        googleMapsUrl: buildGoogleMapsDirUrl(ordered, hub, mode)
      });
    });
    return routes;
  }

  function generateRoutePlan() {
    const activeEmps = state.employees.filter((e) => e.active);
    if (!activeEmps.length) {
      state.generatedPlan = { pickup: [], dropoff: [], stock: null };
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
      }
    };
    state.activeTripStatus = null;

    renderRoutes();
    renderMap();
    fitMapToAll();
    showToast(`Generated Pick-Up (${pickupRoutes.length} cabs) & Drop-Off (${dropoffRoutes.length} cabs) report!`);
  }

  $('generateRoutesBtn').addEventListener('click', generateRoutePlan);

  // --- Google Earth KML Export (Combined or Single Cab) ---
  function escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hexToKmlColor(hex) {
    const clean = hex.replace('#', '');
    return `ff${clean.slice(4, 6)}${clean.slice(2, 4)}${clean.slice(0, 2)}`;
  }

  function buildKmlFolder(route, hub, stylesMap) {
    const kmlColor = hexToKmlColor(route.color);
    const styleId = `cabStyle_${route.mode}_${route.cabNumber}`;
    if (!stylesMap.has(styleId)) {
      stylesMap.set(
        styleId,
        `
    <Style id="${styleId}">
      <LineStyle><color>${kmlColor}</color><width>4</width></LineStyle>
      <IconStyle>
        <color>${kmlColor}</color>
        <scale>1.1</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/shapes/cabs.png</href></Icon>
      </IconStyle>
    </Style>`
      );
    }

    const pts = route.mode === 'pickup' ? [...route.stops, hub] : [hub, ...route.stops];
    const coordsText = pts.map((p) => `${p.lng},${p.lat},0`).join(' ');
    const modeTitle = route.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off';

    let placemarks = '';
    route.stops.forEach((s, i) => {
      placemarks += `
      <Placemark>
        <name>[${modeTitle}] Stop ${i + 1}: ${escapeXml(s.name)}</name>
        <description>${escapeXml(s.address)} (${escapeXml(s.empCode || 'Employee')}) - ${escapeXml(s.notes)}</description>
        <styleUrl>#${styleId}</styleUrl>
        <Point><coordinates>${s.lng},${s.lat},0</coordinates></Point>
      </Placemark>`;
    });

    return `
    <Folder>
      <name>${modeTitle} Cab #${route.cabNumber} (${route.capacity}-Seater • ${route.stops.length}/${route.capacity} Seats • ${route.distanceKm} km)</name>
      <Placemark>
        <name>${modeTitle} Cab #${route.cabNumber} Path</name>
        <styleUrl>#${styleId}</styleUrl>
        <LineString><tessellate>1</tessellate><coordinates>${coordsText}</coordinates></LineString>
      </Placemark>
      ${placemarks}
    </Folder>`;
  }

  function exportKml(singleCab = null) {
    const { pickup, dropoff } = state.generatedPlan;
    if (!singleCab && !pickup.length && !dropoff.length) {
      return showToast('Generate a Pick & Drop route plan first before exporting to Google Earth');
    }
    const hub = state.company;
    const stylesMap = new Map();
    stylesMap.set(
      'hubStyle',
      `
    <Style id="hubStyle">
      <IconStyle>
        <color>ff81b910</color>
        <scale>1.4</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/shapes/ranger_station.png</href></Icon>
      </IconStyle>
    </Style>`
    );

    let foldersXml = '';
    if (singleCab) {
      foldersXml = buildKmlFolder(singleCab, hub, stylesMap);
    } else {
      if (pickup.length) {
        foldersXml += `<Folder><name>Evening Pick-Up Routes</name>${pickup.map((r) => buildKmlFolder(r, hub, stylesMap)).join('')}</Folder>`;
      }
      if (dropoff.length) {
        foldersXml += `<Folder><name>Morning Drop-Off Routes</name>${dropoff.map((r) => buildKmlFolder(r, hub, stylesMap)).join('')}</Folder>`;
      }
    }

    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Routomatic ISKPRO - ${escapeXml(hub.name)} (Pick &amp; Drop Report)</name>
    <description>Combined Pick &amp; Drop Employee Route Plan generated by Routomatic ISKPRO</description>
    ${Array.from(stylesMap.values()).join('')}
    <Placemark>
      <name>${escapeXml(hub.name)} (Company Hub)</name>
      <description>${escapeXml(hub.address)}</description>
      <styleUrl>#hubStyle</styleUrl>
      <Point><coordinates>${hub.lng},${hub.lat},0</coordinates></Point>
    </Placemark>
    ${foldersXml}
  </Document>
</kml>`;

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const suffix = singleCab ? `-${singleCab.mode}-cab-${singleCab.cabNumber}` : '-pick-and-drop';
    a.download = `routomatic-iskpro${suffix}.kml`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Downloaded Google Earth (.kml) Pick & Drop file!');
  }

  $('exportKmlBtn').addEventListener('click', () => exportKml(null));

  // --- Print Combined Driver Route Sheet ---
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
            <h3 style="margin:0 0 6px 0;">Cab #${r.cabNumber} — ${r.capacity}-Seater (${r.stops.length}/${r.capacity} Seats) | ~${r.distanceKm} km (~${r.estMins} mins)</h3>
            <ol style="margin:6px 0 0 20px;line-height:1.55;">
              ${mode === 'dropoff' ? `<li><strong>[START] ${escapeHtml(state.company.name)}</strong> — ${escapeHtml(state.company.address)}</li>` : ''}
              ${r.stops.map((s) => `<li><strong>${escapeHtml(s.name)}</strong> (${escapeHtml(s.empCode || 'Staff')}) — ${escapeHtml(s.address)} ${s.notes ? '<em>[' + escapeHtml(s.notes) + ']</em>' : ''}</li>`).join('')}
              ${mode === 'pickup' ? `<li><strong>[DROP HUB] ${escapeHtml(state.company.name)}</strong> — ${escapeHtml(state.company.address)}</li>` : ''}
            </ol>
          </div>`
          )
          .join('')}`;
    };

    const pickupKm = pickup.reduce((s, r) => s + r.distanceKm, 0);
    const dropoffKm = dropoff.reduce((s, r) => s + r.distanceKm, 0);
    const totalStops = pickup.reduce((s, r) => s + r.stops.length, 0) + dropoff.reduce((s, r) => s + r.stops.length, 0);

    const w = window.open('', '_blank', 'width=940,height=740');
    w.document.write(`
      <html><head><title>Routomatic ISKPRO - Combined Pick & Drop Report</title></head>
      <body style="font-family:Arial,sans-serif;padding:24px;color:#0f172a;">
        <h1 style="margin:0;">Routomatic ISKPRO — Combined Pick &amp; Drop Route Report</h1>
        <p style="color:#475569;margin:4px 0 14px 0;">${escapeHtml(state.company.name)} | Generated ${new Date().toLocaleString()}</p>
        <div style="display:flex;gap:14px;background:#f1f5f9;padding:12px;border-radius:8px;margin-bottom:16px;">
          <div><strong>Combined KM:</strong> ${(pickupKm + dropoffKm).toFixed(1)} km</div>
          <div><strong>Total Employee Stops:</strong> ${totalStops}</div>
          <div><strong>Employee Stock:</strong> ${stock.activeEmployees} Active / ${stock.totalEmployees} Total</div>
        </div>
        ${renderSection('Evening Pick-Up Routes (To Office)', pickup, 'pickup')}
        ${renderSection('Morning Drop-Off Routes (From Office)', dropoff, 'dropoff')}
        <script>window.print();</script>
      </body></html>
    `);
    w.document.close();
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
        if (map) map.setView([emp.lat, emp.lng], 15);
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
    if (state.tripMode !== route.mode) {
      state.tripMode = route.mode;
      syncModeButtons();
      renderMap();
    }
    const pts = [[state.company.lat, state.company.lng], ...route.stops.map((s) => [s.lat, s.lng])];
    map.fitBounds(pts, { padding: [50, 50], maxZoom: 15 });
  }

  function createCabCardElement(route) {
    const card = document.createElement('div');
    card.className = 'route-card';
    card.style.borderLeftColor = route.color;
    const pct = Math.round((route.stops.length / route.capacity) * 100);
    const modeLabel = route.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off';

    const stopsHtml = [];
    if (route.mode === 'dropoff') {
      stopsHtml.push(`<li class="hub-stop"><span>🏢 ${escapeHtml(state.company.name)}</span><span>Start Hub</span></li>`);
    }
    route.stops.forEach((s, i) => {
      stopsHtml.push(`<li><span>${i + 1}. ${escapeHtml(s.name)} — ${escapeHtml(s.address)}</span><span>${escapeHtml(s.empCode || '')}</span></li>`);
    });
    if (route.mode === 'pickup') {
      stopsHtml.push(`<li class="hub-stop"><span>🏢 ${escapeHtml(state.company.name)}</span><span>Drop Hub</span></li>`);
    }

    card.innerHTML = `
      <div class="route-card-head">
        <div class="cab-title">
          <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${route.color};"></span>
          ${modeLabel} Cab #${route.cabNumber}
          <span class="seat-pill cab-${route.capacity}">${route.capacity}-Seater</span>
        </div>
        <span class="hint-text">${route.stops.length} / ${route.capacity} seats</span>
      </div>
      <div class="occupancy-bar"><div class="occupancy-fill" style="width:${pct}%;background:${route.color};"></div></div>
      <div class="route-stats">📏 ~${route.distanceKm} km &nbsp;•&nbsp; 📍 ${route.stops.length} stops &nbsp;•&nbsp; ⏱️ ~${route.estMins} mins</div>
      <ul class="stop-list">${stopsHtml.join('')}</ul>
      <div class="route-card-actions">
        <button type="button" class="btn btn-secondary btn-sm focus-cab-btn">🎯 Focus</button>
        <a href="${route.googleMapsUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">▶ Start in Maps</a>
        <button type="button" class="btn btn-earth btn-sm cab-kml-btn">🌍 KML</button>
      </div>
    `;

    card.querySelector('.focus-cab-btn').addEventListener('click', () => focusCabOnMap(route));
    card.querySelector('.cab-kml-btn').addEventListener('click', () => exportKml(route));
    return card;
  }

  function renderRoutes() {
    const container = $('routeCardsContainer');
    const summaryBar = $('routeSummaryBar');
    const tripLaunchBar = $('tripLaunchBar');
    const reportTabs = $('reportSectionTabs');
    const legend = $('mapLegend');

    const { pickup, dropoff, stock } = state.generatedPlan;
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
        '<div class="empty-state"><div class="empty-icon">🗺️</div><p>Click <strong>Generate Pick &amp; Drop Route Plan</strong> to generate both Morning Pick-Up &amp; Evening Drop-Off reports with total KM, total stops, and employee stock.</p></div>';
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
        ? '<span class="live-trip-pill">🟢 Evening Pick-Up Active</span>'
        : state.activeTripStatus === 'dropoff'
        ? '<span class="live-trip-pill">🟣 Morning Drop-Off Active</span>'
        : '<span class="hint-text">Night Shift Ready</span>';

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

    // Map Legend for active map tripMode
    const activeMapRoutes = state.tripMode === 'pickup' ? pickup : dropoff;
    if (activeMapRoutes.length) {
      legend.classList.remove('hidden');
      legend.innerHTML = '';
      activeMapRoutes.forEach((route) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'legend-item';
        btn.innerHTML = `<span class="legend-dot" style="background:${route.color};"></span> ${route.mode === 'pickup' ? 'Pick' : 'Drop'} #${route.cabNumber} (${route.capacity}S)`;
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
          route.mode === 'pickup'
            ? [...route.stops.map((s) => [s.lat, s.lng]), [hub.lat, hub.lng]]
            : [[hub.lat, hub.lng], ...route.stops.map((s) => [s.lat, s.lng])];

        L.polyline(pts, {
          color: route.color,
          weight: 4,
          opacity: 0.92
        }).addTo(routesLayer);

        route.stops.forEach((s, i) => {
          const pinIcon = L.divIcon({
            className: 'emp-pin',
            html: `${i + 1}`,
            iconSize: [24, 24],
            iconAnchor: [12, 12]
          });
          const marker = L.marker([s.lat, s.lng], { icon: pinIcon })
            .bindPopup(
              `<strong>${route.mode === 'pickup' ? 'Pick-Up' : 'Drop-Off'} Cab #${route.cabNumber} (${route.capacity}-Seater) — Stop ${i + 1}</strong><br/>${escapeHtml(s.name)}<br/>${escapeHtml(s.address)}`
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
