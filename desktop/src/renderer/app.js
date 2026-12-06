// 远程桌面电脑端：窗口逻辑
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const ROUTE = { lan: '局域网', relay: '外网中转', internet: '外网' };

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2600);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function sizeText(b) {
  if (b < 1024) return `${b} 字节`;
  if (b < 1048576) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}

function timeText(ms) {
  const d = new Date(ms);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function fileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (['jpg', 'jpeg', 'png', 'heic', 'gif', 'webp', 'bmp'].includes(ext)) return '🖼';
  if (['mp4', 'mov', 'm4v', 'avi', 'mkv'].includes(ext)) return '🎬';
  if (['zip', 'rar', '7z'].includes(ext)) return '🗜';
  if (['pdf'].includes(ext)) return '📕';
  if (['doc', 'docx', 'txt', 'md'].includes(ext)) return '📄';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊';
  return '📎';
}

// ---------------------------------------------------------------------------------------------
// 导航

function showPage(name) {
  $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${name}`));
  if (name === 'devices') { loadDevices(); scanTvs(); }
  if (name === 'files') loadFiles();
  if (name === 'settings') loadSettings();
  if (name === 'logs') loadLog();
  if (name === 'relay') loadRelay();
}
$$('.nav').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));
$('#openWeb').addEventListener('click', () => window.rd.openWeb());

// ---------------------------------------------------------------------------------------------
// 总览

function setDot(el, state) {
  el.className = `dot ${state}`;
}

function durationText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分 ${String(sec).padStart(2, '0')} 秒`;
  return `${sec} 秒`;
}

