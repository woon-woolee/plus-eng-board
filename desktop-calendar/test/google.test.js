'use strict';
/* node test/google.test.js — 구글 연결 코드를 가짜 응답으로 확인 */
process.env.TZ = 'Asia/Seoul';
const assert = require('assert');
const { Google, AuthError, normalizeEvent } = require('../src/google.js');

const calls = [];
let script = [];
global.fetch = async (url, opt = {}) => {
  calls.push({ url: String(url), method: opt.method || 'GET', auth: opt.headers && opt.headers.Authorization, body: opt.body && String(opt.body) });
  const next = script.shift();
  if (!next) throw new Error('예상 못한 요청: ' + url);
  const { status = 200, json = {} } = typeof next === 'function' ? next(String(url), opt) : next;
  return { ok: status >= 200 && status < 300, status, json: async () => json, clone() { return this; } };
};

let tokens = { refresh_token: 'R1' };
const g = new Google({
  getClient: () => ({ client_id: 'cid', client_secret: 'sec' }),
  loadTokens: () => tokens, saveTokens: t => { tokens = t; }, openBrowser: async () => {},
});

(async () => {
  // 1) 토큰 갱신 후 API 호출 + 페이지 나눠 받기
  script = [
    { json: { access_token: 'A1', expires_in: 3600 } },
    { json: { items: [{ id: 'e1' }], nextPageToken: 'p2' } },
    { json: { items: [{ id: 'e2' }] } },
  ];
  const evs = await g.listEvents('primary', '2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z');
  assert.deepStrictEqual(evs.map(e => e.id), ['e1', 'e2']);
  assert.ok(calls[0].url.includes('oauth2.googleapis.com/token') && calls[0].body.includes('grant_type=refresh_token'));
  assert.strictEqual(calls[1].auth, 'Bearer A1');
  assert.ok(calls[2].url.includes('pageToken=p2'));
  assert.ok(calls[1].url.includes('singleEvents=true'));

  // 2) 401 → 토큰 다시 받아 한 번 더
  calls.length = 0;
  script = [
    { status: 401, json: { error: { message: 'expired' } } },
    { json: { access_token: 'A2', expires_in: 3600 } },
    { json: { id: 'new' } },
  ];
  const made = await g.insertEvent('primary', { summary: 'x' });
  assert.strictEqual(made.id, 'new');
  assert.strictEqual(calls[2].auth, 'Bearer A2');

  // 3) 갱신 토큰이 만료(invalid_grant) → 로그아웃 상태 + AuthError
  g.access = null;
  script = [{ status: 400, json: { error: 'invalid_grant' } }];
  await assert.rejects(g.listCalendars(), AuthError);
  assert.strictEqual(tokens, null);
  assert.strictEqual(g.isLoggedIn(), false);

  // 4) 삭제: 이미 지워진 일정(410)은 오류 아님
  tokens = { refresh_token: 'R2' };
  script = [{ json: { access_token: 'A3', expires_in: 3600 } }, { status: 410, json: {} }];
  assert.strictEqual(await g.deleteEvent('primary', 'gone'), null);

  // 5) 일정 정리 (PC 시간대 = 서울)
  const cal = { id: 'me', summary: '내 캘린더', accessRole: 'owner', backgroundColor: '#123456' };
  const colors = { event: { 11: { background: '#dc2127' } } };
  let n = normalizeEvent({ id: 'a', summary: '회의', start: { dateTime: '2026-12-05T14:00:00+09:00' }, end: { dateTime: '2026-12-05T15:30:00+09:00' } }, cal, colors);
  assert.deepStrictEqual([n.startDate, n.endDate, n.startMin, n.endMin, n.allDay, n.color, n.editable], ['2026-12-05', '2026-12-05', 840, 930, false, '#123456', true]);
  n = normalizeEvent({ id: 'b', summary: '여행', colorId: '11', start: { date: '2026-12-10' }, end: { date: '2026-12-13' } }, cal, colors);
  assert.deepStrictEqual([n.startDate, n.endDate, n.allDay, n.color], ['2026-12-10', '2026-12-12', true, '#dc2127']);
  n = normalizeEvent({ id: 'c', summary: '야간', start: { dateTime: '2026-12-05T22:00:00+09:00' }, end: { dateTime: '2026-12-06T00:00:00+09:00' } }, cal, colors);
  assert.deepStrictEqual([n.startDate, n.endDate, n.endMin], ['2026-12-05', '2026-12-05', 1440]);
  n = normalizeEvent({ id: 'd', start: { dateTime: '2026-12-05T13:00:00Z' }, end: { dateTime: '2026-12-05T14:00:00Z' }, recurringEventId: 'r' }, { ...cal, accessRole: 'reader' }, colors);
  assert.deepStrictEqual([n.startDate, n.startMin, n.title, n.recurring, n.editable], ['2026-12-05', 22 * 60, '(제목 없음)', true, false]);
  assert.strictEqual(normalizeEvent({ id: 'x', status: 'cancelled', start: { date: '2026-12-01' } }, cal, colors), null);
  // 6) 로그인: 브라우저 → 127.0.0.1 로 돌아오는 코드 → 토큰 교환 (PKCE)
  const http = require('http');
  tokens = null;
  let authUrl;
  const g2 = new Google({
    getClient: () => ({ client_id: 'cid', client_secret: 'sec' }),
    loadTokens: () => tokens, saveTokens: t => { tokens = t; },
    openBrowser: async url => {
      authUrl = new URL(url);
      const back = `${authUrl.searchParams.get('redirect_uri')}/?code=CODE&state=${authUrl.searchParams.get('state')}`;
      setTimeout(() => http.get(back, r => r.resume()), 20);
    },
  });
  calls.length = 0;
  script = [{ json: { access_token: 'AL', refresh_token: 'RL', expires_in: 3600 } }];
  await g2.login();
  assert.strictEqual(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(authUrl.searchParams.get('access_type'), 'offline');
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(authUrl.searchParams.get('redirect_uri')));
  assert.ok(calls[0].body.includes('code=CODE') && calls[0].body.includes('code_verifier='));
  assert.deepStrictEqual(tokens, { refresh_token: 'RL' });

  // 잘못된 state 는 거절
  const g3 = new Google({
    getClient: () => ({ client_id: 'cid', client_secret: 'sec' }), loadTokens: () => null, saveTokens: () => {},
    openBrowser: async url => { const u = new URL(url); setTimeout(() => http.get(`${u.searchParams.get('redirect_uri')}/?code=X&state=evil`, r => r.resume()), 20); },
  });
  await assert.rejects(g3.login(), /실패/);
  console.log('ok — google client');
})().catch(e => { console.error(e); process.exit(1); });
