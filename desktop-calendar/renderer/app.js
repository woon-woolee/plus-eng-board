'use strict';
/* 바탕화면 달력 — 화면 */
const L = window.DCLib;
/* dc: preload.js 가 넣어 준 window.dc */
const $ = id => document.getElementById(id);
const TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'Asia/Seoul';
const DOWS = ['일', '월', '화', '수', '목', '금', '토'];
const DOWS_FULL = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const BOARD_TAG = { mk: '보강', off: '휴강', nt2: '공지', eng: '시험', gf: '피드백', cls: '수업' };
const BOARD_FULL = { mk: '보강', off: '휴강', nt2: '공지', eng: '영어 시험일', gf: '강사 피드백', cls: '정규 수업' };
const BOARD_KINDS = [['mk', '보강', 'var(--mk)'], ['off', '휴강', 'var(--off)'], ['nt2', '공지·시험', 'var(--nt)'], ['gf', '강사 피드백', 'var(--gf)'], ['cls', '정규 수업', 'var(--cls)']];
const ICON_LOCK = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ICON_UNLOCK = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>';

const todayIso = () => L.iso(new Date());
const S = {
  settings: null, hasClient: false, loggedIn: false, pinAvailable: false, version: '',
  today: todayIso(), anchor: todayIso(),
  data: null, dataKey: '', loading: false, seq: 0, lastSync: 0, offline: false, errors: [], boardUpdated: '',
  editor: null, pendingRender: false, calendars: null,
};

/* ── 작은 도우미 ── */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
let toastT = null;
function toast(msg, type) {
  const t = $('toast');
  t.textContent = msg; t.className = `toast show${type === 'error' ? ' error' : ''}`;
  clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, type === 'error' ? 5200 : 2800);
}
const md = s => `${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일`;
const mdw = s => `${md(s)} (${DOWS[L.dow(s)]})`;
const clockNow = t => new Date(t).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

/* ── 범위 ── */
function range() {
  const s = S.settings;
  const r = L.viewRange(S.anchor, s.view, s.weeks, s.weekStart);
  return { from: r.start, to: L.addDays(r.start, r.days - 1), days: r.days };
}

/* ── 겉모습 ── */
function applyLook() {
  const s = S.settings;
  document.body.className = `${s.theme === 'dark' ? 'dark' : 'light'}${s.locked ? '' : ' unlocked'}`;
  document.documentElement.style.setProperty('--alpha', String(s.opacity));
  document.documentElement.style.setProperty('--fs', String(s.fontScale));
  $('lock').innerHTML = s.locked ? ICON_LOCK : ICON_UNLOCK;
  $('lock').title = s.locked ? '잠김 — 눌러서 위치·크기 바꾸기' : '이동·크기 조절 중 — 눌러서 잠그기';
  $('lock').classList.toggle('on', !s.locked);
}

/* ── 데이터 ── */
async function refresh(force) {
  const { from, to } = range();
  const key = `${from}|${to}`;
  const seq = ++S.seq;
  S.loading = true; $('sync').classList.add('spin');
  try {
    const res = await dc.range(from, to, { force: !!force });
    if (seq !== S.seq) return;
    S.data = res; S.dataKey = key;
    S.loggedIn = res.loggedIn; S.hasClient = res.hasClient;
    S.offline = res.offline; S.errors = res.errors || []; S.boardUpdated = res.boardUpdated || '';
    if (res.syncedAt) S.lastSync = res.syncedAt;
    if (S.errors.length && force) toast(S.errors[0], 'error');
  } catch (e) {
    if (seq === S.seq) toast(e.message, 'error');
  } finally {
    if (seq === S.seq) { S.loading = false; $('sync').classList.remove('spin'); }
  }
  if (seq === S.seq) render();
}

let timer = null;
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { if (!S.editor) refresh(false); }, Math.max(1, S.settings.syncMinutes) * 60 * 1000);
}

/* ── 그리기 ── */
function itemsOn(date) {
  const d = S.data;
  if (!d || S.dataKey !== `${range().from}|${range().to}`) return [];
  const list = [];
  for (const b of d.board || []) if (b.date === date) list.push({ src: 'board', allDay: b.a == null, sort: b.a == null ? -1 : b.a, b });
  for (const ev of d.events || []) {
    if (ev.startDate <= date && ev.endDate >= date) {
      const allDay = ev.allDay || ev.startDate !== ev.endDate;
      list.push({ src: 'g', allDay, sort: allDay ? -1 : ev.startMin, ev });
    }
  }
  return list.sort((p, q) => (p.sort - q.sort) || (p.src === q.src ? 0 : p.src === 'board' ? -1 : 1));
}