function clockText(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function setKv(id, text) { $(id).textContent = text || '—'; }

let pairedCount = null;
async function refreshPairedCount() {
  const c = await window.rd.clients();
  pairedCount = c ? c.length : null;
}
refreshPairedCount();
setInterval(refreshPairedCount, 15000);

let pairingNames = [];
let lastStatus = null;

function renderStatus(s) {
  if (window.__demoStatus) s = window.__demoStatus(s);  // 自检截图用：模拟各种状态
  if (!s) return;
  lastStatus = s;
  const d = s.details || {};
  const now = Date.now();
  const sess = s.apollo.sessions;
  const live = sess.length > 0;
  const graceLeft = !live && d.graceUntil > now ? d.graceUntil - now : 0;
  const grace = !live && (graceLeft > 0 || (s.apollo.appRunning && d.graceUntil > 0));
  const relayOk = s.relay.connected;
  const relaySet = s.relay.configured;
  const lanOk = s.service && !!d.lanAddress;
  const broken = !s.service;
  const state = broken ? 'error' : live ? 'connected' : grace ? 'grace' : 'idle';

  // 顶部动画和大标题
  if (window.Hero) window.Hero.setState(state, grace && d.graceSeconds ? 1 - graceLeft / (d.graceSeconds * 1000) : 0);
  const pill = $('#statePill');
  pill.className = `state-pill ${state}`;
  const meta = [];
  if (state === 'connected') {
    const a = sess[0];
    $('#statePillText').textContent = '正在远程';
    $('#heroTitle').textContent = `${a.name || '手机'} 正在远程控制这台电脑`;
    $('#heroSub').textContent = `走${ROUTE[a.route] || '未知线路'}${a.address ? `（${a.address}）` : ''}，已连接 ${d.connectedAt ? durationText(now - d.connectedAt) : '—'}`;
    if (d.resolution) meta.push(['ok', `画面 ${d.resolution}`]);
    if (d.fps) meta.push(['ok', `${d.fps} 帧`]);
    if (d.bitrate) meta.push(['ok', d.bitrate]);
    if (d.mirrorRunning) meta.push(['ok', '显示器同步中']);
  } else if (state === 'grace') {
    $('#statePillText').textContent = '会话保留中';
    $('#heroTitle').textContent = '手机暂时离开，会话还在';
    $('#heroSub').textContent = graceLeft > 0
      ? `手机切到后台或网络中断。${durationText(graceLeft)} 内回来 1～2 秒就能接着用；之后电脑恢复原来的屏幕。`
      : '手机切到后台或网络中断，回来就能接着用。';
    meta.push(['warn', `保留到 ${graceLeft > 0 ? clockText(d.graceUntil) : '—'}`]);
    meta.push([lanOk ? 'ok' : 'bad', lanOk ? '局域网可连' : '局域网不可用']);
    meta.push([relayOk ? 'ok' : 'bad', relayOk ? '外网可连' : '外网不可用']);
  } else if (state === 'idle') {
    $('#statePillText').textContent = relayOk || !relaySet ? '一切就绪' : '部分可用';
    $('#heroTitle').textContent = relayOk ? '手机随时可以连接这台电脑' : !relaySet ? '在家可以连接这台电脑' : '在家可以连，外网暂时连不了';
    $('#heroSub').textContent = relayOk
      ? '不用做任何事：在家走局域网，在外面走外网中转，打开手机 App 点“连接”就行。'
      : !relaySet
        ? '手机和电脑连同一个 Wi-Fi 就能用。要在外面用手机流量连接，到“外网中转”页设置你自己的服务器。'
        : `外网中转没有连上${s.relay.error ? `：${s.relay.error}` : ''}。在家用 Wi-Fi 不受影响。`;
    meta.push([lanOk ? 'ok' : 'bad', `局域网 ${lanOk ? '✓' : '✗'}`]);
    meta.push([relayOk ? 'ok' : relaySet ? 'bad' : '', relaySet ? `外网中转 ${relayOk ? '✓' : '✗'}` : '外网中转未设置']);
    if (d.sessionEndedAt) meta.push(['', `上次远程结束于 ${clockText(d.sessionEndedAt)}`]);
  } else {
    $('#statePillText').textContent = '需要处理';
    $('#heroTitle').textContent = '远程服务没有运行';
    $('#heroSub').textContent = '手机现在连不上这台电脑。点下面的“重启服务”，一般几秒就能恢复。';
    meta.push(['bad', '远程服务已停止']);
  }
  $('#heroMeta').innerHTML = meta.map(([cls, t]) => `<span class="${cls}">${escapeHtml(t)}</span>`).join('');
  $('#btnEndSession').hidden = !(live || grace) || !s.apollo.ok;
  $('#btnEndSession').textContent = live ? '断开手机' : '立即结束，恢复电脑屏幕';
  $('#titleStatus').textContent = live ? `● ${sess[0].name || '手机'} 正在远程` : grace ? '● 会话保留中' : '';

  // 连接通道
  setKv('#kvLan', d.lanAddress);
  setKv('#kvRelay', d.relayAddress || (relaySet ? '' : '未设置'));
  setKv('#kvVia', s.relay.viaIp ? `${s.relay.viaIp}（只给远程桌面直连）` : '');
  setKv('#kvService', s.service ? (s.apollo.ok ? '运行中' : s.apollo.needLogin ? '运行中（未登录管理账号）' : '运行中') : '已停止');
  setDot($('#dotLan'), lanOk ? 'ok' : 'bad');
  setDot($('#dotRelay'), relayOk ? 'ok' : !relaySet ? '' : s.relay.frpc ? 'warn' : 'bad');
  $('#relayBadge').hidden = !(relaySet && !relayOk);
  if (typeof renderSetup === 'function') renderSetup(s);
  setDot($('#dotService'), s.service ? 'ok' : 'bad');
  const tag = $('#tagChannels');
  tag.className = `ov-tag ${lanOk && (relayOk || !relaySet) ? 'ok' : lanOk || relayOk ? 'warn' : 'bad'}`;
  tag.textContent = lanOk && relayOk ? '内外网都可连' : lanOk ? '仅局域网' : relayOk ? '仅外网' : '不可连';

  // 本次远程
  const tagS = $('#tagSession');
  tagS.className = `ov-tag ${live ? 'ok' : grace ? 'warn' : ''}`;
  tagS.textContent = live ? '进行中' : grace ? '保留中' : '没有远程';
  setKv('#kvPhone', live ? sess[0].name : '');
  setKv('#kvRoute', live ? `${ROUTE[sess[0].route] || '未知'}${sess[0].address ? ` · ${sess[0].address}` : ''}` : '');
  setKv('#kvDuration', live && d.connectedAt ? durationText(now - d.connectedAt) : grace && graceLeft ? `离开中，${durationText(graceLeft)} 后结束` : '');
  setKv('#kvRes', live || grace ? [d.resolution, d.fps && `${d.fps} 帧`].filter(Boolean).join(' · ') : '');
  setKv('#kvCodec', live || grace ? [d.encoder, d.bitrate].filter(Boolean).join(' · ') : '');

  // 这台电脑
  setKv('#kvPcName', d.pcName);
  setKv('#kvGpu', d.gpu);
  setKv('#kvMirror', d.mirrorEnabled ? (d.mirrorRunning ? '开（正在同步）' : '开') : '关');
  setKv('#kvGrace', d.graceSetting === 0 ? '立即恢复' : `意外断开 ${Math.round(d.graceSetting / 60)} 分钟后`);
  setKv('#kvPaired', pairedCount === null ? '登录后显示' : `${pairedCount} 台`);

  // 今日动态
  const ev = d.events || [];
  $('#timeline').innerHTML = ev.length
    ? ev.map((e) => `<div class="tl ${e.kind}"><span class="tm">${clockText(e.t)}</span><span class="bullet"></span><span>${escapeHtml(e.text)}</span></div>`).join('')
    : '<div class="empty">今天还没有远程记录</div>';

  $('#loginCard').hidden = !s.apollo.needLogin;

  // 配对请求
  pairingNames = s.apollo.pairing || [];
  $('#pairBadge').hidden = pairingNames.length === 0;
  renderPairCard();
}

if (window.Hero) window.Hero.init($('#heroCanvas'));
window.rd.onStatus(renderStatus);
window.rd.status().then(renderStatus);
// 倒计时 / 已连接时长每秒走一下
setInterval(() => { if (lastStatus) renderStatus(lastStatus); }, 1000);

$('#btnEndSession').addEventListener('click', async () => {
  if (!confirm('结束远程？电脑会恢复原来的屏幕，打开的程序会保留。')) return;
  toast((await window.rd.endSession()) ? '已断开手机' : '断开失败，请重试');
});
$('#btnRestartService').addEventListener('click', async () => {
  if (!confirm('重启远程服务？正在远程的手机会断开几秒。')) return;
  await window.rd.restartService();
  toast('正在重启远程服务…');
});
$('#btnRestartRelay').addEventListener('click', async () => {
  toast('正在重启外网中转（会弹出管理员确认）…');
  toast((await window.rd.restartRelay()) ? '中转已重启' : '没有重启（可能取消了管理员确认）');
});

$('#btnLogin').addEventListener('click', async () => {
  const u = $('#loginUser').value.trim();
  const p = $('#loginPass').value;
  if (!u || !p) return;
  $('#loginHint').className = 'hint';
  $('#loginHint').textContent = '正在登录…';
  const ok = await window.rd.login(u, p);
  $('#loginHint').className = ok ? 'hint ok' : 'hint err';
  $('#loginHint').textContent = ok ? '登录成功' : '用户名或密码不对';
  if (ok) { $('#loginPass').value = ''; window.rd.status().then(renderStatus); }
});

// 忘了密码：用新的用户名和密码重设风哥远程管理账号（需要管理员确认，服务会重启几秒）
$('#btnReset').addEventListener('click', async () => {
  const u = $('#loginUser').value.trim();
  const p = $('#loginPass').value;
  if (!u || p.length < 4) {
    $('#loginHint').className = 'hint err';
    $('#loginHint').textContent = '先在上面填好新的用户名和密码（密码至少 4 位），再点“重设”';
    return;
  }
  if (!confirm('用上面填的用户名和密码重设风哥远程管理账号？会弹出管理员确认，远程服务会重启几秒。')) return;
  $('#loginHint').className = 'hint';
  $('#loginHint').textContent = '正在重设，请在弹出的管理员确认里点“是”…';
  const ok = await window.rd.resetLogin(u, p);
  $('#loginHint').className = ok ? 'hint ok' : 'hint err';
  $('#loginHint').textContent = ok ? '已重设并登录' : '没有重设成功（可能取消了管理员确认）';
  if (ok) { $('#loginPass').value = ''; window.rd.status().then(renderStatus); }
});

// ---------------------------------------------------------------------------------------------
// 配对与设备

function renderPairCard() {
  const waiting = pairingNames.length > 0;
  $('#pairCard').classList.toggle('waiting', waiting);
  $('#pairTitle').textContent = waiting ? `${pairingNames[0]} 正在请求配对` : '配对新手机';
  $('#pairSub').textContent = waiting ? '输入手机上显示的 4 位配对码，然后点“配对”。' : '在手机 App 里点这台电脑的“配对这台电脑”，手机上会显示 4 位配对码。';
  // 名字默认用手机报上来的名字，可以改
  if (waiting && !$('#pairName').value) $('#pairName').placeholder = `给这台手机起个名字（默认“${pairingNames[0]}”）`;
}

window.rd.onPairRequest((names) => {
  pairingNames = names;
  showPage('devices');
  renderPairCard();
  setTimeout(() => $('#pinInput').focus(), 100);
});

// 配对码：一个真正的输入框盖在 4 个格子上（点哪个格子都是在它里面打字）。
// 中文输入法打出来的全角数字“０３６９”也认；打满 4 位自动配对。
function pinDigits(text) {
  return String(text || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\D/g, '')
    .slice(0, 4);
}

function renderPinBoxes() {
  const input = $('#pinInput');
  const v = pinDigits(input.value);
  const focused = document.activeElement === input;
  $$('#pinBoxes .pin').forEach((box, i) => {
    box.textContent = v[i] || '';
    box.classList.toggle('active', focused && i === Math.min(v.length, 3));
  });
}

let pinComposing = false;
const pinInput = $('#pinInput');
pinInput.addEventListener('compositionstart', () => { pinComposing = true; });
pinInput.addEventListener('compositionend', () => { pinComposing = false; pinInput.dispatchEvent(new Event('input')); });
pinInput.addEventListener('input', () => {
  if (pinComposing) return;
  const v = pinDigits(pinInput.value);
  if (pinInput.value !== v) pinInput.value = v;
  renderPinBoxes();
  if (v.length === 4 && pairingNames.length) $('#btnPair').click();
});
pinInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#btnPair').click();
});
['focus', 'blur'].forEach((ev) => pinInput.addEventListener(ev, renderPinBoxes));
renderPinBoxes();

