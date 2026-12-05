'use strict';
/*
 * 「영어 보강 안내판」(index.html) 읽기.
 *
 * 안내판은 일정 데이터를 HTML 안에 JSON 으로 담고 있다.
 *   <script id="st" type="application/json">[...]</script>  ← 항목(ITEMS)
 *   <script>const DATA={...}</script>                       ← 반 목록·공휴일·기본 수업표
 * 화면에 무엇을 그릴지는 안내판의 occ() / month() 와 같은 규칙으로 계산한다.
 */
const crypto = require('crypto');

const WD = ['월', '화', '수', '목', '금', '토', '일'];

function pad(n) { return String(n).padStart(2, '0'); }
function isoOf(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function dateOf(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d, 12); }
function addDays(iso, n) { const d = dateOf(iso); d.setDate(d.getDate() + n); return isoOf(d); }
function mondayOf(iso) { const d = dateOf(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoOf(d); }

function parseBoard(html) {
  if (typeof html !== 'string') throw new Error('안내판 내용이 비어 있습니다.');
  const st = html.match(/<script id="st" type="application\/json">([\s\S]*?)<\/script>/);
  if (!st) throw new Error('안내판에서 일정 데이터를 찾지 못했습니다.');
  let items;
  try { items = JSON.parse(st[1]); } catch (e) { throw new Error('안내판 일정 데이터를 읽지 못했습니다.'); }
  if (!Array.isArray(items)) items = [];

  let data = {};
  const dm = html.match(/const DATA=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
  if (dm) { try { data = JSON.parse(dm[1]); } catch (e) { data = {}; } }

  const upd = html.match(/\$\("upd"\)\.textContent="([^"]*)"/);
  return {
    items,
    classes: Array.isArray(data.C) ? data.C.map(c => c.n) : [],
    holidays: data.HOL && typeof data.HOL === 'object' ? data.HOL : {},
    baseTimetable: Array.isArray(data.CL) ? data.CL : [],
    updatedLabel: upd ? upd[1] : '',
  };
}

/* 안내판 occ() 와 같은 규칙: 한 주(월~일) 단위로 정규 수업·강사 피드백·보강을 뽑는다. */
function weekBlocks(board, days) {
  const out = [];
  const ITEMS = board.items;
  const offd = new Set(ITEMS.filter(i => i.k === 'off').map(i => i.d));
  const CLI = ITEMS.find(i => i.k === 'cl');
  const list = (CLI && CLI.list) || board.baseTimetable || [];
  for (const x of list) {
    const d0 = days[WD.indexOf(x.d)];
    if (!d0) continue;
    if (!x.gf) {
      const ov = ITEMS.find(i => i.k === 'clo' && i.d === d0 && i.cls === x.t);
      if (ov && ov.hide) continue;
      const d = (ov && ov.iso) || d0;
      if (!days.includes(d) || offd.has(d)) continue;
      out.push({
        kind: 'cls', title: (ov && ov.t) || x.t, cls: x.t, date: d,
        a: (ov && ov.a != null) ? ov.a : x.a, b: (ov && ov.b != null) ? ov.b : x.b,
        room: (ov && ov.r != null) ? ov.r : (x.r || ''), note: '', who: [],
      });
      continue;
    }
    if (offd.has(d0)) continue;
    const ov = ITEMS.find(i => i.k === 'gfo' && i.d === d0 && i.base === x.key);
    if (ov && ov.hide) continue;
    out.push({
      kind: 'gf', title: (ov && ov.t) || x.t, cls: '강사 피드백', date: d0,
      a: (ov && ov.a != null) ? ov.a : x.a, b: (ov && ov.b != null) ? ov.b : x.b,
      room: (ov && ov.r != null) ? ov.r : (x.r || ''), note: (ov && ov.n) || '', who: x.who || [],
    });
  }
  for (const i of ITEMS) {
    if (i.k !== 'mk' || !days.includes(i.d)) continue;
    out.push({
      kind: 'mk', title: i.t || (i.n || '').split(' — ')[0] || i.c, cls: i.c, date: i.d,
      a: i.a, b: i.b, room: i.r || '', note: i.n || '', who: [],
    });
  }
  return out;
}

const isEngExam = i => i.k === 'nt2' && /영어 시험일/.test(i.n || '');

/*
 * from~to(포함) 사이의 안내판 일정을 모두 펼친다.
 * kind: cls(정규 수업) gf(강사 피드백) mk(보강) off(휴강) nt2(공지) — 영어 시험일은 eng=true
 */
function occurrences(board, from, to) {
  const out = [];
  for (let mon = mondayOf(from); mon <= to; mon = addDays(mon, 7)) {
    const days = [...Array(7)].map((_, k) => addDays(mon, k));
    for (const o of weekBlocks(board, days)) {
      if (o.date >= from && o.date <= to) out.push(o);
    }
  }
  const seen = new Map(); // 같은 날 같은 공지(반만 다른 것)는 하나로 합친다
  for (const i of board.items) {
    if ((i.k !== 'off' && i.k !== 'nt2') || !i.d || i.d < from || i.d > to) continue;
    const text = (i.n || '').trim();
    const same = `${i.d}|${i.k}|${text}|${i.a}|${i.b}`;
    if (seen.has(same)) {
      const o = seen.get(same);
      if (i.c && !o.cls.split(', ').includes(i.c)) o.cls = o.cls ? `${o.cls}, ${i.c}` : i.c;
      continue;
    }
    const o = {
      kind: i.k, eng: isEngExam(i),
      title: i.k === 'off' ? (text.split(' — ')[0] || '휴강') : (i.t || text.split(/\s{2,}/)[0] || i.c),
      cls: i.c || '', date: i.d, a: i.a == null ? null : i.a, b: i.b == null ? null : i.b,
      room: i.r || '', note: text, who: [],
    };
    seen.set(same, o);
    out.push(o);
  }
  for (const o of out) {
    if (o.eng == null) o.eng = false;
    o.key = keyOf(o);
  }
  out.sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : (p.a == null ? -1 : q.a == null ? 1 : p.a - q.a)));
  return out;
}

/* 안내판 항목 id 는 갱신 때마다 새로 매겨지므로, 내용으로 키를 만든다. */
function keyOf(o) {
  const s = JSON.stringify([o.kind, o.date, o.a, o.b, o.title, o.cls, o.room, o.note, o.who, o.eng]);
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
}

module.exports = { parseBoard, occurrences, addDays, mondayOf, isoOf };
