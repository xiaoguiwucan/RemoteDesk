// 远程桌面电脑端：主进程
//   托盘常驻；定时汇总状态（Apollo 服务、阿里云中转、手机连接、配对请求）推给窗口；
//   配对请求 / 收到手机文件时弹系统通知；其余操作（设备、文件、设置、日志）由窗口通过 IPC 调用。

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, Notification, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { execFile } = require('child_process');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { analyze } = require('./activity');
const relay = require('./relay');
const serversetup = require('./serversetup');

const APOLLO_DIR = 'C:\\Program Files\\Apollo';
const APOLLO_LOG = path.join(APOLLO_DIR, 'config', 'sunshine.log');
const PHONE_LOG_DIR = path.join(APOLLO_DIR, 'config', 'remotelog');
const SETTINGS_DIR = 'C:\\ProgramData\\RemoteDesk';
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json');
// 随程序带的 frpc、转发器、守护脚本（打包后在安装目录的 resources 里，开发时在 desktop/resources）
const RES_DIR = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'resources');

// 风哥远程的端口：基础端口（手机连接用，sunshine.conf 里的 port，默认 47989），管理网页 = 基础端口 + 1
function apolloBasePort() {
  return Number(readApolloConf().port || 47989);
}
function apolloWebPort() {
  return apolloBasePort() + 1;
}

let win = null;
let tray = null;
let quitting = false;
let cookie = null;
let lastStatus = null;
let lastPairing = [];
let lastSessionCount = -1;

const desktopDir = () => app.getPath('desktop');
const fromPhoneDir = () => path.join(desktopDir(), '来自手机');
const toPhoneDir = () => path.join(desktopDir(), '传给手机');

// 只运行一个（自检截图时除外，这时已装好的程序可能正在运行）
if (!process.argv.some((a) => a.startsWith('--shot=')) && !app.requestSingleInstanceLock()) {
  app.quit();
}
app.setAppUserModelId('com.remotedesk.desktop');

// ---------------------------------------------------------------------------------------------
// 小工具

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function powershell(script) {
  return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script]);
}

// 需要管理员权限的命令：弹 UAC，由用户点“是”
function powershellElevated(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const outer = `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'`;
  return powershell(outer);
}

function tailFile(file, maxLines = 400) {
  try {
    const stat = fs.statSync(file);
    const size = Math.min(stat.size, 512 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, stat.size - size);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split(/\r?\n/);
    if (size < stat.size) lines.shift();
    return lines.slice(-maxLines).join('\n');
  } catch (e) {
    return '';
  }
}

// ---------------------------------------------------------------------------------------------
// Apollo 管理接口（本机，自签名证书）

function credsFile() {
  return path.join(app.getPath('userData'), 'apollo-login.bin');
}

function loadCreds() {
  try {
    const raw = fs.readFileSync(credsFile());
    return JSON.parse(safeStorage.decryptString(raw));
  } catch (e) {
    return null;
  }
}

function saveCreds(c) {
  fs.mkdirSync(path.dirname(credsFile()), { recursive: true });
  fs.writeFileSync(credsFile(), safeStorage.encryptString(JSON.stringify(c)));
}

function apolloRequest(method, apiPath, body) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host: '127.0.0.1',
      port: apolloWebPort(),
      path: apiPath,
      method,
      rejectUnauthorized: false,
      timeout: 5000,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: `auth=${cookie}` } : {}),
        ...(data ? { 'Content-Length': data.length } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* 不是 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, text: '', json: null }));
    if (data) req.write(data);
    req.end();
  });
}

async function apolloLogin(creds) {
  const c = creds || loadCreds();
  if (!c) return false;
  const r = await apolloRequest('POST', '/api/login', { username: c.username, password: c.password });
  const setCookie = [].concat(r.headers ? r.headers['set-cookie'] || [] : []).join(';');
  const m = /auth=([^;]+)/.exec(setCookie);
  if (r.status === 200 && m) {
    cookie = m[1];
    return true;
  }
  return false;
}

async function apollo(method, apiPath, body) {
  let r = await apolloRequest(method, apiPath, body);
  if (r.status === 401 || (r.status === 0 && !cookie)) {
    if (await apolloLogin()) {
      r = await apolloRequest(method, apiPath, body);
    }
  }
  return r;
}

