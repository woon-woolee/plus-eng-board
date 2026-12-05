'use strict';
const fs = require('fs');
const path = require('path');

/** userData 폴더에 JSON 으로 저장하는 아주 작은 저장소 */
class JsonFile {
  constructor(file, defaults = {}) {
    this.file = file;
    this.defaults = defaults;
    this.data = { ...defaults };
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && typeof j === 'object') this.data = { ...defaults, ...j };
    } catch (e) { /* 처음 실행 */ }
  }
  get(k) { return this.data[k]; }
  all() { return { ...this.data }; }
  set(patch) {
    this.data = { ...this.data, ...patch };
    this.flush();
    return this.all();
  }
  replace(obj) { this.data = obj; this.flush(); }
  flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
}

const DEFAULT_SETTINGS = {
  bounds: null,            // {x,y,width,height}
  locked: false,           // 위치·크기 잠금
  pinToDesktop: true,      // 다른 창 뒤, 바탕화면에 붙이기
  autoStart: true,         // 윈도우 시작 시 실행
  view: 'weeks',           // 'weeks'(이번 주부터 N주) | 'month'
  weeks: 5,
  weekStart: 0,            // 0=일요일, 1=월요일
  showLunar: true,
  theme: 'light',          // 'light' | 'dark'
  opacity: 0.82,           // 배경 불투명도
  fontScale: 1,
  syncMinutes: 3,
  calendars: null,         // 표시할 구글 캘린더 id 목록 (null = 구글에서 "표시"로 되어 있는 것)
  writeCalendar: 'primary',
  boardEnabled: true,
  boardUrl: 'https://raw.githubusercontent.com/woon-woolee/plus-eng-board/main/index.html',
  boardKinds: { mk: true, off: true, nt2: true, gf: true, cls: false },
  boardMirror: true,       // 안내판 일정을 구글 캘린더로 공유
  boardMirrorKinds: { mk: true, off: true, nt2: true, gf: true, cls: false },
  boardCalendarId: null,
};

module.exports = { JsonFile, DEFAULT_SETTINGS };
