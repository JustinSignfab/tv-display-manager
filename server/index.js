const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const store = require('./store');
const data = require('./data');
const auth = require('./auth');

const PORT = Number(process.env.PORT || 8080);
const REFRESH_SECONDS = Number(process.env.TVDM_REFRESH_SECONDS || 60);
const ONLINE_WINDOW_MS = 45_000;

store.load();
const db = () => store.get();

const app = express();
app.use(express.json({ limit: '20mb' })); // floor plans arrive as data URLs
// Admin password: every /api route needs a signed-in admin once a password is set
// (see server/auth.js). The TVs don't use /api, so they are not affected.
app.use('/api', auth.requireAdmin);
auth.routes(app);
// "no-cache" makes browsers (TV browsers especially) check for newer page files every
// time they load, so a TV always picks up an update when it reloads.
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
// Uploaded images (fliers, image widgets). Names are random and never reused, so TVs can cache them.
const UPLOAD_DIR = path.join(store.DATA_DIR, 'uploads');
require('fs').mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));
app.get('/', (_req, res) => res.redirect('/admin/'));

// Plain connection check for TVs: no JavaScript needed. Open http://SERVER:8080/check on the TV.
// The version this server process started with. If the files on disk are newer
// (an update was extracted while it ran), the launcher and admin console notice.
const APP_VERSION = (() => {
  try { return require('fs').readFileSync(path.join(__dirname, '..', 'version.txt'), 'utf8').trim(); } catch { return 'unknown'; }
})();
app.get('/api/version', (_req, res) => res.type('text').send(APP_VERSION));

