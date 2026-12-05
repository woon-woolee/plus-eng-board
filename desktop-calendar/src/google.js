'use strict';
/*
 * 구글 캘린더 연결 (OAuth 2.0 데스크톱 앱 방식 + Calendar API v3)
 * - 로그인: 브라우저로 구글 로그인 → 이 PC(127.0.0.1)로 돌아오는 코드 받기 (PKCE)
 * - 갱신 토큰은 Windows 자격 증명 보호(safeStorage)로 암호화해 이 PC에만 저장
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');

const SCOPE = 'https://www.googleapis.com/auth/calendar';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

class AuthError extends Error {}
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function readClientFile(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw new Error('파일을 읽지 못했습니다. 구글 클라우드에서 내려받은 JSON 파일이 맞는지 확인해 주세요.');
  }
  const c = j.installed || j.web || j;
  if (!c.client_id || !c.client_secret) {
    throw new Error('client_id / client_secret 이 없는 파일입니다. "데스크톱 앱" 유형으로 만든 OAuth 클라이언트 JSON을 선택해 주세요.');
  }
  if (j.web && !j.installed) {
    throw new Error('"웹 애플리케이션" 유형의 키입니다. 안내서대로 "데스크톱 앱" 유형으로 다시 만들어 주세요.');
  }
  return { client_id: c.client_id, client_secret: c.client_secret };
}

class Google {
  /**
   * @param {object} o
   * @param {() => object|null} o.getClient   {client_id, client_secret}
   * @param {() => object|null} o.loadTokens
   * @param {(t: object|null) => void} o.saveTokens
   * @param {(url: string) => Promise<void>} o.openBrowser
   */
  constructor(o) {
    this.o = o;
    this.access = null;
    this.accessExp = 0;
    this.refreshing = null;
  }

  hasClient() { return !!this.o.getClient(); }
  isLoggedIn() { const t = this.o.loadTokens(); return !!(t && t.refresh_token); }

  async login() {
    const client = this.o.getClient();
    if (!client) throw new Error('먼저 구글 인증 파일(JSON)을 불러와 주세요.');
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const server = http.createServer();
    await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
    const redirect = `http://127.0.0.1:${server.address().port}`;

    const codePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('로그인 시간이 지났습니다. 다시 시도해 주세요.')), 5 * 60 * 1000);
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirect);
        if (u.pathname !== '/') { res.writeHead(404); res.end(); return; }
        const ok = u.searchParams.get('code') && u.searchParams.get('state') === state;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta charset="utf-8"><title>바탕화면 달력</title>
