/* TV player: pairs with the server, shows its assigned screen, and keeps the last
 * data on screen (with a "last updated" note) if the network drops. */
(function () {
  const LS = { device: 'tvdm.deviceId', config: 'tvdm.config', data: 'tvdm.data' };
  const HEARTBEAT_MS = 15000;
  // The server answers every heartbeat. If nothing arrives for this long, the connection
  // is dead even if the browser hasn't noticed (common after Wi-Fi drops or TV standby).
  const SILENT_LIMIT_MS = 50000;
  const CONNECT_TIMEOUT_MS = 10000;
  const VERSION = window.TVDM_VERSION || null;
  const STALE_AFTER_MS = 2 * 60 * 60 * 1000; // source data older than 2h

  const stage = document.getElementById('stage');
  const pairing = document.getElementById('pairing');
  const pairCode = document.getElementById('pair-code');
  const pairStatus = document.getElementById('pair-status');
  const identify = document.getElementById('identify');

  let deviceId = localStorage.getItem(LS.device);
  if (!deviceId) {
    deviceId = 'dev_' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now());
    localStorage.setItem(LS.device, deviceId);
  }

  let config = readJson(LS.config);
  let data = readJson(LS.data);
  let view = null;
  let viewKey = null;
  let ws = null;
  let connected = false;
  let retryMs = 1000;
  let lastMsgAt = Date.now();
  let retryTimer = null;

  function readJson(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function writeJson(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full */ } }

  function staleNote() {
    const last = data && data.lastRefresh ? new Date(data.lastRefresh) : null;
    const t = last ? last.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'unknown';
    if (!connected) return `Offline · showing data from ${t}`;
    if (last && Date.now() - last > STALE_AFTER_MS) return `Data last updated ${last.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
    return null;
  }

  function ctx() {
    return {
      jobs: (data && data.jobs) || [],
      tv: config && config.tv,
      facility: config && config.facility,
      announcement: config && config.announcement,
      branding: config && config.branding,
      celebrations: (config && config.celebrations) || null,
      stale: staleNote(),
    };
  }

  // The TV's slideshow: every assigned screen with its time. Older saved
  // configs only have a single screen.
  function playlist() {
    const base = config.screens && config.screens.length ? config.screens
      : config.screen ? [{ screen: config.screen, seconds: 30 }] : [];
    // Event fliers join the rotation only between their start and end dates.
    const fliers = (config.fliers || []).filter((f) => TVWidgets.flierActive(f)).map(TVWidgets.flierItem);
    // The birthday and work anniversary slides join only when this month's box has
    // someone for this TV's facility. Each has its own on/off switch.
    const bs = config.birthdaySettings || {};
    const code = config.facility && config.facility.code;
    const has = (kind) => code && TVWidgets.celebrationsFor(config.celebrations, code, null, kind).length > 0;
    const bdays = bs.autoShow !== false && has('birthday') ? [TVWidgets.birthdayItem(bs, 'birthday')] : [];
    const annivs = bs.showAnniversaries !== false && has('anniversary') ? [TVWidgets.birthdayItem(bs, 'anniversary')] : [];
    return base.concat(fliers, bdays, annivs);
  }

  // Load flier images ahead of time so they are cached if the network drops.
  function preloadFliers() {
    (config && config.fliers || []).forEach((f) => { if (f.image) { const i = new Image(); i.src = f.image; } });
  }

  function render({ dataOnly } = {}) {
    if (!config) return;
    pairing.hidden = true;
    const b = config.branding || {};
    // Today's date is part of the key so the slideshow is rebuilt at midnight (birthdays, fliers).
    const key = JSON.stringify([new Date().toDateString(), config.celebrations, playlist(), config.facility && config.facility.id, config.tv && config.tv.station, b.companyName, b.logoPlate, b.logo ? b.logo.length : 0]);
    if (!view || key !== viewKey) {
      // Keep the slideshow position when settings change, if that screen still exists.
      const start = view ? view.index : 0;
      if (view) view.destroy();
      view = TVWidgets.mountPlaylist(stage, playlist(), ctx(), { startIndex: start });
      viewKey = key;
    } else {
      view.update(ctx(), { widgetsOnly: dataOnly });
    }
  }

  function showPairing(code) {
    if (view) { view.destroy(); view = null; viewKey = null; }
    pairing.hidden = false;
    pairCode.textContent = code || '------';
    pairStatus.textContent = code ? 'Waiting to be paired…' : connected ? 'Requesting code…' : 'Connecting to server…';
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'pair':
        config = null;
        localStorage.removeItem(LS.config);
        showPairing(msg.code);
        break;
      case 'unpaired':
        config = null;
        localStorage.removeItem(LS.config);
        showPairing(null);
        send({ type: 'hello' }); // ask for a fresh pairing code
        break;
      case 'config':
        config = msg;
        writeJson(LS.config, config);
        preloadFliers();
        render();
        break;
      case 'data':
        data = { jobs: msg.jobs, lastRefresh: msg.lastRefresh };
        writeJson(LS.data, data);
        render({ dataOnly: true });
        break;
      case 'command':
        if (msg.command === 'reload') location.reload();
        if (msg.command === 'identify') {
          identify.textContent = (config && config.tv && config.tv.name) || 'This TV';
          identify.hidden = false;
          setTimeout(() => { identify.hidden = true; }, 10000);
        }
        break;
    }
  }

  function send(msg) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(Object.assign({}, msg, { deviceId: deviceId, version: VERSION }))); } catch (e) { /* closing */ }
    }
  }

  // Tells the server which settings and data this TV has, so it re-sends anything missed.
  function heartbeat() {
    send({ type: 'heartbeat', info: info(), rev: config ? config.rev : null, dataRev: data ? data.lastRefresh : null });
  }

  function info() {
    return { screen: `${screen.width}x${screen.height}`, viewport: `${innerWidth}x${innerHeight}`, ua: navigator.userAgent.slice(0, 160) };
  }

  function scheduleReconnect() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, retryMs);
    retryMs = Math.min(retryMs * 2, 30000); // back off up to 30s
  }

  // Drops the current socket without waiting for the browser to notice it is dead.
  function dropConnection() {
    const old = ws;
    ws = null;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try { old.close(); } catch (e) { /* already closed */ }
    }
    if (connected) {
      connected = false;
      if (config) render({ dataOnly: true }); else showPairing(null);
    }
    scheduleReconnect();
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let sock;
    try { sock = new WebSocket(`${proto}://${location.host}/ws?role=player`); } catch (e) { scheduleReconnect(); return; }
    ws = sock;
    // Some TV browsers leave a connection attempt hanging forever.
    const openTimer = setTimeout(() => { if (ws === sock && sock.readyState !== 1) dropConnection(); }, CONNECT_TIMEOUT_MS);
    sock.onopen = () => {
      clearTimeout(openTimer);
      connected = true;
      retryMs = 1000;
      lastMsgAt = Date.now();
      send({ type: 'hello', info: info() });
      if (!config) showPairing(null);
      else render({ dataOnly: true });
    };
    sock.onmessage = (e) => {
      lastMsgAt = Date.now();
      try { onMessage(JSON.parse(e.data)); } catch (err) { /* ignore */ }
    };
    sock.onclose = () => { clearTimeout(openTimer); if (ws === sock) dropConnection(); };
    sock.onerror = () => { if (ws === sock) dropConnection(); };
  }

  setInterval(() => {
    if (connected && Date.now() - lastMsgAt > SILENT_LIMIT_MS) { dropConnection(); return; }
    heartbeat();
  }, HEARTBEAT_MS);

  // When the TV wakes from standby or the page comes back to the front, check in right away.
  function reconnectNow() {
    if (connected) { heartbeat(); return; }
    if (ws && ws.readyState === 0) return; // already trying
    retryMs = 1000;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    connect();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnectNow(); });
  window.addEventListener('online', reconnectNow);

  // Once a minute, re-check flier dates so a flier starts or ends at midnight on its own.
  setInterval(() => { if (config) render({ dataOnly: true }); }, 60000);

  // Daily reload at ~3 am keeps long-running browsers healthy.
  setInterval(() => {
    const now = new Date();
    if (now.getHours() === 3 && now.getMinutes() === 0) location.reload();
  }, 60000);

  // The script is running, so hide the startup message.
  document.getElementById('boot').style.display = 'none';

  // Show cached screen right away, even before the server answers.
  if (config) render(); else showPairing(null);
  connect();
})();