let pairing = false;
$('#btnPair').addEventListener('click', async () => {
  if (pairing) return;
  const pin = pinDigits(pinInput.value);
  const hint = $('#pairHint');
  if (pin.length !== 4) { hint.className = 'hint err'; hint.textContent = '请输入 4 位数字'; return; }
  if (!pairingNames.length) { hint.className = 'hint err'; hint.textContent = '还没有手机在请求配对：先在手机 App 里点“配对这台电脑”'; return; }
  hint.className = 'hint'; hint.textContent = '正在配对…';
  pairing = true;
  const ok = await window.rd.submitPin(pin, $('#pairName').value.trim());
  pairing = false;
  hint.className = ok ? 'hint ok' : 'hint err';
  hint.textContent = ok ? '配对成功！手机会自动开始连接' : '配对码不对，请看手机上的 4 位数字重新输入';
  pinInput.value = '';
  renderPinBoxes();
  if (ok) { $('#pairName').value = ''; setTimeout(loadDevices, 800); } else { pinInput.focus(); }
});

// 权限：按用户能理解的功能分组（每组对应 Apollo 的几个权限位）
const PERM_GROUPS = [
  { label: '观看画面', bits: (1 << 24) | (1 << 25) | (1 << 26) },
  { label: '触控 / 鼠标 / 键盘', bits: (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12) },
  { label: '剪贴板', bits: (1 << 16) | (1 << 17) },
  { label: '传文件', bits: (1 << 18) | (1 << 19) },
  { label: '窗口与 Dock', bits: (1 << 21) },
  { label: '转屏 / 分辨率', bits: (1 << 22) },
  { label: '运行命令', bits: (1 << 20) },
];

