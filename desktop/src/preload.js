// 窗口能调用的主进程功能（只开放这些）
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('rd', {
  status: () => invoke('status:get'),
  onStatus: (cb) => ipcRenderer.on('status', (e, s) => cb(s)),
  onPairRequest: (cb) => ipcRenderer.on('pair:request', (e, names) => cb(names)),
  onFilesChanged: (cb) => ipcRenderer.on('files:changed', () => cb()),

  hasLogin: () => invoke('auth:has'),
  login: (username, password) => invoke('auth:login', { username, password }),
  resetLogin: (username, password) => invoke('auth:reset', { username, password }),

  clients: () => invoke('clients:list'),
  updateClient: (c) => invoke('clients:update', c),
  unpair: (uuid) => invoke('clients:unpair', uuid),
  disconnectClient: (uuid) => invoke('clients:disconnect', uuid),
  submitPin: (pin, name) => invoke('pair:pin', { pin, name }),
  endSession: () => invoke('session:end'),
  restartService: () => invoke('service:restart'),
  restartRelay: () => invoke('relay:restart'),
  relayGet: () => invoke('relay:get'),
  relayParse: (code) => invoke('relay:parse', code),
  relayConfigure: (opts) => invoke('relay:configure', opts),
  relayDisable: () => invoke('relay:disable'),
  relayCheck: () => invoke('relay:check'),
  serverDefaults: () => invoke('server:defaults'),
  serverPickKey: () => invoke('server:pickKey'),
  serverSetup: (opts) => invoke('server:setup', opts),
  onServerLog: (cb) => ipcRenderer.on('server:log', (e, line) => cb(line)),
  pairQr: () => invoke('pair:qr'),
  tvDiscover: () => invoke('tv:discover'),
  tvAdd: (ip, port, name) => invoke('tv:add', { ip, port, name }),
  tvStatus: (ip, port) => invoke('tv:status', { ip, port }),
  openWeb: () => invoke('web:open'),

  files: () => invoke('files:list'),
  openDir: (which) => invoke('files:openDir', which),
  openFile: (p) => invoke('files:open', p),
  reveal: (p) => invoke('files:reveal', p),
  trash: (p) => invoke('files:trash', p),
  sendFiles: (paths) => invoke('files:send', paths),
  pickFiles: () => invoke('files:pick'),
  pathForFile: (file) => webUtils.getPathForFile(file),

  settings: () => invoke('settings:get'),
  setSettings: (patch) => invoke('settings:set', patch),

  log: (which) => invoke('logs:get', which),
  exportLogs: () => invoke('logs:export'),
});
