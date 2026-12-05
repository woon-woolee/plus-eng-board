'use strict';
/* node test/mirror.test.js — 안내판 → 구글 옮겨 싣기를 가짜 구글로 확인 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const B = require('../src/board.js');
const { mirror, ensureCalendar, CAL_NAME } = require('../src/mirror.js');

function fakeGoogle() {
  const cal = []; let n = 0;
  const calendars = [{ id: 'primary@x', summary: '나', accessRole: 'owner', primary: true }];
  return {
    cal, calendars,
    async listCalendars() { return calendars; },
    async createCalendar(summary) { const c = { id: `board${++n}`, summary, accessRole: 'owner' }; calendars.push(c); return c; },
    async patchCalendarListEntry() {},
    async listEvents(id, tmin, tmax, extra) {
      assert.strictEqual(extra.privateExtendedProperty, 'dcBoard=1');
      return cal.filter(e => {
        const s = e.start.date ? new Date(`${e.start.date}T00:00:00+09:00`) : new Date(`${e.start.dateTime}+09:00`);
        return s >= new Date(tmin) && s < new Date(tmax);
      });
    },
    async insertEvent(id, body) { const e = { ...body, id: `e${++n}` }; cal.push(e); return e; },
    async deleteEvent(id, eid) { const i = cal.findIndex(e => e.id === eid); if (i >= 0) cal.splice(i, 1); },
  };
}

(async () => {
  const g = fakeGoogle();
  const id = await ensureCalendar(g, null);
  assert.strictEqual(g.calendars.find(c => c.id === id).summary, CAL_NAME);
  assert.strictEqual(await ensureCalendar(g, null), id, '두 번째엔 새로 만들지 않음');

  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const bd = B.parseBoard(html);
  const from = '2026-09-14', to = '2026-10-20';
  const wanted = B.occurrences(bd, from, to).filter(o => o.kind !== 'cls');

  let r = await mirror({ google: g, calendarId: id, wanted, from, to });
  assert.deepStrictEqual([r.added, r.removed], [wanted.length, 0]);
  r = await mirror({ google: g, calendarId: id, wanted, from, to });
  assert.deepStrictEqual([r.added, r.removed], [0, 0], '두 번 돌려도 그대로');

  // 안내판에서 보강 하나의 호실이 바뀌고, 하나가 사라진 경우
  const changed = wanted.map(o => ({ ...o }));
  const mk = changed.find(o => o.kind === 'mk');
  mk.room = '999호'; mk.key = 'changed-key';
  const gone = changed.findIndex(o => o.kind === 'mk' && o !== mk);
  changed.splice(gone, 1);
  r = await mirror({ google: g, calendarId: id, wanted: changed, from, to });
  assert.deepStrictEqual([r.added, r.removed], [1, 2]);
  assert.strictEqual(g.cal.length, changed.length);
  assert.ok(g.cal.some(e => e.location === '999호'));

  // 중복이 생겨도 하나만 남김
  g.cal.push({ ...g.cal[0], id: 'dup' });
  r = await mirror({ google: g, calendarId: id, wanted: changed, from, to });
  assert.deepStrictEqual([r.added, r.removed], [0, 1]);

  // 범위 밖(지난) 일정은 지우지 않음
  const before = g.cal.length;
  r = await mirror({ google: g, calendarId: id, wanted: changed.filter(o => o.date >= '2026-09-21'), from: '2026-09-21', to });
  assert.strictEqual(r.removed, 0);
  assert.strictEqual(g.cal.length, before);
  console.log(`ok — mirrored ${wanted.length} events`);
})().catch(e => { console.error(e); process.exit(1); });