app.get('/check', (req, res) => {
  const ua = String(req.headers['user-agent'] || 'unknown').replace(/[<>&"]/g, '');
  res.type('html').send(`<!DOCTYPE html><html><body style="background:#0b1118;color:#eef3f8;font:28px Arial,sans-serif;padding:40px">
<h1 style="color:#5fd38d">Connected to the TV Display Manager server</h1>
<p>Server time: ${new Date().toLocaleString()}</p>
<p>This TV can reach the server. Next, open <b>/player/</b> at the same address.</p>
<p style="font-size:20px;color:#9fb2c6">Browser: ${ua}</p></body></html>`);
});

// ---------- live connections ----------
const players = new Map(); // deviceId -> ws
const admins = new Set();
const pairingCodes = new Map(); // code -> deviceId
const deviceCodes = new Map(); // deviceId -> code

// Bumped on every settings change. Each TV reports the revision it has in its heartbeat,
// so a TV that missed a push (Wi-Fi blip, TV asleep) gets caught up within 15 seconds.
let configRev = Date.now();
// Limits automatic reloads (after an update) to one per TV every few minutes, so a TV
// that somehow keeps old files can't get stuck reloading.
const lastAutoReload = new Map(); // deviceId -> time
const AUTO_RELOAD_GAP_MS = 5 * 60 * 1000;

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function tvView(tv) {
  const online = players.has(tv.deviceId) && Date.now() - (tv.lastSeen || 0) < ONLINE_WINDOW_MS;
  return { ...tv, online };
}

function notifyAdmins() {
  for (const ws of admins) send(ws, { type: 'changed' });
}

function configFor(tv) {
  const d = db();
  return {
    type: 'config',
    rev: configRev,
    tv: tvView(tv),
    facility: d.facilities.find((f) => f.id === tv.facilityId) || null,
    screen: d.screens.find((s) => s.id === tv.screenId) || null,
    // Slideshow: every screen on this TV, in order, with how long each shows.
    screens: (tv.playlist || [])
      .map((p) => ({ screen: d.screens.find((s) => s.id === p.screenId) || null, seconds: p.seconds }))
      .filter((p) => p.screen),
    branding: d.settings.branding || null,
    announcement: d.announcement,
    // Fliers for this TV's facility. The TV checks the dates itself, so a flier
    // starts and stops on time even if the network is down.
    fliers: (d.fliers || []).filter((f) => f.enabled !== false && flierAppliesTo(f, tv)),
    // All 12 month boxes; the TV shows the current month's, so a new month starts on time even offline.
    celebrations: d.celebrations,
    birthdaySettings: d.settings.birthdays,
  };
}

function flierAppliesTo(f, tv) {
  return f.facilityIds === 'all' || (Array.isArray(f.facilityIds) && f.facilityIds.includes(tv.facilityId));
}

function pushConfig(tv) {
  configRev++;
  send(players.get(tv.deviceId), configFor(tv));
}

function pushConfigAll() {
  configRev++;
  for (const tv of db().tvs) if (tv.deviceId) send(players.get(tv.deviceId), configFor(tv));
}

// Tells a TV to reload its page when it is running older display files than the server
// (e.g. right after an update). TVs from before this check send no version at all.
function reloadIfOutdated(ws, deviceId, version) {
  if (version === APP_VERSION) return false;
  const last = lastAutoReload.get(deviceId) || 0;
  if (Date.now() - last < AUTO_RELOAD_GAP_MS) return false;
  lastAutoReload.set(deviceId, Date.now());
  send(ws, { type: 'command', command: 'reload' });
  return true;
}

function broadcastData() {
  const msg = { type: 'data', ...data.snapshot() };
  for (const ws of players.values()) send(ws, msg);
  notifyAdmins();
}

function issuePairingCode(deviceId) {
  if (deviceCodes.has(deviceId)) return deviceCodes.get(deviceId);
  let code;
  do {
    code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  } while (pairingCodes.has(code));
  pairingCodes.set(code, deviceId);
  deviceCodes.set(deviceId, code);
  return code;
}

function onPlayerMessage(ws, msg) {
  const deviceId = String(msg.deviceId || '').slice(0, 64);
  if (!deviceId) return;
  if (msg.type === 'hello' || msg.type === 'heartbeat') {
    const prev = players.get(deviceId);
    if (prev && prev !== ws) { try { prev.terminate(); } catch { /* already gone */ } }
    players.set(deviceId, ws);
    ws.deviceId = deviceId;
    ws.isAlive = true;
    if (reloadIfOutdated(ws, deviceId, msg.version)) return;
    const tv = db().tvs.find((t) => t.deviceId === deviceId);
    if (!tv) {
      send(ws, { type: 'pair', code: issuePairingCode(deviceId) });
      return;
    }
    const wasOnline = tvView(tv).online;
    tv.lastSeen = Date.now();
    if (msg.info) tv.device = { ...msg.info, ip: ws.ip, version: typeof msg.version === 'string' ? msg.version.slice(0, 20) : null };
    store.save();
    const snap = data.snapshot();
    if (msg.type === 'hello') {
      send(ws, configFor(tv));
      send(ws, { type: 'data', ...snap });
    } else {
      // Catch the TV up if it missed a change, then confirm the connection is alive.
      if (msg.rev !== configRev) send(ws, configFor(tv));
      if (msg.dataRev !== snap.lastRefresh) send(ws, { type: 'data', ...snap });
      send(ws, { type: 'ack' });
    }
    if (!wasOnline || msg.type === 'hello') notifyAdmins();
  }
}

// ---------- REST API ----------
app.get('/api/state', (_req, res) => {
  const d = db();
  const snap = data.snapshot();
  res.json({
    version: APP_VERSION,
    facilities: d.facilities,
    tvs: d.tvs.map(tvView),
    screens: d.screens,
    announcement: d.announcement,
    fliers: d.fliers || [],
    celebrations: d.celebrations,
    settings: publicSettings(d.settings),
    passwordSet: auth.passwordSet(),
    data: { source: snap.source, lastRefresh: snap.lastRefresh, lastError: snap.lastError, jobCount: snap.jobs.length },
    waitingToPair: pairingCodes.size,
  });
});

app.get('/api/jobs', (_req, res) => res.json(data.snapshot()));

app.put('/api/facilities/:id', (req, res) => {
  const fac = db().facilities.find((f) => f.id === req.params.id);
  if (!fac) return res.status(404).json({ error: 'Facility not found' });
  const { name, floorPlan } = req.body;
  if (typeof name === 'string') fac.name = name.slice(0, 80);
  if (floorPlan === null || (typeof floorPlan === 'string' && floorPlan.startsWith('data:image/'))) fac.floorPlan = floorPlan;
  store.save();
  notifyAdmins();
  pushConfigAll();
  res.json(fac);
});

const TV_FIELDS = ['name', 'facilityId', 'x', 'y', 'screenId', 'station', 'notes', 'orientation'];
const MIN_SECONDS = 5;
const MAX_SECONDS = 3600;
function applyTvFields(tv, body) {
  if (Array.isArray(body.playlist)) {
    const ids = new Set(db().screens.map((s) => s.id));
    tv.playlist = body.playlist
      .filter((p) => p && ids.has(p.screenId))
      .slice(0, 20)
      .map((p) => ({ screenId: p.screenId, seconds: Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(Number(p.seconds) || 30))) }));
    tv.screenId = tv.playlist[0] ? tv.playlist[0].screenId : null;
  } else if (body.screenId !== undefined) {
    // Setting a single screen replaces the slideshow with just that screen.
    tv.playlist = body.screenId ? [{ screenId: String(body.screenId), seconds: 30 }] : [];
  }
  for (const k of TV_FIELDS) {
    if (body[k] === undefined) continue;
    if (k === 'x' || k === 'y') tv[k] = body[k] === null ? null : Math.max(0, Math.min(100, Number(body[k])));
    else tv[k] = body[k] === null ? null : String(body[k]).slice(0, 200);
  }
}

