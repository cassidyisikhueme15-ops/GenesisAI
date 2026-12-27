'use strict';
const $ = (id) => document.getElementById(id);
const store = {
  get token() { return localStorage.getItem('genesis-token') || ''; },
  set token(v) { if (v) localStorage.setItem('genesis-token', v); else localStorage.removeItem('genesis-token'); },
};
let currentChatId = '';
let pollTimer = null;
let confirmTimer = null;

// When the hosted PWA URL is used, the PC address arrives as ?pc=<address>
// (from the QR code). Locally served, the PC is same-origin.
(function readLinkParams() {
  const q = new URLSearchParams(location.search);
  const pc = (q.get('pc') || '').replace(/\/+$/, '');
  if (pc && pc !== location.origin) localStorage.setItem('genesis-pc', pc);
  const pair = (q.get('pair') || '').replace(/\D/g, '').slice(0, 6);
  if (pair) {
    const el = document.getElementById('pairCode');
    if (el) el.value = pair;
  }
})();
function pcBase() {
  const saved = (localStorage.getItem('genesis-pc') || '').replace(/\/+$/, '');
  return saved && saved !== location.origin ? saved : '';
}

async function api(path, opts = {}) {
  const res = await fetch(pcBase() + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(store.token ? { Authorization: 'Bearer ' + store.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
  return data;
}

function esc(s) { const d = document.createElement('div'); d.textContent = String(s || ''); return d.innerHTML; }

function showApp(on) {
  $('pairView').classList.toggle('hidden', on);
  $('appView').classList.toggle('hidden', !on);
  $('connState').textContent = on ? 'Paired with this PC' : 'Not paired';
}

async function boot() {
  if (!store.token) { showApp(false); return; }
  try {
    const me = await api('/api/me');
    showApp(true);
    $('connState').textContent = 'Paired · ' + (me.user.displayName || me.user.username);
    await refreshChats();
    await refreshPc();
    startConfirmPolling();
  } catch (_) { store.token = ''; showApp(false); }
}

async function refreshChats() {
  const data = await api('/api/chats');
  const sel = $('chatSelect');
  sel.innerHTML = (data.chats || []).map((c) => `<option value="${esc(c.id)}">${esc(c.title || 'Thread')}</option>`).join('');
  if (currentChatId && data.chats.some((c) => c.id === currentChatId)) sel.value = currentChatId;
  else if (data.chats.length) currentChatId = data.chats[0].id;
  if (currentChatId) await loadChat();
}

async function loadChat() {
  if (!currentChatId) { $('messages').innerHTML = ''; return; }
  const chat = await api('/api/chats/' + encodeURIComponent(currentChatId));
  const box = $('messages');
  box.innerHTML = (chat.messages || []).filter((m) => m.content || m.streaming).map((m) =>
    `<div class="msg ${esc(m.role)} ${m.streaming ? 'streaming' : ''}">${esc(m.content || '…')}</div>`).join('');
  box.scrollTop = box.scrollHeight;
  const last = (chat.messages || [])[(chat.messages || []).length - 1];
  const busy = last && last.role === 'assistant' && last.streaming;
  clearTimeout(pollTimer);
  if (busy) pollTimer = setTimeout(loadChat, 1500);
}

function startConfirmPolling() {
  clearInterval(confirmTimer);
  confirmTimer = setInterval(async () => {
    try {
      const data = await api('/api/confirms');
      const bar = $('confirmBar');
      const c = (data.confirms || [])[0];
      if (!c) { bar.classList.add('hidden'); return; }
      bar.classList.remove('hidden');
      bar.innerHTML = `<strong>Genesis wants to:</strong> ${esc(c.label || c.name)}<br><span>${esc(c.summary || '')}</span><div class="row"><button type="button" id="confYes">Approve</button><button type="button" id="confNo">Deny</button></div>`;
      $('confYes').onclick = () => resolveConfirm(c.key, true);
      $('confNo').onclick = () => resolveConfirm(c.key, false);
    } catch (_) { /* ignore */ }
  }, 2000);
}

async function resolveConfirm(key, approved) {
  try { await api('/api/confirms/' + encodeURIComponent(key), { method: 'POST', body: { approved } }); }
  catch (e) { alert(e.message); }
  $('confirmBar').classList.add('hidden');
}

async function refreshPc() {
  try {
    const data = await api('/api/pc/status');
    const t = data.telemetry || {};
    const cpu = t.cpu ? Math.round(t.cpu.load) + '%' : '—';
    const mem = t.memory ? Math.round(t.memory.percent) + '%' : '—';
    const bat = t.battery && t.battery.has ? t.battery.percent + '%' : 'Desktop / no battery';
    const net = t.network ? ((t.network.ssid || t.network.iface || 'Network')) : '—';
    $('pcStats').innerHTML = `<div><b>${cpu}</b><span>CPU</span></div><div><b>${mem}</b><span>Memory</span></div><div><b>${esc(String(bat))}</b><span>Battery</span></div><div><b>${esc(String(net))}</b><span>Network</span></div>`;
  } catch (_) { /* ignore */ }
  setTimeout(refreshPc, 8000);
}

async function refreshProjects() {
  const box = $('projectList');
  box.innerHTML = '<p class="hint">Loading projects…</p>';
  try {
    const data = await api('/api/projects');
    box.innerHTML = (data.projects || []).length
      ? data.projects.map((p) => `<div class="item"><strong>${esc(p.name)}</strong><small>${esc(p.location || '')}</small></div>`).join('')
      : '<p class="hint">No Code Studio projects yet. Add one on the PC first.</p>';
  } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}

$('pairBtn').addEventListener('click', async () => {
  $('pairError').textContent = '';
  try {
    const data = await api('/api/pair', {
      method: 'POST',
      body: {
        code: $('pairCode').value, username: $('pairUser').value, password: $('pairPass').value,
        deviceName: $('pairName').value || navigator.userAgent.slice(0, 40),
      },
    });
    store.token = data.token;
    await boot();
  } catch (e) { $('pairError').textContent = e.message; }
});

$('sendForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('msgInput').value.trim();
  if (!text) return;
  $('msgInput').value = '';
  if (!currentChatId) { const c = await api('/api/chats', { method: 'POST', body: {} }); currentChatId = c.chat.id; await refreshChats(); }
  try {
    const r = await api('/api/chats/' + encodeURIComponent(currentChatId) + '/messages', { method: 'POST', body: { text } });
    if (r.error) { alert(r.error); return; }
    await loadChat();
  } catch (err) { alert(err.message); }
});

$('newChatBtn').addEventListener('click', async () => {
  const c = await api('/api/chats', { method: 'POST', body: {} });
  currentChatId = c.chat ? c.chat.id : c.id;
  await refreshChats();
});
$('chatSelect').addEventListener('change', () => { currentChatId = $('chatSelect').value; loadChat(); });

document.querySelectorAll('.tabs button[data-tab]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button[data-tab]').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tabpane').forEach((p) => p.classList.add('hidden'));
  $('tab-' + b.dataset.tab).classList.remove('hidden');
  if (b.dataset.tab === 'projects') refreshProjects();
  if (b.dataset.tab === 'pc') refreshPc();
}));
$('menuBtn').addEventListener('click', () => document.querySelector('[data-tab="pc"]')?.click());