// ---------------------------------------------------------------------------------------------
// 状态汇总

async function serviceRunning() {
  const r = await run('sc.exe', ['query', 'ApolloService']);
  return /RUNNING/.test(r.stdout);
}

function relayStatus() {
  return relay.status();
}

let loginFailedAt = 0;

async function apolloStatus() {
  // 没有保存账号、或刚登录失败时不去问（否则 Apollo 日志里会刷“未授权”）
  if (!loadCreds()) return { status: 401, json: null };
  if (!cookie && Date.now() - loginFailedAt < 60000) return { status: 401, json: null };
  const r = await apollo('GET', '/api/remotedesk/status');
  if (r.status === 401) loginFailedAt = Date.now();
  return r;
}

async function collectStatus() {
  const [svc, relay, st] = await Promise.all([serviceRunning(), relayStatus(), apolloStatus(), refreshMirrorRunning()]);
  const apolloOk = st.status === 200 && st.json && st.json.status;
  const needLogin = !apolloOk && (st.status === 401 || !loadCreds());
  return {
    time: Date.now(),
    service: svc,
    relay,
    apollo: {
      ok: !!apolloOk,
      needLogin,
      reachable: st.status !== 0,
      pairing: apolloOk ? st.json.pairing || [] : [],
      sessions: apolloOk ? st.json.sessions || [] : [],
      appRunning: apolloOk ? !!st.json.app_running : false,
    },
    details: collectDetails(),
  };
}

// 总览页的详细信息：从日志、配置和本机网卡整理
let mirrorCheckAt = 0;
let mirrorRunning = false;
function collectDetails() {
  const a = analyze(APOLLO_LOG);
  const conf = readApolloConf();
  const settings = readSettings();
  const port = Number(conf.port || 47989);
  const lanIp = lanAddressIp();
  return {
    pcName: (conf.sunshine_name || '').trim() || os.hostname(),
    gpu: conf.adapter_name || '',
    lanAddress: lanIp ? `${lanIp}:${port}` : '',
    relayAddress: relay.phoneAddress(port),
    graceSetting: typeof settings.grace_seconds === 'number' ? settings.grace_seconds : 600,
    mirrorEnabled: settings.phone_mirror !== false,
    mirrorRunning,
    ...a,
  };
}

// 这台电脑在家里局域网的 IPv4（跳过代理、虚拟机、组网软件的虚拟网卡）
function lanAddressIp() {
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|Mihomo|Clash|Tailscale|ZeroTier|VMware|VirtualBox|Loopback|WSL|Meta|TAP|TUN/i.test(name)) continue;
    const v4 = (addrs || []).find((x) => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.') && !x.address.startsWith('198.18.'));
    if (v4) return v4.address;
  }
  return '';
}

// 镜像程序是否在运行（每 6 秒查一次就够）
async function refreshMirrorRunning() {
  if (Date.now() - mirrorCheckAt < 6000) return;
  mirrorCheckAt = Date.now();
  const r = await run('tasklist.exe', ['/FI', 'IMAGENAME eq remotedesk-helper.exe', '/FO', 'CSV', '/NH']);
  mirrorRunning = /remotedesk-helper/i.test(r.stdout);
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: path.join(__dirname, '..', 'assets', 'icon.png') });
  if (onClick) n.on('click', onClick);
  n.show();
}

async function pollStatus() {
  try {
    const s = await collectStatus();
    lastStatus = s;
    // 有手机请求配对：弹出窗口和通知，直接到输入 PIN 的页面
    const pairing = s.apollo.pairing;
    if (pairing.length && pairing.join('|') !== lastPairing.join('|')) {
      showWindow();
      win && win.webContents.send('pair:request', pairing);
      notify(`${pairing[0]} 请求配对`, '在弹出的窗口里输入手机上显示的 4 位配对码。', showWindow);
    }
    lastPairing = pairing;
    const count = s.apollo.sessions.length;
    if (lastSessionCount >= 0 && count !== lastSessionCount) {
      if (count > lastSessionCount) {
        const sess = s.apollo.sessions[0] || {};
        notify('手机已连接', `${sess.name || '手机'} 正在远程控制这台电脑（${routeName(sess.route)}）`);
      }
    }
    lastSessionCount = count;
    updateTray(s);
    win && win.webContents.send('status', s);
  } catch (e) {
    // 下一轮再试
  }
  setTimeout(pollStatus, 2000);
}

