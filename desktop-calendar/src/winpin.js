'use strict';
/*
 * 윈도우 "바탕화면에 붙이기"
 *
 * DesktopCal 처럼 다른 창들 뒤(맨 아래)에 머물게 한다.
 * Win+D(바탕화면 보기)를 누르면 윈도우가 바탕화면을 맨 위로 올리기 때문에 달력이 가려지는데,
 * 그 순간을 감지해 달력을 잠시 맨 위로 올리고, 다른 프로그램을 누르면 다시 맨 아래로 내린다.
 * (Rainmeter 의 "바탕화면에" 위치와 같은 방식)
 *
 * Windows 가 아니거나 koffi 를 불러오지 못하면 아무것도 하지 않는다(일반 창처럼 동작).
 */
const HWND_TOPMOST = -1;
const HWND_NOTOPMOST = -2;
const HWND_BOTTOM = 1;
const SWP = 0x0001 | 0x0002 | 0x0010; // NOSIZE | NOMOVE | NOACTIVATE

function noop(win) {
  return { enable() {}, disable() {}, sendToBack() {}, peek() { if (win && !win.isDestroyed()) { win.show(); win.focus(); } }, dispose() {}, available: false };
}

function createPin(win, log = () => {}) {
  if (process.platform !== 'win32') return noop(win);
  let user32, SetWindowPos, GetForegroundWindow, GetClassNameW;
  try {
    const koffi = require('koffi');
    user32 = koffi.load('user32.dll');
    SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)');
    GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
    GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hWnd, void *lpClassName, int nMaxCount)');
  } catch (e) {
    log('koffi 를 불러오지 못해 바탕화면 고정 없이 실행합니다: ' + e.message);
    return noop(win);
  }

  const buf = win.getNativeWindowHandle();
  const self = Number(buf.length >= 8 ? buf.readBigInt64LE(0) : buf.readInt32LE(0));
  const cls = Buffer.alloc(512);
  const className = h => {
    const n = GetClassNameW(h, cls, 256);
    return n > 0 ? cls.toString('utf16le', 0, n * 2) : '';
  };

  let timer = null;
  let state = '';     // 'top' | 'bottom'
  let enabled = false;

  const place = (after) => { try { SetWindowPos(self, after, 0, 0, 0, 0, SWP); } catch (e) { /* 무시 */ } };
  const toBottom = () => { place(HWND_NOTOPMOST); place(HWND_BOTTOM); state = 'bottom'; };
  const toTop = () => { place(HWND_TOPMOST); state = 'top'; };

  function tick() {
    if (!enabled || win.isDestroyed() || !win.isVisible()) return;
    let fg;
    try { fg = Number(GetForegroundWindow()); } catch (e) { return; }
    if (!fg || fg === self) return;                 // 달력 자신을 쓰는 중이면 그대로
    const c = className(fg);
    const desktop = c === 'WorkerW' || c === 'Progman'; // 바탕화면이 앞에 나온 상태
    if (desktop && state !== 'top') toTop();
    else if (!desktop && state !== 'bottom') toBottom();
  }

  const onFocus = () => { if (enabled && state !== 'top') setTimeout(() => { if (enabled && state !== 'top') toBottom(); }, 0); };
  const onMin = () => { if (enabled) { win.restore(); toBottom(); } };

  return {
    available: true,
    enable() {
      if (enabled) return;
      enabled = true;
      win.on('focus', onFocus);
      win.on('minimize', onMin);
      toBottom();
      timer = setInterval(tick, 300);
    },
    disable() {
      if (!enabled) return;
      enabled = false;
      clearInterval(timer); timer = null;
      win.removeListener('focus', onFocus);
      win.removeListener('minimize', onMin);
      place(HWND_NOTOPMOST); state = '';
    },
    /** 트레이에서 "보이기" 를 눌렀을 때: 잠깐 앞으로 꺼냈다가, 다른 창을 누르면 다시 뒤로 */
    peek() { win.show(); if (enabled) toTop(); win.focus(); },
    sendToBack() { if (enabled) toBottom(); },
    dispose() { this.disable(); },
    /** 점검용: 지금 상태 */
    debug() {
      let fg = 0; try { fg = Number(GetForegroundWindow()); } catch (e) { /* 무시 */ }
      return { self, enabled, state, foreground: fg, foregroundClass: fg ? className(fg) : '', selfClass: className(self) };
    },
  };
}

module.exports = { createPin };