// 电视 / 投影仪：搜索局域网里的“远程桌面 TV”，一键添加
let tvAdding = false;
async function scanTvs() {
  if (tvAdding) return;
  const list = $('#tvList');
  const btn = $('#btnTvScan');
  btn.disabled = true;
  list.innerHTML = '<div class="tv-empty">正在搜索同一网络里的电视 / 投影仪…</div>';
  const tvs = await window.rd.tvDiscover();
  btn.disabled = false;
  if (!tvs.length) {
    list.innerHTML = '<div class="tv-empty">没有找到。确认电视 / 投影仪开着、打开过“远程桌面 TV”，并且和电脑在同一个网络（同一个路由器）。</div>';
    return;
  }
  list.innerHTML = '';
  for (const tv of tvs) {
    const row = document.createElement('div');
    row.className = 'tv-row';
    row.innerHTML = '<div class="tv-row-main"><div class="tv-name"></div><div class="tv-sub"></div></div><button class="btn primary">添加</button>';
    row.querySelector('.tv-name').textContent = tv.name;
    row.querySelector('.tv-sub').textContent = `${tv.model ? tv.model + ' · ' : ''}${tv.ip}`;
    row.querySelector('button').addEventListener('click', () => addTv(tv, row.querySelector('button')));
    list.appendChild(row);
  }
}
$('#btnTvScan').addEventListener('click', scanTvs);

