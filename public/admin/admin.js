/* Admin console: floor maps, TV registry, Screen Designer, announcements, data. */
(function () {
  const main = document.getElementById('main');
  const S = {
    tab: 'map',
    state: null, // /api/state
    jobs: [],
    facilityId: null,
    selectedTvId: null,
    screenId: null,
    draft: null, // screen being edited
    dirty: false,
    selectedWidgetId: null,
    previewFacility: 'P2',
    previewStation: 'all',
    previewPos: {}, // TV id -> slideshow position in its preview
    flierDraft: null, // flier being added or edited
    bd: null, // birthday list being edited: { list, settings, dirty, previewFacilityId }
  };
  const views = []; // mounted widget previews to destroy on re-render

  // ---------- utilities ----------
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked') e.checked = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      e.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return e;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && json.signIn) { showSignIn(); throw new Error(json.error); }
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    return json;
  }

  // ---------- admin password ----------
  // Full-page sign-in, shown when a password is set and this browser isn't signed in.
  let signInShown = false;
  function showSignIn(message) {
    if (signInShown) return;
    signInShown = true;
    clearViews();
    document.getElementById('tabs').style.visibility = 'hidden';
    document.getElementById('topbar-status').innerHTML = '';
    const pw = h('input', { type: 'password', class: 'signin-input', placeholder: 'Admin password', autocomplete: 'current-password' });
    const err = h('div', { class: 'signin-error' }, message || '');
    const submit = async (e) => {
      e.preventDefault();
      err.textContent = '';
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
      const json = await res.json().catch(() => ({}));
      if (res.ok) { location.reload(); return; }
      err.textContent = json.error || 'Could not sign in.';
      pw.select();
    };
    main.innerHTML = '';
    main.appendChild(h('div', { class: 'signin' },
      h('form', { class: 'signin-box', onsubmit: submit },
        h('h2', null, 'Sign in'),
        h('p', { class: 'muted' }, 'Enter the admin password to manage the TVs.'),
        pw,
        h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'),
        err,
        h('p', { class: 'muted small' }, 'Forgot it? Open the admin console on the PC that runs the TV Display Manager. It never asks for the password there, and you can set a new one under Settings.'))));
    setTimeout(() => pw.focus(), 0);
  }

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    location.reload();
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = `toast ${isError ? 'error' : ''}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }
  async function act(fn, okMsg) {
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, true); return null; }
  }

  function tvStatus(tv) { return !tv.deviceId ? 'unpaired' : tv.online ? 'online' : 'offline'; }
  const STATUS_LABEL = { online: 'Online', offline: 'Offline', unpaired: 'Not paired' };
  function ago(ms) {
    if (!ms) return 'never';
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(ms).toLocaleDateString();
  }
  const facById = (id) => S.state.facilities.find((f) => f.id === id);
  const screenById = (id) => S.state.screens.find((s) => s.id === id);
  function stations() {
    return [...new Set(S.jobs.map((j) => j.station).filter(Boolean))].sort();
  }
  function focusInside(node) { return node && node.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName); }

  function mountPreview(host, screen, ctx) {
    const v = TVWidgets.mount(host, screen, ctx);
    views.push(v);
    return v;
  }
  function clearViews() { while (views.length) views.pop().destroy(); }

  // ---------- data loading ----------
  async function loadState() {
    S.state = await api('GET', '/api/state');
    if (!S.facilityId) S.facilityId = S.state.facilities[0]?.id;
    if (!S.screenId) S.screenId = S.state.screens[0]?.id;
    renderTopbar();
  }
  async function loadJobs() {
    const snap = await api('GET', '/api/jobs');
    S.jobs = snap.jobs;
  }

  let refreshTimer;
  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      await loadState();
      await loadJobs();
      render({ soft: true });
    }, 250);
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?role=admin`);
    ws.onmessage = (e) => { try { if (JSON.parse(e.data).type === 'changed') scheduleRefresh(); } catch { /* ignore */ } };
    ws.onclose = (e) => {
      if (e.code === 4401) { showSignIn('You were signed out. Please sign in again.'); return; }
      setTimeout(connectWs, 3000);
    };
  }

  function renderBrand() {
    const b = S.state.settings.branding || {};
    const brand = document.getElementById('brand');
    brand.innerHTML = '';
    if (b.logo) brand.append(h('img', { class: 'brand-logo', src: b.logo, alt: b.companyName || 'Logo' }));
    else brand.append(h('span', { class: 'brand-mark' }, '▣'));
    brand.append(' TV Display Manager');
  }

  // Warns when the server is running older code than the files on disk
  // (an update was extracted without restarting the server).
  function renderVersionWarning() {
    let bar = document.getElementById('version-warning');
    const stale = window.TVDM_VERSION && S.state.version !== window.TVDM_VERSION;
    if (!stale) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = h('div', { id: 'version-warning', class: 'version-warning' },
        h('b', null, 'The server needs a restart to finish an update. '),
        'Some features won\'t work until then. On the server PC: Start menu → Stop TV Display Manager, then open the TV Display Manager desktop icon.');
      document.body.insertBefore(bar, document.getElementById('main'));
    }
  }

  function renderTopbar() {
    renderBrand();
    renderVersionWarning();
    const tvs = S.state.tvs;
    const online = tvs.filter((t) => t.online).length;
    const offline = tvs.filter((t) => t.deviceId && !t.online).length;
    const el = document.getElementById('topbar-status');
    el.innerHTML = '';
    el.append(h('span', null, h('b', null, online), ' online · ', h('b', null, offline), ' offline · ', h('b', null, tvs.length), ' TVs'));
    if (S.auth && S.auth.passwordSet && !S.auth.local) el.append(h('button', { class: 'signout', onclick: signOut, title: 'Sign out of the admin console in this browser' }, 'Sign out'));
  }

  // ---------- render dispatch ----------
  function render(opts = {}) {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
    // Don't wipe a form the user is typing in when background updates arrive.
    if (opts.soft && (focusInside(main) || S.dragging)) return;
    if (opts.soft && S.tab === 'screens') { renderScreenList(); return; }
    clearViews();
    main.innerHTML = '';
    ({ map: renderMap, tvs: renderTvs, screens: renderScreens, announce: renderAnnounce, data: renderData, settings: renderSettings, birthdays: renderBirthdays })[S.tab]();
  }

  document.getElementById('tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('button')?.dataset.tab;
    if (!tab || tab === S.tab) return;
    if (S.tab === 'screens' && S.dirty && !window.confirm('You have unsaved screen changes. Leave without saving?')) return;
    if (S.tab === 'birthdays' && S.bd && S.bd.dirty && !window.confirm('You have unsaved birthday/anniversary changes. Leave without saving?')) return;
    if (S.tab === 'birthdays') S.bd = null;
    if (S.tab === 'screens') { S.dirty = false; S.draft = null; }
    S.tab = tab;
    render();
  });

  // =====================================================================
  // FLOOR MAP
  // =====================================================================
  function renderMap() {
    const fac = facById(S.facilityId);
    const tvsHere = S.state.tvs.filter((t) => t.facilityId === fac.id);

    // facility list
    const side = h('aside', { class: 'side' },
      h('div', { class: 'pad' }, h('h2', null, 'Facilities')),
      S.state.facilities.map((f) => {
        const list = S.state.tvs.filter((t) => t.facilityId === f.id);
        const on = list.filter((t) => t.online).length;
        return h('div', {
          class: `list-item ${f.id === fac.id ? 'active' : ''}`,
          onclick: () => { S.facilityId = f.id; S.selectedTvId = null; render(); },
        }, h('b', null, f.code), h('span', { class: 'muted' }, f.name !== `Facility ${f.code}` ? f.name : ''),
        h('span', { class: 'meta' }, list.length ? `${on}/${list.length} online` : 'no TVs'));
      }));

    // map
    const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: (e) => uploadPlan(fac, e.target.files[0]) });
    const toolbar = h('div', { class: 'row map-toolbar' },
      h('h2', { style: { margin: 0 } }, `${fac.code} · Floor map`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn primary', onclick: () => addTv(fac) }, '+ Add TV'),
      h('button', { class: 'btn', onclick: () => fileInput.click() }, fac.floorPlan ? 'Replace floor plan' : 'Upload floor plan'),
      fac.floorPlan && h('button', { class: 'btn danger', onclick: () => {
        if (window.confirm('Remove this floor plan? TV positions are kept.')) act(() => api('PUT', `/api/facilities/${fac.id}`, { floorPlan: null }).then(scheduleRefresh));
      } }, 'Remove plan'),
      fileInput);

    const wrap = h('div', { class: 'map-wrap' });
    if (fac.floorPlan) wrap.appendChild(h('img', { src: fac.floorPlan, alt: `${fac.code} floor plan` }));
    else wrap.appendChild(h('div', { class: 'map-empty' },
      h('div', { style: { fontSize: '16px', fontWeight: 600 } }, 'No floor plan yet'),
      h('div', null, 'Upload an image of the floor plan (PNG or JPG). Export PDF or CAD plans to an image first.'),
      h('div', null, 'You can place TVs on this grid in the meantime.')));

    for (const tv of tvsHere.filter((t) => t.x !== null && t.y !== null)) wrap.appendChild(marker(tv, wrap));

    const unplaced = tvsHere.filter((t) => t.x === null || t.y === null);
    const center = h('section', { class: 'center' }, toolbar, wrap,
      unplaced.length > 0 && h('div', null,
        h('h3', null, 'Not on the map yet'),
        h('div', { class: 'row' }, unplaced.map((tv) => h('button', {
          class: 'btn', onclick: () => act(() => api('PUT', `/api/tvs/${tv.id}`, { x: 50, y: 50 }).then(scheduleRefresh)),
        }, `Place ${tv.name}`)))),
      h('p', { class: 'muted small' }, 'Drag a TV to where it is mounted. Click a TV to change what it shows.'));

    const right = h('aside', { class: 'side right' }, tvPanel(S.state.tvs.find((t) => t.id === S.selectedTvId && t.facilityId === fac.id)));
    main.appendChild(h('div', { class: 'layout three' }, side, center, right));
  }

  function marker(tv, wrap) {
    const status = tvStatus(tv);
    const m = h('div', {
      class: `marker ${status} ${tv.id === S.selectedTvId ? 'selected' : ''}`,
      style: { left: `${tv.x}%`, top: `${tv.y}%` },
      title: `${tv.name} · ${STATUS_LABEL[status]}`,
    }, h('div', { class: 'marker-icon' }), h('div', { class: 'marker-label' }, tv.name));

    let drag = null;
    m.addEventListener('pointerdown', (e) => {
      m.setPointerCapture(e.pointerId);
      drag = { sx: e.clientX, sy: e.clientY, moved: false };
      S.dragging = true;
    });
    m.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) drag.moved = true;
      if (!drag.moved) return;
      const r = wrap.getBoundingClientRect();
      drag.x = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
      drag.y = Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100));
      m.style.left = `${drag.x}%`;
      m.style.top = `${drag.y}%`;
    });
    m.addEventListener('pointerup', () => {
      const d = drag; drag = null; S.dragging = false;
      if (!d) return;
      if (d.moved && d.x !== undefined) {
        tv.x = d.x; tv.y = d.y;
        act(() => api('PUT', `/api/tvs/${tv.id}`, { x: +d.x.toFixed(2), y: +d.y.toFixed(2) }));
      } else {
        S.selectedTvId = tv.id;
        render();
      }
    });
    return m;
  }

  async function uploadPlan(fac, file) {
    if (!file) return;
    const dataUrl = await downscale(file, 2600);
    await act(() => api('PUT', `/api/facilities/${fac.id}`, { floorPlan: dataUrl }), 'Floor plan uploaded');
    scheduleRefresh();
  }

  function downscale(file, maxW) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.naturalWidth);
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('That file is not an image the browser can read.'));
      img.src = URL.createObjectURL(file);
    });
  }

  async function addTv(fac) {
    const count = S.state.tvs.filter((t) => t.facilityId === fac.id).length;
    const tv = await act(() => api('POST', '/api/tvs', { name: `${fac.code} TV ${count + 1}`, facilityId: fac.id, x: 50, y: 50 }), 'TV added. Drag it to its spot, then pair it.');
    if (tv) { S.selectedTvId = tv.id; await loadState(); render(); }
  }

  // ---------- TV detail panel (used by map and TV list) ----------
  function tvPanel(tv) {
    if (!tv) {
      return h('div', { class: 'pad' }, h('h2', null, 'TV details'),
        h('p', { class: 'muted' }, 'Select a TV on the map, or add one with "+ Add TV".'));
    }
    const status = tvStatus(tv);
    const save = (patch) => act(() => api('PUT', `/api/tvs/${tv.id}`, patch).then(scheduleRefresh));
    const stationOpts = [h('option', { value: 'all', selected: tv.station === 'all' }, 'All stations'),
      ...stations().map((st) => h('option', { value: st, selected: tv.station === st }, st))];

    const previewHost = h('div', { class: `preview-box ${screenById(tv.screenId)?.orientation === 'portrait' ? 'portrait' : ''}` });
    const previewLabel = h('div', { class: 'muted small', style: { marginTop: '6px' } });

    const panel = h('div', { class: 'pad' },
      h('div', { class: 'row' }, h('span', { class: `dot ${status}` }), h('h2', { style: { margin: 0 } }, tv.name),
        h('span', { class: 'spacer' }), h('span', { class: `pill ${status}` }, STATUS_LABEL[status])),
      h('h3', null, 'Showing now'),
      previewHost,
      previewLabel,
      h('h3', null, 'Settings'),
      h('div', { class: 'field' }, h('label', null, 'Name'),
        h('input', { type: 'text', value: tv.name, onchange: (e) => save({ name: e.target.value }) })),
      slideshowEditor(tv, save),
      h('div', { class: 'field' }, h('label', null, 'Station filter (used by screens set to "This TV\'s station")'),
        h('select', { onchange: (e) => save({ station: e.target.value }) }, stationOpts)),
      h('div', { class: 'field' }, h('label', null, 'Facility'),
        h('select', { onchange: (e) => { S.facilityId = e.target.value; save({ facilityId: e.target.value }); } },
          S.state.facilities.map((f) => h('option', { value: f.id, selected: f.id === tv.facilityId }, `${f.code} · ${f.name}`)))),
      h('div', { class: 'field' }, h('label', null, 'Notes (mount location, hardware)'),
        h('textarea', { onchange: (e) => save({ notes: e.target.value }) }, tv.notes || '')),
      h('h3', null, 'Device'),
      tv.deviceId
        ? h('div', { class: 'kv' },
          h('div', null, 'Last seen'), h('div', null, ago(tv.lastSeen)),
          h('div', null, 'Screen'), h('div', null, tv.device?.screen || '—'),
          h('div', null, 'Address'), h('div', null, (tv.device?.ip || '—').replace('::ffff:', '')),
          h('div', null, 'Display version'), h('div', null, tv.device?.version
            ? (tv.device.version === S.state.version ? tv.device.version : `${tv.device.version} (out of date, reloading)`) : '—'))
        : h('p', { class: 'muted' }, 'No device paired. Open the player page on the TV, then enter the code it shows.'),
      h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'btn primary', onclick: () => pairTv(tv) }, tv.deviceId ? 'Re-pair' : 'Pair device'),
        h('button', { class: 'btn', disabled: status !== 'online', onclick: () => act(() => api('POST', `/api/tvs/${tv.id}/command`, { command: 'identify' }), 'Showing the TV name on screen for 10 seconds') }, 'Identify'),
        h('button', { class: 'btn', disabled: status !== 'online', onclick: () => act(() => api('POST', `/api/tvs/${tv.id}/command`, { command: 'reload' }), 'Reload sent') }, 'Reload')),
      h('div', { class: 'row', style: { marginTop: '8px' } },
        tv.deviceId && h('button', { class: 'btn small', onclick: () => { if (window.confirm(`Unpair ${tv.name}? The TV will show a new pairing code.`)) act(() => api('POST', `/api/tvs/${tv.id}/unpair`).then(scheduleRefresh)); } }, 'Unpair'),
        h('button', { class: 'btn small', onclick: () => act(() => api('PUT', `/api/tvs/${tv.id}`, { x: null, y: null }).then(scheduleRefresh)) }, 'Remove from map'),
        h('button', { class: 'btn small danger', onclick: () => {
          if (!window.confirm(`Delete ${tv.name}? This cannot be undone.`)) return;
          act(() => api('DELETE', `/api/tvs/${tv.id}`).then(() => { S.selectedTvId = null; scheduleRefresh(); }), 'TV deleted');
        } }, 'Delete')));

    requestAnimationFrame(() => {
      // Exactly what this TV shows: its screens plus any fliers, birthdays and anniversaries.
      const items = TVWidgets.slideshowFor({
        screens: playlistOf(tv).map((p) => ({ screen: screenById(p.screenId), seconds: p.seconds })).filter((p) => p.screen),
        fliers: (S.state.fliers || []).filter((f) => f.enabled !== false && (f.facilityIds === 'all' || (Array.isArray(f.facilityIds) && f.facilityIds.includes(tv.facilityId)))),
        birthdaySettings: S.state.settings.birthdays,
        celebrations: S.state.celebrations,
        facility: facById(tv.facilityId),
      });
      // Carry on from where the preview was before a background refresh redrew it.
      const pos = S.previewPos[tv.id];
      const key = JSON.stringify(items.map((it) => [it.screen.id, it.seconds]));
      const resuming = !!(pos && pos.key === key && items[pos.idx]);
      const startIndex = resuming ? pos.idx : 0;
      const firstDelayMs = resuming ? (items[pos.idx].seconds || 30) * 1000 - (Date.now() - pos.at) : undefined;
      let firstShow = true;
      const v = TVWidgets.mountPlaylist(previewHost, items, {
        jobs: S.jobs, tv, facility: facById(tv.facilityId), announcement: S.state.announcement,
        branding: S.state.settings.branding, celebrations: S.state.celebrations, previewKey: ':panel',
      }, {
        startIndex,
        firstDelayMs,
        onChange: (i, n) => {
          // A resumed preview keeps its original start time; every new slide records its own.
          if (!(firstShow && resuming)) S.previewPos[tv.id] = { idx: i, at: Date.now(), key };
          firstShow = false;
          previewLabel.textContent = n > 1 ? `Slideshow: ${i + 1} of ${n} · ${items[i].screen.name}` : '';
        },
      });
      views.push(v);
    });
    return panel;
  }

  function playlistOf(tv) {
    if (Array.isArray(tv.playlist)) return tv.playlist;
    return tv.screenId ? [{ screenId: tv.screenId, seconds: 30 }] : [];
  }

  // Editor for the screens a TV rotates through, in order, each with a time.
  function slideshowEditor(tv, save) {
    const list = playlistOf(tv).map((p) => ({ ...p }));
    const commit = () => save({ playlist: list });
    const rows = list.map((p, i) => h('div', { class: 'slide-row' },
      h('span', { class: 'slide-num' }, i + 1),
      h('select', { onchange: (e) => { p.screenId = e.target.value; commit(); } },
        S.state.screens.map((s) => h('option', { value: s.id, selected: s.id === p.screenId }, s.name))),
      list.length > 1 && h('input', {
        type: 'number', min: 5, max: 3600, value: p.seconds, title: 'Seconds on screen',
        onchange: (e) => { p.seconds = Math.max(5, Math.min(3600, Number(e.target.value) || 30)); commit(); },
      }),
      list.length > 1 && h('span', { class: 'muted small' }, 'sec'),
      h('span', { class: 'slide-btns' },
        list.length > 1 && h('button', { class: 'btn small', title: 'Move up', disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; commit(); } }, '↑'),
        list.length > 1 && h('button', { class: 'btn small', title: 'Move down', disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; commit(); } }, '↓'),
        h('button', { class: 'btn small danger', title: 'Remove', onclick: () => { list.splice(i, 1); commit(); } }, '✕'))));
    return h('div', { class: 'field' },
      h('label', null, list.length > 1 ? `Screens (slideshow of ${list.length}, rotates in this order)` : 'Screen'),
      rows.length ? rows : h('p', { class: 'muted small' }, 'No screen. Add one below.'),
      h('div', null, h('button', {
        class: 'btn small',
        disabled: !S.state.screens.length,
        onclick: () => {
          const used = new Set(list.map((p) => p.screenId));
          const nextScreen = S.state.screens.find((s) => !used.has(s.id)) || S.state.screens[0];
          list.push({ screenId: nextScreen.id, seconds: 30 });
          commit();
        },
      }, list.length ? '+ Add screen to slideshow' : '+ Add screen')),
      list.length > 1 && h('div', { class: 'muted small' }, 'Each screen shows for its time, then fades to the next.'));
  }

  async function pairTv(tv) {
    const code = window.prompt(`Enter the 6-digit code showing on the TV for "${tv.name}":`);
    if (!code) return;
    const r = await act(() => api('POST', `/api/tvs/${tv.id}/pair`, { code }), `${tv.name} paired`);
    if (r) scheduleRefresh();
  }

  // =====================================================================
  // TV LIST
  // =====================================================================
  function renderTvs() {
    const rows = S.state.tvs.slice().sort((a, b) => (facById(a.facilityId)?.order ?? 0) - (facById(b.facilityId)?.order ?? 0) || a.name.localeCompare(b.name));
    const sel = S.state.tvs.find((t) => t.id === S.selectedTvId);
    const table = h('table', { class: 'grid' },
      h('thead', null, h('tr', null, ['Status', 'Name', 'Facility', 'Station', 'Screen', 'Last seen', 'On map'].map((c) => h('th', null, c)))),
      h('tbody', null, rows.length === 0
        ? h('tr', null, h('td', { colspan: 7, class: 'muted' }, 'No TVs yet. Add one from the Floor Map tab.'))
        : rows.map((tv) => {
          const st = tvStatus(tv);
          return h('tr', { style: { cursor: 'pointer', background: tv.id === S.selectedTvId ? 'var(--accent-weak)' : '' }, onclick: () => { S.selectedTvId = tv.id; render(); } },
            h('td', null, h('span', { class: `pill ${st}` }, STATUS_LABEL[st])),
            h('td', null, h('b', null, tv.name)),
            h('td', null, facById(tv.facilityId)?.code || '—'),
            h('td', null, tv.station === 'all' ? 'All' : tv.station),
            h('td', null, playlistOf(tv).map((p) => screenById(p.screenId)?.name).filter(Boolean).join(' → ') || '—'),
            h('td', null, tv.deviceId ? ago(tv.lastSeen) : '—'),
            h('td', null, tv.x === null ? h('span', { class: 'muted' }, 'No') : h('a', { href: '#', onclick: (e) => { e.preventDefault(); e.stopPropagation(); S.facilityId = tv.facilityId; S.selectedTvId = tv.id; S.tab = 'map'; render(); } }, 'View')));
        })));
    const center = h('section', { class: 'center' }, h('div', { class: 'row', style: { marginBottom: '12px' } },
      h('h2', { style: { margin: 0 } }, 'All TVs'), h('span', { class: 'spacer' }),
      h('button', { class: 'btn small', title: 'Reloads the page on every online TV. TVs update on their own; use this only if one looks stuck.', onclick: async () => {
        const r = await act(() => api('POST', '/api/tvs/reload-all'));
        if (r) toast(r.count ? `Reloading ${r.count} TV${r.count === 1 ? '' : 's'}` : 'No TVs are online right now');
      } }, '↻ Reload all TVs'),
      h('span', { class: 'muted' }, `Player address for new TVs: ${location.origin}/player/`)), table);
    main.appendChild(h('div', { class: 'layout two' }, center, h('aside', { class: 'side right' }, tvPanel(sel))));
  }

  // =====================================================================
  // SCREEN DESIGNER
  // =====================================================================
  function ensureDraft() {
    if (!S.draft || S.draft.id !== S.screenId) {
      const src = screenById(S.screenId);
      S.draft = src ? JSON.parse(JSON.stringify(src)) : null;
      S.dirty = false;
      S.selectedWidgetId = null;
    }
  }

  let screenListHost = null;
  function renderScreenList() {
    if (!screenListHost) return;
    screenListHost.innerHTML = '';
    for (const s of S.state.screens) {
      const used = S.state.tvs.filter((t) => playlistOf(t).some((p) => p.screenId === s.id)).length;
      screenListHost.appendChild(h('div', {
        class: `list-item ${s.id === S.screenId ? 'active' : ''}`,
        onclick: () => {
          if (s.id === S.screenId) return;
          if (S.dirty && !window.confirm('Discard unsaved changes to this screen?')) return;
          S.screenId = s.id; S.draft = null; render();
        },
      }, h('span', null, s.name), h('span', { class: 'meta' }, used ? `${used} TV${used > 1 ? 's' : ''}` : '')));
    }
  }

  function renderScreens() {
    ensureDraft();
    screenListHost = h('div');
    const side = h('aside', { class: 'side' },
      h('div', { class: 'pad' }, h('h2', null, 'Screens'),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary small', onclick: newScreen }, '+ New'),
          h('button', { class: 'btn small', disabled: !S.draft, onclick: duplicateScreen }, 'Duplicate'),
          h('button', { class: 'btn small danger', disabled: !S.draft, onclick: deleteScreen }, 'Delete'))),
      screenListHost);
    renderScreenList();

    if (!S.draft) {
      main.appendChild(h('div', { class: 'layout three' }, side, h('section', { class: 'center' }, h('p', { class: 'muted' }, 'Create a screen to get started.')), h('aside', { class: 'side right' })));
      return;
    }

    const facOpts = S.state.facilities.map((f) => h('option', { value: f.code, selected: f.code === S.previewFacility }, f.code));
    const stOpts = [h('option', { value: 'all' }, 'All stations'), ...stations().map((s) => h('option', { value: s, selected: s === S.previewStation }, s))];
    const host = h('div', { class: `designer-host ${S.draft.orientation === 'portrait' ? 'portrait' : ''}` });

    const center = h('section', { class: 'center' },
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('h2', { style: { margin: 0 } }, S.draft.name),
        S.dirty && h('span', { class: 'dirty' }, '● Unsaved changes'),
        h('span', { class: 'spacer' }),
        h('span', { class: 'muted small' }, 'Preview as'),
        h('select', { class: 'btn small', onchange: (e) => { S.previewFacility = e.target.value; drawDesigner(host); } }, facOpts),
        h('select', { class: 'btn small', onchange: (e) => { S.previewStation = e.target.value; drawDesigner(host); } }, stOpts),
        h('button', { class: 'btn', disabled: !S.dirty, onclick: () => { S.draft = null; render(); } }, 'Discard'),
        h('button', { class: 'btn primary', disabled: !S.dirty, onclick: saveScreen }, 'Save screen')),
      host,
      h('p', { class: 'muted small' }, 'Drag widgets to move them; drag the blue corner to resize. Changes reach every TV using this screen when you save.'));

    const right = h('aside', { class: 'side right' });
    main.appendChild(h('div', { class: 'layout three' }, side, center, right));
    requestAnimationFrame(() => { drawDesigner(host); drawInspector(right, host); });
  }

  function markDirty(host, right) {
    if (!S.dirty) { S.dirty = true; const r = main.querySelector('.center h2'); if (r && !main.querySelector('.dirty')) r.after(h('span', { class: 'dirty' }, '● Unsaved changes')); }
    main.querySelectorAll('.center .btn').forEach((b) => { if (/Save screen|Discard/.test(b.textContent)) b.disabled = false; });
    drawDesigner(host);
    if (right) drawInspector(right, host);
  }

  let designerView = null;
  function drawDesigner(host) {
    if (designerView) { designerView.destroy(); const i = views.indexOf(designerView); if (i >= 0) views.splice(i, 1); }
    const fac = S.state.facilities.find((f) => f.code === S.previewFacility);
    designerView = mountPreview(host, S.draft, {
      jobs: S.jobs, facility: fac, tv: { station: S.previewStation, name: 'Preview' }, announcement: null, branding: S.state.settings.branding, previewKey: ':designer',
    });
    const { canvas, size } = designerView;
    const { GRID, GAP } = TVWidgets;
    const cellW = (size.width - GAP) / GRID;
    const cellH = (size.height - GAP) / GRID;
    const lines = h('div', { class: 'grid-lines' });
    lines.style.backgroundSize = `${cellW}px ${cellH}px`;
    lines.style.backgroundPosition = `${GAP / 2}px ${GAP / 2}px`;
    canvas.appendChild(lines);

    for (const w of S.draft.widgets) {
      const handle = h('div', { class: `handle ${w.id === S.selectedWidgetId ? 'selected' : ''}` },
        h('div', { class: 'tag-name' }, TVWidgets.WIDGET_TYPES[w.type]?.label || w.type),
        h('div', { class: 'resize' }));
      TVWidgets.placeWidget(handle, w, size);
      canvas.appendChild(handle);
      bindDrag(handle, w, host, cellW, cellH);
    }
    canvas.addEventListener('pointerdown', (e) => {
      if (e.target === canvas || e.target.classList.contains('grid-lines')) {
        S.selectedWidgetId = null;
        drawDesigner(host);
        drawInspector(main.querySelector('.side.right'), host);
      }
    });
  }

  function bindDrag(handle, w, host, cellW, cellH) {
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const resizing = e.target.classList.contains('resize');
      const scale = designerView.canvas.getBoundingClientRect().width / designerView.size.width;
      const start = { x: e.clientX, y: e.clientY, wx: w.x, wy: w.y, ww: w.w, wh: w.h };
      const wasSelected = S.selectedWidgetId === w.id;
      S.selectedWidgetId = w.id;
      let changed = false;
      handle.setPointerCapture(e.pointerId);
      S.dragging = true;
      const move = (ev) => {
        const dx = Math.round((ev.clientX - start.x) / scale / cellW);
        const dy = Math.round((ev.clientY - start.y) / scale / cellH);
        const G = TVWidgets.GRID;
        let nx = w.x, ny = w.y, nw = w.w, nh = w.h;
        if (resizing) {
          nw = Math.max(1, Math.min(G - w.x, start.ww + dx));
          nh = Math.max(1, Math.min(G - w.y, start.wh + dy));
        } else {
          nx = Math.max(0, Math.min(G - w.w, start.wx + dx));
          ny = Math.max(0, Math.min(G - w.h, start.wy + dy));
        }
        if (nx !== w.x || ny !== w.y || nw !== w.w || nh !== w.h) {
          Object.assign(w, { x: nx, y: ny, w: nw, h: nh });
          changed = true;
          TVWidgets.placeWidget(handle, w, designerView.size);
          const node = designerView.canvas.querySelector(`.w[data-widget-id="${w.id}"]`);
          if (node) TVWidgets.placeWidget(node, w, designerView.size);
        }
      };
      const up = () => {
        S.dragging = false;
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        const right = main.querySelector('.side.right');
        if (changed) markDirty(host, right);
        else if (!wasSelected) { drawDesigner(host); drawInspector(right, host); }
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  function drawInspector(right, host) {
    right.innerHTML = '';
    const d = S.draft;
    const pad = h('div', { class: 'pad' });
    right.appendChild(pad);

    pad.append(h('h2', null, 'Screen'),
      h('div', { class: 'field' }, h('label', null, 'Name'),
        h('input', { type: 'text', value: d.name, onchange: (e) => { d.name = e.target.value; markDirty(host); } })),
      h('div', { class: 'field' }, h('label', null, 'Orientation'),
        h('select', { onchange: (e) => { d.orientation = e.target.value; S.dirty = true; render(); } },
          h('option', { value: 'landscape', selected: d.orientation !== 'portrait' }, 'Landscape (16:9)'),
          h('option', { value: 'portrait', selected: d.orientation === 'portrait' }, 'Portrait (9:16)'))),
      h('h3', null, 'Add widget'),
      h('div', { class: 'palette' }, Object.entries(TVWidgets.WIDGET_TYPES).map(([type, def]) =>
        h('button', { class: 'btn small', onclick: () => addWidget(type, host, right) }, `+ ${def.label}`))));

    const w = d.widgets.find((x) => x.id === S.selectedWidgetId);
    if (!w) {
      pad.append(h('p', { class: 'muted small', style: { marginTop: '16px' } }, 'Click a widget on the canvas to edit it.'));
      return;
    }
    const cfg = w.config;
    const set = (k, v) => { cfg[k] = v; markDirty(host); };
    const facilityField = (key, label) => h('div', { class: 'field' }, h('label', null, label || 'Facility'),
      h('select', { onchange: (e) => set(key, e.target.value) },
        h('option', { value: 'tv', selected: cfg[key] === 'tv' }, "This TV's facility"),
        h('option', { value: 'all', selected: cfg[key] === 'all' }, 'All facilities'),
        S.state.facilities.map((f) => h('option', { value: f.code, selected: cfg[key] === f.code }, f.code))));
    const stationField = () => h('div', { class: 'field' }, h('label', null, 'Station'),
      h('select', { onchange: (e) => set('station', e.target.value) },
        h('option', { value: 'all', selected: !cfg.station || cfg.station === 'all' }, 'All stations'),
        h('option', { value: 'tv', selected: cfg.station === 'tv' }, "This TV's station"),
        stations().map((s) => h('option', { value: s, selected: cfg.station === s }, s))));
    const text = (key, label, multi) => h('div', { class: 'field' }, h('label', null, label),
      multi ? h('textarea', { onchange: (e) => set(key, e.target.value) }, cfg[key] || '')
        : h('input', { type: 'text', value: cfg[key] || '', onchange: (e) => set(key, e.target.value) }));
    const num = (key, label, min, max) => h('div', { class: 'field' }, h('label', null, label),
      h('input', { type: 'number', min, max, value: cfg[key], onchange: (e) => set(key, Math.max(min, Math.min(max, Number(e.target.value) || min))) }));
    const check = (key, label) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: !!cfg[key], onchange: (e) => set(key, e.target.checked) }), label);

    const fields = [];
    switch (w.type) {
      case 'header': fields.push(text('title', 'Title'), facilityField('facility', 'Show facility name'), check('showStation', "Show the TV's station")); break;
      case 'kpis':
        fields.push(facilityField('facility'), stationField(),
          h('div', { class: 'field' }, h('label', null, 'Tiles'),
            Object.entries(TVWidgets.KPI_DEFS).map(([k, def]) => h('label', { class: 'check' },
              h('input', { type: 'checkbox', checked: (cfg.tiles || []).includes(k), onchange: (e) => {
                const tiles = new Set(cfg.tiles || []);
                if (e.target.checked) tiles.add(k); else tiles.delete(k);
                set('tiles', Object.keys(TVWidgets.KPI_DEFS).filter((x) => tiles.has(x)));
              } }), def.label))),
          check('vertical', 'Stack tiles vertically'));
        break;
      case 'jobSchedule': case 'pastDue': case 'stationQueue':
        fields.push(text('title', 'Title'), facilityField('facility'), stationField(),
          num('maxRows', 'Rows per page', 1, 40), num('pageSeconds', 'Seconds per page', 5, 120));
        break;
      case 'text': fields.push(text('title', 'Title'), text('text', 'Message', true), check('big', 'Large centered text')); break;
      case 'ticker': fields.push(text('text', 'Scrolling message', true)); break;
      case 'image': {
        const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async (e) => {
          const file = e.target.files[0];
          if (!file) return;
          const r = await act(() => uploadImage(file, 1920, 1920));
          if (r) set('src', r.url);
        } });
        fields.push(
          h('div', { class: 'row', style: { marginBottom: '10px' } },
            h('button', { class: 'btn small primary', onclick: () => fileInput.click() }, cfg.src ? 'Replace image' : 'Choose image'), fileInput),
          text('title', 'Title (leave blank for none)'),
          h('div', { class: 'field' }, h('label', null, 'Sizing'),
            h('select', { onchange: (e) => set('fit', e.target.value) },
              h('option', { value: 'contain', selected: cfg.fit !== 'cover' }, 'Show whole image'),
              h('option', { value: 'cover', selected: cfg.fit === 'cover' }, 'Fill the box (may crop)'))),
          h('div', { class: 'field' }, h('label', null, 'Background'),
            h('input', { type: 'color', value: cfg.background || '#000000', onchange: (e) => set('background', e.target.value) })),
          check('fullBleed', 'No border (runs to the screen edge)'));
        break;
      }
      case 'birthdays':
        fields.push(
          h('div', { class: 'field' }, h('label', null, 'Show'),
            h('select', { onchange: (e) => set('kind', e.target.value) },
              h('option', { value: 'birthday', selected: cfg.kind !== 'anniversary' }, 'Birthdays'),
              h('option', { value: 'anniversary', selected: cfg.kind === 'anniversary' }, 'Work anniversaries'))),
          h('div', { class: 'field' }, h('label', null, 'People'),
            h('select', { onchange: (e) => set('facility', e.target.value) },
              h('option', { value: 'tv', selected: cfg.facility !== 'all' }, "This TV's facility"),
              h('option', { value: 'all', selected: cfg.facility === 'all' }, 'Everyone'))),
          num('perPage', 'People per page', 1, 48), num('pageSeconds', 'Seconds per page', 5, 120));
        break;
      default: fields.push(h('p', { class: 'muted small' }, 'No settings for this widget.'));
    }

    pad.append(h('h3', null, TVWidgets.WIDGET_TYPES[w.type]?.label || w.type), ...fields,
      h('p', { class: 'muted small' }, `Position: column ${w.x + 1}, row ${w.y + 1} · Size: ${w.w} × ${w.h}`),
      h('button', { class: 'btn small danger', onclick: () => {
        d.widgets = d.widgets.filter((x) => x.id !== w.id);
        S.selectedWidgetId = null;
        markDirty(host, right);
      } }, 'Remove widget'));
  }

  function addWidget(type, host, right) {
    const def = TVWidgets.WIDGET_TYPES[type];
    const [w, hgt] = def.size;
    const id = 'w' + Math.random().toString(36).slice(2, 8);
    const spot = freeSpot(w, hgt) || { x: 0, y: 0 };
    S.draft.widgets.push({ id, type, x: spot.x, y: spot.y, w: spot.w || w, h: spot.h || hgt, config: JSON.parse(JSON.stringify(def.defaults)) });
    S.selectedWidgetId = id;
    markDirty(host, right);
  }

  // First grid position where a w x h widget fits without overlapping (shrinks to fit if needed).
  function freeSpot(w, hgt) {
    const G = TVWidgets.GRID;
    const taken = (x, y) => S.draft.widgets.some((o) => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h);
    for (let ww = w, hh = hgt; ww >= 1 && hh >= 1; ww = Math.max(1, ww - 1), hh = Math.max(1, hh - 1)) {
      for (let y = 0; y + hh <= G; y++) for (let x = 0; x + ww <= G; x++) {
        let ok = true;
        for (let dy = 0; dy < hh && ok; dy++) for (let dx = 0; dx < ww && ok; dx++) if (taken(x + dx, y + dy)) ok = false;
        if (ok) return { x, y, w: ww, h: hh };
      }
      if (ww === 1 && hh === 1) break;
    }
    return null;
  }

  async function saveScreen() {
    const saved = await act(() => api('PUT', `/api/screens/${S.draft.id}`, S.draft), 'Screen saved. TVs using it update now.');
    if (saved) { S.dirty = false; await loadState(); S.draft = null; render(); }
  }
  async function newScreen() {
    if (S.dirty && !window.confirm('Discard unsaved changes?')) return;
    const name = window.prompt('Name for the new screen:', 'New screen');
    if (!name) return;
    const s = await act(() => api('POST', '/api/screens', { name, widgets: [
      { id: 'w1', type: 'header', x: 0, y: 0, w: 9, h: 1, config: { title: name, facility: 'tv' } },
      { id: 'w2', type: 'clock', x: 9, y: 0, w: 3, h: 1, config: {} },
    ] }));
    if (s) { await loadState(); S.screenId = s.id; S.draft = null; render(); }
  }
  async function duplicateScreen() {
    const src = S.draft;
    const s = await act(() => api('POST', '/api/screens', { ...src, name: `${src.name} (copy)` }), 'Screen duplicated');
    if (s) { await loadState(); S.screenId = s.id; S.draft = null; render(); }
  }
  async function deleteScreen() {
    if (!window.confirm(`Delete the screen "${S.draft.name}"?`)) return;
    const r = await act(() => api('DELETE', `/api/screens/${S.draft.id}`), 'Screen deleted');
    if (r) { await loadState(); S.screenId = S.state.screens[0]?.id; S.draft = null; render(); }
  }

  // =====================================================================
  // ANNOUNCEMENTS
  // =====================================================================
  function renderAnnounce() {
    const a = { ...S.state.announcement };
    const previewHost = h('div', { class: 'ann-preview' });
    let annView = null;
    const draw = () => {
      if (annView) annView.destroy();
      const fac = a.facilityId === 'all' ? S.state.facilities[0] : facById(a.facilityId);
      annView = mountPreview(previewHost, screenById(S.state.screens[0]?.id), { jobs: S.jobs, facility: fac, tv: { station: 'all' }, announcement: { ...a, active: true }, branding: S.state.settings.branding, previewKey: ':ann' });
    };
    const page = h('div', { class: 'page' },
      h('h2', null, 'Announcements'),
      h('p', { class: 'muted' }, 'Show a message on top of every screen. Info and warning appear as a banner; emergency takes over the whole screen.'),
      h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '28px' } },
        h('div', { style: { width: '380px' } },
          h('div', { class: 'field' }, h('label', null, 'Message'),
            h('textarea', { oninput: (e) => { a.message = e.target.value; draw(); } }, a.message)),
          h('div', { class: 'field' }, h('label', null, 'Type'),
            h('select', { onchange: (e) => { a.level = e.target.value; draw(); } },
              ['info', 'warning', 'emergency'].map((l) => h('option', { value: l, selected: a.level === l }, l[0].toUpperCase() + l.slice(1))))),
          h('div', { class: 'field' }, h('label', null, 'Show on'),
            h('select', { onchange: (e) => { a.facilityId = e.target.value; draw(); } },
              h('option', { value: 'all', selected: a.facilityId === 'all' }, 'All facilities'),
              S.state.facilities.map((f) => h('option', { value: f.id, selected: a.facilityId === f.id }, f.code)))),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: () => {
              if (!a.message.trim()) return toast('Type a message first', true);
              if (a.level === 'emergency' && !window.confirm('Take over every selected screen with this emergency message?')) return;
              act(() => api('PUT', '/api/announcement', { ...a, active: true }).then(scheduleRefresh), 'Announcement is live');
            } }, 'Publish'),
            h('button', { class: 'btn', disabled: !S.state.announcement.active, onclick: () => act(() => api('PUT', '/api/announcement', { ...a, active: false }).then(scheduleRefresh), 'Announcement cleared') }, 'Clear')),
          h('p', { class: 'small' }, S.state.announcement.active
            ? h('span', { class: 'pill offline' }, `LIVE: ${S.state.announcement.level}`)
            : h('span', { class: 'muted' }, 'No announcement is showing.'))),
        h('div', { style: { flex: 1, minWidth: '360px' } }, h('h3', { style: { marginTop: 0 } }, 'Preview'), previewHost)));
    page.appendChild(flierSection());
    main.appendChild(page);
    requestAnimationFrame(draw);
  }

  // ---------- event fliers ----------
  function flierStatus(f) {
    const today = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const t = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
    if (f.enabled === false) return ['Paused', ''];
    if (f.endDate && f.endDate < t) return ['Ended', ''];
    if (f.startDate && f.startDate > t) return [`Starts ${fmtDate(f.startDate)}`, ''];
    return ['Showing now', 'online'];
  }
  function fmtDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function flierWhere(f) {
    if (f.facilityIds === 'all') return 'All facilities';
    const codes = (f.facilityIds || []).map((id) => facById(id)?.code).filter(Boolean);
    return codes.length ? codes.join(', ') : 'No facilities';
  }

  function flierSection() {
    const fliers = S.state.fliers || [];
    const box = h('div', { class: 'flier-section' },
      h('div', { class: 'row', style: { marginTop: '28px' } },
        h('h2', { style: { margin: 0 } }, 'Event fliers'),
        h('span', { class: 'spacer' }),
        !S.flierDraft && h('button', { class: 'btn primary', onclick: () => { S.flierDraft = { name: '', fit: 'contain', background: '#000000', seconds: 20, startDate: '', endDate: '', facilityIds: 'all', enabled: true }; render(); } }, '+ Add flier')),
      h('p', { class: 'muted' }, 'Post a flier (potluck, safety day, open house…) full screen on the TVs. It joins each TV\'s slideshow between its dates, then comes off by itself.'));

    if (S.flierDraft) box.appendChild(flierForm(S.flierDraft));

    if (!fliers.length && !S.flierDraft) box.appendChild(h('p', { class: 'muted' }, 'No fliers yet.'));
    const grid = h('div', { class: 'flier-grid' });
    for (const f of fliers) {
      const [label, cls] = flierStatus(f);
      grid.appendChild(h('div', { class: 'flier-card' },
        h('div', { class: 'flier-thumb', style: { background: f.background || '#000' } }, h('img', { src: f.image, alt: f.name, style: { objectFit: f.fit === 'cover' ? 'cover' : 'contain' } })),
        h('div', { class: 'flier-body' },
          h('div', { class: 'row' }, h('b', null, f.name), h('span', { class: 'spacer' }), h('span', { class: `pill ${cls}` }, label)),
          h('div', { class: 'muted small' },
            f.startDate || f.endDate ? `${f.startDate ? fmtDate(f.startDate) : 'Now'} – ${f.endDate ? fmtDate(f.endDate) : 'no end date'}` : 'No dates: shows until removed'),
          h('div', { class: 'muted small' }, `${flierWhere(f)} · ${f.seconds}s on screen`),
          h('div', { class: 'row', style: { marginTop: '8px' } },
            h('button', { class: 'btn small', onclick: () => { S.flierDraft = { ...f, startDate: f.startDate || '', endDate: f.endDate || '' }; render(); } }, 'Edit'),
            h('button', { class: 'btn small', onclick: () => act(() => api('PUT', `/api/fliers/${f.id}`, { enabled: f.enabled === false }).then(scheduleRefresh), f.enabled === false ? 'Flier resumed' : 'Flier paused') }, f.enabled === false ? 'Resume' : 'Pause'),
            h('button', { class: 'btn small danger', onclick: () => { if (window.confirm(`Delete the flier "${f.name}"?`)) act(() => api('DELETE', `/api/fliers/${f.id}`).then(scheduleRefresh), 'Flier deleted'); } }, 'Delete')))));
    }
    box.appendChild(grid);
    return box;
  }

  function flierForm(d) {
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const r = await act(() => uploadImage(file, 1920, 1920));
      if (r) { d.image = r.url; if (!d.name) d.name = file.name.replace(/\.[^.]+$/, ''); render(); }
    } });
    const previewHost = h('div', { class: 'ann-preview', style: { maxWidth: '560px' } });
    const redraw = () => {
      if (S.flierView) S.flierView.destroy();
      S.flierView = d.image ? mountPreview(previewHost, TVWidgets.flierItem({ ...d, id: 'draft' }).screen, { jobs: [], previewKey: ':flier' }) : null;
      if (!d.image) previewHost.replaceChildren(h('div', { class: 'flier-empty' }, 'Choose the flier image to see how it looks on a TV'));
    };
    const allFacilities = d.facilityIds === 'all';
    const facChecks = S.state.facilities.map((f) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: !allFacilities && (d.facilityIds || []).includes(f.id), disabled: allFacilities, onchange: (e) => {
        const set = new Set(Array.isArray(d.facilityIds) ? d.facilityIds : []);
        if (e.target.checked) set.add(f.id); else set.delete(f.id);
        d.facilityIds = [...set];
      } }), f.code));

    const save = async () => {
      if (!d.image) return toast('Choose the flier image first', true);
      if (d.startDate && d.endDate && d.endDate < d.startDate) return toast('The end date is before the start date', true);
      if (Array.isArray(d.facilityIds) && !d.facilityIds.length) return toast('Pick at least one facility, or All facilities', true);
      const body = { ...d, startDate: d.startDate || null, endDate: d.endDate || null, name: d.name || 'Flier' };
      const r = await act(() => (d.id ? api('PUT', `/api/fliers/${d.id}`, body) : api('POST', '/api/fliers', body)), d.id ? 'Flier saved' : 'Flier added. TVs pick it up now.');
      if (r) { S.flierDraft = null; await loadState(); render(); }
    };

    const form = h('div', { class: 'flier-form' },
      h('div', { style: { width: '380px' } },
        h('h3', { style: { marginTop: 0 } }, d.id ? 'Edit flier' : 'New flier'),
        h('div', { class: 'row', style: { marginBottom: '10px' } },
          h('button', { class: 'btn primary', onclick: () => fileInput.click() }, d.image ? 'Replace image' : 'Choose flier image'), fileInput),
        h('p', { class: 'muted small' }, 'PNG or JPG. For a PDF or Word flier, save or export it as a picture first. Landscape (wide) fills the TV best.'),
        h('div', { class: 'field' }, h('label', null, 'Name'),
          h('input', { type: 'text', value: d.name, placeholder: 'e.g. Holiday potluck', oninput: (e) => { d.name = e.target.value; } })),
        h('div', { class: 'row' },
          h('div', { class: 'field', style: { flex: 1 } }, h('label', null, 'Show from'),
            h('input', { type: 'date', value: d.startDate, onchange: (e) => { d.startDate = e.target.value; } })),
          h('div', { class: 'field', style: { flex: 1 } }, h('label', null, 'Until (last day)'),
            h('input', { type: 'date', value: d.endDate, onchange: (e) => { d.endDate = e.target.value; } }))),
        h('p', { class: 'muted small', style: { marginTop: '-4px' } }, 'Leave blank to start now or keep it up until you remove it.'),
        h('div', { class: 'field' }, h('label', null, 'Show on'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: allFacilities, onchange: (e) => { d.facilityIds = e.target.checked ? 'all' : []; render(); } }), h('b', null, 'All facilities')),
          h('div', { class: 'row' }, facChecks)),
        h('div', { class: 'row' },
          h('div', { class: 'field', style: { flex: 1 } }, h('label', null, 'Seconds on screen'),
            h('input', { type: 'number', min: 5, max: 3600, value: d.seconds, onchange: (e) => { d.seconds = Math.max(5, Math.min(3600, Number(e.target.value) || 20)); } })),
          h('div', { class: 'field', style: { flex: 1.4 } }, h('label', null, 'Sizing'),
            h('select', { onchange: (e) => { d.fit = e.target.value; redraw(); } },
              h('option', { value: 'contain', selected: d.fit !== 'cover' }, 'Show whole flier'),
              h('option', { value: 'cover', selected: d.fit === 'cover' }, 'Fill screen (may crop)'))),
          h('div', { class: 'field' }, h('label', null, 'Border'),
            h('input', { type: 'color', value: d.background || '#000000', oninput: (e) => { d.background = e.target.value; redraw(); } }))),
        h('div', { class: 'row', style: { marginTop: '6px' } },
          h('button', { class: 'btn primary', onclick: save }, d.id ? 'Save flier' : 'Add flier'),
          h('button', { class: 'btn', onclick: () => { S.flierDraft = null; render(); } }, 'Cancel'))),
      h('div', { style: { flex: 1, minWidth: '320px' } }, h('h3', { style: { marginTop: 0 } }, 'Preview'), previewHost));
    requestAnimationFrame(redraw);
    return form;
  }

  // Shrinks an image to fit maxW x maxH, then uploads it. PNG stays PNG (keeps transparency).
  function uploadImage(file, maxW, maxH) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const g = c.getContext('2d');
        const png = file.type === 'image/png';
        if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        const dataUrl = png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.9);
        api('POST', '/api/uploads', { dataUrl }).then(resolve, reject);
      };
      img.onerror = () => reject(new Error('That file is not an image the browser can read. Use PNG or JPG.'));
      img.src = URL.createObjectURL(file);
    });
  }

  // =====================================================================
  // DATA
  // =====================================================================
  function renderData() {
    const d = S.state.data;
    const facCounts = S.state.facilities.map((f) => [f.code, S.jobs.filter((j) => j.facilities.includes(f.code)).length]);
    const page = h('div', { class: 'page' },
      h('h2', null, 'Job data'),
      h('div', { class: 'cards' },
        h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Source'), h('div', { style: { fontWeight: 600 } }, d.source)),
        h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Open jobs'), h('div', { class: 'big' }, d.jobCount)),
        h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Last refresh'), h('div', { style: { fontWeight: 600 } }, d.lastRefresh ? new Date(d.lastRefresh).toLocaleTimeString() : 'never')),
        d.lastError && h('div', { class: 'card', style: { borderColor: 'var(--bad)' } }, h('div', { class: 'muted small' }, 'Last error'), h('div', null, d.lastError.message))),
      h('div', { class: 'row', style: { marginBottom: '14px' } },
        h('button', { class: 'btn primary', onclick: () => act(() => api('POST', '/api/data/refresh').then(scheduleRefresh), 'Data refreshed') }, 'Refresh now'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.state.settings.simulateChanges, onchange: (e) => act(() => api('PUT', '/api/settings', { simulateChanges: e.target.checked }).then(scheduleRefresh)) }),
          'Simulate job changes on each refresh (sample data only: completes a few jobs and adds new ones)')),
      h('p', { class: 'muted' }, 'This is fake sample data with the same columns as the Control orders export. The SharePoint/Control connector will replace it; screens will not need changes.'),
      h('h3', null, 'Open jobs by facility'),
      h('div', { class: 'row' }, facCounts.map(([c, n]) => h('span', { class: 'pill' }, `${c}: ${n}`))),
      h('h3', null, 'First 40 jobs by due date'),
      h('table', { class: 'grid' },
        h('thead', null, h('tr', null, ['Order', 'Customer', 'Facility', 'Station', 'Due', 'Rush'].map((c) => h('th', null, c)))),
        h('tbody', null, S.jobs.slice().sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')).slice(0, 40).map((j) =>
          h('tr', null, h('td', null, j.orderNumber), h('td', null, j.company), h('td', null, j.facilityRaw), h('td', null, j.station),
            h('td', null, j.dueDate ? new Date(j.dueDate).toLocaleDateString() : '—'), h('td', null, j.rush ? 'Yes' : ''))))));
    main.appendChild(page);
  }

  // =====================================================================
  // SETTINGS (branding)
  // =====================================================================
  function renderSettings() {
    const b = S.state.settings.branding || {};
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml', hidden: true, onchange: (e) => uploadLogo(e.target.files[0]) });
    const previewHost = h('div', { class: 'ann-preview' });
    const page = h('div', { class: 'page' },
      h('h2', null, 'Settings'),
      h('h3', null, 'Company logo'),
      h('p', { class: 'muted' }, 'Shown in this console and in the header of every TV screen (turn it off per header in the Screen Designer). A PNG or SVG with a transparent background looks best on the dark TV screens.'),
      h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '28px' } },
        h('div', { style: { width: '380px' } },
          h('div', { class: 'logo-box' }, b.logo ? h('img', { src: b.logo, alt: 'Current logo' }) : h('span', { class: 'muted' }, 'No logo yet')),
          h('div', { class: 'row', style: { margin: '10px 0 16px' } },
            h('button', { class: 'btn primary', onclick: () => fileInput.click() }, b.logo ? 'Replace logo' : 'Upload logo'),
            b.logo && h('button', { class: 'btn danger', onclick: () => {
              if (window.confirm('Remove the logo from the console and all TVs?')) act(() => api('PUT', '/api/settings', { branding: { logo: null } }).then(scheduleRefresh), 'Logo removed');
            } }, 'Remove'),
            fileInput),
          b.logo && h('label', { class: 'check', style: { marginBottom: '12px' } },
            h('input', { type: 'checkbox', checked: !!b.logoPlate, onchange: (e) => act(() => api('PUT', '/api/settings', { branding: { logoPlate: e.target.checked } }).then(scheduleRefresh), 'Saved') }),
            'Show the logo on a white background on TVs (use this if the logo has dark colors)'),
          h('div', { class: 'field' }, h('label', null, 'Company name (used when there is no logo, and as the logo description)'),
            h('input', { type: 'text', value: b.companyName || '', onchange: (e) => act(() => api('PUT', '/api/settings', { branding: { companyName: e.target.value } }).then(scheduleRefresh), 'Saved') }))),
        h('div', { style: { flex: 1, minWidth: '360px' } }, h('h3', { style: { marginTop: 0 } }, 'How it looks on a TV'), previewHost)),
      passwordSection());
    main.appendChild(page);
    requestAnimationFrame(() => {
      const fac = facById(S.facilityId) || S.state.facilities[0];
      mountPreview(previewHost, screenById(S.state.screens[0]?.id), { jobs: S.jobs, facility: fac, tv: { station: 'all' }, announcement: null, branding: b, previewKey: ':settings' });
    });
  }

  // Set, change or remove the admin password.
  function passwordSection() {
    const set = !!S.state.passwordSet;
    const local = !!(S.auth && S.auth.local);
    const field = (label, autocomplete) => {
      const input = h('input', { type: 'password', autocomplete });
      return { input, el: h('div', { class: 'field' }, h('label', null, label), input) };
    };
    const cur = field('Current password', 'current-password');
    const pw1 = field(set ? 'New password' : 'Password (at least 6 characters)', 'new-password');
    const pw2 = field('Type it again', 'new-password');
    const needCurrent = set && !local;
    const save = async () => {
      if (pw1.input.value.length < 6) return toast('Use at least 6 characters', true);
      if (pw1.input.value !== pw2.input.value) return toast("The two passwords don't match", true);
      const r = await act(() => api('PUT', '/api/auth/password', { newPassword: pw1.input.value, currentPassword: cur.input.value }),
        set ? 'Password changed. Everyone else has to sign in again.' : 'Password set. Other computers now have to sign in.');
      if (r) { await loadState(); render(); }
    };
    const remove = async () => {
      if (!window.confirm('Remove the admin password? Anyone on the network will be able to change the TVs again.')) return;
      const r = await act(() => api('PUT', '/api/auth/password', { remove: true, currentPassword: cur.input.value }), 'Password removed');
      if (r) { await loadState(); render(); }
    };
    return h('div', { class: 'pw-section' },
      h('h3', null, 'Admin password'),
      set
        ? h('p', { class: 'pw-status ok' }, '🔒 Password is on. Other computers must sign in to use this console. The TVs never need it.')
        : h('p', { class: 'pw-status warn' }, '⚠ No password. Anyone on the network who knows this address can change the TVs.'),
      h('p', { class: 'muted small' }, 'The PC that runs the TV Display Manager never asks for the password, so you can always get back in from there. Signed-in browsers stay signed in for 30 days.'),
      h('div', { class: 'pw-form' },
        needCurrent ? cur.el : null, pw1.el, pw2.el,
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: save }, set ? 'Change password' : 'Set password'),
          set ? h('button', { class: 'btn danger', onclick: remove }, 'Remove password') : null)));
  }

  // Keeps transparency: PNG for images, SVG files as they are.
  function readLogo(file) {
    return new Promise((resolve, reject) => {
      if (file.type === 'image/svg+xml') {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Could not read that file.'));
        r.readAsDataURL(file);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1200 / img.naturalWidth, 600 / img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => reject(new Error('That file is not an image the browser can read.'));
      img.src = URL.createObjectURL(file);
    });
  }

  async function uploadLogo(file) {
    if (!file) return;
    const logo = await act(() => readLogo(file));
    if (!logo) return;
    await act(() => api('PUT', '/api/settings', { branding: { logo } }), 'Logo uploaded. TVs update now.');
    scheduleRefresh();
  }

  // =====================================================================
  // BIRTHDAYS & ANNIVERSARIES: one pasted list per month
  // =====================================================================
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function renderBirthdays() {
    const now = new Date();
    const curMonth = now.getMonth() + 1;
    if (!S.bd) {
      const saved = S.state.celebrations || {};
      const months = {};
      for (let i = 1; i <= 12; i++) months[i] = saved[i] || '';
      S.bd = {
        months,
        settings: { autoShow: true, showAnniversaries: true, seconds: 20, ...(S.state.settings.birthdays || {}) },
        dirty: false,
        previewMonth: curMonth,
        previewKind: 'birthday',
        previewFacilityCode: facById(S.facilityId)?.code || S.state.facilities[0]?.code || 'P1',
      };
    }
    const bd = S.bd;

    // Marks unsaved changes without redrawing the page (keeps the cursor where you're typing).
    const changed = () => {
      bd.dirty = true;
      const ind = main.querySelector('.bd-dirty');
      if (ind) ind.hidden = false;
      main.querySelectorAll('.bd-save, .bd-discard').forEach((btn) => { btn.disabled = false; });
      drawPreview();
    };

    // Summary under each box: counts, plus anything that needs a look.
    function summary(month) {
      const { entries, skipped } = TVWidgets.parseCelebrations(bd.months[month]);
      const nB = entries.filter((e) => e.kind === 'birthday').length;
      const nA = entries.length - nB;
      const wrongMonth = entries.filter((e) => e.month && e.month !== month).length;
      const out = [];
      if (!entries.length && !skipped.length) out.push(h('span', { class: 'muted' }, 'Empty'));
      else out.push(h('span', null, `🎂 ${nB} birthday${nB === 1 ? '' : 's'} · ⭐ ${nA} anniversar${nA === 1 ? 'y' : 'ies'}`));
      if (wrongMonth) out.push(h('div', { class: 'bd-warn' }, `${wrongMonth} date${wrongMonth === 1 ? ' is' : 's are'} in a different month. Everyone in this box shows in ${MONTH_NAMES[month - 1]}.`));
      if (skipped.length) out.push(h('div', { class: 'bd-warn' }, `Couldn't read ${skipped.length} line${skipped.length === 1 ? '' : 's'} (not shown): ${skipped.slice(0, 2).join(' | ')}${skipped.length > 2 ? ' …' : ''}`));
      return out;
    }

    const cards = MONTH_NAMES.map((name, i) => {
      const month = i + 1;
      const sum = h('div', { class: 'bd-sum' }, summary(month));
      const ta = h('textarea', {
        class: 'bd-month-text', spellcheck: false,
        placeholder: month === curMonth ? 'Paste this month\'s list here, e.g.\nTristan Brown – 1 Year Anniversary – 12/01\nMary Broeckelman – Birthday – 12/01' : 'Paste the list here',
        oninput: (e) => {
          bd.months[month] = e.target.value;
          sum.innerHTML = '';
          sum.append(...summary(month));
          const clr = e.target.parentNode.querySelector('.bd-clear');
          if (clr) clr.disabled = !e.target.value;
          if (bd.previewMonth !== month) { bd.previewMonth = month; syncPreviewMonth(); }
          changed();
        },
        onfocus: () => { if (bd.previewMonth !== month) { bd.previewMonth = month; syncPreviewMonth(); drawPreview(); } },
      }, bd.months[month]);
      return h('div', { class: 'bd-month' + (month === curMonth ? ' current' : '') },
        h('div', { class: 'bd-month-head' },
          h('b', null, name),
          month === curMonth ? h('span', { class: 'pill online' }, 'Showing now') : null,
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small bd-clear', title: `Empty the ${name} box`, disabled: !bd.months[month], onclick: () => {
            if (!window.confirm(`Clear the ${name} list?`)) return;
            bd.months[month] = ''; bd.dirty = true; render();
          } }, 'Clear')),
        ta, sum);
    });

    const save = async () => {
      const r = await act(() => api('PUT', '/api/celebrations', { months: bd.months, settings: bd.settings }), 'Saved. TVs update now.');
      if (r) {
        const keep = { previewMonth: bd.previewMonth, previewKind: bd.previewKind, previewFacilityCode: bd.previewFacilityCode };
        await loadState();
        S.bd = null; render(); Object.assign(S.bd, keep); render();
      }
    };

    // Preview: the slide as a TV shows it in the chosen month.
    const previewHost = h('div', { class: 'ann-preview' });
    const monthSel = h('select', { class: 'btn small', onchange: (e) => { bd.previewMonth = +e.target.value; drawPreview(); } },
      MONTH_NAMES.map((m, i) => h('option', { value: i + 1, selected: bd.previewMonth === i + 1 }, m)));
    function syncPreviewMonth() { monthSel.value = String(bd.previewMonth); }
    let bdView = null;
    function drawPreview() {
      if (bdView) bdView.destroy();
      const fac = S.state.facilities.find((f) => f.code === bd.previewFacilityCode) || S.state.facilities[0];
      // The real date this month; another month previews as if it were the 1st.
      const when = bd.previewMonth === curMonth ? now : new Date(now.getFullYear() + (bd.previewMonth < curMonth ? 1 : 0), bd.previewMonth - 1, 1);
      bdView = mountPreview(previewHost, TVWidgets.birthdayItem(bd.settings, bd.previewKind).screen,
        { jobs: [], celebrations: bd.months, now: when, facility: fac, tv: { station: 'all' }, previewKey: ':bd' });
    }

    const settingsCol = h('div', { class: 'bd-side' },
      h('h3', { style: { marginTop: 0 } }, 'Slides on the TVs'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: bd.settings.autoShow !== false, onchange: (e) => { bd.settings.autoShow = e.target.checked; changed(); } }),
        'Show a Birthdays slide'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: bd.settings.showAnniversaries !== false, onchange: (e) => { bd.settings.showAnniversaries = e.target.checked; changed(); } }),
        'Show a Work Anniversaries slide'),
      h('div', { class: 'field', style: { maxWidth: '220px', marginTop: '8px' } }, h('label', null, 'Seconds on screen (each slide)'),
        h('input', { type: 'number', min: 5, max: 3600, value: bd.settings.seconds, onchange: (e) => { bd.settings.seconds = Math.max(5, Math.min(3600, Number(e.target.value) || 20)); changed(); } })),
      h('p', { class: 'muted small' }, 'On the day itself, a big "Happy Birthday" or "Happy Work Anniversary" banner appears at the top. A slide is skipped when its month has nobody on it.'),
      h('div', { class: 'row', style: { margin: '6px 0 8px', flexWrap: 'wrap' } },
        h('span', { class: 'muted small' }, 'Preview'),
        h('select', { class: 'btn small bd-preview-kind', onchange: (e) => { bd.previewKind = e.target.value; drawPreview(); } },
          h('option', { value: 'birthday', selected: bd.previewKind !== 'anniversary' }, 'Birthdays'),
          h('option', { value: 'anniversary', selected: bd.previewKind === 'anniversary' }, 'Anniversaries')),
        monthSel,
        h('span', { class: 'muted small' }, 'on a'),
        h('select', { class: 'btn small', onchange: (e) => { bd.previewFacilityCode = e.target.value; drawPreview(); } },
          S.state.facilities.map((f) => h('option', { value: f.code, selected: f.code === bd.previewFacilityCode }, f.code))),
        h('span', { class: 'muted small' }, 'TV')),
      previewHost);

    const page = h('div', { class: 'page' },
      h('div', { class: 'row' },
        h('h2', { style: { margin: 0 } }, 'Birthdays & Anniversaries'),
        h('span', { class: 'dirty bd-dirty', hidden: !bd.dirty }, '● Unsaved changes'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn bd-discard', disabled: !bd.dirty, onclick: () => { S.bd = null; render(); } }, 'Discard'),
        h('button', { class: 'btn primary bd-save', disabled: !bd.dirty, onclick: save }, 'Save')),
      h('p', { class: 'muted' }, `Paste each month's list into its box, one person per line, like "Tristan Brown – 1 Year Anniversary – 12/01" or "Mary Broeckelman – Birthday – 12/01". `
        + `Lines with "Anniversary" go on the anniversary slide; the rest go on the birthday slide. The TVs show only the current month's box: ${MONTH_NAMES[curMonth - 1]}'s list runs through the end of ${MONTH_NAMES[curMonth - 1]}, then ${MONTH_NAMES[curMonth % 12]}'s takes over. `
        + 'Everyone shows on every facility\'s TVs unless a line ends with a facility code (– P2).'),
      h('div', { class: 'bd-layout' }, h('div', { class: 'bd-months' }, cards), settingsCol));
    main.appendChild(page);
    requestAnimationFrame(drawPreview);
  }

  window.addEventListener('beforeunload', (e) => { if (S.dirty || (S.bd && S.bd.dirty)) { e.preventDefault(); e.returnValue = ''; } });
  (async () => {
    S.auth = await fetch('/api/auth').then((r) => r.json()).catch(() => ({ signedIn: true }));
    if (!S.auth.signedIn) { showSignIn(); return; }
    await loadState();
    await loadJobs();
    render();
    connectWs();
  })();
})();