function chip(it, opts = {}) {
  if (it.src === 'board') {
    const b = it.b, k = b.eng ? 'eng' : b.kind;
    const label = b.a == null ? (b.kind === 'nt2' ? b.note.replace(/\s{2,}.*/, '').replace(/^★\s*영어 시험일\s*—\s*/, '') : b.title)
      : (b.kind === 'gf' ? (b.title.replace(/\s*강사 피드백.*$/, '') || b.title) : b.title);
    return h('div', {
      class: `ev b-${k}${b.a == null ? ' allday' : ''}`,
      title: `${BOARD_FULL[k]} · ${b.a != null ? `${L.fmtMin(b.a)}~${L.fmtMin(b.b)} ` : ''}${b.title}${b.room ? ` · ${b.room}` : ''}${b.note && b.note !== b.title ? `\n${b.note}` : ''}`,
      onclick: opts.static ? null : e => { e.stopPropagation(); openBoardDetail(b, e.currentTarget); },
      ondblclick: e => e.stopPropagation(),
    },
    h('span', { class: 'tag' }, (b.eng ? '★ ' : '') + BOARD_TAG[k]),
    b.a != null ? h('span', { class: 'tm' }, L.fmtMin(b.a)) : null,
    h('span', { class: 'tt' }, label));
  }
  const ev = it.ev;
  return h('div', {
    class: `ev${it.allDay ? ' allday' : ''}`, style: `--c:${ev.color}`,
    title: `${ev.title}${it.allDay ? '' : ` · ${L.fmtMin(ev.startMin)}~${L.fmtMin(ev.endMin % 1440 === 0 && ev.endMin ? 1440 : ev.endMin)}`}${ev.location ? ` · ${ev.location}` : ''}`,
    onclick: opts.static ? null : e => { e.stopPropagation(); openEventDetail(ev, e.currentTarget); },
    ondblclick: e => e.stopPropagation(),
  },
  h('span', { class: 'cb' }),
  it.allDay ? null : h('span', { class: 'tm' }, L.fmtMin(ev.startMin)),
  h('span', { class: 'tt' }, ev.title));
}

function render() {
  if (S.editor) { S.pendingRender = true; return; }
  const s = S.settings;
  const { from, days } = range();
  const anchor = L.dateOf(S.anchor);

  // 제목
  $('ymY').textContent = `${anchor.getFullYear()}`;
  $('ymM').textContent = `${anchor.getMonth() + 1}월`;
  const t = S.today, lu = L.lunar(t);
  $('todayLine').innerHTML = '';
  $('todayLine').append(`오늘 ${md(t)} ${DOWS_FULL[L.dow(t)]}`,
    lu ? h('span', { class: 'moon' }, ` · 음력 ${lu.leap ? '윤' : ''}${lu.m}월 ${lu.d}일`) : '');

  // 요일
  $('dows').innerHTML = '';
  for (let k = 0; k < 7; k++) {
    const d = (k + s.weekStart) % 7;
    $('dows').append(h('div', { class: d === 0 ? 'sun' : d === 6 ? 'sat' : '' }, DOWS[d]));
  }

  // 칸
  const grid = $('grid');
  grid.innerHTML = '';
  grid.style.gridTemplateRows = `repeat(${days / 7}, minmax(0, 1fr))`;
  const hol = (S.data && S.data.holidays) || {};
  const month = anchor.getMonth();
  for (let i = 0; i < days; i++) {
    const date = L.addDays(from, i);
    const dt = L.dateOf(date), wd = dt.getDay(), hd = hol[date];
    const its = itemsOn(date);
    const cls = ['cell'];
    if (wd === 0) cls.push('sun'); if (wd === 6) cls.push('sat');
    if (hd && hd.off) cls.push('hol');
    if (date === S.today) cls.push('today');
    if (date < S.today) cls.push('past');
    if (s.view === 'month' && dt.getMonth() !== month) cls.push('out');
    if (s.view !== 'month' && dt.getMonth() % 2 === 1) cls.push('alt');
    if (its.some(x => x.src === 'board' && x.b.eng)) cls.push('engday');

    const first = i === 0 || dt.getDate() === 1;
    const dn = h('span', { class: 'dn' }, first ? h('small', null, `${dt.getMonth() + 1}.`) : null, String(dt.getDate()));
    const head = h('div', { class: 'dh' }, dn);
    if (hd) head.append(h('span', { class: `hn${hd.off ? '' : ' obs'}`, title: hd.name }, hd.name));
    if (s.showLunar) {
      const l = L.lunar(date);
      if (l) head.append(h('span', { class: `lu${l.d === 1 ? ' first' : ''}` }, l.d === 1 || l.d === 15 || i === 0 ? `${l.leap ? '윤' : ''}${l.m}.${l.d}` : String(l.d)));
    }
    const items = h('div', { class: 'items' }, its.map(it => chip(it)));
    const cell = h('div', { class: cls.join(' '), 'data-date': date, ondblclick: e => openEditor(date, e.currentTarget) }, head, items);
    grid.append(cell);
  }
  requestAnimationFrame(fitItems);
  renderStatus();
}

/* 칸에 다 안 들어가면 "+N개" 로 줄인다 */
function fitItems() {
  for (const items of document.querySelectorAll('#grid .items')) {
    if (items.scrollHeight <= items.clientHeight + 1) continue;
    const kids = [...items.children];
    const more = h('div', { class: 'more' }, '+0개 더');
    items.append(more);
    let hidden = 0;
    while (items.scrollHeight > items.clientHeight + 1 && kids.length) {
      kids.pop().remove(); hidden++;
      more.textContent = `+${hidden}개 더`;
    }
    const cell = items.closest('.cell');
    more.title = '눌러서 이 날 일정 모두 보기';
    more.onclick = e => { e.stopPropagation(); openEditor(cell.dataset.date, cell); };
  }
}

