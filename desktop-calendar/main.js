'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, dialog, shell, screen, safeStorage, nativeImage, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');

const { JsonFile, DEFAULT_SETTINGS } = require('./src/store');
const { Google, AuthError, readClientFile, normalizeEvent: normalize } = require('./src/google');
const { parseBoard, occurrences, addDays, isoOf } = require('./src/board');
const { mirror, ensureCalendar, CAL_NAME } = require('./src/mirror');
const { createPin } = require('./src/winpin');

if (process.env.DC_USER_DATA) app.setPath('userData', process.env.DC_USER_DATA); // 테스트용
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('com.desktopcalendar.app');
app.commandLine.appendSwitch('lang', 'ko'); // 날짜·시간 입력칸을 한국어(오전/오후)로

const USER = app.getPath('userData');
const P = f => path.join(USER, f);
const settings = new JsonFile(P('settings.json'), DEFAULT_SETTINGS);
const cache = new JsonFile(P('cache.json'), { ranges: {}, board: null, calendars: null });
const HOLIDAY_CAL = 'ko.south_korea#holiday@group.v.calendar.google.com';

function log(...a) {
  try { fs.appendFileSync(P('log.txt'), `[${new Date().toISOString()}] ${a.join(' ')}\n`); } catch (e) { /* 무시 */ }
}

/* ── 구글 ── */
const google = new Google({
  getClient() {
    try { return JSON.parse(fs.readFileSync(P('client.json'), 'utf8')); } catch (e) { return null; }
  },
  loadTokens() {
    try {
      const raw = fs.readFileSync(P('token.bin'));
      const text = raw[0] === 0x7b ? raw.toString('utf8') : safeStorage.decryptString(raw);
      return JSON.parse(text);
    } catch (e) { return null; }
  },
  saveTokens(t) {
    if (!t) { try { fs.unlinkSync(P('token.bin')); } catch (e) { /* 없음 */ } return; }
    const text = JSON.stringify(t);
    const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text);
    fs.writeFileSync(P('token.bin'), data);
  },
  openBrowser: url => shell.openExternal(url),
});

let win = null, tray = null, pin = null, quitting = false;

/* ── 창 ── */
function defaultBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1040, Math.round(wa.width * 0.62));
  const height = Math.min(760, Math.round(wa.height * 0.78));
  return { x: wa.x + wa.width - width - 24, y: wa.y + 24, width, height };
}
function visibleBounds(b) {
  if (!b) return defaultBounds();
  const ok = screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x + 80 < a.x + a.width && b.x + b.width - 80 > a.x && b.y + 40 < a.y + a.height && b.y + 20 > a.y - 10;
  });
  return ok ? b : defaultBounds();
}

function createWindow() {
  const s = settings.all();
  win = new BrowserWindow({
    ...visibleBounds(s.bounds),
    minWidth: 420, minHeight: 320,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: false, show: false,
    backgroundColor: '#00000000', title: '바탕화면 달력',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.showInactive();
    pin = createPin(win, log);
    if (settings.get('pinToDesktop')) pin.enable();
  });
  let saveT = null;
  const saveBounds = () => { clearTimeout(saveT); saveT = setTimeout(() => { if (!win.isDestroyed()) settings.set({ bounds: win.getBounds() }); }, 400); };
  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
}