document.querySelectorAll('[data-pc]').forEach((b) => b.addEventListener('click', async () => {
  const action = b.dataset.pc;
  const danger = ['shutdown', 'restart', 'sleep', 'lock'].includes(action);
  if (danger && !confirm('Are you sure you want to ' + action + ' the PC?')) return;
  $('pcMsg').textContent = 'Working…';
  try {
    const r = await api('/api/pc/power', { method: 'POST', body: { action, confirm: true } });
    $('pcMsg').textContent = r.summary || (r.ok ? 'Done.' : (r.error || 'Done.'));
  } catch (e) { $('pcMsg').textContent = e.message; }
}));

$('cmdBtn').addEventListener('click', async () => {
  const command = $('cmdInput').value.trim();
  if (!command) return;
  if (!confirm('Run this command on the PC?\n' + command)) return;
  $('pcMsg').textContent = 'Running…';
  try {
    const r = await api('/api/pc/command', { method: 'POST', body: { command, confirm: true } });
    $('pcMsg').textContent = (r.stdout || r.stderr || (r.ok ? 'Done.' : 'Failed.')).slice(0, 500);
  } catch (e) { $('pcMsg').textContent = e.message; }
});

$('unpairBtn').addEventListener('click', () => { store.token = ''; localStorage.removeItem('genesis-pc'); location.reload(); });