function renderStatus() {
  const st = $('status'); st.innerHTML = '';
  let dot = 'ok', text;
  if (!S.loggedIn) { dot = 'idle'; text = S.settings.boardEnabled ? '구글 미연결 · 안내판만 표시 중' : '구글 미연결'; }
  else if (S.offline) { dot = 'warn'; text = `오프라인 · ${S.lastSync ? `${clockNow(S.lastSync)} 저장본 표시 중` : '저장된 일정 없음'}`; }
  else if (S.errors.length) { dot = 'err'; text = S.errors[0]; }
  else text = `구글 캘린더와 동기화됨 · ${S.lastSync ? clockNow(S.lastSync) : ''}`;
  if (S.boardUpdated && S.settings.boardEnabled) text += ` · 안내판 ${S.boardUpdated.replace('마지막 갱신 ', '')} 갱신`;
  st.append(h('span', { class: `dot ${dot === 'ok' ? '' : dot}` }), h('span', { title: text }, text));

  const lg = $('legend'); lg.innerHTML = '';
  if (S.settings.boardEnabled) {
    for (const [k, name, c] of BOARD_KINDS) if (S.settings.boardKinds[k]) lg.append(h('span', null, h('i', { style: `background:${c}` }), name));
  }

  const n = $('notice'); n.innerHTML = ''; n.className = 'notice';
  if (!S.loggedIn) {
    n.hidden = false;
    n.append(h('span', null, h('b', null, '구글 계정'), '을 연결하면 휴대폰·네이버와 일정이 함께 바뀌어요.'),
      h('button', { class: 'btn sm pri', onclick: openOnboarding }, '연결하기'));
  } else if (S.offline) {
    n.hidden = false; n.classList.add('warn');
    n.append(h('span', null, '인터넷에 연결되지 않아 마지막으로 받아 둔 일정을 보여주고 있어요.'),
      h('button', { class: 'btn sm', onclick: () => refresh(true) }, '다시 시도'));
  } else n.hidden = true;
}

/* ── 칸에 바로 쓰기 (DesktopCal 처럼 더블클릭) ── */
function writableCalendars() {
  return (S.calendars || []).filter(c => !c.isBoard && !c.isHoliday && (c.accessRole === 'owner' || c.accessRole === 'writer'));
}
async function ensureCalendars() {
  if (S.calendars || !S.loggedIn) return;
  try { S.calendars = await dc.calendars(); } catch (e) { /* 다음에 */ }
}

function openEditor(date, cell) {
  closePop();
  if (S.editor) return;
  if (!S.loggedIn) { toast('구글 계정을 연결하면 칸에 바로 일정을 쓸 수 있어요.'); openOnboarding(); return; }
  ensureCalendars();
  const its = itemsOn(date);
  const editable = its.filter(x => x.src === 'g' && x.ev.editable && x.ev.startDate === date && x.ev.endDate === date).map(x => x.ev);
  const readonly = its.filter(x => x.src === 'board' || !editable.includes(x.ev));

  const wrap = $('gridwrap');
  const wr = wrap.getBoundingClientRect(), cr = cell.getBoundingClientRect();
  const w = Math.min(wr.width - 8, Math.max(cr.width + 24, 340));
  const hgt = Math.min(wr.height - 8, Math.max(cr.height + 24, 230 + Math.min(readonly.length, 4) * 22));
  let left = cr.left - wr.left - 12, top = cr.top - wr.top - 12;
  left = Math.max(4, Math.min(left, wr.width - w - 4));
  top = Math.max(4, Math.min(top, wr.height - hgt - 4));

  const ta = h('textarea', { spellcheck: 'false', placeholder: '한 줄에 일정 하나씩 적어 보세요\n예) 14:00 학부모 상담\n예) 19:00-20:30 보강 준비\n예) 시험지 인쇄 (시간 없으면 하루 종일)' });
  ta.value = editable.map(L.eventToLine).join('\n');
  const original = ta.value;
  const cals = writableCalendars();
  const sel = cals.length > 1 ? h('select', { title: '새로 적은 일정을 넣을 캘린더' },
    cals.map(c => h('option', { value: c.id, selected: c.id === S.settings.writeCalendar ? true : null }, c.summary))) : null;
  const saveBtn = h('button', { class: 'btn sm pri' }, '저장');
  const ed = h('div', { class: 'editor', style: `left:${left}px;top:${top}px;width:${w}px;height:${hgt}px` },
    h('div', { class: 'eh' }, h('b', null, mdw(date)), h('span', null, '한 줄에 하나 · 시간을 앞에 쓰면 시간 일정')),
    readonly.length ? h('div', { class: 'ro' }, readonly.map(it => chip(it, { static: true }))) : null,
    ta,
    h('div', { class: 'ef' },
      h('span', { class: 'hint' }, 'Ctrl+Enter 저장 · Esc 취소'),
      sel,
      h('button', { class: 'btn sm', onclick: () => closeEditor(false) }, '취소'),
      saveBtn));
  saveBtn.onclick = () => closeEditor(true);
  ta.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeEditor(false); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeEditor(true); }
  });
  wrap.append(ed);
  S.editor = { date, ed, ta, editable, original, sel, busy: false };
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  if (ta.value) { ta.value += '\n'; ta.setSelectionRange(ta.value.length, ta.value.length); }
}