async function addTv(tv, btn) {
  const hint = $('#tvHint');
  const say = (text, cls) => { hint.textContent = text; hint.className = `hint ${cls || ''}`; };
  tvAdding = true;
  btn.disabled = true;
  say(`正在把添加请求发给“${tv.name}”…`);
  const r = await window.rd.tvAdd(tv.ip, tv.port, tv.name);
  if (!r.ok) {
    say(r.message, 'err');
    btn.disabled = false;
    tvAdding = false;
    return;
  }
  say(`请看“${tv.name}”的屏幕，用遥控器选“添加”，再按确认键。`);
  const started = Date.now();
  let last = '';
  while (Date.now() - started < 180000) {
    await new Promise((res) => setTimeout(res, 1000));
    const s = await window.rd.tvStatus(tv.ip, tv.port);
    if (!s || s.state === last) continue;
    last = s.state;
    if (s.state === 'pairing') say('电视上已确认，正在配对…');
    else if (s.state === 'ok') {
      say(`“${tv.name}”添加好了，可以在电视上用遥控器操作这台电脑了。`, 'ok');
      loadDevices();
      refreshPairedCount();
      break;
    } else if (s.state === 'rejected') { say('电视上选了“不要”，没有添加。', 'err'); break; }
    else if (s.state === 'failed') { say(`没有添加成功：${s.message}`, 'err'); break; }
  }
  if (last === 'waiting' || last === '') say('等了 3 分钟电视上还没确认，可以再点一次“添加”。', 'err');
  btn.disabled = false;
  tvAdding = false;
}

