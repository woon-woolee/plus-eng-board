'use strict';
/* node test/dates.test.js — 화면 도우미 · 안내판 해석 확인 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const L = require('../renderer/lib.js');
const B = require('../src/board.js');
const M = require('../src/mirror.js');

// 한 줄 해석
assert.deepStrictEqual(L.parseLine('14:00 회의'), { allDay: false, title: '회의', startMin: 840, endMin: 900 });
assert.deepStrictEqual(L.parseLine('9:30-11:00 상담'), { allDay: false, title: '상담', startMin: 570, endMin: 660 });
assert.deepStrictEqual(L.parseLine('19:00~20:30 보강 준비'), { allDay: false, title: '보강 준비', startMin: 1140, endMin: 1230 });
assert.deepStrictEqual(L.parseLine('14시 회의'), { allDay: false, title: '회의', startMin: 840, endMin: 900 });
assert.deepStrictEqual(L.parseLine('14시 30분 회의'), { allDay: false, title: '회의', startMin: 870, endMin: 930 });
assert.deepStrictEqual(L.parseLine('23:30 마감'), { allDay: false, title: '마감', startMin: 1410, endMin: 1439 });
assert.deepStrictEqual(L.parseLine('시험지 인쇄'), { allDay: true, title: '시험지 인쇄' });
assert.deepStrictEqual(L.parseLine('2026 계획'), { allDay: true, title: '2026 계획' });
assert.deepStrictEqual(L.parseLine('25:00 이상한 시간'), { allDay: true, title: '25:00 이상한 시간' });
assert.strictEqual(L.parseLine('   '), null);
assert.strictEqual(L.eventToLine({ allDay: false, title: '회의', startMin: 840, endMin: 900 }), '14:00 회의');
assert.strictEqual(L.eventToLine({ allDay: false, title: '상담', startMin: 570, endMin: 660 }), '09:30-11:00 상담');
for (const t of ['14:00 회의', '09:30-11:00 상담', '시험지 인쇄']) {
  const p = L.parseLine(t); assert.strictEqual(L.eventToLine(p), t);
}

// 고친 글 비교
const a = { id: 'a', allDay: true, title: '인쇄' };
const b = { id: 'b', allDay: false, title: '회의', startMin: 840, endMin: 900 };
const c = { id: 'c', allDay: false, title: '상담', startMin: 570, endMin: 660 };
let d = L.diffLines([a, b, c], '인쇄\n14:00 회의\n09:30-11:00 상담\n');
assert.deepStrictEqual([d.creates.length, d.updates.length, d.deletes.length], [0, 0, 0]);
d = L.diffLines([a, b, c], '인쇄\n15:00 회의\n09:30-11:00 상담\n새 일정');
assert.strictEqual(d.updates.length, 1); assert.strictEqual(d.updates[0].ev.id, 'b'); assert.strictEqual(d.updates[0].parsed.startMin, 900);
assert.strictEqual(d.creates.length, 1); assert.strictEqual(d.creates[0].title, '새 일정');
assert.strictEqual(d.deletes.length, 0);
d = L.diffLines([a, b, c], '14:00 회의');
assert.deepStrictEqual(d.deletes.map(x => x.id).sort(), ['a', 'c']);
d = L.diffLines([a, b], '');
assert.strictEqual(d.deletes.length, 2);
d = L.diffLines([], '하나\n\n둘');
assert.strictEqual(d.creates.length, 2);

// 구글 시간
assert.deepStrictEqual(L.googleTimes('2026-12-31', { allDay: true }, 'Asia/Seoul').end.date, '2027-01-01');
assert.strictEqual(L.googleTimes('2026-12-05', { allDay: false, startMin: 840, endMin: 900 }, 'Asia/Seoul').start.dateTime, '2026-12-05T14:00:00');

// 보기 범위
assert.deepStrictEqual(L.viewRange('2026-12-05', 'weeks', 5, 0), { start: '2026-11-29', days: 35 });
assert.deepStrictEqual(L.viewRange('2026-12-05', 'weeks', 4, 1), { start: '2026-11-30', days: 28 });
const m = L.viewRange('2026-12-15', 'month', 5, 0);
assert.strictEqual(m.start, '2026-11-29'); assert.ok(m.days >= 35);
const feb = L.viewRange('2026-02-10', 'month', 5, 0); // 2026-02-01 은 일요일
assert.strictEqual(feb.start, '2026-02-01');

// 음력 (2026-12-05 = 음력 10월 27일)
const lu = L.lunar('2026-12-05');
if (lu) assert.deepStrictEqual([lu.m, lu.d], [10, 27]);
const ny = L.lunar('2026-02-17'); // 설날
if (ny) assert.deepStrictEqual([ny.m, ny.d], [1, 1]);

// 안내판
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
const bd = B.parseBoard(html);
assert.ok(bd.items.length > 10);
assert.ok(bd.classes.includes('고2 한여'));
const occ = B.occurrences(bd, '2026-09-20', '2026-10-08');
const one = (date, kind, pred = () => true) => occ.filter(o => o.date === date && o.kind === kind && pred(o));
assert.strictEqual(one('2026-09-24', 'off').length, 1);                    // 추석 휴강
assert.strictEqual(one('2026-09-24', 'cls').length, 0);                    // 휴강일엔 정규수업 없음
assert.strictEqual(one('2026-09-27', 'gf').length, 0);                     // 숨긴 피드백
assert.strictEqual(one('2026-09-20', 'gf')[0].a, 840);                     // 시간 바뀐 피드백
assert.strictEqual(one('2026-09-30', 'nt2', o => o.eng && /동삭중/.test(o.note)).length, 1);  // 영어 시험일 (반 2개 → 하나로)
assert.strictEqual(one('2026-09-30', 'nt2', o => /동삭중/.test(o.note))[0].cls, '중2 연합, 중3 연합');
assert.ok(one('2026-10-04', 'mk').length >= 1);
const keys = new Set(occ.map(o => o.key));
assert.strictEqual(keys.size, occ.length, '키가 겹치면 안 됨');
assert.deepStrictEqual(B.occurrences(bd, '2026-09-20', '2026-10-08').map(o => o.key), occ.map(o => o.key), '같은 내용이면 같은 키');

// 구글로 보낼 내용
const mk = one('2026-09-20', 'mk')[0];
const body = M.eventBodyOf(mk);
assert.strictEqual(body.start.dateTime, '2026-09-20T11:00:00');
assert.strictEqual(body.extendedProperties.private.dcKey, mk.key);
assert.ok(body.summary.startsWith('[보강]'));
const off = M.eventBodyOf(one('2026-09-24', 'off')[0]);
assert.deepStrictEqual([off.start.date, off.end.date], ['2026-09-24', '2026-09-25']);

console.log(`ok — ${occ.length} board occurrences checked`);