<body style="font-family:'Malgun Gothic',sans-serif;display:grid;place-items:center;height:90vh;color:#222">
<div style="text-align:center"><h2>${ok ? '✅ 연결되었습니다' : '⚠️ 연결하지 못했습니다'}</h2>
<p>${ok ? '이 창을 닫고 바탕화면 달력으로 돌아가세요.' : '바탕화면 달력에서 다시 시도해 주세요.'}</p></div></body>`);
        clearTimeout(timer);
        if (ok) resolve(u.searchParams.get('code'));
        else reject(new Error(u.searchParams.get('error') === 'access_denied'
          ? '구글 로그인에서 권한 허용을 하지 않았습니다.' : '구글 로그인에 실패했습니다.'));
      });
    });

    const url = `${AUTH_URL}?${new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
      code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline',
      prompt: 'consent', state,
    })}`;
    try {
      await this.o.openBrowser(url);
      const code = await codePromise;
      const tok = await this.tokenRequest({
        code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code',
      });
      if (!tok.refresh_token) throw new Error('구글에서 갱신 토큰을 받지 못했습니다. 다시 시도해 주세요.');
      this.o.saveTokens({ refresh_token: tok.refresh_token });
      this.access = tok.access_token;
      this.accessExp = Date.now() + (tok.expires_in - 60) * 1000;
    } finally {
      server.close();
    }
  }

  logout() {
    const t = this.o.loadTokens();
    this.o.saveTokens(null);
    this.access = null; this.accessExp = 0;
    if (t && t.refresh_token) {
      fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh_token)}`, { method: 'POST' })
        .catch(() => {});
    }
  }

  async tokenRequest(params) {
    const client = this.o.getClient();
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, ...params }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (j.error === 'invalid_grant') {
        this.o.saveTokens(null);
        throw new AuthError('구글 연결이 만료되었습니다. 설정에서 다시 로그인해 주세요.');
      }
      throw new ApiError(r.status, `구글 인증 오류: ${j.error_description || j.error || r.status}`);
    }
    return j;
  }

  async token() {
    if (this.access && Date.now() < this.accessExp) return this.access;
    if (this.refreshing) return this.refreshing;
    const t = this.o.loadTokens();
    if (!t || !t.refresh_token) throw new AuthError('구글 계정에 로그인되어 있지 않습니다.');
    this.refreshing = (async () => {
      try {
        const j = await this.tokenRequest({ refresh_token: t.refresh_token, grant_type: 'refresh_token' });
        this.access = j.access_token;
        this.accessExp = Date.now() + (j.expires_in - 60) * 1000;
        return this.access;
      } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  async api(method, path, { query, body } = {}, attempt = 0) {
    const tok = await this.token();
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v != null))}` : '';
    let r;
    try {
      r = await fetch(API + path + qs, {
        method,
        headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ApiError(0, '인터넷에 연결할 수 없습니다.');
    }
    if (r.status === 401 && attempt === 0) { this.access = null; return this.api(method, path, { query, body }, 1); }
    if ((r.status === 429 || r.status === 403 || r.status >= 500) && attempt < 4) {
      const j = await r.clone().json().catch(() => ({}));
      const reason = j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason;
      if (r.status !== 403 || /rateLimit|userRateLimit/i.test(reason || '')) {
        await sleep(800 * 2 ** attempt + Math.random() * 300);
        return this.api(method, path, { query, body }, attempt + 1);
      }
    }
    if (r.status === 204) return null;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 410 && method === 'DELETE') return null; // 이미 지워짐
      const msg = (j.error && j.error.message) || `HTTP ${r.status}`;
      throw new ApiError(r.status, `구글 캘린더 오류: ${msg}`);
    }
    return j;
  }

  async listCalendars() {
    const out = [];
    let pageToken;
    do {
      const j = await this.api('GET', '/users/me/calendarList', { query: { pageToken, maxResults: 250 } });
      out.push(...(j.items || []));
      pageToken = j.nextPageToken;
    } while (pageToken);
    return out;
  }

  async colors() {
    if (!this._colors) this._colors = await this.api('GET', '/colors');
    return this._colors;
  }

  async listEvents(calendarId, timeMin, timeMax, extra = {}) {
    const out = [];
    let pageToken;
    do {
      const j = await this.api('GET', `/calendars/${encodeURIComponent(calendarId)}/events`, {
        query: { timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: 2500, pageToken, ...extra },
      });
      out.push(...(j.items || []));
      pageToken = j.nextPageToken;
    } while (pageToken);
    return out;
  }

  insertEvent(calendarId, body) {
    return this.api('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, { body });
  }
  patchEvent(calendarId, eventId, body) {
    return this.api('PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { body });
  }
  deleteEvent(calendarId, eventId) {
    return this.api('DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  }
  createCalendar(summary, description) {
    return this.api('POST', '/calendars', { body: { summary, description, timeZone: 'Asia/Seoul' } });
  }
  patchCalendarListEntry(calendarId, body) {
    return this.api('PATCH', `/users/me/calendarList/${encodeURIComponent(calendarId)}`, { query: { colorRgbFormat: 'true' }, body });
  }
}

const pad2 = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); const x = new Date(y, m - 1, d, 12); x.setDate(x.getDate() + n); return isoOf(x); };

/* ── 구글 일정 → 화면용으로 정리 (PC 시간대 기준) ── */
function normalizeEvent(ev, cal, colors) {
  if (!ev || ev.status === 'cancelled' || !ev.start) return null;
  const allDay = !!ev.start.date;
  let startDate, endDate, startMin = null, endMin = null;
  if (allDay) {
    startDate = ev.start.date;
    endDate = addDays((ev.end && ev.end.date) || addDays(startDate, 1), -1);
    if (endDate < startDate) endDate = startDate;
  } else {
    const s = new Date(ev.start.dateTime), e = new Date((ev.end && ev.end.dateTime) || ev.start.dateTime);
    startDate = isoOf(s);
    endDate = isoOf(e > s && e.getHours() === 0 && e.getMinutes() === 0 ? new Date(e - 1) : e);
    if (endDate < startDate) endDate = startDate;
    startMin = s.getHours() * 60 + s.getMinutes();
    endMin = endDate === startDate ? (e.getHours() * 60 + e.getMinutes()) || 1440 : 1440;
  }
  const color = (ev.colorId && colors && colors.event && colors.event[ev.colorId] && colors.event[ev.colorId].background)
    || cal.backgroundColor || '#4f6bed';
  return {
    id: ev.id, calendarId: cal.id, calendarName: cal.summaryOverride || cal.summary,
    title: ev.summary || '(제목 없음)', description: ev.description || '', location: ev.location || '',
    allDay, startDate, endDate, startMin, endMin, color,
    recurring: !!ev.recurringEventId,
    editable: (cal.accessRole === 'owner' || cal.accessRole === 'writer') && !ev.locked && !ev.privateCopy,
    htmlLink: ev.htmlLink || '',
  };
}

module.exports = { Google, AuthError, ApiError, readClientFile, normalizeEvent };