async function closeEditor(save) {
  const E = S.editor;
  if (!E || E.busy) return;
  const text = E.ta.value;
  if (save && text.trim() !== E.original.trim()) {
    const { creates, updates, deletes } = L.diffLines(E.editable, text);
    if (creates.length + updates.length + deletes.length) {
      E.busy = true; E.ed.style.opacity = '.7'; E.ta.readOnly = true;
      const cal = (E.sel && E.sel.value) || S.settings.writeCalendar || 'primary';
      try {
        for (const p of creates) await dc.createEvent(cal, { summary: p.title, ...L.googleTimes(E.date, p, TZ) });
        for (const { ev, parsed } of updates) await dc.updateEvent(ev.calendarId, ev.id, { summary: parsed.title, ...L.googleTimes(E.date, parsed, TZ) });
        for (const ev of deletes) await dc.deleteEvent(ev.calendarId, ev.id);
        const n = [creates.length && `추가 ${creates.length}`, updates.length && `수정 ${updates.length}`, deletes.length && `삭제 ${deletes.length}`].filter(Boolean).join(' · ');
        toast(`저장했어요 (${n}) — 휴대폰에도 곧 반영돼요`);
        if (E.sel && E.sel.value !== S.settings.writeCalendar) S.settings = await dc.setSettings({ writeCalendar: E.sel.value });
      } catch (e) {
        toast(`저장하지 못했어요: ${e.message}`, 'error');
        E.busy = false; E.ed.style.opacity = ''; E.ta.readOnly = false;
        return;
      }
    }
  }
  E.ed.remove();
  S.editor = null;
  if (save) await refresh(true);
  else if (S.pendingRender) { S.pendingRender = false; render(); }
}

document.addEventListener('mousedown', e => {
  if (S.editor && !S.editor.ed.contains(e.target)) closeEditor(true);
  const pop = $('pop');
  if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.ev')) closePop();
}, true);

/* ── 일정 자세히 ── */
function placePop(anchor) {
  const pop = $('pop');
  pop.hidden = false;
  const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = r.right + 8, y = r.top - 8;
  if (x + pw > innerWidth - 12) x = r.left - pw - 8;
  if (x < 12) x = Math.max(12, Math.min(innerWidth - pw - 12, r.left));
  y = Math.max(12, Math.min(y, innerHeight - ph - 12));
  pop.style.left = `${x}px`; pop.style.top = `${y}px`;
}
function popAppend(pop, ...kids) { pop.append(...kids.filter(k => k != null && k !== false && k !== '')); }
function closePop() { const p = $('pop'); p.hidden = true; p.innerHTML = ''; }