async function loadDevices() {
  const list = $('#deviceList');
  const clients = await window.rd.clients();
  if (clients === null) {
    list.innerHTML = '<div class="card empty">需要先在“总览”页登录风哥远程管理账号</div>';
    return;
  }
  if (!clients.length) {
    list.innerHTML = '<div class="card empty">还没有配对的设备</div>';
    return;
  }
  const status = await window.rd.status();
  const liveNames = new Set((status.apollo.sessions || []).map((x) => x.name));
  list.innerHTML = '';
  for (const c of clients) {
    const el = document.createElement('div');
    el.className = 'card device';
    const live = liveNames.has(c.name);
    el.innerHTML = `
      <div class="dev-icon">📱</div>
      <div class="dev-main">
        <div class="dev-name">${escapeHtml(c.name)} ${live ? '<span class="pill">正在连接</span>' : ''}</div>
        <div class="dev-sub">${escapeHtml(c.display_mode ? `上次分辨率 ${c.display_mode}` : '')}</div>
        <div class="perms"></div>
      </div>
      <div class="dev-actions">
        <button class="btn small" data-act="rename">改名</button>
        ${live ? '<button class="btn small danger" data-act="kick">断开</button>' : ''}
        <button class="btn small danger" data-act="unpair">取消配对</button>
      </div>`;
    const perms = el.querySelector('.perms');
    for (const g of PERM_GROUPS) {
      const on = (c.perm & g.bits) === g.bits;
      const b = document.createElement('button');
      b.className = `perm ${on ? 'on' : ''}`;
      b.textContent = `${on ? '✓ ' : ''}${g.label}`;
      b.title = on ? '点击关闭这项权限' : '点击开启这项权限';
      b.addEventListener('click', async () => {
        const perm = on ? (c.perm & ~g.bits) >>> 0 : (c.perm | g.bits) >>> 0;
        if (await window.rd.updateClient({ ...c, perm })) { toast(`已${on ? '关闭' : '开启'}“${g.label}”`); loadDevices(); }
        else toast('修改失败');
      });
      perms.appendChild(b);
    }
    el.querySelector('[data-act=rename]').addEventListener('click', async () => {
      const name = prompt('新的名字', c.name);
      if (name && name.trim() && name !== c.name) {
        if (await window.rd.updateClient({ ...c, name: name.trim() })) { toast('已改名'); loadDevices(); }
      }
    });
    const kick = el.querySelector('[data-act=kick]');
    if (kick) kick.addEventListener('click', async () => {
      if (await window.rd.disconnectClient(c.uuid)) toast('已断开');
    });
    el.querySelector('[data-act=unpair]').addEventListener('click', async () => {
      if (!confirm(`取消“${c.name}”的配对？之后这台手机需要重新输入 PIN 才能连接。`)) return;
      if (await window.rd.unpair(c.uuid)) { toast('已取消配对'); loadDevices(); }
    });
    list.appendChild(el);
  }
}

// ---------------------------------------------------------------------------------------------
// 文件

function renderFileList(el, files, emptyText) {
  el.innerHTML = '';
  if (!files.length) {
    el.innerHTML = `<div class="empty">${emptyText}</div>`;
    return;
  }
  for (const f of files) {
    const row = document.createElement('div');
    row.className = 'file';
    row.innerHTML = `
      <div class="f-ico">${fileIcon(f.name)}</div>
      <div class="f-main"><div class="f-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
        <div class="f-sub">${sizeText(f.size)} · ${timeText(f.mtime)}</div></div>
      <div class="f-act">
        <button class="icon-btn" data-a="open">打开</button>
        <button class="icon-btn" data-a="reveal">位置</button>
        <button class="icon-btn" data-a="trash">删除</button>
      </div>`;
    row.addEventListener('dblclick', () => window.rd.openFile(f.path));
    row.querySelector('[data-a=open]').addEventListener('click', () => window.rd.openFile(f.path));
    row.querySelector('[data-a=reveal]').addEventListener('click', () => window.rd.reveal(f.path));
    row.querySelector('[data-a=trash]').addEventListener('click', async () => {
      if (!confirm(`把“${f.name}”移到回收站？`)) return;
      await window.rd.trash(f.path);
      loadFiles();
    });
    el.appendChild(row);
  }
}

async function loadFiles() {
  const r = await window.rd.files();
  renderFileList($('#listFrom'), r.fromPhone.files, '手机上点“传文件 → 发送到电脑”，文件会出现在这里');
  renderFileList($('#listTo'), r.toPhone.files, '拖文件到上面的框里，手机上就能接收');
}

window.rd.onFilesChanged(() => { if ($('#page-files').classList.contains('active')) loadFiles(); });
$$('[data-open]').forEach((b) => b.addEventListener('click', () => window.rd.openDir(b.dataset.open)));

async function sendPaths(paths) {
  if (!paths.length) return;
  const n = await window.rd.sendFiles(paths);
  toast(n ? `已放进“传给手机”：${n} 个文件，手机上点“从电脑接收文件”即可下载` : '没有可发送的文件（文件夹不能直接发送）');
  loadFiles();
}

