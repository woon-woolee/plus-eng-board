'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = async (ch, ...a) => {
  const r = await ipcRenderer.invoke(ch, ...a);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

contextBridge.exposeInMainWorld('dc', {
  state: () => call('state'),
  setSettings: patch => call('settings:set', patch),
  range: (from, to, opts) => call('range', from, to, opts),
  calendars: () => call('calendars'),
  importClient: () => call('client:import'),
  login: () => call('login'),
  logout: () => call('logout'),
  createEvent: (calendarId, body) => call('event:create', calendarId, body),
  updateEvent: (calendarId, id, body) => call('event:update', calendarId, id, body),
  deleteEvent: (calendarId, id) => call('event:delete', calendarId, id),
  mirrorBoard: () => call('board:mirror'),
  open: url => call('open', url),
  openGuide: () => call('open:guide'),
  openLogs: () => call('open:logs'),
  setBounds: b => call('win:bounds', b),
  getBounds: () => call('win:getBounds'),
  sendToBack: () => call('win:back'),
  quit: () => call('quit'),
  on: (ch, fn) => {
    if (!['refresh', 'open-settings', 'settings', 'toast'].includes(ch)) return;
    ipcRenderer.on(ch, (e, ...a) => fn(...a));
  },
});