app.post('/api/tvs', (req, res) => {
  const d = db();
  const tv = {
    id: store.newId('tv'),
    name: `TV ${d.tvs.length + 1}`,
    facilityId: d.facilities[0]?.id || null,
    x: null, y: null,
    screenId: d.screens[0]?.id || null,
    playlist: d.screens[0] ? [{ screenId: d.screens[0].id, seconds: 30 }] : [],
    station: 'all',
    notes: '',
    orientation: 'landscape',
    deviceId: null,
    lastSeen: null,
    createdAt: new Date().toISOString(),
  };
  applyTvFields(tv, req.body || {});
  d.tvs.push(tv);
  store.save();
  notifyAdmins();
  res.status(201).json(tvView(tv));
});

app.put('/api/tvs/:id', (req, res) => {
  const tv = db().tvs.find((t) => t.id === req.params.id);
  if (!tv) return res.status(404).json({ error: 'TV not found' });
  applyTvFields(tv, req.body || {});
  store.save();
  notifyAdmins();
  if (tv.deviceId) pushConfig(tv);
  res.json(tvView(tv));
});

app.delete('/api/tvs/:id', (req, res) => {
  const d = db();
  const i = d.tvs.findIndex((t) => t.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'TV not found' });
  const [tv] = d.tvs.splice(i, 1);
  store.save();
  if (tv.deviceId) send(players.get(tv.deviceId), { type: 'unpaired' });
  notifyAdmins();
  res.json({ ok: true });
});

app.post('/api/tvs/:id/pair', (req, res) => {
  const d = db();
  const tv = d.tvs.find((t) => t.id === req.params.id);
  if (!tv) return res.status(404).json({ error: 'TV not found' });
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const deviceId = pairingCodes.get(code);
  if (!deviceId) return res.status(400).json({ error: 'That code is not showing on any TV. Check the code on the screen and try again.' });
  // A device can belong to only one TV record.
  for (const other of d.tvs) if (other.deviceId === deviceId) other.deviceId = null;
  tv.deviceId = deviceId;
  tv.lastSeen = Date.now();
  pairingCodes.delete(code);
  deviceCodes.delete(deviceId);
  store.save();
  pushConfig(tv);
  send(players.get(deviceId), { type: 'data', ...data.snapshot() });
  notifyAdmins();
  res.json(tvView(tv));
});

app.post('/api/tvs/:id/unpair', (req, res) => {
  const tv = db().tvs.find((t) => t.id === req.params.id);
  if (!tv) return res.status(404).json({ error: 'TV not found' });
  const deviceId = tv.deviceId;
  tv.deviceId = null;
  store.save();
  if (deviceId) send(players.get(deviceId), { type: 'unpaired' });
  notifyAdmins();
  res.json(tvView(tv));
});