const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => {
  const paths = Array.from(e.dataTransfer.files).map((f) => window.rd.pathForFile(f)).filter(Boolean);
  sendPaths(paths);
});
// 窗口其他地方拖进来也接住，避免浏览器默认打开文件
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
$('#btnPick').addEventListener('click', async () => sendPaths(await window.rd.pickFiles()));

// ---------------------------------------------------------------------------------------------
// 设置

let settingsCache = null;

async function loadSettings() {
  const s = await window.rd.settings();
  settingsCache = s;
  $$('#segGrace button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === s.graceSeconds));
  $('#swMirror').checked = s.phoneMirror;
  $('#swLogin').checked = s.launchAtLogin;
  $('#swRelay').checked = s.relay.enabled && s.relay.installed;
  $('#swRelay').disabled = !s.relay.installed;
  if (document.activeElement !== $('#pcName')) $('#pcName').value = s.pcName || '';
}

$('#btnPcName').addEventListener('click', async () => {
  const name = $('#pcName').value.trim();
  if (!name) { toast('名字不能为空'); return; }
  if (name === settingsCache?.pcName) { toast('名字没有变化'); return; }
  toast('正在保存，远程服务会重启几秒…');
  const ok = await window.rd.setSettings({ pcName: name });
  toast(ok ? `已改名为“${name}”，手机上刷新一下就能看到` : '保存失败：请先在“总览”页登录风哥远程管理账号');
  loadSettings();
});

$$('#segGrace button').forEach((b) => b.addEventListener('click', async () => {
  await window.rd.setSettings({ graceSeconds: Number(b.dataset.v) });
  toast(b.dataset.v === '0' ? '已设置：手机断开后电脑立即恢复原来的屏幕' : `已设置：手机意外断开后，电脑保持手机画面 ${b.textContent}`);
  loadSettings();
}));
$('#swMirror').addEventListener('change', async (e) => {
  await window.rd.setSettings({ phoneMirror: e.target.checked });
  toast(e.target.checked ? '远程时电脑显示器会同步显示手机画面（下次连接生效）' : '远程时电脑显示器保持原来的内容（下次连接生效）');
});
$('#swLogin').addEventListener('change', async (e) => {
  await window.rd.setSettings({ launchAtLogin: e.target.checked });
  toast(e.target.checked ? '登录 Windows 时会自动启动（只在托盘显示）' : '已取消开机启动');
  loadSettings();
});
$('#swRelay').addEventListener('change', async (e) => {
  const on = e.target.checked;
  e.target.disabled = true;
  toast('请在弹出的管理员确认里点“是”');
  const ok = await window.rd.setSettings({ relayAutostart: on });
  e.target.disabled = false;
  toast(ok ? (on ? '已设置：外网中转开机自动运行，并已启动' : '已关闭外网中转开机自动运行') : '没有改成（可能取消了管理员确认）');
  loadSettings();
});

// ---------------------------------------------------------------------------------------------
// 日志

let logWhich = 'apollo';

function highlight(text) {
  return escapeHtml(text).split('\n').map((l) => {
    if (/Error:|<ERROR>|\[E\]|失败|CRASH/.test(l)) return `<span class="e">${l}</span>`;
    if (/Warning:|<WARN>|\[W\]/.test(l)) return `<span class="w">${l}</span>`;
    if (/CLIENT CONNECTED|Connection started|login to server success|已启动/.test(l)) return `<span class="i">${l}</span>`;
    return l;
  }).join('\n');
}

async function loadLog() {
  const text = await window.rd.log(logWhich);
  const view = $('#logView');
  view.innerHTML = text ? highlight(text) : '（暂无日志）';
  view.scrollTop = view.scrollHeight;
}

$$('#segLog button').forEach((b) => b.addEventListener('click', () => {
  logWhich = b.dataset.v;
  $$('#segLog button').forEach((x) => x.classList.toggle('on', x === b));
  loadLog();
}));
$('#btnRefreshLog').addEventListener('click', loadLog);
$('#btnExport').addEventListener('click', async () => {
  toast('正在打包日志…');
  const out = await window.rd.exportLogs();
  toast(out ? '日志已导出到桌面' : '导出失败');
});