function send(ch, ...a) { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); }

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png'));
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
  tray.setToolTip('바탕화면 달력');
  const menu = () => Menu.buildFromTemplate([
    { label: '달력 앞으로 보이기', click: () => pin && pin.peek() },
    { label: '지금 동기화', click: () => send('refresh', { force: true }) },
    { type: 'separator' },
    { label: '위치·크기 잠금', type: 'checkbox', checked: !!settings.get('locked'), click: m => { applySettings({ locked: m.checked }); } },
    { label: '설정…', click: () => { if (pin) pin.peek(); send('open-settings'); } },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.on('click', () => pin && pin.peek());
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
}

function applyAutoStart(on) {
  if (!app.isPackaged) return;
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  try { app.setLoginItemSettings({ openAtLogin: !!on, path: exe }); } catch (e) { log('autostart', e.message); }
}

function applySettings(patch) {
  const before = settings.all();
  const s = settings.set(patch);
  if ('pinToDesktop' in patch && pin) { if (s.pinToDesktop) pin.enable(); else pin.disable(); }
  if ('autoStart' in patch) applyAutoStart(s.autoStart);
  if ('locked' in patch || 'boardEnabled' in patch) { /* 화면이 알아서 다시 그림 */ }
  if (JSON.stringify(before.boardMirrorKinds) !== JSON.stringify(s.boardMirrorKinds) || (!before.boardMirror && s.boardMirror)) {
    lastMirrorSig = '';
  }
  send('settings', s);
  return s;
}

/* ── 안내판 ── */
let board = null, boardFetchedAt = 0;
async function loadBoard(force) {
  const s = settings.all();
  if (!s.boardEnabled) return null;
  if (!force && board && Date.now() - boardFetchedAt < 60 * 1000) return board;
  try {
    const r = await fetch(`${s.boardUrl}${s.boardUrl.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    board = parseBoard(html);
    boardFetchedAt = Date.now();
    cache.set({ board: { html, at: boardFetchedAt } });
  } catch (e) {
    log('board', e.message);
    if (!board && cache.get('board')) {
      try { board = parseBoard(cache.get('board').html); boardFetchedAt = cache.get('board').at || 0; } catch (x) { /* 무시 */ }
    }
    if (!board) throw new Error(`안내판을 불러오지 못했습니다 (${e.message})`);
  }
  return board;
}

let lastMirrorSig = '', mirroring = null;
async function mirrorBoard(force) {
  const s = settings.all();
  if (!s.boardEnabled || !s.boardMirror || !google.isLoggedIn() || !board) return null;
  if (mirroring) return mirroring;
  const today = isoOf(new Date());
  const from = addDays(today, -7), to = addDays(today, 120);
  const kinds = s.boardMirrorKinds || {};
  const wanted = occurrences(board, from, to).filter(o => kinds[o.kind]);
  const sig = `${from}|${wanted.map(o => o.key).join(',')}`;
  if (!force && sig === lastMirrorSig) return null;
  mirroring = (async () => {
    try {
      const calendarId = await ensureCalendar(google, s.boardCalendarId);
      if (calendarId !== s.boardCalendarId) settings.set({ boardCalendarId: calendarId });
      const r = await mirror({ google, calendarId, wanted, from, to });
      lastMirrorSig = sig;
      log('mirror', JSON.stringify(r));
      return r;
    } finally { mirroring = null; }
  })();
  return mirroring;
}

let calendarsCache = null;
async function getCalendars(force) {
  if (calendarsCache && !force) return calendarsCache;
  const list = await google.listCalendars();
  calendarsCache = list.map(c => ({
    id: c.id, summary: c.summaryOverride || c.summary, backgroundColor: c.backgroundColor,
    accessRole: c.accessRole, primary: !!c.primary, selected: !!c.selected,
    isBoard: c.id === settings.get('boardCalendarId') || (c.summary === CAL_NAME && c.accessRole === 'owner'),
    isHoliday: /#holiday@group\.v\.calendar\.google\.com$/.test(c.id),
  }));
  cache.set({ calendars: calendarsCache });
  return calendarsCache;
}

function shownCalendars(cals) {
  const chosen = settings.get('calendars');
  return cals.filter(c => !c.isBoard && !c.isHoliday && (chosen ? chosen.includes(c.id) : c.selected || c.primary));
}

async function loadRange(from, to, { force } = {}) {
  const s = settings.all();
  const out = { events: [], board: [], holidays: {}, offline: false, errors: [], loggedIn: google.isLoggedIn(), hasClient: google.hasClient(), boardUpdated: '' };

  // 안내판
  if (s.boardEnabled) {
    try {
      const b = await loadBoard(force);
      if (b) {
        const kinds = s.boardKinds || {};
        out.board = occurrences(b, from, to).filter(o => kinds[o.kind]);
        Object.assign(out.holidays, Object.fromEntries(Object.entries(b.holidays).map(([d, n]) => [d, { name: n, off: true }])));
        out.boardUpdated = b.updatedLabel;
      }
    } catch (e) { out.errors.push(e.message); }
  }

  // 구글
  if (out.loggedIn) {
    const key = `${from}|${to}`;
    try {
      const [cals, colors] = await Promise.all([getCalendars(force), google.colors().catch(() => null)]);
      const timeMin = new Date(`${from}T00:00:00`).toISOString();
      const timeMax = new Date(`${addDays(to, 1)}T00:00:00`).toISOString();
      const shown = shownCalendars(cals);
      const lists = await Promise.all(shown.map(c => google.listEvents(c.id, timeMin, timeMax).then(items => ({ c, items }))));
      for (const { c, items } of lists) for (const ev of items) { const n = normalize(ev, c, colors); if (n) out.events.push(n); }
      try {
        const hol = await google.listEvents(HOLIDAY_CAL, timeMin, timeMax);
        for (const h of hol) {
          if (!h.start || !h.start.date) continue;
          const observance = /기념일|observance/i.test(h.description || '');
          if (!out.holidays[h.start.date] || !out.holidays[h.start.date].off) out.holidays[h.start.date] = { name: h.summary, off: !observance };
        }
      } catch (e) { /* 공휴일 캘린더는 없어도 됨 */ }
      const ranges = cache.get('ranges') || {};
      ranges[key] = { events: out.events, holidays: out.holidays, at: Date.now() };
      const keys = Object.keys(ranges).sort((a, b) => ranges[b].at - ranges[a].at).slice(0, 12);
      cache.set({ ranges: Object.fromEntries(keys.map(k => [k, ranges[k]])) });
      out.syncedAt = Date.now();
    } catch (e) {
      if (e instanceof AuthError) { out.loggedIn = false; out.errors.push(e.message); }
      else {
        out.offline = true;
        out.errors.push(e.message);
        const c = (cache.get('ranges') || {})[key];
        if (c) { out.events = c.events; Object.assign(out.holidays, c.holidays); out.syncedAt = c.at; }
      }
    }
    mirrorBoard(false).then(r => { if (r && (r.added || r.removed)) send('toast', `안내판 일정을 구글 캘린더에 반영했어요 (추가 ${r.added} · 삭제 ${r.removed})`); })
      .catch(e => { log('mirror', e.message); send('toast', `안내판 → 구글 공유 실패: ${e.message}`, 'error'); });
  }
  return out;
}

/* ── IPC ── */
function handle(ch, fn) {
  ipcMain.handle(ch, async (e, ...a) => {
    try { return { ok: true, value: await fn(...a) }; } catch (err) { log(ch, err.stack || err.message); return { ok: false, error: err.message }; }
  });
}

const stripNulls = o => JSON.parse(JSON.stringify(o, (k, v) => (v === null ? undefined : v)));

handle('state', () => ({ settings: settings.all(), hasClient: google.hasClient(), loggedIn: google.isLoggedIn(), pinAvailable: !!(pin && pin.available), version: app.getVersion() }));
handle('settings:set', patch => applySettings(patch || {}));
handle('range', (from, to, opts) => loadRange(from, to, opts || {}));
handle('calendars', () => (google.isLoggedIn() ? getCalendars(true) : []));
handle('client:import', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '구글 인증 파일(JSON) 선택', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return false;
  const c = readClientFile(r.filePaths[0]);
  fs.writeFileSync(P('client.json'), JSON.stringify(c));
  return true;
});
handle('login', async () => {
  await google.login();
  calendarsCache = null;
  const cals = await getCalendars(true);
  const primary = cals.find(c => c.primary);
  if (primary && (!settings.get('writeCalendar') || settings.get('writeCalendar') === 'primary')) settings.set({ writeCalendar: primary.id });
  lastMirrorSig = '';
  pin && pin.peek();
  return true;
});
handle('logout', () => { google.logout(); calendarsCache = null; cache.set({ ranges: {}, calendars: null }); return true; });
handle('event:create', (calendarId, body) => google.insertEvent(calendarId || settings.get('writeCalendar') || 'primary', stripNulls(body)));
handle('event:update', (calendarId, id, body) => google.patchEvent(calendarId, id, body));
handle('event:delete', (calendarId, id) => google.deleteEvent(calendarId, id));
handle('board:mirror', () => mirrorBoard(true));
handle('board:refresh', () => loadBoard(true).then(() => true));
handle('open', url => { if (/^https:\/\//.test(url)) shell.openExternal(url); return true; });
handle('open:guide', async () => {
  const f = path.join(__dirname, 'docs', 'google-setup.html').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const err = await shell.openPath(f);
  if (err) throw new Error(err);
  return true;
});
handle('open:logs', () => shell.openPath(USER));
handle('win:bounds', b => {
  if (!win || settings.get('locked')) return false;
  const cur = win.getBounds();
  const nb = { x: Math.round(b.x ?? cur.x), y: Math.round(b.y ?? cur.y), width: Math.max(420, Math.round(b.width ?? cur.width)), height: Math.max(320, Math.round(b.height ?? cur.height)) };
  win.setBounds(nb);
  return true;
});
handle('win:getBounds', () => win.getBounds());
handle('win:back', () => { pin && pin.sendToBack(); return true; });
handle('quit', () => { quitting = true; app.quit(); return true; });

/* ── 점검 모드 (빌드 검사용: DC_SMOKE=결과파일) ── */
function smokeTest(out) {
  setTimeout(async () => {
    const r = { ok: false };
    try {
      r.pinAvailable = !!(pin && pin.available);
      r.pin = pin && pin.debug ? pin.debug() : null;
      const today = isoOf(new Date());
      const d = await loadRange(addDays(today, -60), addDays(today, 30), { force: true });
      r.boardItems = d.board.length; r.errors = d.errors;
      r.rendered = await win.webContents.executeJavaScript('document.querySelectorAll(".cell").length');
      r.ok = r.rendered > 0;
    } catch (e) { r.error = e.stack || e.message; }
    fs.writeFileSync(out, JSON.stringify(r, null, 2));
    quitting = true; app.exit(0);
  }, 6000);
}

/* ── 시작 ── */
app.on('second-instance', () => { if (pin) pin.peek(); });
app.whenReady().then(() => {
  createWindow();
  createTray();
  if (process.env.DC_SMOKE) smokeTest(process.env.DC_SMOKE);
  else applyAutoStart(settings.get('autoStart'));
  powerMonitor.on('resume', () => setTimeout(() => send('refresh', { force: true }), 5000));
  powerMonitor.on('unlock-screen', () => send('refresh', { force: true }));
  screen.on('display-metrics-changed', () => { if (win) win.setBounds(visibleBounds(win.getBounds())); });
});
app.on('before-quit', () => { quitting = true; if (pin) pin.dispose(); });
app.on('window-all-closed', () => { /* 트레이에 남아 있는다 */ });