app.post('/api/tvs/:id/command', (req, res) => {
  const tv = db().tvs.find((t) => t.id === req.params.id);
  if (!tv) return res.status(404).json({ error: 'TV not found' });
  const command = req.body?.command;
  if (!['reload', 'identify'].includes(command)) return res.status(400).json({ error: 'Unknown command' });
  const ws = players.get(tv.deviceId);
  if (!ws) return res.status(409).json({ error: 'This TV is offline.' });
  send(ws, { type: 'command', command });
  res.json({ ok: true });
});

// Reloads every connected TV (the "Reload all TVs" button).
app.post('/api/tvs/reload-all', (_req, res) => {
  let count = 0;
  for (const tv of db().tvs) {
    const ws = tv.deviceId && players.get(tv.deviceId);
    if (ws && ws.readyState === 1) { send(ws, { type: 'command', command: 'reload' }); count++; }
  }
  res.json({ ok: true, count });
});

function usesScreen(tv, screenId) {
  return tv.screenId === screenId || (tv.playlist || []).some((p) => p.screenId === screenId);
}

function cleanScreen(body, existing = {}) {
  const widgets = Array.isArray(body.widgets) ? body.widgets : existing.widgets || [];
  return {
    ...existing,
    name: String(body.name ?? existing.name ?? 'Untitled screen').slice(0, 80),
    orientation: body.orientation === 'portrait' ? 'portrait' : 'landscape',
    widgets: widgets.slice(0, 40).map((w) => ({
      id: String(w.id || store.newId('w')),
      type: String(w.type),
      x: clampInt(w.x, 0, 11), y: clampInt(w.y, 0, 11),
      w: clampInt(w.w, 1, 12), h: clampInt(w.h, 1, 12),
      config: typeof w.config === 'object' && w.config ? w.config : {},
    })),
  };
}
function clampInt(v, lo, hi) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo;
}

app.post('/api/screens', (req, res) => {
  const screen = { id: store.newId('scr'), ...cleanScreen(req.body || {}) };
  db().screens.push(screen);
  store.save();
  notifyAdmins();
  res.status(201).json(screen);
});

app.put('/api/screens/:id', (req, res) => {
  const d = db();
  const i = d.screens.findIndex((s) => s.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Screen not found' });
  d.screens[i] = cleanScreen(req.body || {}, d.screens[i]);
  store.save();
  notifyAdmins();
  for (const tv of d.tvs) if (usesScreen(tv, d.screens[i].id)) pushConfig(tv);
  res.json(d.screens[i]);
});

app.delete('/api/screens/:id', (req, res) => {
  const d = db();
  const inUse = d.tvs.filter((t) => usesScreen(t, req.params.id));
  if (inUse.length) return res.status(409).json({ error: `This screen is assigned to ${inUse.length} TV(s). Assign them another screen first.` });
  d.screens = d.screens.filter((s) => s.id !== req.params.id);
  store.save();
  notifyAdmins();
  res.json({ ok: true });
});

// ---------- image uploads ----------
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
app.post('/api/uploads', (req, res) => {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.dataUrl || ''));
  if (!m) return res.status(400).json({ error: 'Upload a PNG, JPG or WebP image.' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 8 * 1024 * 1024) return res.status(413).json({ error: 'That image is too large (8 MB maximum).' });
  const name = `${crypto.randomBytes(8).toString('hex')}.${IMAGE_TYPES[m[1]]}`;
  require('fs').writeFileSync(path.join(UPLOAD_DIR, name), buf);
  res.status(201).json({ url: `/uploads/${name}` });
});

function deleteUpload(url) {
  const m = /^\/uploads\/([a-f0-9]{16}\.(?:png|jpg|webp))$/.exec(String(url || ''));
  if (m) require('fs').rm(path.join(UPLOAD_DIR, m[1]), { force: true }, () => {});
}

