/* Widget renderer shared by the TV player and the Screen Designer preview.
 * Screens are drawn on a fixed virtual canvas (1920x1080, or 1080x1920 portrait)
 * on a 12 x 12 grid, then scaled to fit, so the preview matches the TV exactly. */
(function () {
  const GRID = 12;
  const GAP = 14;

  const WIDGET_TYPES = {
    header: { label: 'Header', defaults: { title: 'Title', facility: 'tv', showStation: false, showLogo: true }, size: [9, 1] },
    logo: { label: 'Logo', defaults: {}, size: [3, 1] },
    clock: { label: 'Clock', defaults: {}, size: [3, 1] },
    kpis: { label: 'KPI tiles', defaults: { facility: 'tv', station: 'all', tiles: ['wip', 'dueToday', 'pastDue', 'rush'], vertical: false }, size: [12, 2] },
    jobSchedule: { label: 'Job schedule', defaults: { title: 'Open jobs by due date', facility: 'tv', station: 'all', maxRows: 10, pageSeconds: 15 }, size: [12, 7] },
    pastDue: { label: 'Past due list', defaults: { title: 'Past due', facility: 'tv', station: 'all', maxRows: 10, pageSeconds: 15 }, size: [12, 7] },
    stationQueue: { label: 'Station queue', defaults: { title: 'Next up', facility: 'tv', station: 'tv', maxRows: 10, pageSeconds: 15 }, size: [8, 8] },
    text: { label: 'Text / message', defaults: { title: 'Notes', text: 'Your message here', big: false }, size: [4, 4] },
    ticker: { label: 'Scrolling ticker', defaults: { text: 'Scrolling message' }, size: [12, 1] },
    birthdays: { label: 'Birthdays / Anniversaries', defaults: { kind: 'birthday', facility: 'tv', perPage: 12, pageSeconds: 12 }, size: [12, 10] },
    image: { label: 'Image', defaults: { src: null, fit: 'contain', background: '#000000', fullBleed: false, title: '' }, size: [6, 6] },
  };

  const KPI_DEFS = {
    wip: { label: 'Open jobs', calc: (jobs) => jobs.length },
    dueToday: { label: 'Due today', calc: (jobs) => jobs.filter((j) => dayDiff(j.dueDate) === 0).length },
    pastDue: { label: 'Past due', calc: (jobs) => jobs.filter(isPastDue).length, tone: 'bad' },
    rush: { label: 'Rush', calc: (jobs) => jobs.filter((j) => j.rush).length, tone: 'warn' },
    onHold: { label: 'On hold', calc: (jobs) => jobs.filter((j) => j.onHold).length, tone: 'warn' },
    dueThisWeek: { label: 'Due in 7 days', calc: (jobs) => jobs.filter((j) => { const d = dayDiff(j.dueDate); return d !== null && d >= 0 && d <= 7; }).length },
  };

  // ---------- helpers ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function dayDiff(iso) {
    if (!iso) return null;
    return Math.round((startOfDay(iso) - startOfDay(new Date())) / 86400000);
  }
  function isPastDue(j) { const d = dayDiff(j.dueDate); return d !== null && d < 0; }
  function dueLabel(iso) {
    const d = dayDiff(iso);
    if (d === null) return '—';
    if (d === 0) return 'Today';
    if (d === 1) return 'Tomorrow';
    if (d < 0) return `${-d} day${d === -1 ? '' : 's'} late`;
    const dt = new Date(iso);
    return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
  }

  function resolveFilters(cfg, ctx) {
    let facility = cfg.facility || 'all';
    if (facility === 'tv') facility = (ctx.facility && ctx.facility.code) || 'all';
    let station = cfg.station || 'all';
    if (station === 'tv') station = (ctx.tv && ctx.tv.station) || 'all';
    return { facility, station };
  }

  function filterJobs(jobs, cfg, ctx) {
    const { facility, station } = resolveFilters(cfg, ctx);
    return (jobs || []).filter((j) =>
      (facility === 'all' || j.facilities.includes(facility)) &&
      (station === 'all' || j.station === station));
  }

  const byDue = (a, b) => (a.dueDate || '9').localeCompare(b.dueDate || '9');

  // ---------- paging for tables ----------
  const pagers = new Map(); // widget id -> { page, last }
  // Widget ids repeat across screens, so page state is kept per screen.
  function pagerKey(w, ctx) { return (ctx._screenId || '') + ':' + w.id + (ctx.previewKey || ''); }
  function pageOf(id, total, perPage, seconds) {
    const pages = Math.max(1, Math.ceil(total / perPage));
    let p = pagers.get(id);
    if (!p) { p = { page: 0, last: Date.now() }; pagers.set(id, p); }
    if (Date.now() - p.last >= seconds * 1000) { p.page += 1; p.last = Date.now(); }
    if (p.page >= pages) p.page = 0;
    return { page: p.page, pages };
  }

  // ---------- widgets ----------
  function frame(w, title) {
    const box = el('div', `w w-${w.type}`);
    if (title) box.appendChild(el('div', 'w-title', title));
    return box;
  }

  function flags(j) {
    const f = el('span', 'flags');
    if (j.rush) f.appendChild(el('span', 'tag tag-rush', 'RUSH'));
    if (j.onHold) f.appendChild(el('span', 'tag tag-hold', 'HOLD'));
    if (j.firmDueDate) f.appendChild(el('span', 'tag tag-firm', 'FIRM'));
    if (j.facilities.length > 1) f.appendChild(el('span', 'tag tag-split', j.facilityRaw));
    return f;
  }

  function jobTable(w, ctx, rows, columns) {
    const cfg = w.config || {};
    const box = frame(w, cfg.title);
    const perPage = Math.max(1, Math.min(40, Number(cfg.maxRows) || 10));
    const { page, pages } = pageOf(pagerKey(w, ctx), rows.length, perPage, Number(cfg.pageSeconds) || 15);
    const slice = rows.slice(page * perPage, page * perPage + perPage);

    const table = el('div', 'jt');
    table.style.gridTemplateColumns = columns.map((c) => c.width).join(' ');
    table.style.gridTemplateRows = `auto repeat(${perPage}, 1fr)`;
    for (const c of columns) table.appendChild(el('div', 'jt-h', c.label));
    slice.forEach((j, i) => {
      for (const c of columns) {
        const cell = el('div', `jt-c ${i % 2 ? 'odd' : ''} ${c.cls ? c.cls(j) : ''}`);
        const v = c.value(j);
        if (v instanceof Node) cell.appendChild(v); else cell.textContent = v === null || v === undefined ? '' : v;
        table.appendChild(cell);
      }
    });
    box.appendChild(table);
    const foot = el('div', 'w-foot');
    foot.appendChild(el('span', null, rows.length === 0 ? 'No jobs' : `${rows.length} job${rows.length === 1 ? '' : 's'}`));
    if (pages > 1) foot.appendChild(el('span', null, `Page ${page + 1} of ${pages}`));
    box.appendChild(foot);
    return box;
  }

  const COL = {
    order: { label: 'Order', width: '0.9fr', value: (j) => j.orderNumber, cls: () => 'mono' },
    company: { label: 'Customer', width: '1.6fr', value: (j) => j.company },
    description: { label: 'Description', width: '2.7fr', value: (j) => j.description, cls: () => 'clip' },
    station: { label: 'Station', width: '1.8fr', value: (j) => j.station },
    due: { label: 'Due', width: '1.1fr', value: (j) => dueLabel(j.dueDate), cls: (j) => { const d = dayDiff(j.dueDate); return d < 0 ? 'bad' : d === 0 ? 'warn' : ''; } },
    flags: { label: '', width: '1.2fr', value: flags },
    daysLate: { label: 'Late', width: '0.8fr', value: (j) => `${-dayDiff(j.dueDate)}d`, cls: () => 'bad strong' },
    dueDate: { label: 'Due date', width: '1fr', value: (j) => new Date(j.dueDate).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }) },
  };

  const RENDER = {
    header(w, ctx) {
      const cfg = w.config || {};
      const outer = frame(w);
      const logo = cfg.showLogo !== false && ctx.branding && ctx.branding.logo;
      if (logo) {
        outer.classList.add('has-logo');
        const img = el('img', 'h-logo' + (ctx.branding.logoPlate ? ' plate' : ''));
        img.src = logo;
        img.alt = '';
        outer.appendChild(img);
      }
      const box = el('div', 'h-text');
      outer.appendChild(box);
      box.appendChild(el('div', 'h-title', cfg.title || ''));
      const { facility, station } = resolveFilters({ facility: cfg.facility, station: 'tv' }, ctx);
      const sub = [];
      if (ctx.facility && cfg.facility === 'tv') sub.push(ctx.facility.name);
      else if (facility !== 'all') sub.push(facility);
      if (cfg.showStation && station !== 'all') sub.push(station);
      if (sub.length) box.appendChild(el('div', 'h-sub', sub.join(' · ')));
      return outer;
    },
    logo(w, ctx) {
      const box = frame(w);
      const b = ctx.branding || {};
      if (b.logo) {
        const img = el('img', 'logo-img' + (b.logoPlate ? ' plate' : ''));
        img.src = b.logo;
        img.alt = b.companyName || 'Logo';
        box.appendChild(img);
      } else {
        box.appendChild(el('div', 'logo-text', b.companyName || 'Add a logo in Settings'));
      }
      return box;
    },
    clock(w) {
      const box = frame(w);
      box.appendChild(el('div', 'clock-time', ''));
      box.appendChild(el('div', 'clock-date', ''));
      updateClock(box);
      return box;
    },
    kpis(w, ctx) {
      const cfg = w.config || {};
      const jobs = filterJobs(ctx.jobs, cfg, ctx);
      const box = frame(w);
      const tiles = el('div', `kpi-row ${cfg.vertical ? 'vertical' : ''}`);
      for (const key of cfg.tiles || []) {
        const def = KPI_DEFS[key];
        if (!def) continue;
        const value = def.calc(jobs);
        const t = el('div', `kpi ${value > 0 && def.tone ? def.tone : ''}`);
        t.appendChild(el('div', 'kpi-value', value));
        t.appendChild(el('div', 'kpi-label', def.label));
        tiles.appendChild(t);
      }
      box.appendChild(tiles);
      return box;
    },
    jobSchedule(w, ctx) {
      const rows = filterJobs(ctx.jobs, w.config || {}, ctx).sort(byDue);
      return jobTable(w, ctx, rows, [COL.order, COL.company, COL.description, COL.station, COL.due, COL.flags]);
    },
    pastDue(w, ctx) {
      const rows = filterJobs(ctx.jobs, w.config || {}, ctx).filter(isPastDue).sort(byDue);
      return jobTable(w, ctx, rows, [COL.order, COL.company, COL.description, COL.station, COL.dueDate, COL.daysLate, COL.flags]);
    },
    stationQueue(w, ctx) {
      const rows = filterJobs(ctx.jobs, w.config || {}, ctx)
        .sort((a, b) => (b.rush - a.rush) || byDue(a, b));
      return jobTable(w, ctx, rows, [COL.order, COL.company, COL.description, COL.due, COL.flags]);
    },
    text(w) {
      const cfg = w.config || {};
      const box = frame(w, cfg.title);
      box.appendChild(el('div', `text-body ${cfg.big ? 'big' : ''}`, cfg.text || ''));
      return box;
    },
    birthdays(w, ctx) {
      const cfg = w.config || {};
      const anniv = cfg.kind === 'anniversary';
      const word = anniv ? 'Work Anniversaries' : 'Birthdays';
      const now = ctx.now || new Date();
      const facilityCode = cfg.facility === 'all' ? 'all' : (ctx.facility && ctx.facility.code) || 'all';
      const list = celebrationsFor(ctx.celebrations, facilityCode, now, anniv ? 'anniversary' : 'birthday');
      const box = frame(w);
      box.classList.add('bday');
      if (anniv) box.classList.add('anniv');
      for (let i = 0; i < 18; i++) {
        const c = el('span', 'confetti c' + (i % 6));
        c.style.left = ((i * 53) % 100) + '%';
        c.style.top = ((i * 37) % 100) + '%';
        c.style.transform = 'rotate(' + ((i * 47) % 180) + 'deg)';
        box.appendChild(c);
      }
      const title = MONTHS[now.getMonth()] + ' ' + word;
      box.appendChild(el('div', 'bday-title', title));

      const todays = list.filter((b) => b.isToday);
      if (todays.length) {
        const banner = el('div', 'bday-today' + (todays.length > 2 ? ' many' : ''));
        banner.appendChild(el('div', 'bday-today-kicker', anniv ? 'Happy Work Anniversary' : 'Happy Birthday'));
        banner.appendChild(el('div', 'bday-today-names', joinNames(todays.map((b) => b.name))));
        box.appendChild(banner);
      }

      if (!list.length) {
        box.appendChild(el('div', 'bday-empty', 'No ' + word.toLowerCase() + ' this month'));
        return box;
      }
      const perPage = Math.max(1, Math.min(48, Number(cfg.perPage) || 12));
      const { page, pages } = pageOf(pagerKey(w, ctx), list.length, perPage, Number(cfg.pageSeconds) || 12);
      // Fewer people get bigger cards; the grid is centered in the space left.
      const shown = Math.min(list.length, perPage);
      const grid = el('div', 'bday-grid' + (shown <= 6 ? ' roomy' : ''));
      const cols = shown <= 2 ? shown : shown <= 4 ? 2 : shown <= 9 ? 3 : 4;
      grid.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
      list.slice(page * perPage, page * perPage + perPage).forEach((b) => {
        const card = el('div', 'bday-card' + (b.isToday ? ' today' : b.isPast ? ' past' : ''));
        const date = el('div', 'bday-date');
        date.appendChild(el('div', 'bday-mon', MONTHS[b.month - 1].slice(0, 3)));
        date.appendChild(el('div', 'bday-day', b.day || '★'));
        card.appendChild(date);
        if (anniv && b.years > 0) {
          const who = el('div', 'bday-who');
          who.appendChild(el('div', 'bday-name', b.name));
          who.appendChild(el('div', 'bday-years', b.years + (b.years === 1 ? ' year' : ' years')));
          card.appendChild(who);
        } else {
          card.appendChild(el('div', 'bday-name', b.name));
        }
        grid.appendChild(card);
      });
      box.appendChild(grid);
      if (pages > 1) box.appendChild(el('div', 'w-foot bday-foot', 'Page ' + (page + 1) + ' of ' + pages));
      return box;
    },
    image(w) {
      const cfg = w.config || {};
      const box = frame(w, cfg.fullBleed ? null : cfg.title);
      if (cfg.fullBleed) box.classList.add('bleed');
      box.style.background = cfg.background || '#000000';
      if (!cfg.src) {
        box.appendChild(el('div', 'img-empty', 'No image chosen'));
        return box;
      }
      const img = el('img', 'img-fill');
      img.style.objectFit = cfg.fit === 'cover' ? 'cover' : 'contain';
      img.alt = cfg.title || '';
      img.onerror = () => { img.remove(); box.appendChild(el('div', 'img-empty', 'Image not available')); };
      img.src = cfg.src;
      box.appendChild(img);
      return box;
    },
    ticker(w) {
      const box = frame(w);
      const track = el('div', 'ticker-track');
      const msg = ((w.config && w.config.text) || '').trim();
      track.appendChild(el('span', null, msg));
      track.appendChild(el('span', null, msg));
      track.style.animationDuration = `${Math.max(12, msg.length * 0.35)}s`;
      box.appendChild(track);
      return box;
    },
  };

  function updateClock(box) {
    const now = new Date();
    const t = box.querySelector('.clock-time');
    const d = box.querySelector('.clock-date');
    if (t) t.textContent = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d) d.textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function renderWidget(w, ctx) {
    const fn = RENDER[w.type];
    let node;
    try {
      node = fn ? fn(w, ctx) : el('div', 'w w-unknown', `Unknown widget: ${w.type}`);
    } catch (err) {
      node = el('div', 'w w-error', `Widget error: ${err.message}`);
    }
    return node;
  }

  function placeWidget(node, w, size) {
    const cw = (size.width - GAP * (GRID + 1)) / GRID;
    const ch = (size.height - GAP * (GRID + 1)) / GRID;
    let left = GAP + w.x * (cw + GAP);
    let top = GAP + w.y * (ch + GAP);
    let width = w.w * cw + (w.w - 1) * GAP;
    let height = w.h * ch + (w.h - 1) * GAP;
    // Full-bleed widgets run to the screen edges they touch (no outer margin).
    if (w.config && w.config.fullBleed) {
      if (w.x === 0) { left -= GAP; width += GAP; }
      if (w.y === 0) { top -= GAP; height += GAP; }
      if (w.x + w.w >= GRID) width += GAP;
      if (w.y + w.h >= GRID) height += GAP;
    }
    Object.assign(node.style, {
      position: 'absolute',
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    node.dataset.widgetId = w.id;
  }

  function canvasSize(screen) {
    return screen && screen.orientation === 'portrait' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  }

  function announcementApplies(a, ctx) {
    return a && a.active && a.message && (a.facilityId === 'all' || a.facilityId === (ctx.facility && ctx.facility.id));
  }

  /** Renders a screen into `host`. Returns a controller with update(ctx) and destroy(). */
  function mount(host, screen, ctx) {
    const size = canvasSize(screen);
    const canvas = el('div', 'tv-canvas');
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    host.innerHTML = '';
    host.appendChild(canvas);
    const withScreen = (c) => Object.assign({}, c, { _screenId: screen ? screen.id : '' });
    let current = withScreen(ctx);
    const nodes = new Map();

    function fit() {
      // If the host has no size (some TV browsers lay it out late or ignore a
      // style), fall back to the browser window so the screen still fits.
      const w = host.clientWidth || window.innerWidth;
      const hgt = host.clientHeight || window.innerHeight;
      const scale = Math.min(w / size.width, hgt / size.height) || 1;
      canvas.style.transform = `scale(${scale})`;
      canvas.style.webkitTransform = `scale(${scale})`;
      canvas.style.webkitTransformOrigin = '0 0';
      canvas.style.left = `${(w - size.width * scale) / 2}px`;
      canvas.style.top = `${(hgt - size.height * scale) / 2}px`;
    }

    function drawWidget(w) {
      const node = renderWidget(w, current);
      placeWidget(node, w, size);
      const old = nodes.get(w.id);
      if (old && old.parentNode) old.parentNode.replaceChild(node, old); else canvas.appendChild(node);
      nodes.set(w.id, node);
    }

    function drawOverlay() {
      canvas.querySelectorAll('.ann, .stale').forEach((n) => n.remove());
      const a = current.announcement;
      if (announcementApplies(a, current)) {
        const ann = el('div', `ann ann-${a.level}`);
        if (a.level === 'emergency') ann.appendChild(el('div', 'ann-kicker', 'ATTENTION'));
        ann.appendChild(el('div', 'ann-msg', a.message));
        canvas.appendChild(ann);
      }
      if (current.stale) canvas.appendChild(el('div', 'stale', current.stale));
    }

    function drawAll() {
      for (const n of nodes.values()) n.remove();
      nodes.clear();
      if (!screen || !(screen.widgets && screen.widgets.length)) {
        const empty = el('div', 'w w-empty', 'No screen assigned');
        Object.assign(empty.style, { position: 'absolute', top: '40px', left: '40px', right: '40px', bottom: '40px' });
        canvas.appendChild(empty);
      }
      for (const w of (screen && screen.widgets) || []) drawWidget(w);
      drawOverlay();
    }

    // Clock every second; tables re-render only when their page turns.
    const tick = setInterval(() => {
      canvas.querySelectorAll('.w-clock').forEach(updateClock);
      for (const w of (screen && screen.widgets) || []) {
        if (!['jobSchedule', 'pastDue', 'stationQueue', 'birthdays'].includes(w.type)) continue;
        const p = pagers.get(pagerKey(w, current));
        const secs = Number(w.config && w.config.pageSeconds) || 15;
        if (p && Date.now() - p.last >= secs * 1000) drawWidget(w);
      }
    }, 1000);

    // ResizeObserver is missing on older TV browsers; fall back to window resize.
    let ro = null;
    if (window.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(host); }
    else window.addEventListener('resize', fit);
    drawAll();
    fit();
    // Re-fit after the page settles: some TV browsers report the final size late.
    setTimeout(fit, 300);
    setTimeout(fit, 1500);

    return {
      update(nextCtx, { widgetsOnly } = {}) {
        current = withScreen(nextCtx);
        if (widgetsOnly) {
          for (const w of (screen && screen.widgets) || []) if (w.type !== 'ticker' && w.type !== 'clock') drawWidget(w);
          drawOverlay();
        } else drawAll();
      },
      destroy() { clearInterval(tick); if (ro) ro.disconnect(); else window.removeEventListener('resize', fit); host.innerHTML = ''; },
      canvas,
      size,
    };
  }

  /**
   * Slideshow: shows each screen in `items` ([{screen, seconds}]) in turn with a
   * short fade, looping forever. One item behaves like a plain mount().
   */
  function mountPlaylist(host, items, ctx, opts) {
    opts = opts || {};
    const list = (items || []).filter((it) => it && it.screen);
    let idx = 0;
    let view = null;
    let timer = null;
    let fadeTimer = null;
    let current = ctx;
    let stopped = false;
    host.style.transition = 'opacity .45s ease';

    function show(i, firstDelayMs) {
      idx = list.length ? i % list.length : 0;
      if (view) view.destroy();
      const it = list[idx];
      view = mount(host, it ? it.screen : null, current);
      host.style.opacity = '1';
      if (opts.onChange) opts.onChange(idx, list.length);
      clearTimeout(timer);
      if (list.length > 1) {
        const secs = Math.max(5, Number(it.seconds) || 30);
        const delay = firstDelayMs !== undefined ? Math.max(500, Math.min(firstDelayMs, secs * 1000)) : secs * 1000;
        timer = setTimeout(next, delay);
      }
    }

    function next() {
      if (stopped) return;
      host.style.opacity = '0';
      fadeTimer = setTimeout(() => { if (!stopped) show(idx + 1); }, 450);
    }

    // opts.startIndex / opts.firstDelayMs let a re-drawn preview carry on where it was.
    show(Math.max(0, Math.min(opts.startIndex || 0, list.length - 1)), opts.firstDelayMs);

    return {
      update(nextCtx, o) { current = nextCtx; if (view) view.update(nextCtx, o); },
      destroy() { stopped = true; clearTimeout(timer); clearTimeout(fadeTimer); if (view) view.destroy(); host.style.opacity = '1'; },
      next() { clearTimeout(timer); next(); },
      get index() { return idx; },
      get count() { return list.length; },
    };
  }

  // ---------- birthdays ----------
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function joinNames(names) {
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
  }

  /**
   * Reads one pasted line, e.g.
   *   "Tristan Brown – 1 Year Anniversary – 12/01"  -> anniversary, 1 year, day 1
   *   "Mary Broeckelman – Birthday – 12/01"         -> birthday, day 1
   *   "Sam Lee, Birthday, 12/14, P2"                -> only shown on P2's TVs
   * Parts can be split by dashes (- – —), tabs, commas or semicolons. Returns null for
   * blank lines and headings; { error: line } for lines it can't read.
   */
  function parseCelebrationLine(raw) {
    const line = String(raw || '').replace(/^[\s\u2022*\u00b7-]+/, '').trim();
    if (!line) return null;
    const parts = line.split(/\t|,|;|\s+[-\u2013\u2014]+\s+|\s*[\u2013\u2014]\s*/).map(function (p) { return p.trim(); }).filter(Boolean);
    let name = null, kind = null, years = 0, month = 0, day = 0, facilityCode = null, m;
    parts.forEach(function (p) {
      if (/^p\d{1,2}$/i.test(p)) { facilityCode = p.toUpperCase(); return; }
      if (/^(happy\s+)?birth\s?days?!?$/i.test(p)) { kind = 'birthday'; return; }
      if (/anniversary/i.test(p)) { kind = 'anniversary'; if ((m = /(\d{1,2})/.exec(p))) years = +m[1]; return; }
      if (!years && (m = /^(\d{1,2})\s*(?:years?|yrs?)$/i.exec(p))) { years = +m[1]; return; }
      if (!day && (m = /^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-]\d{2,4})?$/.exec(p))) { month = +m[1]; day = +m[2]; return; }
      if (!day && (m = /^\d{4}-(\d{1,2})-(\d{1,2})$/.exec(p))) { month = +m[1]; day = +m[2]; return; }
      if (!day && (m = /^([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(p))) {
        const i = MONTHS.findIndex(function (x) { return x.toLowerCase().indexOf(m[1].toLowerCase().slice(0, 3)) === 0; });
        if (i >= 0) { month = i + 1; day = +m[2]; return; }
      }
      if (!name) name = p;
    });
    // A line needs a name plus a date or the word Birthday/Anniversary; anything else
    // (like a "December 2026" heading) is reported back instead of shown.
    if (!name || (!day && !kind)) {
      // Headings like "December", "December 2026" or "Birthdays:" are skipped quietly.
      if (/^(?:\s|:|&|and|\d{4}|birthdays?|work|anniversar(?:y|ies)|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)+$/i.test(line)) return null;
      return { error: line };
    }
    if (day < 1 || day > 31) day = 0;
    return { name: name.slice(0, 60), kind: kind || (years ? 'anniversary' : 'birthday'), years: years, month: month, day: day, facilityCode: facilityCode };
  }

  /** Reads a whole pasted month box: { entries, skipped }. */
  function parseCelebrations(text) {
    const entries = [], skipped = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      const r = parseCelebrationLine(line);
      if (!r) return;
      if (r.error) skipped.push(r.error); else entries.push(r);
    });
    return { entries: entries, skipped: skipped };
  }

  /**
   * The people to show today: only the box for the current month is used, so a list
   * runs exactly for the month it was pasted into. `months` is { 1: text, ..., 12: text }.
   * `facilityCode` 'all' shows everyone; otherwise lines tagged with another facility are left out.
   */
  function celebrationsFor(months, facilityCode, now, kind) {
    now = now || new Date();
    const text = months ? months[now.getMonth() + 1] || months[String(now.getMonth() + 1)] : '';
    const today = now.getDate();
    return parseCelebrations(text).entries
      .filter(function (e) { return e.kind === (kind || 'birthday'); })
      .filter(function (e) { return facilityCode === 'all' || !e.facilityCode || e.facilityCode === facilityCode; })
      .map(function (e) {
        return { name: e.name, years: e.years, month: now.getMonth() + 1, day: e.day, isToday: e.day === today, isPast: e.day > 0 && e.day < today };
      })
      .sort(function (a, b) { return (a.day || 99) - (b.day || 99) || a.name.localeCompare(b.name); });
  }

  /**
   * Everything a TV rotates through, in order: its own screens, then active event fliers,
   * then the Birthdays and Work Anniversaries slides when this month has someone for the
   * TV's facility. Used by the TV and by the admin console's preview, so both always match.
   * `config` has screens [{ screen, seconds }] (or a single `screen`), fliers, birthdaySettings,
   * celebrations and facility.
   */
  function slideshowFor(config, now) {
    config = config || {};
    const base = config.screens && config.screens.length ? config.screens
      : config.screen ? [{ screen: config.screen, seconds: 30 }] : [];
    const fliers = (config.fliers || []).filter(function (f) { return flierActive(f, now); }).map(flierItem);
    const bs = config.birthdaySettings || {};
    const code = config.facility && config.facility.code;
    const has = function (kind) { return !!code && celebrationsFor(config.celebrations, code, now, kind).length > 0; };
    const bdays = bs.autoShow !== false && has('birthday') ? [birthdayItem(bs, 'birthday')] : [];
    const annivs = bs.showAnniversaries !== false && has('anniversary') ? [birthdayItem(bs, 'anniversary')] : [];
    return base.concat(fliers, bdays, annivs);
  }

  /** The built-in birthday (or work anniversary, with kind 'anniversary') slide for TV slideshows. */
  function birthdayItem(settings, kind) {
    const s = settings || {};
    const anniv = kind === 'anniversary';
    return {
      seconds: s.seconds || 20,
      screen: {
        id: anniv ? 'anniversaries_auto' : 'birthdays_auto',
        name: anniv ? 'Work Anniversaries' : 'Birthdays',
        orientation: 'landscape',
        widgets: [{ id: anniv ? 'an' : 'bd', type: 'birthdays', x: 0, y: 0, w: 12, h: 12, config: { kind: anniv ? 'anniversary' : 'birthday', facility: 'tv', perPage: 12, pageSeconds: 12 } }],
      },
    };
  }

  // ---------- event fliers ----------
  function localDate(d) {
    const p = (n) => ('0' + n).slice(-2);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  /** True when the flier is on and today is within its dates (both inclusive; blank = open-ended). */
  function flierActive(f, now) {
    if (!f || f.enabled === false || !f.image) return false;
    const today = localDate(now || new Date());
    return (!f.startDate || f.startDate <= today) && (!f.endDate || today <= f.endDate);
  }
  /** A flier as a slideshow item: one full-screen image. */
  function flierItem(f) {
    return {
      seconds: f.seconds || 20,
      screen: {
        id: 'flier_' + f.id,
        name: f.name,
        orientation: 'landscape',
        widgets: [{ id: 'img', type: 'image', x: 0, y: 0, w: 12, h: 12, config: { src: f.image, fit: f.fit, background: f.background, fullBleed: true, title: f.name } }],
      },
    };
  }

  window.TVWidgets = { slideshowFor, parseCelebrations, celebrationsFor, birthdayItem, flierActive, flierItem, mount, mountPlaylist, WIDGET_TYPES, KPI_DEFS, GRID, GAP, canvasSize, renderWidget, placeWidget };
})();