function openBoardDetail(b, anchor) {
  const k = b.eng ? 'eng' : b.kind;
  const pop = $('pop'); pop.innerHTML = '';
  const kindVar = { mk: 'mk', off: 'off', nt2: 'nt', eng: 'off', gf: 'gf', cls: 'cls' }[k];
  popAppend(pop, 
    h('div', { class: 'ph' },
      h('div', { style: 'flex:1;min-width:0' },
        h('span', { class: 'kind', style: `--k:var(--${kindVar});--kb:var(--${kindVar}-bg)` }, (b.eng ? '★ ' : '') + BOARD_FULL[k]),
        h('h3', null, b.a == null && b.kind === 'nt2' ? b.note.replace(/\s{2,}/g, ' ') : b.title)),
      h('button', { class: 'ib x', onclick: closePop, title: '닫기' }, h('span', { html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' }))),
    h('dl', null,
      h('dt', null, '날짜'), h('dd', null, `${mdw(b.date)}${b.a != null ? ` · ${L.fmtMin(b.a)} ~ ${L.fmtMin(b.b)}` : ''}`),
      b.who && b.who.length ? [h('dt', null, '대상'), h('dd', null, b.who.join(', '))] : (b.cls ? [h('dt', null, '반'), h('dd', null, b.cls)] : null),
      b.a != null || b.room ? [h('dt', null, '호실'), h('dd', null, b.room || '아직 정해지지 않음')] : null,
      b.note && b.note !== b.title ? [h('dt', null, '내용'), h('dd', null, b.note)] : null),
    h('div', { class: 'note' }, '영어 보강 안내판 일정이에요. 수정은 수업보드에서 해 주세요.',
      S.settings.boardMirror && S.loggedIn ? ' 구글 캘린더 「영어 보강 안내판」에도 자동으로 들어가요.' : ''));
  placePop(anchor);
}

function openEventDetail(ev, anchor) {
  const pop = $('pop'); pop.innerHTML = '';
  const closeBtn = h('button', { class: 'ib x', onclick: closePop, title: '닫기' }, h('span', { html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' }));
  const single = ev.startDate === ev.endDate;
  const openG = ev.htmlLink ? h('button', { class: 'btn sm', onclick: () => dc.open(ev.htmlLink) }, '구글에서 보기') : null;

  if (!ev.editable || !single) {
    popAppend(pop, 
      h('div', { class: 'ph', style: `--c:${ev.color}` }, h('span', { class: 'sw' }), h('h3', null, ev.title), closeBtn),
      h('dl', null,
        h('dt', null, '날짜'), h('dd', null, single ? mdw(ev.startDate) : `${mdw(ev.startDate)} ~ ${mdw(ev.endDate)}`),
        ev.allDay ? null : [h('dt', null, '시간'), h('dd', null, `${L.fmtMin(ev.startMin)} ~ ${L.fmtMin(ev.endMin)}`)],
        ev.location ? [h('dt', null, '장소'), h('dd', null, ev.location)] : null,
        ev.description ? [h('dt', null, '메모'), h('dd', null, ev.description)] : null,
        h('dt', null, '캘린더'), h('dd', null, ev.calendarName)),
      h('div', { class: 'note' }, ev.editable ? '여러 날에 걸친 일정은 구글 캘린더에서 고쳐 주세요.' : '읽기 전용 캘린더의 일정이에요.'),
      openG ? h('div', { class: 'acts' }, h('span', { class: 'grow' }), openG) : null);
    placePop(anchor);
    return;
  }

  const fTitle = h('input', { type: 'text', value: ev.title });
  const fAll = h('input', { type: 'checkbox' }); fAll.checked = ev.allDay;
  const fDate = h('input', { type: 'date', value: ev.startDate });
  const fStart = h('input', { type: 'time', value: ev.allDay ? '09:00' : L.fmtMin2(ev.startMin) });
  const fEnd = h('input', { type: 'time', value: ev.allDay ? '10:00' : L.fmtMin2(Math.min(ev.endMin, 1439)) });
  const fLoc = h('input', { type: 'text', value: ev.location, placeholder: '예) 701호' });
  const fMemo = h('textarea', { class: 'in', placeholder: '메모' }); fMemo.value = ev.description;
  const timeRow = h('div', { class: 'row' }, fStart, h('span', { style: 'flex:none;color:var(--ink-3)' }, '~'), fEnd);
  const syncTime = () => { timeRow.style.display = fAll.checked ? 'none' : ''; };
  fAll.onchange = syncTime; syncTime();

  const save = h('button', { class: 'btn pri' }, '저장');
  const del = h('button', { class: 'btn danger' }, '삭제');
  save.onclick = async () => {
    const toMin = v => { const [a, b] = v.split(':').map(Number); return a * 60 + b; };
    const p = fAll.checked ? { allDay: true } : { allDay: false, startMin: toMin(fStart.value || '09:00'), endMin: toMin(fEnd.value || '10:00') };
    if (!p.allDay && p.endMin <= p.startMin) { toast('끝나는 시간이 시작보다 늦어야 해요.', 'error'); return; }
    if (!fDate.value) { toast('날짜를 골라 주세요.', 'error'); return; }
    save.disabled = del.disabled = true;
    try {
      await dc.updateEvent(ev.calendarId, ev.id, {
        summary: fTitle.value.trim() || '(제목 없음)', location: fLoc.value.trim(), description: fMemo.value,
        ...L.googleTimes(fDate.value, p, TZ),
      });
      closePop(); toast('저장했어요 — 휴대폰에도 곧 반영돼요'); refresh(true);
    } catch (e) { toast(`저장하지 못했어요: ${e.message}`, 'error'); save.disabled = del.disabled = false; }
  };
  del.onclick = async () => {
    if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = '한 번 더 누르면 삭제'; return; }
    save.disabled = del.disabled = true;
    try { await dc.deleteEvent(ev.calendarId, ev.id); closePop(); toast('삭제했어요'); refresh(true); } catch (e) { toast(`삭제하지 못했어요: ${e.message}`, 'error'); save.disabled = del.disabled = false; }
  };
  fTitle.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); });

  popAppend(pop, 
    h('div', { class: 'ph', style: `--c:${ev.color}` }, h('span', { class: 'sw' }), h('h3', null, ev.title), closeBtn),
    h('div', { class: 'form' },
      h('label', null, '제목', fTitle),
      h('div', { class: 'row' }, h('label', null, '날짜', fDate), h('label', { class: 'chk', style: 'flex:none;margin-top:16px' }, fAll, '하루 종일')),
      timeRow,
      h('label', null, '장소', fLoc),
      h('label', null, '메모', fMemo)),
    ev.recurring ? h('div', { class: 'note' }, '반복 일정이에요. 여기서 고치면 이 날짜 일정만 바뀌어요.') : null,
    h('div', { class: 'note' }, `캘린더: ${ev.calendarName}`),
    h('div', { class: 'acts' }, del, h('span', { class: 'grow' }), openG, save));
  placePop(anchor);
  fTitle.focus();
}

/* ── 설정 ── */
let sheetTab = 'look';
function openSheet(build) {
  const mask = $('sheetMask'), sh = $('sheet');
  sh.innerHTML = '';
  build(sh);
  mask.hidden = false;
}
function closeSheet() { $('sheetMask').hidden = true; $('sheet').innerHTML = ''; }
$('sheetMask').addEventListener('mousedown', e => { if (e.target === $('sheetMask')) closeSheet(); });

async function setS(patch, { rerender = true, reload = false } = {}) {
  S.settings = await dc.setSettings(patch);
  applyLook();
  if ('syncMinutes' in patch) schedule();
  if (reload) await refresh(true); else if (rerender) render();
}

const toggle = (on, fn) => h('button', { class: 'tg', role: 'switch', 'aria-checked': String(!!on), onclick: fn });
const seg = (opts, cur, fn) => h('div', { class: 'seg' }, opts.map(([v, label]) => h('button', { 'aria-pressed': String(v === cur), onclick: () => fn(v) }, label)));
const opt = (title, sub, ctl, col) => h('div', { class: `opt${col ? ' col' : ''}` }, h('div', { class: 'lab' }, h('b', null, title), sub ? h('small', null, sub) : null), ctl ? h('div', { class: 'ctl' }, ctl) : null);

function openSettings(tab) {
  if (tab) sheetTab = tab;
  closePop();
  if (S.editor) closeEditor(true);
  openSheet(sh => buildSettings(sh));
  if (S.loggedIn && !S.calendars) ensureCalendars().then(() => { if (!$('sheetMask').hidden && sheetTab === 'sync') rebuild(); });
}
function rebuild() { const sh = $('sheet'); const top = sh.scrollTop; sh.innerHTML = ''; buildSettings(sh); sh.scrollTop = top; }

function buildSettings(sh) {
  const s = S.settings;
  const tabs = [['look', '화면'], ['sync', '구글 연동'], ['board', '보강 안내판'], ['about', '정보']];
  sh.append(
    h('div', { class: 'row', style: 'align-items:flex-start' },
      h('div', null, h('h2', null, '설정'), h('div', { class: 'sub' }, '바뀐 내용은 바로 적용돼요.')),
      h('button', { class: 'ib', style: 'flex:none', onclick: closeSheet, title: '닫기', html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' })),
    h('div', { class: 'tabs' }, tabs.map(([k, n]) => h('button', { 'aria-pressed': String(sheetTab === k), onclick: () => { sheetTab = k; rebuild(); } }, n))));

  const up = (patch, o) => setS(patch, o).then(rebuild);

  if (sheetTab === 'look') {
    sh.append(
      opt('보기 방식', '주 단위는 이번 주부터 이어서 보여줘요 (DesktopCal 방식).',
        seg([['weeks', '주 단위'], ['month', '월 단위']], s.view, v => up({ view: v }, { reload: true }))),
      s.view === 'weeks' ? opt('한 번에 보여줄 주', null, seg([[3, '3주'], [4, '4주'], [5, '5주'], [6, '6주'], [8, '8주']], s.weeks, v => up({ weeks: v }, { reload: true }))) : null,
      opt('한 주의 시작', null, seg([[0, '일요일'], [1, '월요일']], s.weekStart, v => up({ weekStart: v }, { reload: true }))),
      opt('테마', null, seg([['light', '밝게'], ['dark', '어둡게']], s.theme, v => up({ theme: v }))),
      opt('배경 투명도', '낮출수록 바탕화면 그림이 비쳐 보여요.',
        h('input', { type: 'range', min: '0.3', max: '1', step: '0.02', value: String(s.opacity), oninput: e => { document.documentElement.style.setProperty('--alpha', e.target.value); }, onchange: e => up({ opacity: +e.target.value }, { rerender: false }) })),
      opt('글자 크기', null, seg([[0.9, '작게'], [1, '보통'], [1.12, '크게'], [1.25, '아주 크게']], s.fontScale, v => up({ fontScale: v }))),
      opt('음력 표시', null, toggle(s.showLunar, () => up({ showLunar: !s.showLunar }))),
      opt('바탕화면에 붙이기', S.pinAvailable || !navigator.userAgent.includes('Windows')
        ? '다른 창 뒤에 머물러요. Win+D(바탕화면 보기)를 누르면 앞으로 나와요.'
        : '이 PC에서는 사용할 수 없어 일반 창처럼 동작해요.', toggle(s.pinToDesktop, () => up({ pinToDesktop: !s.pinToDesktop }, { rerender: false }))),
      opt('위치·크기 잠금', '풀면 위쪽 제목을 끌어 옮기고, 오른쪽 아래 모서리로 크기를 바꿀 수 있어요.', toggle(s.locked, () => up({ locked: !s.locked }, { rerender: false }))),
      opt('윈도우 시작할 때 자동 실행', null, toggle(s.autoStart, () => up({ autoStart: !s.autoStart }, { rerender: false }))));
  }

  if (sheetTab === 'sync') {
    let account;
    if (!S.hasClient) account = opt('구글 연결 준비', '처음 한 번만 구글 인증 파일(JSON)을 불러오면 돼요.', h('button', { class: 'btn sm pri', onclick: () => { closeSheet(); openOnboarding(); } }, '시작하기'));
    else if (!S.loggedIn) account = opt('구글 계정', '로그인하면 일정이 휴대폰·네이버와 함께 바뀌어요.', h('button', { class: 'btn sm pri', onclick: doLogin }, '구글로 로그인'));
    else {
      const prim = (S.calendars || []).find(c => c.primary);
      account = opt('구글 계정', prim ? `${prim.id} 에 연결됨` : '연결됨', h('button', { class: 'btn sm', onclick: async () => { await dc.logout(); S.loggedIn = false; S.calendars = null; await refresh(true); rebuild(); toast('구글 연결을 해제했어요'); } }, '연결 해제'));
    }
    sh.append(account);
    if (S.loggedIn) {
      const cals = (S.calendars || []).filter(c => !c.isBoard && !c.isHoliday);
      const chosen = s.calendars || cals.filter(c => c.selected || c.primary).map(c => c.id);
      sh.append(
        opt('달력에 보여줄 캘린더', cals.length ? null : '불러오는 중…', null, true),
        h('div', { class: 'chips', style: 'margin:-4px 0 6px' }, cals.map(c => h('button', {
          class: 'chip', style: `--c:${c.backgroundColor}`, 'aria-pressed': String(chosen.includes(c.id)),
          onclick: () => { const next = chosen.includes(c.id) ? chosen.filter(x => x !== c.id) : [...chosen, c.id]; up({ calendars: next }, { reload: true }); },
        }, h('i'), c.summary))),
        opt('새 일정을 넣을 캘린더', '칸에 바로 적은 일정이 여기로 들어가요.',
          h('select', { onchange: e => up({ writeCalendar: e.target.value }, { rerender: false }) },
            writableCalendars().map(c => h('option', { value: c.id, selected: c.id === s.writeCalendar ? true : null }, c.summary)))),
        opt('자동 동기화 간격', '휴대폰에서 바꾼 일정이 이 간격으로 들어와요.',
          seg([[1, '1분'], [3, '3분'], [5, '5분'], [10, '10분']], s.syncMinutes, v => up({ syncMinutes: v }, { rerender: false }))),
        opt('휴대폰(안드로이드)', '「구글 캘린더」 앱에 같은 구글 계정으로 로그인하면 끝이에요. 네이버 캘린더에 구글을 연동해 두셨다면 네이버에도 보여요.', null));
    }
  }

  if (sheetTab === 'board') {
    sh.append(
      opt('보강 안내판 일정 보여주기', '「영어 보강 안내판」의 보강·휴강·시험 일정을 달력에 함께 보여줘요.', toggle(s.boardEnabled, () => up({ boardEnabled: !s.boardEnabled }, { reload: true }))));
    if (s.boardEnabled) {
      sh.append(
        opt('달력에 보여줄 종류', null, null, true),
        h('div', { class: 'chips', style: 'margin:-4px 0 6px' }, BOARD_KINDS.map(([k, n, c]) => h('button', {
          class: 'chip', style: `--c:${c}`, 'aria-pressed': String(!!s.boardKinds[k]),
          onclick: () => up({ boardKinds: { ...s.boardKinds, [k]: !s.boardKinds[k] } }, { reload: true }),
        }, h('i'), n))),
        opt('구글 캘린더로 공유', '안내판 일정을 구글 캘린더 「영어 보강 안내판」에 자동으로 넣어요. 휴대폰·네이버에서도 볼 수 있어요. (안내판이 바뀌면 따라서 바뀌어요)',
          toggle(s.boardMirror, () => up({ boardMirror: !s.boardMirror }, { reload: true }))));
      if (s.boardMirror) {
        sh.append(
          opt('공유할 종류', null, null, true),
          h('div', { class: 'chips', style: 'margin:-4px 0 6px' }, BOARD_KINDS.map(([k, n, c]) => h('button', {
            class: 'chip', style: `--c:${c}`, 'aria-pressed': String(!!s.boardMirrorKinds[k]),
            onclick: () => up({ boardMirrorKinds: { ...s.boardMirrorKinds, [k]: !s.boardMirrorKinds[k] } }, { reload: true }),
          }, h('i'), n))),
          opt('지금 구글에 반영하기', S.loggedIn ? '보통은 자동으로 되니 누를 필요 없어요.' : '구글 계정을 먼저 연결해 주세요.',
            h('button', { class: 'btn sm', disabled: S.loggedIn ? null : true, onclick: async e => {
              e.target.disabled = true; e.target.textContent = '반영 중…';
              try { const r = await dc.mirrorBoard(); toast(r ? `반영했어요 (추가 ${r.added} · 삭제 ${r.removed} · 전체 ${r.total})` : '이미 최신이에요'); } catch (x) { toast(x.message, 'error'); }
              e.target.disabled = false; e.target.textContent = '지금 반영';
            } }, '지금 반영')));
      }
      sh.append(opt('안내판 주소', '보통은 바꿀 필요 없어요.', null, true),
        h('input', { type: 'url', value: s.boardUrl, style: 'margin:-4px 0 6px', onchange: e => up({ boardUrl: e.target.value.trim() }, { reload: true }) }));
    }
  }

  if (sheetTab === 'about') {
    sh.append(
      opt('바탕화면 달력', `버전 ${S.version} · 구글 캘린더 + 영어 보강 안내판`, null),
      opt('구글 연결 안내서', '구글 인증 파일 만드는 방법', h('button', { class: 'btn sm', onclick: () => dc.openGuide() }, '열기')),
      opt('설정·기록 폴더', '문제가 생기면 이 폴더의 log.txt 를 확인해 주세요.', h('button', { class: 'btn sm', onclick: () => dc.openLogs() }, '열기')),
      opt('사용 방법', '날짜 칸을 더블클릭해 바로 적고, 일정을 누르면 자세히 고칠 수 있어요. 마우스 휠로 주를 넘겨요.', null),
      opt('프로그램 종료', '트레이(시계 옆) 아이콘에서도 끌 수 있어요.', h('button', { class: 'btn sm danger', onclick: () => dc.quit() }, '종료')));
  }
}

/* ── 처음 연결 ── */
async function doLogin() {
  toast('브라우저에서 구글 로그인을 마쳐 주세요…');
  try {
    await dc.login();
    S.loggedIn = true; S.calendars = null;
    const st = await dc.state(); S.settings = st.settings;
    await ensureCalendars();
    toast('구글 캘린더에 연결됐어요!');
    closeSheet();
    await refresh(true);
  } catch (e) { toast(e.message, 'error'); }
}
function openOnboarding() {
  closePop();
  openSheet(sh => {
    sh.append(
      h('h2', null, '구글 캘린더 연결하기'),
      h('div', { class: 'sub' }, '한 번만 해 두면 이 달력 · 휴대폰 · 네이버 캘린더의 일정이 함께 바뀌어요.'),
      h('div', { class: 'steps' },
        h('div', { class: `step${S.hasClient ? ' done' : ''}` }, h('div', { class: 'sb' },
          h('b', null, '구글 인증 파일 불러오기'),
          h('small', null, '구글 클라우드에서 내려받은 JSON 파일을 골라 주세요. 만드는 방법은 ', h('span', { class: 'link', onclick: () => dc.openGuide() }, '안내서'), '에 그림처럼 순서대로 적어 두었어요. (10분 정도)'),
          h('button', { class: `btn sm${S.hasClient ? '' : ' pri'}`, onclick: async () => {
            try { if (await dc.importClient()) { S.hasClient = true; toast('인증 파일을 불러왔어요'); openOnboarding(); } } catch (e) { toast(e.message, 'error'); }
          } }, S.hasClient ? '다른 파일로 바꾸기' : '파일 선택'))),
        h('div', { class: `step${S.loggedIn ? ' done' : ''}` }, h('div', { class: 'sb' },
          h('b', null, '구글 계정으로 로그인'),
          h('small', null, '브라우저가 열리면 계정을 고르고 "허용"을 눌러 주세요. "확인되지 않은 앱" 화면이 나오면 [고급] → [이동]을 누르면 돼요.'),
          h('button', { class: `btn sm${S.hasClient && !S.loggedIn ? ' pri' : ''}`, disabled: S.hasClient ? null : true, onclick: doLogin }, S.loggedIn ? '다시 로그인' : '구글로 로그인'))),
        h('div', { class: 'step' }, h('div', { class: 'sb' },
          h('b', null, '휴대폰(안드로이드)'),
          h('small', null, '「구글 캘린더」 앱에 같은 계정으로 로그인하면 끝! 보강 안내판 일정은 「영어 보강 안내판」 캘린더로 자동으로 들어가요.')))),
      h('div', { class: 'acts' }, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => { localStorage.setItem('onboardSeen', '1'); closeSheet(); } }, S.loggedIn ? '닫기' : '나중에 할게요')));
  });
}

/* ── 이동·크기 ── */
function step(n) {
  if (S.editor) return;
  closePop();
  if (S.settings.view === 'month') {
    const d = L.dateOf(S.anchor);
    S.anchor = L.iso(new Date(d.getFullYear(), d.getMonth() + n, 1, 12));
  } else S.anchor = L.addDays(S.anchor, 7 * n);
  render(); refresh(false);
}
function goToday() { if (S.editor) return; S.anchor = S.today; render(); refresh(false); }

function bindChrome() {
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('tdy').onclick = goToday;
  $('sync').onclick = () => refresh(true);
  $('gear').onclick = () => openSettings();
  $('lock').onclick = () => setS({ locked: !S.settings.locked }, { rerender: false });

  let acc = 0, lastWheel = 0;
  $('gridwrap').addEventListener('wheel', e => {
    if (S.editor || !$('pop').hidden) return;
    e.preventDefault();
    const now = Date.now();
    if (now - lastWheel > 400) acc = 0;
    lastWheel = now; acc += e.deltaY;
    if (Math.abs(acc) >= 60) { step(acc > 0 ? 1 : -1); acc = 0; lastWheel = now + 150; }
  }, { passive: false });

  // 크기 조절
  const grip = $('grip');
  let drag = null, raf = 0;
  grip.addEventListener('pointerdown', async e => {
    grip.setPointerCapture(e.pointerId);
    drag = { x: e.screenX, y: e.screenY, b: null };
    drag.b = await dc.getBounds();
  });
  grip.addEventListener('pointermove', e => {
    if (!drag || !drag.b) return;
    const w = drag.b.width + (e.screenX - drag.x), hh = drag.b.height + (e.screenY - drag.y);
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => dc.setBounds({ width: w, height: hh }));
  });
  const end = () => { if (drag) { drag = null; setTimeout(render, 50); } };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);

  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (!S.editor) render(); }, 120); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('pop').hidden) closePop();
    else if (!$('sheetMask').hidden) closeSheet();
  });
  window.addEventListener('focus', () => { if (Date.now() - S.lastSync > 60 * 1000 && !S.editor) refresh(false); });

  // 날짜가 바뀌면(자정) 오늘 표시를 옮긴다
  setInterval(() => {
    const t = todayIso();
    if (t !== S.today) { const wasToday = S.anchor === S.today; S.today = t; if (wasToday) S.anchor = t; render(); refresh(false); }
  }, 30 * 1000);
}

/* ── 시작 ── */
async function init() {
  const st = await dc.state();
  Object.assign(S, { settings: st.settings, hasClient: st.hasClient, loggedIn: st.loggedIn, pinAvailable: st.pinAvailable, version: st.version });
  applyLook();
  bindChrome();
  render();
  dc.on('refresh', o => refresh(o && o.force));
  dc.on('open-settings', () => openSettings());
  dc.on('settings', s => { S.settings = s; applyLook(); render(); });
  dc.on('toast', (m, t) => toast(m, t));
  await refresh(false);
  schedule();
  if (S.loggedIn) ensureCalendars();
  else if (!localStorage.getItem('onboardSeen')) openOnboarding();
}
init().catch(e => toast(e.message, 'error'));
