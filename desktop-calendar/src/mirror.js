'use strict';
/*
 * 안내판 일정 → 구글 캘린더 「영어 보강 안내판」 캘린더로 옮겨 싣기 (한 방향)
 *
 * - 이 캘린더는 프로그램이 전부 관리한다. 안내판에 없는 일정은 지우고, 새로 생긴 일정은 넣는다.
 * - 안내판 항목 id 는 갱신 때마다 바뀌므로 내용으로 만든 키(o.key)를 구글 일정에 숨겨 두고 비교한다.
 * - 휴대폰(구글 캘린더 앱)과, 구글을 연동해 둔 네이버 캘린더에서 같은 일정을 볼 수 있다.
 */
const { addDays } = require('./board');

const CAL_NAME = '영어 보강 안내판';
const TZ = 'Asia/Seoul';
const COLOR = { mk: '10', off: '11', eng: '11', nt2: '5', gf: '9', cls: '8' };
const LABEL = { cls: '정규 수업', gf: '강사 피드백', mk: '보강', off: '휴강', nt2: '공지', eng: '영어 시험일' };

const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function summaryOf(o) {
  if (o.kind === 'mk') return `[보강] ${o.title}`;
  if (o.kind === 'off') return `[휴강] ${o.title}`;
  if (o.kind === 'gf') return `[피드백] ${o.title}`;
  if (o.kind === 'cls') return `[수업] ${o.title}`;
  if (o.eng) return o.note.replace(/\s{2,}.*/, '') || o.title;
  return `[공지] ${o.note.replace(/\s{2,}/g, ' ') || o.title}`;
}

function eventBodyOf(o) {
  const lines = [`분류: ${o.eng ? LABEL.eng : LABEL[o.kind]}`];
  if (o.who && o.who.length) lines.push(`대상: ${o.who.join(', ')}`);
  else if (o.cls) lines.push(`반: ${o.cls}`);
  if (o.room) lines.push(`호실: ${o.room}`);
  if (o.note && o.note !== o.title) lines.push(`내용: ${o.note}`);
  lines.push('', '※ 영어 보강 안내판에서 자동으로 옮겨 온 일정입니다. 수정은 수업보드에서 해 주세요.');
  const body = {
    summary: summaryOf(o),
    location: o.room || undefined,
    description: lines.join('\n'),
    colorId: COLOR[o.eng ? 'eng' : o.kind],
    transparency: o.a == null ? 'transparent' : 'opaque',
    reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { dcBoard: '1', dcKey: o.key } },
  };
  if (o.a == null) {
    body.start = { date: o.date };
    body.end = { date: addDays(o.date, 1) };
  } else {
    const b = o.b != null && o.b > o.a ? Math.min(o.b, 1439) : Math.min(o.a + 60, 1439);
    body.start = { dateTime: `${o.date}T${hhmm(o.a)}:00`, timeZone: TZ };
    body.end = { dateTime: `${o.date}T${hhmm(b)}:00`, timeZone: TZ };
  }
  return body;
}

/** 프로그램 전용 캘린더를 찾거나 만든다. */
async function ensureCalendar(google, knownId) {
  const list = await google.listCalendars();
  let cal = knownId && list.find(c => c.id === knownId && c.accessRole === 'owner');
  if (!cal) cal = list.find(c => c.summary === CAL_NAME && c.accessRole === 'owner');
  if (cal) return cal.id;
  const made = await google.createCalendar(CAL_NAME, '영어 보강 안내판(수업보드) 일정이 바탕화면 달력을 통해 자동으로 들어옵니다.');
  try { await google.patchCalendarListEntry(made.id, { backgroundColor: '#33b679', foregroundColor: '#ffffff', selected: true }); } catch (e) { /* 색은 못 바꿔도 괜찮다 */ }
  return made.id;
}

/**
 * @param {object} o
 * @param {import('./google').Google} o.google
 * @param {string} o.calendarId
 * @param {Array} o.wanted   occurrences() 결과 중 옮길 것만
 * @param {string} o.from    YYYY-MM-DD (포함)
 * @param {string} o.to      YYYY-MM-DD (포함)
 */
async function mirror({ google, calendarId, wanted, from, to }) {
  const timeMin = new Date(`${from}T00:00:00+09:00`).toISOString();
  const timeMax = new Date(`${addDays(to, 1)}T00:00:00+09:00`).toISOString();
  const existing = await google.listEvents(calendarId, timeMin, timeMax, { privateExtendedProperty: 'dcBoard=1', orderBy: undefined });

  const want = new Map(wanted.map(o => [o.key, o]));
  const have = new Map();
  const removals = [];
  for (const ev of existing) {
    const k = ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.dcKey;
    const evDate = (ev.start && (ev.start.date || (ev.start.dateTime || '').slice(0, 10))) || '';
    if (evDate && (evDate < from || evDate > to)) continue; // 범위 끝에 걸친 일정은 건드리지 않음
    if (!k || !want.has(k) || have.has(k)) removals.push(ev);
    else have.set(k, ev);
  }
  const adds = wanted.filter(o => !have.has(o.key));

  let added = 0, removed = 0;
  for (const ev of removals) { await google.deleteEvent(calendarId, ev.id); removed++; }
  for (const o of adds) { await google.insertEvent(calendarId, eventBodyOf(o)); added++; }
  return { added, removed, total: wanted.length };
}

module.exports = { mirror, ensureCalendar, eventBodyOf, CAL_NAME, LABEL };