// ---------- event fliers ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function cleanFlier(body, existing = {}) {
  const d = db();
  const f = { ...existing };
  if (body.name !== undefined) f.name = String(body.name).slice(0, 80) || 'Flier';
  if (body.image !== undefined && /^\/uploads\/[a-f0-9]{16}\.(png|jpg|webp)$/.test(body.image)) f.image = body.image;
  if (body.fit !== undefined) f.fit = body.fit === 'cover' ? 'cover' : 'contain';
  if (body.background !== undefined) f.background = /^#[0-9a-fA-F]{6}$/.test(body.background) ? body.background : '#000000';
  if (body.seconds !== undefined) f.seconds = Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(Number(body.seconds) || 20)));
  if (body.startDate !== undefined) f.startDate = DATE_RE.test(body.startDate) ? body.startDate : null;
  if (body.endDate !== undefined) f.endDate = DATE_RE.test(body.endDate) ? body.endDate : null;
  if (body.enabled !== undefined) f.enabled = !!body.enabled;
  if (body.facilityIds !== undefined) {
    const ids = new Set(d.facilities.map((x) => x.id));
    f.facilityIds = body.facilityIds === 'all' ? 'all' : (Array.isArray(body.facilityIds) ? body.facilityIds.filter((id) => ids.has(id)) : 'all');
  }
  return f;
}

app.post('/api/fliers', (req, res) => {
  const f = cleanFlier(req.body || {}, {
    id: store.newId('fl'), name: 'Flier', fit: 'contain', background: '#000000', seconds: 20,
    startDate: null, endDate: null, facilityIds: 'all', enabled: true, createdAt: new Date().toISOString(),
  });
  if (!f.image) return res.status(400).json({ error: 'Upload the flier image first.' });
  db().fliers.push(f);
  store.save();
  pushConfigAll();
  notifyAdmins();
  res.status(201).json(f);
});

app.put('/api/fliers/:id', (req, res) => {
  const d = db();
  const i = d.fliers.findIndex((f) => f.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Flier not found' });
  const oldImage = d.fliers[i].image;
  d.fliers[i] = cleanFlier(req.body || {}, d.fliers[i]);
  if (oldImage !== d.fliers[i].image) deleteUpload(oldImage);
  store.save();
  pushConfigAll();
  notifyAdmins();
  res.json(d.fliers[i]);
});

app.delete('/api/fliers/:id', (req, res) => {
  const d = db();
  const f = d.fliers.find((x) => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: 'Flier not found' });
  d.fliers = d.fliers.filter((x) => x.id !== f.id);
  deleteUpload(f.image);
  store.save();
  pushConfigAll();
  notifyAdmins();
  res.json({ ok: true });
});

// ---------- birthdays & anniversaries ----------
// Saves the pasted text of each month's box ('1'..'12') plus the slide settings.
app.put('/api/celebrations', (req, res) => {
  const d = db();
  const months = req.body?.months;
  if (!months || typeof months !== 'object') return res.status(400).json({ error: 'Expected the month boxes.' });
  const clean = {};
  for (let i = 1; i <= 12; i++) clean[i] = String(months[i] ?? d.celebrations?.[i] ?? '').replace(/\r\n/g, '\n').slice(0, 20000);
  d.celebrations = clean;
  const s = req.body?.settings;
  if (s && typeof s === 'object') {
    const cur = d.settings.birthdays || {};
    d.settings.birthdays = {
      autoShow: s.autoShow !== undefined ? !!s.autoShow : cur.autoShow !== false,
      showAnniversaries: s.showAnniversaries !== undefined ? !!s.showAnniversaries : cur.showAnniversaries !== false,
      seconds: Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(Number(s.seconds ?? cur.seconds) || 20))),
    };
  }
  store.save();
  pushConfigAll();
  notifyAdmins();
  res.json({ celebrations: d.celebrations, settings: d.settings.birthdays });
});

app.put('/api/announcement', (req, res) => {
  const b = req.body || {};
  db().announcement = {
    active: !!b.active,
    message: String(b.message || '').slice(0, 500),
    level: ['info', 'warning', 'emergency'].includes(b.level) ? b.level : 'info',
    facilityId: b.facilityId || 'all',
  };
  store.save();
  pushConfigAll();
  notifyAdmins();
  res.json(db().announcement);
});