function routeName(r) {
  return r === 'lan' ? '局域网' : r === 'relay' ? '外网中转' : r === 'internet' ? '外网' : '未知线路';
}

// ---------------------------------------------------------------------------------------------
// 托盘

function trayImage(state) {
  const file = state === 'connected' ? 'tray-active.png' : state === 'error' ? 'tray-error.png' : 'tray.png';
  return nativeImage.createFromPath(path.join(__dirname, '..', 'assets', file));
}

function updateTray(s) {
  if (!tray) return;
  const connected = s.apollo.sessions.length > 0;
  const bad = !s.service || (s.relay.configured && !s.relay.frpc);
  tray.setImage(trayImage(connected ? 'connected' : bad ? 'error' : 'idle'));
  const line = connected
    ? `${s.apollo.sessions[0].name || '手机'} 正在远程（${routeName(s.apollo.sessions[0].route)}）`
    : !s.service ? '远程服务没有运行' : (s.relay.configured && !s.relay.frpc) ? '外网中转没有运行' : '等待手机连接';
  tray.setToolTip(`远程桌面电脑端\n${line}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: line, enabled: false },
    { type: 'separator' },
    { label: '打开主窗口', click: showWindow },
    { label: '断开手机', enabled: connected, click: () => apollo('POST', '/api/apps/close', {}) },
    { label: '打开“来自手机”文件夹', click: () => { fs.mkdirSync(fromPhoneDir(), { recursive: true }); shell.openPath(fromPhoneDir()); } },
    { label: '打开“传给手机”文件夹', click: () => { fs.mkdirSync(toPhoneDir(), { recursive: true }); shell.openPath(toPhoneDir()); } },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  tray = new Tray(trayImage('idle'));
  tray.setToolTip('远程桌面电脑端');
  tray.on('click', showWindow);
  updateTray({ service: true, relay: { configured: false, frpc: true }, apollo: { sessions: [] } });
}

// ---------------------------------------------------------------------------------------------
// 窗口

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: '远程桌面电脑端',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: '#0b1022',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#e8ecff', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win.show();
  });
  // 关窗口只是收到托盘，真正退出在托盘菜单里
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------------------------------------------------------------------------------------------
// 文件

function listDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => {
        const full = path.join(dir, d.name);
        const st = fs.statSync(full);
        return { name: d.name, path: full, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch (e) {
    return [];
  }
}

function uniqueTarget(dir, name) {
  let target = path.join(dir, name);
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let i = 1; fs.existsSync(target) && i < 1000; i++) {
    target = path.join(dir, `${stem} (${i})${ext}`);
  }
  return target;
}

let watcher = null;
function watchFromPhone() {
  try {
    fs.mkdirSync(fromPhoneDir(), { recursive: true });
    const seen = new Set(fs.readdirSync(fromPhoneDir()));
    watcher = fs.watch(fromPhoneDir(), (event, name) => {
      if (!name || seen.has(name)) return;
      const full = path.join(fromPhoneDir(), name);
      setTimeout(() => {
        if (!fs.existsSync(full)) return;
        seen.add(name);
        notify('收到手机发来的文件', name, () => shell.showItemInFolder(full));
        win && win.webContents.send('files:changed');
      }, 800);
    });
  } catch (e) {
    // 文件夹不可用时不提醒
  }
}

// ---------------------------------------------------------------------------------------------
// 设置

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function writeSettings(s) {
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2), 'utf8');
}

// 中转的开机任务是 SYSTEM 身份注册的，普通账号查不到它的状态：开关状态记在我们自己的设置里（默认开），
// 改的时候用管理员权限改任务，并把改完后的真实状态写进 relay-task-state.txt
const RELAY_STATE_FILE = path.join(SETTINGS_DIR, 'relay-task-state.txt');

function relayAutostart() {
  let enabled = readSettings().relay_autostart !== false;
  try {
    const st = fs.readFileSync(RELAY_STATE_FILE, 'utf8').trim();
    if (st) enabled = st !== 'Disabled';
  } catch (e) { /* 还没改过 */ }
  return { installed: !!relay.publicConfig() || relay.taskName() !== 'RemoteDesk Relay', enabled };
}

async function setRelayAutostart(on) {
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  try { fs.unlinkSync(RELAY_STATE_FILE); } catch (e) { /* 没有就算了 */ }
  const action = on
    ? `Enable-ScheduledTask -TaskName '${relay.taskName()}' | Out-Null; Start-ScheduledTask -TaskName '${relay.taskName()}'`
    : `Disable-ScheduledTask -TaskName '${relay.taskName()}' | Out-Null`;
  await powershellElevated(`${action}; (Get-ScheduledTask -TaskName '${relay.taskName()}').State | Set-Content -Path '${RELAY_STATE_FILE}' -Encoding ASCII`);
  let state = '';
  try { state = fs.readFileSync(RELAY_STATE_FILE, 'utf8').trim(); } catch (e) { /* 管理员确认被取消 */ }
  if (!state) return false;
  const s = readSettings();
  s.relay_autostart = state !== 'Disabled';
  writeSettings(s);
  return s.relay_autostart === on;
}

// 电脑名称（手机上看到的名字）：风哥远程配置里的 sunshine_name；没设过就是 Windows 计算机名
const APOLLO_CONF = path.join(APOLLO_DIR, 'config', 'sunshine.conf');

function readApolloConf() {
  const map = {};
  try {
    for (const line of fs.readFileSync(APOLLO_CONF, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (m) map[m[1]] = m[2];
    }
  } catch (e) { /* 读不了就当空 */ }
  return map;
}

async function setPcName(name) {
  const conf = readApolloConf();
  conf.sunshine_name = name;
  const r = await apollo('POST', '/api/config', conf);
  if (!(r.json && r.json.status)) return false;
  await apollo('POST', '/api/restart', {});
  return true;
}

// ---------------------------------------------------------------------------------------------
// IPC

function registerIpc() {
  ipcMain.handle('status:get', async () => lastStatus || collectStatus());

  ipcMain.handle('auth:login', async (e, { username, password }) => {
    const ok = await apolloLogin({ username, password });
    if (ok) {
      saveCreds({ username, password });
      loginFailedAt = 0;
    }
    return ok;
  });
  ipcMain.handle('auth:has', () => !!loadCreds());
  ipcMain.handle('auth:reset', async (e, { username, password }) => {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const exe = path.join(APOLLO_DIR, 'sunshine.exe');
    const r = await powershellElevated(`Set-Location ${q(path.join(APOLLO_DIR, 'config'))}; & ${q(exe)} --creds ${q(username)} ${q(password)}; Restart-Service ApolloService`);
    if (!r.ok) return false;
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => setTimeout(res, 1000));
      if (await apolloLogin({ username, password })) {
        saveCreds({ username, password });
        return true;
      }
    }
    return false;
  });

  ipcMain.handle('clients:list', async () => {
    const r = await apollo('GET', '/api/clients/list');
    return r.json && r.json.status ? r.json.named_certs || [] : null;
  });
  ipcMain.handle('clients:update', async (e, client) => {
    const r = await apollo('POST', '/api/clients/update', client);
    return !!(r.json && r.json.status);
  });
  ipcMain.handle('clients:unpair', async (e, uuid) => {
    const r = await apollo('POST', '/api/clients/unpair', { uuid });
    return !!(r.json && r.json.status);
  });
  ipcMain.handle('clients:disconnect', async (e, uuid) => {
    const r = await apollo('POST', '/api/clients/disconnect', { uuid });
    return !!(r.json && r.json.status);
  });
  ipcMain.handle('pair:pin', async (e, { pin, name }) => {
    const r = await apollo('POST', '/api/pin', { pin, name });
    return !!(r.json && r.json.status);
  });
  ipcMain.handle('session:end', async () => {
    const r = await apollo('POST', '/api/apps/close', {});
    return !!(r.json && r.json.status);
  });
  ipcMain.handle('service:restart', async () => {
    const r = await apollo('POST', '/api/restart', {});
    return r.status !== 0;
  });
  ipcMain.handle('relay:restart', async () => {
    const r = await powershellElevated(`Stop-ScheduledTask -TaskName '${relay.taskName()}' -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName '${relay.taskName()}'`);
    return r.ok;
  });
  ipcMain.handle('web:open', () => shell.openExternal(`https://localhost:${apolloWebPort()}`));

  // 外网中转（用户自己的服务器）
  ipcMain.handle('relay:get', async () => ({
    config: relay.publicConfig(),
    status: await relay.status(),
    phoneAddress: relay.phoneAddress(apolloBasePort()),
  }));
  ipcMain.handle('relay:parse', (e, code) => {
    try {
      const c = relay.parseCode(code);
      return { ok: true, server: c.server, port: c.port, pcs: c.pcs };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });
  // opts：{ code } 或 { server, port, token }，加上 group / protocol / direct
  ipcMain.handle('relay:configure', async (e, opts) => {
    let c = { server: opts.server, port: opts.port, token: opts.token };
    if (opts.code) {
      try { c = relay.parseCode(opts.code); } catch (err) { return { ok: false, message: err.message }; }
    }
    if (!c.token && relay.publicConfig()) {
      return { ok: false, message: '要修改设置，请重新粘贴连接码（口令不会显示在窗口里）' };
    }
    return relay.configure({ ...c, group: opts.group, protocol: opts.protocol, direct: opts.direct });
  });
  ipcMain.handle('relay:disable', () => relay.disable());

  // 一键配置中转服务器：SSH 登录服务器装好中转 → 这台电脑连上去 → 检查云服务器安全组
  ipcMain.handle('server:defaults', () => {
    const s = readSettings().serverSsh || {};
    return { host: s.host || '', sshPort: s.sshPort || 22, user: s.user || 'root', pcName: serversetup.pcName() };
  });
  ipcMain.handle('relay:check', async () => {
    const cfg = relay.publicConfig();
    if (!cfg) return { ok: false, message: '还没有设置外网中转' };
    const base = relay.groupBase(cfg.group || 0);
    // 这台电脑要用的端口（服务器上挂了多台电脑时，其他电脑的端口组在那台电脑上看）
    const ports = { tcp: `${cfg.port} ${base - 5} ${base} ${base + 21}`, udp: `${cfg.port} ${base + 9}-${base + 11}` };
    const st = await relay.status();
    if (!st.connected) {
      const reach = await serversetup.tcpReachable(cfg.server, cfg.port);
      return { ok: false, needPorts: !reach, ...ports, message: reach ? (st.error || '中转还在连接中，稍等一会儿再检查') : `这台电脑还是连不上服务器的 ${cfg.port} 端口：检查安全组规则有没有保存、协议和端口是否填对` };
    }
    if (!(await serversetup.tcpReachable(cfg.server, base))) {
      return { ok: false, needPorts: true, ...ports, message: `电脑已经连上服务器，但手机外网地址 ${cfg.server}:${base} 还打不开：检查安全组有没有放行下面的端口` };
    }
    return { ok: true, message: `全部正常！手机在外面连接这台电脑的地址：${cfg.server}:${base}` };
  });
  ipcMain.handle('server:pickKey', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择 SSH 私钥文件', properties: ['openFile', 'showHiddenFiles'], defaultPath: path.join(os.homedir(), '.ssh') });
    return r.canceled ? '' : r.filePaths[0];
  });
  ipcMain.handle('server:setup', async (e, opts) => {
    const log = (l) => { if (!e.sender.isDestroyed()) e.sender.send('server:log', l); };
    const r = await serversetup.setupServer(opts, path.join(RES_DIR, 'server'), log);
    if (!r.ok) return r;
    const s = readSettings();
    s.serverSsh = { host: String(opts.host).trim(), sshPort: Number(opts.sshPort) || 22, user: String(opts.user || 'root').trim() };
    writeSettings(s);
    const c = relay.parseCode(r.code);
    const ports = { tcp: r.tcp, udp: r.udp };
    log(`服务器装好了，这台电脑是第 ${r.group + 1} 台`);

    log('保存到这台电脑并连接（请在弹出的管理员确认里点“是”）…');
    const cr = await relay.configure({ ...c, group: r.group, protocol: opts.protocol, direct: opts.direct });
    if (!cr.ok && !cr.saved) return { ok: false, ...ports, message: cr.message };
    if (!cr.ok) {
      const reach = await serversetup.tcpReachable(c.server, c.port);
      return {
        ok: false, saved: true, needPorts: !reach, ...ports,
        message: reach ? cr.message : `服务器已经装好，但这台电脑连不上服务器的 ${c.port} 端口：到云服务器控制台的“安全组 / 防火墙”放行下面的端口。放行后不用再点，一两分钟内会自动连上。`,
      };
    }
    // 中转连上了，再从这台电脑走一遍“手机外网地址”，看安全组有没有放行手机要用的端口
    const base = relay.groupBase(r.group);
    log(`检查手机外网地址 ${c.server}:${base} …`);
    let phoneOk = false;
    for (let i = 0; i < 5 && !phoneOk; i++) {
      if (i) await new Promise((res) => setTimeout(res, 2000));
      phoneOk = await serversetup.tcpReachable(c.server, base);
    }
    if (!phoneOk) {
      return {
        ok: false, saved: true, needPorts: true, ...ports,
        message: `电脑已经连上服务器，但手机外网地址 ${c.server}:${base} 还打不开：到云服务器控制台的“安全组 / 防火墙”放行下面的端口。`,
      };
    }
    return { ok: true, ...ports, message: `全部配好了！手机在外面连接这台电脑的地址：${c.server}:${base}。下一步去“设备与配对”扫码添加手机。` };
  });

  // 添加设备的链接：向风哥远程要一个 3 分钟有效的一次性配对码，和这台电脑的地址一起放进 remotedesk://add?...
  // 手机扫二维码拿到它；电视 / 投影仪没有摄像头，由电脑直接推过去
  async function makeAddLink(deviceName) {
    const passphrase = crypto.randomBytes(6).toString('hex');
    const r = await apollo('POST', '/api/otp', { passphrase, deviceName: deviceName || '' });
    if (!(r.json && r.json.status && r.json.otp)) {
      return { ok: false, message: r.status === 401 || !loadCreds() ? '需要先登录风哥远程管理账号（总览页）' : '风哥远程服务没有响应，稍后再试' };
    }
    const conf = readApolloConf();
    const port = apolloBasePort();
    const lanIp = lanAddressIp();
    const params = new URLSearchParams({
      v: '1',
      n: (conf.sunshine_name || '').trim() || os.hostname(),
      p: r.json.otp,
      k: passphrase,
    });
    if (lanIp) params.set('l', `${lanIp}:${port}`);
    const wan = relay.phoneAddress(port);
    if (wan) params.set('w', wan);
    return { ok: true, url: `remotedesk://add?${params.toString()}`, lan: lanIp ? `${lanIp}:${port}` : '', wan };
  }

  ipcMain.handle('pair:qr', async () => {
    const link = await makeAddLink('');
    if (!link.ok) return link;
    const image = await QRCode.toDataURL(link.url, { errorCorrectionLevel: 'M', margin: 1, width: 300, color: { dark: '#0b1022', light: '#ffffff' } });
    return { ok: true, image, expiresAt: Date.now() + 175000, lan: link.lan, wan: link.wan };
  });

  // 电视 / 投影仪（远程桌面 TV）：局域网广播 RDTV? 找到它们，再把添加链接推过去，投影仪上按确认就配好了
  const TV_PORT = 31688;
  ipcMain.handle('tv:discover', () => new Promise((resolve) => {
    const dgram = require('dgram');
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map();
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => {
      const s = msg.toString('utf8');
      if (!s.startsWith('RDTV!')) return;
      try {
        const j = JSON.parse(s.slice(5));
        found.set(rinfo.address, { ip: rinfo.address, port: j.port || TV_PORT, name: j.name || '电视', model: j.model || '' });
      } catch { /* 不是我们的回复 */ }
    });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const targets = new Set(['255.255.255.255']);
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
          if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
          const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
          targets.add(ip.map((v, i) => (v & m[i]) | (~m[i] & 255)).join('.'));
        }
      }
      // 发两轮，防丢包
      const send = () => { for (const t of targets) sock.send(Buffer.from('RDTV?'), TV_PORT, t, () => {}); };
      send();
      setTimeout(send, 400);
    });
    setTimeout(() => { try { sock.close(); } catch { /* 已关 */ } resolve([...found.values()]); }, 1500);
  }));

  function tvRequest(ip, port, method, pathName, body) {
    return new Promise((resolve) => {
      const http = require('http');
      const data = body ? Buffer.from(body, 'utf8') : null;
      const req = http.request({ host: ip, port, method, path: pathName, timeout: 4000,
        headers: data ? { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': data.length } : {} }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; });
        res.on('end', () => { try { resolve(JSON.parse(buf)); } catch { resolve(null); } });
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(null));
      if (data) req.write(data);
      req.end();
    });
  }

  ipcMain.handle('tv:add', async (e, { ip, port, name }) => {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip))) return { ok: false, message: '地址不对' };
    const link = await makeAddLink(name || '');
    if (!link.ok) return link;
    const r = await tvRequest(ip, port || TV_PORT, 'POST', '/add', link.url);
    if (!(r && r.ok)) return { ok: false, message: '投影仪没有响应：确认它开着，并且打开过“远程桌面 TV”' };
    return { ok: true };
  });

  ipcMain.handle('tv:status', async (e, { ip, port }) => {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip))) return null;
    return tvRequest(ip, port || TV_PORT, 'GET', '/status');
  });

  ipcMain.handle('files:list', () => ({
    fromPhone: { dir: fromPhoneDir(), files: listDir(fromPhoneDir()) },
    toPhone: { dir: toPhoneDir(), files: listDir(toPhoneDir()) },
  }));
  ipcMain.handle('files:openDir', (e, which) => {
    const dir = which === 'to' ? toPhoneDir() : fromPhoneDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  ipcMain.handle('files:open', (e, p) => shell.openPath(p));
  ipcMain.handle('files:reveal', (e, p) => shell.showItemInFolder(p));
  ipcMain.handle('files:trash', async (e, p) => {
    await shell.trashItem(p);
    return true;
  });
  // 拖进窗口 / 选择的文件：复制到“传给手机”
  ipcMain.handle('files:send', async (e, paths) => {
    fs.mkdirSync(toPhoneDir(), { recursive: true });
    let n = 0;
    for (const p of paths || []) {
      try {
        if (!fs.statSync(p).isFile()) continue;
        fs.copyFileSync(p, uniqueTarget(toPhoneDir(), path.basename(p)));
        n++;
      } catch (err) {
        // 跳过读不了的文件
      }
    }
    return n;
  });
  ipcMain.handle('files:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择要传给手机的文件', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('settings:get', async () => {
    const s = readSettings();
    const conf = readApolloConf();
    return {
      graceSeconds: typeof s.grace_seconds === 'number' ? s.grace_seconds : 600,
      phoneMirror: s.phone_mirror !== false,
      // 写进开机启动项时带了 --hidden，读的时候也要带上同样的参数才对得上
      launchAtLogin: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
      relay: relayAutostart(),
      pcName: (conf.sunshine_name || '').trim() || os.hostname(),
    };
  });
  ipcMain.handle('settings:set', async (e, patch) => {
    if ('graceSeconds' in patch || 'phoneMirror' in patch) {
      const s = readSettings();
      if ('graceSeconds' in patch) s.grace_seconds = patch.graceSeconds;
      if ('phoneMirror' in patch) s.phone_mirror = patch.phoneMirror;
      writeSettings(s);
    }
    if ('launchAtLogin' in patch) {
      app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin, args: ['--hidden'] });
    }
    if ('relayAutostart' in patch) {
      return await setRelayAutostart(!!patch.relayAutostart);
    }
    if ('pcName' in patch) {
      return await setPcName(String(patch.pcName).trim());
    }
    return true;
  });

  ipcMain.handle('logs:get', (e, which) => {
    if (which === 'phone') {
      try {
        const files = fs.readdirSync(PHONE_LOG_DIR).filter((f) => f.startsWith('iphone-')).sort();
        return files.length ? tailFile(path.join(PHONE_LOG_DIR, files[files.length - 1]), 500) : '';
      } catch (err) {
        return '';
      }
    }
    if (which === 'relay') {
      const lp = relay.logPaths();
      return [tailFile(lp.runner, 80), tailFile(lp.frpc, 200)].join('\n');
    }
    return tailFile(APOLLO_LOG, 500);
  });
  ipcMain.handle('logs:export', async () => {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const out = path.join(desktopDir(), `远程桌面日志-${stamp}.zip`);
    const lp = relay.logPaths();
    const items = [APOLLO_LOG, PHONE_LOG_DIR, lp.runner, lp.frpc]
      .filter((p) => fs.existsSync(p))
      .map((p) => `'${p.replace(/'/g, "''")}'`)
      .join(',');
    const r = await powershell(`Compress-Archive -Path ${items} -DestinationPath '${out.replace(/'/g, "''")}' -Force`);
    if (r.ok) shell.showItemInFolder(out);
    return r.ok ? out : null;
  });
}

