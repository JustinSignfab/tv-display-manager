// Simple JSON-file store. Small data set (facilities, TVs, screens), so a single
// file written atomically is plenty and keeps the app dependency-free.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { defaultScreens } = require('./defaults');

const DATA_DIR = process.env.TVDM_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const FACILITIES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'];

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function seed() {
  return {
    facilities: FACILITIES.map((code, i) => ({
      id: `fac_${code.toLowerCase()}`,
      code,
      name: `Facility ${code}`,
      floorPlan: null, // uploaded image (data URL)
      order: i,
    })),
    tvs: [],
    screens: defaultScreens(),
    announcement: { active: false, message: '', level: 'info', facilityId: 'all' },
    fliers: [], // event fliers shown full screen in TV slideshows between their dates
    // Birthdays & anniversaries: the list pasted into each month's box, keyed '1'..'12'.
    // The TVs show only the current month's box.
    celebrations: emptyMonths(),
    settings: { dataSource: 'sample', simulateChanges: true, branding: { companyName: '', logo: null }, birthdays: { autoShow: true, showAnniversaries: true, seconds: 20, range: 'month' } },
  };
}

let db = null;
let saveTimer = null;

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    migrate(db);
  } else {
    db = seed();
    saveNow();
  }
  return db;
}

function emptyMonths() {
  const m = {};
  for (let i = 1; i <= 12; i++) m[i] = '';
  return m;
}

// Earlier versions kept birthdays as one row per person; turn those into pasted-style lines.
function monthsFromOldList(list, facilities) {
  const m = emptyMonths();
  const sorted = list.slice().sort((a, b) => a.month - b.month || a.day - b.day);
  for (const b of sorted) {
    if (!(b.month >= 1 && b.month <= 12)) continue;
    const date = `${b.month}/${String(b.day).padStart(2, '0')}`;
    const what = b.kind === 'anniversary'
      ? (b.startYear ? `${new Date().getFullYear() - b.startYear} Year Anniversary` : 'Anniversary')
      : 'Birthday';
    const fac = facilities.find((f) => f.id === b.facilityId);
    m[b.month] += `${m[b.month] ? '\n' : ''}${b.name} – ${what} – ${date}${fac ? ` – ${fac.code}` : ''}`;
  }
  return m;
}

// Brings older saved data up to date.
function migrate(d) {
  d.settings = d.settings || {};
  if (!d.settings.branding) d.settings.branding = { companyName: '', logo: null };
  if (!Array.isArray(d.fliers)) d.fliers = [];
  if (!d.celebrations) d.celebrations = monthsFromOldList(d.birthdays || [], d.facilities || []);
  delete d.birthdays;
  if (!d.settings.birthdays) d.settings.birthdays = { autoShow: true, showAnniversaries: true, seconds: 20, range: 'month' };
  for (const tv of d.tvs || []) {
    if (!Array.isArray(tv.playlist)) tv.playlist = tv.screenId ? [{ screenId: tv.screenId, seconds: 30 }] : [];
  }
}

function saveNow() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

// Debounced save: heartbeats update lastSeen often; don't write on every one.
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}

function get() {
  return db || load();
}

module.exports = { load, get, save, saveNow, newId, FACILITIES, DATA_DIR };
