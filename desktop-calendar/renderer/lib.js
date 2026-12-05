/* 화면과 테스트에서 함께 쓰는 순수 함수들 (브라우저: window.DCLib / Node: module.exports) */
(function (root) {
  'use strict';
  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dateOf = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (s, n) => { const d = dateOf(s); d.setDate(d.getDate() + n); return iso(d); };
  const dow = s => dateOf(s).getDay();
  const fmtMin = m => `${Math.floor(m / 60)}:${pad(m % 60)}`;
  const fmtMin2 = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

  /** 화면 첫 칸 날짜와 보여줄 날짜 수 */
  function viewRange(anchorIso, view, weeks, weekStart) {
    if (view === 'month') {
      const a = dateOf(anchorIso);
      const first = iso(new Date(a.getFullYear(), a.getMonth(), 1, 12));
      const back = (dow(first) - weekStart + 7) % 7;
      const start = addDays(first, -back);
      const lastDay = new Date(a.getFullYear(), a.getMonth() + 1, 0, 12);
      const span = Math.ceil((back + lastDay.getDate()) / 7);
      return { start, days: Math.max(5, span) * 7 };
    }
    const back = (dow(anchorIso) - weekStart + 7) % 7;
    return { start: addDays(anchorIso, -back), days: weeks * 7 };
  }

  /* ── 음력 (한국 음력: Intl 'dangi' 달력) ── */
  let lunarFmt = null;
  function lunar(s) {
    try {
      if (!lunarFmt) lunarFmt = new Intl.DateTimeFormat('ko-KR-u-ca-dangi', { month: 'numeric', day: 'numeric' });
      const parts = lunarFmt.formatToParts(dateOf(s));
      const m = parts.find(p => p.type === 'month');
      const d = parts.find(p => p.type === 'day');
      if (!m || !d) return null;
      const leap = /윤|bis|leap/i.test(m.value) || parts.some(p => p.type === 'isLeapMonth' && p.value);
      return { m: parseInt(m.value.replace(/\D/g, ''), 10), d: parseInt(d.value, 10), leap };
    } catch (e) { return null; }
  }

  /* ── "한 줄 = 한 일정" ──
     "14:00 회의"        → 14:00~15:00
     "14:00-15:30 회의"  → 14:00~15:30 (~ 도 됨)
     "14시 회의"          → 14:00~15:00
     "회의"               → 하루 종일 */
  const LINE = /^\s*(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분)?)\s*(?:[-~]\s*(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분)?))?\s+(.+?)\s*$/;
  function parseLine(line) {
    const text = String(line || '').trim();
    if (!text) return null;
    const m = text.match(LINE);
    if (m) {
      const h1 = +m[1], n1 = +(m[2] || m[3] || 0);
      if (h1 < 24 && n1 < 60) {
        const startMin = h1 * 60 + n1;
        let endMin = startMin + 60;
        if (m[4] != null) {
          const h2 = +m[4], n2 = +(m[5] || m[6] || 0);
          if (h2 <= 24 && n2 < 60) endMin = h2 * 60 + n2;
        }
        if (endMin <= startMin) endMin = startMin + 60;
        endMin = Math.min(endMin, 23 * 60 + 59);
        if (endMin <= startMin) endMin = Math.min(startMin + 1, 23 * 60 + 59);
        return { allDay: false, title: m[7], startMin, endMin };
      }
    }
    return { allDay: true, title: text };
  }

  function eventToLine(ev) {
    if (ev.allDay) return ev.title;
    const dur = ev.endMin - ev.startMin;
    const range = dur === 60 ? fmtMin2(ev.startMin) : `${fmtMin2(ev.startMin)}-${fmtMin2(ev.endMin)}`;
    return `${range} ${ev.title}`;
  }

  const sameParsed = (p, ev) => p.allDay === ev.allDay && p.title === ev.title &&
    (p.allDay || (p.startMin === ev.startMin && p.endMin === ev.endMin));

  /**
   * 칸에서 고친 글을 원래 일정 목록과 비교해 만들기/고치기/지우기로 나눈다.
   * @param {Array} originals 그 칸에서 글로 고칠 수 있는 일정 (화면 순서)
   * @param {string} text     고친 글 전체
   */
  function diffLines(originals, text) {
    const parsed = String(text || '').split(/\r?\n/).map(parseLine).filter(Boolean);
    const left = originals.slice();
    const pending = [];
    for (const p of parsed) {
      const i = left.findIndex(ev => sameParsed(p, ev));
      if (i >= 0) left.splice(i, 1);
      else pending.push(p);
    }
    const updates = [], creates = [];
    pending.forEach((p, k) => {
      if (k < left.length) updates.push({ ev: left[k], parsed: p });
      else creates.push(p);
    });
    const deletes = left.slice(pending.length);
    return { creates, updates, deletes };
  }

  /** 구글 일정 만들기/고치기 본문 */
  function googleTimes(date, p, tz) {
    if (p.allDay) {
      return { start: { date, dateTime: null, timeZone: null }, end: { date: addDays(date, 1), dateTime: null, timeZone: null } };
    }
    return {
      start: { date: null, dateTime: `${date}T${fmtMin2(p.startMin)}:00`, timeZone: tz },
      end: { date: null, dateTime: `${date}T${fmtMin2(p.endMin)}:00`, timeZone: tz },
    };
  }

  const api = { pad, iso, dateOf, addDays, dow, fmtMin, fmtMin2, viewRange, lunar, parseLine, eventToLine, diffLines, googleTimes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DCLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