// ---------------------------------------------------------------------------------------------

app.on('second-instance', showWindow);
app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => { quitting = true; });

// 自检截图：electron . --shot=<目录>，依次打开每一页截图后退出（开发时检查界面用）
async function selfShots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  win.setAlwaysOnTop(true);
  win.show();
  win.focus();
  await wait(3500);
  // 总览的四种状态（用模拟数据）
  const demo = {
    connected: `s => ({ ...s, service: true, apollo: { ...s.apollo, ok: true, sessions: [{ name: 'iPhone', route: 'relay', address: '127.0.0.1' }] }, details: { ...s.details, connectedAt: Date.now() - 754000, resolution: '1320 × 2508', fps: '60', bitrate: '30 Mbps', encoder: 'HEVC（NVIDIA 硬件编码）', mirrorRunning: true } })`,
    grace: `s => ({ ...s, service: true, apollo: { ...s.apollo, ok: true, sessions: [], appRunning: true }, details: { ...s.details, graceSeconds: 600, graceUntil: Date.now() + 372000, resolution: '1320 × 2508', fps: '60' } })`,
    error: `s => ({ ...s, service: false, apollo: { ...s.apollo, sessions: [], appRunning: false }, details: { ...s.details, graceUntil: 0 } })`,
  };
  for (const [name, fn] of Object.entries(demo)) {
    await win.webContents.executeJavaScript(`document.querySelector('[data-page=overview]').click(); window.__demoStatus = ${fn}; renderStatus(lastStatus);`);
    await wait(2200);
    win.webContents.invalidate();
    await wait(300);
    fs.writeFileSync(path.join(dir, `overview-${name}.png`), (await win.webContents.capturePage()).toPNG());
  }
  await win.webContents.executeJavaScript('window.__demoStatus = null; renderStatus(lastStatus);');
  await wait(1500);

  for (const page of ['overview', 'relay', 'devices', 'files', 'settings', 'logs']) {
    await win.webContents.executeJavaScript(`document.querySelector('[data-page=${page}]').click()`);
    if (page === 'devices') {
      // 自检：中文输入法的全角数字也要能填进配对码格子
      await win.webContents.executeJavaScript(`(() => { const i = document.getElementById('pinInput'); i.focus(); i.value = '０３６'; i.dispatchEvent(new Event('input')); })()`);
    }
    await wait(1500);
    win.webContents.invalidate();
    await wait(300);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${page}.png`), img.toPNG());
    if (page === 'devices' && process.argv.includes('--shot-qr')) {
      // 自检：真的向风哥远程要一个一次性配对码生成二维码（3 分钟后自动失效）
      await win.webContents.executeJavaScript(`document.getElementById('btnQr').click()`);
      await wait(2500);
      win.webContents.invalidate();
      await wait(300);
      fs.writeFileSync(path.join(dir, 'devices-qr.png'), (await win.webContents.capturePage()).toPNG());
    }
  }
  quitting = true;
  app.quit();
}

relay.init({ resDir: RES_DIR, run, powershell, powershellElevated, tailFile, readSettings, writeSettings });

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  createTray();
  watchFromPhone();
  pollStatus();
  const shot = process.argv.find((a) => a.startsWith('--shot='));
  if (shot) win.webContents.once('did-finish-load', () => selfShots(shot.slice(7)));
});