app.put('/api/settings', (req, res) => {
  const s = db().settings;
  if (typeof req.body?.simulateChanges === 'boolean') s.simulateChanges = req.body.simulateChanges;
  const b = req.body?.branding;
  if (b && typeof b === 'object') {
    s.branding = s.branding || { companyName: '', logo: null };
    if (typeof b.companyName === 'string') s.branding.companyName = b.companyName.slice(0, 80);
    if (typeof b.logoPlate === 'boolean') s.branding.logoPlate = b.logoPlate;
    if (b.logo === null || (typeof b.logo === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(b.logo) && b.logo.length < 3_000_000)) s.branding.logo = b.logo;
    pushConfigAll();
  }
  store.save();
  notifyAdmins();
  res.json(publicSettings(s));
});

// Settings without the password hash and signing secret.
function publicSettings(s) {
  const { adminAuth, ...rest } = s;
  return rest;
}

// Stops the server. Only accepted from this PC (the Start menu "Stop" shortcut), never from TVs.
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
app.post('/api/server/stop', (req, res) => {
  if (!LOCAL_ADDRESSES.has(req.socket.remoteAddress)) return res.status(403).json({ error: 'The server can only be stopped from the PC it runs on.' });
  res.json({ ok: true });
  console.log(`${new Date().toISOString()} Stopped from the Stop shortcut.`);
  store.saveNow();
  setTimeout(() => process.exit(0), 200);
});

app.post('/api/data/refresh', async (_req, res) => {
  if (db().settings.simulateChanges) data.sample.simulateChange();
  await data.refresh();
  broadcastData();
  res.json({ ok: true, ...data.snapshot(), jobs: undefined });
});

// ---------- startup ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  ws.ip = req.socket.remoteAddress;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const role = new URL(req.url, 'http://x').searchParams.get('role');
  if (role === 'admin') {
    // The admin live connection only says "something changed", but still needs a signed-in admin.
    if (!auth.allowed(req)) { ws.close(4401, 'Sign in required'); return; }
    admins.add(ws);
    ws.on('close', () => admins.delete(ws));
    return;
  }
  ws.on('message', (raw) => {
    try { onPlayerMessage(ws, JSON.parse(raw)); } catch { /* ignore bad messages */ }
  });
  ws.on('close', () => {
    if (ws.deviceId && players.get(ws.deviceId) === ws) {
      players.delete(ws.deviceId);
      const code = deviceCodes.get(ws.deviceId);
      if (code) { pairingCodes.delete(code); deviceCodes.delete(ws.deviceId); }
      notifyAdmins();
    }
  });
});

// Periodic data refresh, plus a sweep so admins see TVs drop offline.
setInterval(async () => {
  if (db().settings.simulateChanges) data.sample.simulateChange();
  await data.refresh();
  broadcastData();
}, REFRESH_SECONDS * 1000);
setInterval(notifyAdmins, 15_000);
// Drop connections that stopped answering (a TV that lost Wi-Fi or went to sleep), so
// the TV reconnects cleanly instead of the server pushing updates into a dead socket.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* closing */ }
  }
}, 30_000);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use.`);
    console.error('Either the TV Display Manager is already running in another window (close it first),');
    console.error('or another program uses this port. To use a different port, run for example:');
    console.error(process.platform === 'win32' ? '  set PORT=8091\n  npm start\n' : '  PORT=8091 npm start\n');
    process.exit(1);
  }
  throw err;
});
wss.on('error', () => { /* reported by the server error handler above */ });

data.refresh().then(() => {
  server.listen(PORT, () => {
    console.log(`${new Date().toISOString()} TV Display Manager running at http://localhost:${PORT}`);
    console.log(`  Admin console: http://localhost:${PORT}/admin/`);
    console.log(`  TV player:     http://localhost:${PORT}/player/`);
  });
});

process.on('SIGINT', () => { store.saveNow(); process.exit(0); });
process.on('SIGTERM', () => { store.saveNow(); process.exit(0); });