// ── Clipboard sync ────────────────────────────────────────────────────────
$('clipFromPc').addEventListener('click', async () => {
  try {
    const data = await api('/api/clipboard');
    $('clipText').value = data.text || '';
    try { await navigator.clipboard.writeText(data.text || ''); $('pcMsg').textContent = 'Copied the PC clipboard to this phone.'; }
    catch (_) { $('pcMsg').textContent = 'PC clipboard is in the box above — copy it manually (browser clipboard needs a secure connection).'; }
  } catch (e) { $('pcMsg').textContent = e.message; }
});
$('clipToPc').addEventListener('click', async () => {
  try {
    await api('/api/clipboard', { method: 'POST', body: { text: $('clipText').value } });
    $('pcMsg').textContent = 'Sent to the PC clipboard — paste it anywhere on the PC.';
  } catch (e) { $('pcMsg').textContent = e.message; }
});

// ── Screen mirroring ──────────────────────────────────────────────────────
let mirrorStream = null;
let mirrorTimer = null;
$('watchPcBtn').addEventListener('click', () => {
  const img = $('pcScreen');
  if (!img.classList.contains('hidden')) {
    img.src = '';
    img.classList.add('hidden');
    $('watchPcBtn').textContent = 'Watch PC screen';
    return;
  }
  img.src = pcBase() + '/api/screen/stream?token=' + encodeURIComponent(store.token);
  img.classList.remove('hidden');
  $('watchPcBtn').textContent = 'Stop watching';
});
$('mirrorBtn').addEventListener('click', async () => {
  if (mirrorStream) {
    mirrorStream.getTracks().forEach((t) => t.stop());
    mirrorStream = null;
    clearInterval(mirrorTimer);
    $('mirrorBtn').textContent = 'Mirror this phone screen';
    $('mirrorState').textContent = 'Phone screen mirroring stopped.';
    return;
  }
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Screen sharing is not available in this browser. On Android Chrome, allow “share screen” when prompted.');
    mirrorStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const video = document.createElement('video');
    video.srcObject = mirrorStream;
    video.muted = true;
    await video.play();
    const canvas = document.createElement('canvas');
    const sendFrame = async () => {
      if (!mirrorStream || !video.videoWidth) return;
      const scale = Math.min(1, 720 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      try { await api('/api/screen/phone-frame', { method: 'POST', body: { image: canvas.toDataURL('image/jpeg', 0.62) } }); } catch (_) { /* retry next tick */ }
    };
    await sendFrame();
    mirrorTimer = setInterval(sendFrame, 1200);
    mirrorStream.getVideoTracks()[0].addEventListener('ended', () => { if (mirrorStream) $('mirrorBtn').click(); });
    $('mirrorBtn').textContent = 'Stop mirroring this phone';
    $('mirrorState').textContent = 'Your phone screen is live on the PC (Settings → Connection).';
  } catch (e) { $('mirrorState').textContent = e.message; }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
boot();
