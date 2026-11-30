// Discord Voice Overlay — serveur local sans dépendances
// Se connecte au client Discord (RPC local), suit ton salon vocal et
// pousse l'état vers overlay.html (source navigateur OBS) via Server-Sent Events.
// Chaque utilisateur utilise SA propre application Discord (configurée via /setup).

const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec, execFile, spawn } = require('child_process');

let sea = null; // mode .exe officiel de Node (Single Executable Application)
try { sea = require('node:sea'); if (!sea.isSea()) sea = null; } catch { sea = null; }
const IS_EXE = !!process.pkg || !!sea;

const ARGS = process.argv.slice(1);
const IS_WIN = process.platform === 'win32';
// L'exe Windows est compilé en application « sans console » : jamais de fenêtre noire.
const GUI_EXE = IS_WIN && !!sea;
const AUTOSTART_RUN = ARGS.includes('--background');      // lancé par le démarrage de Windows (ou par le lanceur start.bat)
const AFTER_INSTALL = ARGS.includes('--after-install');   // relancé depuis le dossier d'installation
const MANUAL = !AUTOSTART_RUN && !AFTER_INSTALL;          // double-clic de l'utilisateur
const BACKGROUND = AUTOSTART_RUN || AFTER_INSTALL || GUI_EXE; // pas de console : journal dans overlay.log + icône
const WELCOME = ARGS.includes('--welcome') || (GUI_EXE && !AUTOSTART_RUN);
const FORCE_CONSOLE = ARGS.includes('--console') || !IS_WIN;
const DATA_DIR = IS_EXE ? path.dirname(process.execPath) : __dirname; // config/token à côté de l'exe
const PUBLIC_DIR = path.join(__dirname, 'public');                    // inclus dans l'exe
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const TOKEN_PATH = path.join(DATA_DIR, 'token.json');
const CSS_PATH = path.join(DATA_DIR, 'custom.css');
const CSS_MAX = 200 * 1024;

// En arrière-plan il n'y a pas de console : on écrit le journal dans overlay.log
if (BACKGROUND) {
  let logFd = null;
  try { logFd = fs.openSync(path.join(DATA_DIR, 'overlay.log'), 'w'); } catch {}
  const fmt = (x) => (typeof x === 'string' ? x : (x && x.stack) || JSON.stringify(x));
  const write = (lvl) => (...a) => {
    if (logFd === null) return;
    try { fs.writeSync(logFd, `[${new Date().toLocaleTimeString('fr-FR')}] ${lvl}${a.map(fmt).join(' ')}\n`); } catch {}
  };
  console.log = write('');
  console.warn = write('[!] ');
  console.error = write('[ERREUR] ');
  process.on('uncaughtException', (e) => { console.error(e); setTimeout(() => process.exit(1), 100); });
}

function readAsset(file) {
  return sea ? Buffer.from(sea.getAsset('public/' + file)) : fs.readFileSync(path.join(PUBLIC_DIR, file));
}

// ---------------------------------------------------------------- config
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
}
let config = loadConfig();
const PORT = Number(config.port) || 3000;
const REDIRECT_URI = `http://localhost:${PORT}/callback`;
const isConfigured = () => /^\d{15,25}$/.test(String(config.clientId || '')) && String(config.clientSecret || '').length >= 16;

// ---------------------------------------------------------------- état
const state = {
  status: 'setup',     // setup | searching | authorizing | connected | error
  statusText: '',
  discord: false,
  me: null,
  meName: null,
  channel: null,       // { id, name, guild }
  users: new Map(),    // id -> { id, name, avatar, muted, deafened, speaking }
};

function setStatus(status, text = '') {
  state.status = status;
  state.statusText = text;
  broadcast();
}

function avatarUrl(user) {
  if (user.avatar) {
    const ext = user.avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
  }
  let idx = 0;
  try { idx = Number((BigInt(user.id) >> 22n) % 6n); } catch {}
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

// Discord renvoie parfois un surnom déjà tronqué (« S… ») via le RPC :
// on prend le premier nom complet, sinon le plus long.
const isTruncated = (n) => typeof n === 'string' && /(…|\.\.\.)$/.test(n.trim());

function pickName(...candidates) {
  const names = candidates.filter((n) => typeof n === 'string' && n.trim());
  const full = names.find((n) => !isTruncated(n));
  if (full) return full;
  return names.sort((a, b) => b.length - a.length)[0] || '?';
}

function upsertVoiceState(vs) {
  if (!vs || !vs.user) return;
  const u = vs.user;
  const v = vs.voice_state || {};
  const prev = state.users.get(u.id);
  state.users.set(u.id, {
    id: u.id,
    // ne jamais remplacer un nom complet déjà connu par un nom tronqué
    name: (() => {
      const n = pickName(vs.nick, u.global_name, u.username);
      return isTruncated(n) && prev && !isTruncated(prev.name) ? prev.name : n;
    })(),
    avatar: avatarUrl(u),
    muted: !!(v.mute || v.self_mute || v.suppress || vs.mute),
    deafened: !!(v.deaf || v.self_deaf),
    speaking: prev ? prev.speaking : false,
  });
}

function snapshot() {
  return { discord: state.discord, me: state.me, channel: state.channel, users: [...state.users.values()] };
}

function statusPayload() {
  return {
    configured: isConfigured(),
    clientId: config.clientId || '',
    status: state.status,
    statusText: state.statusText,
    user: state.meName,
    redirectUri: REDIRECT_URI,
    overlayUrl: `http://localhost:${PORT}/overlay.html`,
    platform: process.platform,
    background: BACKGROUND,
    autostart,
    install: installInfo(),
    voice: snapshot(),
  };
}

// ---------------------------------------------------------------- SSE
const clients = new Set();
let broadcastTimer = null;
function broadcastCss() {
  for (const res of clients) res.write('event: css\ndata: 1\n\n');
}

function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const payload = `data: ${JSON.stringify(snapshot())}\n\n`;
    for (const res of clients) res.write(payload);
  }, 15);
}

// ---------------------------------------------------------------- serveur HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, max = 10_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > max) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
  });
}

const server = http.createServer(async (req, res) => {
  // Protection : seules les pages servies par ce serveur peuvent lui parler
  // (bloque le DNS rebinding et les sites web qui tenteraient de lire ton vocal).
  if (!ALLOWED_HOSTS.has(req.headers.host)) { res.writeHead(403); return res.end('Forbidden'); }
  const origin = req.headers.origin;
  if (origin && origin !== 'null' && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) { res.writeHead(403); return res.end('Forbidden'); }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`retry: 2000\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const ka = setInterval(() => res.write(': ka\n\n'), 20000);
    req.on('close', () => { clearInterval(ka); clients.delete(res); });
    return;
  }

  if (url.pathname === '/api/status') return json(res, 200, statusPayload());

  // CSS personnalisé
  if (url.pathname === '/custom.css') {
    let css = '';
    try { css = fs.readFileSync(CSS_PATH, 'utf8'); } catch {}
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(css);
  }
  if (url.pathname === '/api/css' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    try {
      const body = await readBody(req, CSS_MAX + 10_000);
      const css = typeof body.css === 'string' ? body.css : '';
      if (Buffer.byteLength(css) > CSS_MAX) return json(res, 413, { error: 'CSS trop long (200 Ko maximum)' });
      if (css.trim()) fs.writeFileSync(CSS_PATH, css);
      else { try { fs.unlinkSync(CSS_PATH); } catch {} }
      console.log(`CSS personnalisé ${css.trim() ? 'enregistré' : 'supprimé'} (${Buffer.byteLength(css)} octets)`);
      broadcastCss();
      return json(res, 200, { ok: true });
    } catch { return json(res, 400, { error: 'Requête invalide' }); }
  }

  if (url.pathname === '/api/config' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    try {
      const body = await readBody(req);
      const clientId = String(body.clientId || '').trim();
      const clientSecret = String(body.clientSecret || '').trim();
      if (!/^\d{15,25}$/.test(clientId)) return json(res, 400, { error: 'Le Client ID doit être une suite de chiffres (ex : 1234567890123456789).' });
      if (clientSecret.length < 16 && !(clientSecret === '' && config.clientSecret && clientId === config.clientId)) {
        return json(res, 400, { error: 'Le Client Secret semble invalide.' });
      }
      const changed = clientId !== config.clientId || (clientSecret && clientSecret !== config.clientSecret);
      config = { ...config, clientId, clientSecret: clientSecret || config.clientSecret, port: PORT };
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
      if (changed) { try { fs.unlinkSync(TOKEN_PATH); } catch {} }
      restartRPC();
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 400, { error: 'Requête invalide' });
    }
  }

  if (url.pathname === '/api/reauth' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    try { fs.unlinkSync(TOKEN_PATH); } catch {}
    restartRPC();
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/reconnect' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    restartRPC();
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/autostart' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    if (!IS_WIN) return json(res, 400, { error: 'Disponible seulement sous Windows' });
    try {
      const body = await readBody(req);
      setAutostart(!!body.enabled, (err) => {
        if (err) return json(res, 500, { error: 'Impossible de modifier le démarrage automatique' });
        json(res, 200, { ok: true, autostart });
      });
    } catch { json(res, 400, { error: 'Requête invalide' }); }
    return;
  }

  if (url.pathname === '/api/browse' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    if (!INSTALL_AVAILABLE) return json(res, 400, { error: 'Indisponible' });
    try {
      const body = await readBody(req);
      const start = typeof body.start === 'string' ? path.dirname(body.start) : '';
      const chosen = await runHelper(['-Action', 'browse', '-Path', start]);
      return json(res, 200, { dir: chosen ? withAppFolder(chosen) : null });
    } catch (e) { return json(res, 500, { error: 'Impossible d\'ouvrir le sélecteur de dossier' }); }
  }

  if (url.pathname === '/api/install' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    if (!INSTALL_AVAILABLE) return json(res, 400, { error: 'Indisponible' });
    try {
      const body = await readBody(req);
      const r = await doInstall(body);
      json(res, 200, { ok: true, dir: r.target, restarting: !r.alreadyThere });
      if (r.alreadyThere) { saveConfig({ installed: true }); }
      else {
        if (!r.removeOriginal) saveConfig({ installed: true }); // la copie gardée ne redemandera pas l'installation
        setTimeout(() => relaunchFrom(r.newExe, r.removeOriginal ? process.execPath : null), 300);
      }
    } catch (e) { json(res, 400, { error: e.message }); }
    return;
  }

  if (url.pathname === '/api/install-skip' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    saveConfig({ installSkipped: true });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/quit' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON attendu' });
    json(res, 200, { ok: true });
    console.log('Arrêt demandé.');
    setTimeout(() => process.exit(0), 200);
    return;
  }

  if (url.pathname === '/callback') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('OK — tu peux fermer cette page.');
  }

  let file = url.pathname === '/' ? '/setup.html' : url.pathname === '/setup' ? '/setup.html' : url.pathname;
  file = path.posix.normalize(file).replace(/^\/+/, '');
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  const readPublic = (cb) => {
    if (!sea) return fs.readFile(full, cb);
    try { cb(null, readAsset(file)); } catch (e) { cb(e); }
  };
  readPublic((err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

let listenTries = 0;
server.on('error', (e) => {
  // juste après une installation, l'ancienne copie libère le port : on patiente un peu
  if (e.code === 'EADDRINUSE' && AFTER_INSTALL && ++listenTries < 30) { setTimeout(listen, 500); return; }
  if (e.code === 'EADDRINUSE') {
    console.error(`❌ Le port ${PORT} est déjà utilisé. L'overlay tourne peut-être déjà (icône près de l'horloge).`);
    console.error(`   Sinon, change "port" dans ${CONFIG_PATH}.`);
  } else console.error('❌', e.message);
  if (BACKGROUND) process.exit(1);
  pauseAndExit();
});

function listen() { server.listen(PORT, '127.0.0.1'); }

function startServer() {
  server.once('listening', () => {
    console.log('');
    console.log('  ┌──────────────────────────────────────────────┐');
    console.log('  │        Discord Voice Overlay — lancé         │');
    console.log('  └──────────────────────────────────────────────┘');
    console.log(`  ⚙️  Configuration : http://localhost:${PORT}/setup`);
    console.log(`  🎥 URL pour OBS  : http://localhost:${PORT}/overlay.html`);
    if (!BACKGROUND) console.log('  Laisse cette fenêtre ouverte pendant ton stream.\n');
    // Double-clic sur l'exe : on ouvre la page (c'est la seule chose qui apparaît)
    if (!isConfigured() || needsInstall() || (GUI_EXE && MANUAL)) {
      if (!AFTER_INSTALL) openBrowser(`http://localhost:${PORT}/setup`);
    }
    if (IS_WIN) refreshAutostart();
    if (IS_WIN && BACKGROUND) startTray();
    const ci = ARGS.indexOf('--cleanup');
    if (ci >= 0 && ARGS[ci + 1]) setTimeout(() => cleanupOldCopy(ARGS[ci + 1]), 1500);
    start();
  });
  listen();
}

// ---------------------------------------------------------------- arrière-plan (Windows)
// Double-clic sur l'exe : on relance une copie cachée (sans fenêtre) puis on ferme la console.
async function isAlreadyRunning() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/status`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return 'configured' in j;
  } catch { return false; }
}

async function launchInBackground() {
  if (await isAlreadyRunning()) {
    console.log('\n  L\'overlay tourne déjà en arrière-plan. Ouverture de la configuration…');
    openBrowser(`http://localhost:${PORT}/setup`);
    setTimeout(() => process.exit(0), 1500);
    return;
  }
  const childArgs = (sea || process.pkg) ? ['--background', '--welcome'] : [__filename, '--background', '--welcome'];
  const child = spawn(process.execPath, childArgs, { detached: true, stdio: 'ignore', windowsHide: true, cwd: DATA_DIR });
  child.unref();
  console.log('');
  console.log('  ✅ Discord Voice Overlay tourne maintenant en arrière-plan.');
  console.log('     Retrouve-le grâce à l\'icône près de l\'horloge (clic droit pour configurer ou quitter).');
  console.log('     Cette fenêtre va se fermer toute seule.');
  setTimeout(() => process.exit(0), 4000);
}

let tray = null;
function startTray() {
  try {
    const file = path.join(os.tmpdir(), 'discord-voice-overlay-tray.ps1');
    // BOM UTF-8 : sinon Windows PowerShell 5 lit les accents de travers
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readAsset('tray.ps1')]));
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', file,
      '-Port', String(PORT), '-ParentPid', String(process.pid)];
    if (WELCOME) args.push('-Welcome');
    tray = spawn('powershell.exe', args, { windowsHide: true, stdio: 'ignore' });
    tray.on('error', (e) => console.error('Icône indisponible :', e.message));
    tray.on('exit', (code) => { console.log(`Icône fermée (code ${code})`); tray = null; });
  } catch (e) {
    console.error('Icône indisponible :', e.message);
  }
}
process.on('exit', () => { if (tray) { try { tray.kill(); } catch {} } });

// Démarrage automatique avec Windows (clé « Run » de l'utilisateur, pas besoin d'être admin)
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'DiscordVoiceOverlay';
let autostart = false;

function autostartCommand() {
  return (sea || process.pkg) ? `"${process.execPath}" --background` : `"${process.execPath}" "${__filename}" --background`;
}

function refreshAutostart() {
  execFile('reg', ['query', RUN_KEY, '/v', RUN_NAME], { windowsHide: true }, (err, out) => {
    autostart = !err;
    // le programme a été déplacé : on remet le bon chemin
    if (autostart && !String(out).includes(process.execPath)) setAutostart(true);
  });
}

function setAutostart(on, cb) {
  const args = on
    ? ['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', autostartCommand(), '/f']
    : ['delete', RUN_KEY, '/v', RUN_NAME, '/f'];
  execFile('reg', args, { windowsHide: true }, (err) => {
    if (!err || !on) autostart = on; // supprimer une clé absente n'est pas grave
    console.log(`Démarrage automatique : ${autostart ? 'activé' : 'désactivé'}`);
    if (cb) cb(on ? err : null);
  });
}

function openBrowser(u) {
  if (process.env.NO_BROWSER) return;
  if (IS_WIN) return execFile('rundll32.exe', ['url.dll,FileProtocolHandler', u], { windowsHide: true }, () => {});
  exec(process.platform === 'darwin' ? `open "${u}"` : `xdg-open "${u}"`, () => {});
}

function pauseAndExit() {
  if (IS_EXE && process.platform === 'win32') {
    console.log('\nAppuie sur Entrée pour fermer…');
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(1));
  } else process.exit(1);
}

// ---------------------------------------------------------------- IPC Discord
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

function ipcPath(i) {
  if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${i}`;
  const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  return path.join(base.replace(/\/$/, ''), `discord-ipc-${i}`);
}

function connectPipe(i = 0) {
  return new Promise((resolve, reject) => {
    if (i > 9) return reject(Object.assign(new Error('Discord introuvable : lance l\'application Discord (pas la version navigateur).'), { noDiscord: true }));
    const sock = net.createConnection(ipcPath(i));
    sock.once('connect', () => resolve(sock));
    sock.once('error', () => { sock.destroy(); connectPipe(i + 1).then(resolve, reject); });
  });
}

function encode(op, data) {
  const body = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

class RPC {
  constructor(clientId) { this.clientId = clientId; this.pending = new Map(); this.buf = Buffer.alloc(0); this.handlers = {}; this.closed = false; }

  async connect() {
    this.sock = await connectPipe();
    this.sock.on('data', (chunk) => this.onData(chunk));
    this.sock.on('error', () => {});
    this.sock.on('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error('Connexion à Discord perdue'));
      this.pending.clear();
      this.emit('close');
    });
    const ready = new Promise((resolve, reject) => {
      this.onReady = resolve;
      this.sock.once('close', () => {
        const reason = this.closeReason || 'Discord a refusé la connexion';
        reject(Object.assign(new Error(/client.?id/i.test(reason) ? 'Client ID invalide : recopie-le depuis le portail Discord (OAuth2 → Client ID).' : reason), { fatal: /client.?id/i.test(reason) }));
      });
    });
    this.sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: this.clientId }));
    return ready;
  }

  destroy() { this.handlers = {}; if (this.sock) this.sock.destroy(); }
  on(evt, fn) { this.handlers[evt] = fn; }
  emit(evt, data) { if (this.handlers[evt]) this.handlers[evt](data); }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) break;
      const raw = this.buf.subarray(8, 8 + len).toString();
      this.buf = this.buf.subarray(8 + len);
      let msg; try { msg = JSON.parse(raw); } catch { continue; }
      if (op === OP.PING) { this.sock.write(encode(OP.PONG, msg)); continue; }
      if (op === OP.CLOSE) {
        this.closeReason = `Discord a fermé la connexion : ${msg.message || JSON.stringify(msg)}`;
        this.sock.destroy();
        continue;
      }
      this.onMessage(msg);
    }
  }

  onMessage(msg) {
    if (msg.cmd === 'DISPATCH' && msg.evt === 'READY') { this.onReady && this.onReady(msg.data); return; }
    if (msg.nonce && this.pending.has(msg.nonce)) {
      const { resolve, reject } = this.pending.get(msg.nonce);
      this.pending.delete(msg.nonce);
      if (msg.evt === 'ERROR') reject(Object.assign(new Error(msg.data.message), { code: msg.data.code }));
      else resolve(msg.data);
      return;
    }
    if (msg.cmd === 'DISPATCH' && msg.evt) this.emit('event', msg);
  }

  request(cmd, args, evt) {
    if (this.closed) return Promise.reject(new Error('Connexion à Discord perdue'));
    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(nonce, { resolve, reject });
      this.sock.write(encode(OP.FRAME, { cmd, args, evt, nonce }));
      setTimeout(() => {
        if (this.pending.has(nonce)) { this.pending.delete(nonce); reject(new Error(`Pas de réponse de Discord (${cmd})`)); }
      }, cmd === 'AUTHORIZE' ? 5 * 60 * 1000 : 15000);
    });
  }

  subscribe(evt, args) { return this.request('SUBSCRIBE', args, evt); }
  unsubscribe(evt, args) { return this.request('UNSUBSCRIBE', args, evt).catch(() => {}); }
}

// ---------------------------------------------------------------- OAuth
async function tokenRequest(params) {
  const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params });
  let r;
  try {
    r = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch (e) {
    throw new Error('Impossible de joindre discord.com (connexion internet ?)');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = data.error || '';
    const desc = data.error_description || '';
    if (err === 'invalid_client') throw Object.assign(new Error('Client Secret incorrect. Recopie-le depuis le portail Discord (OAuth2 → Reset Secret).'), { fatal: true });
    if (/redirect/i.test(desc)) throw Object.assign(new Error(`Redirect manquant : ajoute ${REDIRECT_URI} dans OAuth2 → Redirects sur le portail Discord, puis Save.`), { fatal: true });
    throw new Error(`Échange du jeton refusé : ${desc || err || r.status}`);
  }
  data.expires_at = Date.now() + data.expires_in * 1000;
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(data, null, 2));
  return data;
}

async function getAccessToken(client) {
  let tok = null;
  try { tok = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); } catch {}
  if (tok && tok.expires_at > Date.now() + 60_000) return tok.access_token;
  if (tok && tok.refresh_token) {
    try { return (await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh_token })).access_token; }
    catch (e) { if (e.fatal) throw e; }
  }
  setStatus('authorizing', 'Accepte la fenêtre d\'autorisation qui vient de s\'ouvrir dans Discord.');
  console.log('🔑 Accepte la fenêtre d\'autorisation dans Discord…');
  let code;
  try {
    ({ code } = await client.request('AUTHORIZE', { client_id: config.clientId, scopes: ['rpc', 'rpc.voice.read'] }));
  } catch (e) {
    if (/cancel|denied|closed/i.test(e.message)) throw Object.assign(new Error('Autorisation refusée dans Discord. Clique « Reconnecter » pour réessayer.'), { fatal: true });
    if (e.code === 4006 || /not authenticated|invalid.*scope|whitelist|tester/i.test(e.message)) {
      throw Object.assign(new Error(`Discord refuse l'accès (${e.message}). Vérifie que tu es connecté à Discord avec le compte propriétaire de l'application.`), { fatal: true });
    }
    throw e;
  }
  return (await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI })).access_token;
}

// ---------------------------------------------------------------- logique vocal
const CHANNEL_EVENTS = ['VOICE_STATE_CREATE', 'VOICE_STATE_UPDATE', 'VOICE_STATE_DELETE', 'SPEAKING_START', 'SPEAKING_STOP'];
let rpc = null;
let subscribedChannel = null;
let retryTimer = null;
let selectSeq = 0;

async function selectChannel(client, channelId) {
  const seq = ++selectSeq;
  if (subscribedChannel) {
    const old = subscribedChannel;
    subscribedChannel = null;
    await Promise.all(CHANNEL_EVENTS.map((e) => client.unsubscribe(e, { channel_id: old })));
  }
  state.users.clear();
  state.channel = null;
  broadcast();
  if (!channelId) { console.log('🔇 Pas en vocal'); return; }

  const ch = await client.request('GET_CHANNEL', { channel_id: channelId });
  let guild = null;
  if (ch.guild_id) { try { guild = (await client.request('GET_GUILD', { guild_id: ch.guild_id })).name; } catch {} }
  if (seq !== selectSeq) return; // un autre changement de salon est arrivé entre-temps
  state.channel = { id: ch.id, name: ch.name || 'Appel privé', guild };
  for (const vs of ch.voice_states || []) upsertVoiceState(vs);
  await Promise.all(CHANNEL_EVENTS.map((e) => client.subscribe(e, { channel_id: channelId })));
  subscribedChannel = channelId;
  scheduleNameRefresh(client, channelId, seq, 1);
  console.log(`🎧 Salon : ${guild ? guild + ' / ' : ''}${state.channel.name} (${state.users.size} personne(s))`);
  broadcast();
}

// Si Discord n'a donné que des noms tronqués, on redemande la liste un peu plus tard (3 essais max).
function scheduleNameRefresh(client, channelId, seq, attempt) {
  if (attempt > 3 || ![...state.users.values()].some((u) => isTruncated(u.name))) return;
  setTimeout(async () => {
    if (client !== rpc || seq !== selectSeq || subscribedChannel !== channelId) return;
    try {
      const ch = await client.request('GET_CHANNEL', { channel_id: channelId });
      for (const vs of ch.voice_states || []) {
        if (vs.user && state.users.has(vs.user.id)) upsertVoiceState(vs);
      }
      broadcast();
    } catch {}
    scheduleNameRefresh(client, channelId, seq, attempt + 1);
  }, 3000 * attempt);
}

function handleEvent(client, { evt, data }) {
  switch (evt) {
    case 'VOICE_CHANNEL_SELECT':
      selectChannel(client, data.channel_id).catch((e) => console.error('Erreur salon :', e.message));
      return;
    case 'VOICE_STATE_CREATE':
    case 'VOICE_STATE_UPDATE':
      upsertVoiceState(data); break;
    case 'VOICE_STATE_DELETE':
      if (data.user) state.users.delete(data.user.id); break;
    case 'SPEAKING_START':
    case 'SPEAKING_STOP': {
      const u = state.users.get(data.user_id);
      if (u) u.speaking = evt === 'SPEAKING_START';
      break;
    }
    default: return;
  }
  broadcast();
}

function resetVoice() {
  state.discord = false; state.channel = null; state.users.clear(); subscribedChannel = null;
  broadcast();
}

function scheduleRetry(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(start, ms);
}

function stopRPC() {
  clearTimeout(retryTimer);
  if (rpc) rpc.destroy();
  rpc = null;
  resetVoice();
}

function restartRPC() {
  stopRPC();
  start();
}

async function start() {
  clearTimeout(retryTimer);
  if (!isConfigured()) { setStatus('setup', 'Renseigne ton Client ID et ton Client Secret.'); return; }
  if (rpc) rpc.destroy();
  const client = rpc = new RPC(config.clientId);
  subscribedChannel = null;
  setStatus('searching', 'Recherche de Discord…');
  try {
    const ready = await client.connect();
    if (client !== rpc) return;
    console.log(`✅ Discord détecté (${ready.user ? ready.user.username : '?'})`);
    client.on('event', (msg) => handleEvent(client, msg));
    client.on('close', () => {
      if (client !== rpc) return;
      console.warn('🔌 Déconnecté de Discord, nouvelle tentative dans 5 s…');
      resetVoice();
      setStatus('searching', 'Discord fermé. Nouvelle tentative…');
      scheduleRetry(5000);
    });

    let token = await getAccessToken(client);
    let auth;
    try { auth = await client.request('AUTHENTICATE', { access_token: token }); }
    catch (e) {
      try { fs.unlinkSync(TOKEN_PATH); } catch {}
      token = await getAccessToken(client);
      auth = await client.request('AUTHENTICATE', { access_token: token });
    }
    if (client !== rpc) return;
    state.me = auth.user.id;
    state.meName = auth.user.global_name || auth.user.username;
    state.discord = true;

    await client.subscribe('VOICE_CHANNEL_SELECT', {});
    const current = await client.request('GET_SELECTED_VOICE_CHANNEL', {});
    await selectChannel(client, current ? current.id : null);
    setStatus('connected', `Connecté en tant que ${state.meName}`);
    console.log(`✅ Prêt (${state.meName})`);
  } catch (e) {
    if (client !== rpc) return;
    client.handlers = {};
    if (client.sock) client.sock.destroy();
    resetVoice();
    if (e.noDiscord) {
      setStatus('searching', e.message);
      scheduleRetry(5000);
    } else if (e.fatal) {
      // erreur de configuration : on attend que l'utilisateur corrige (pas de boucle de popups)
      console.error('❌', e.message);
      setStatus('error', e.message);
    } else {
      console.error('❌', e.message, '— nouvelle tentative dans 10 s');
      setStatus('error', e.message + ' (nouvelle tentative dans 10 s)');
      scheduleRetry(10000);
    }
  }
}

// ---------------------------------------------------------------- installation (Windows, exe)
const INSTALL_AVAILABLE = GUI_EXE;
const APP_FOLDER = 'DiscordVoiceOverlay';
const EXE_NAME = 'DiscordVoiceOverlay.exe';
const DEFAULT_INSTALL_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', APP_FOLDER);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function needsInstall() {
  return INSTALL_AVAILABLE && !config.installed && !config.installSkipped;
}

function installInfo() {
  return {
    available: INSTALL_AVAILABLE,
    needed: needsInstall(),
    current: DATA_DIR,
    defaultDir: samePath(DATA_DIR, DEFAULT_INSTALL_DIR) ? DATA_DIR : DEFAULT_INSTALL_DIR,
  };
}

function saveConfig(patch) {
  config = { ...config, ...patch, port: PORT };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// petit script PowerShell (sélecteur de dossier, raccourcis), écrit dans le dossier temporaire
function runHelper(args) {
  const file = path.join(os.tmpdir(), 'discord-voice-overlay-helper.ps1');
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readAsset('helper.ps1')]));
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', file, ...args],
      { windowsHide: true, encoding: 'utf8', timeout: 10 * 60 * 1000 },
      (err, out, errOut) => (err ? reject(new Error((errOut || err.message).trim())) : resolve(String(out).trim())));
  });
}

function withAppFolder(dir) {
  return path.basename(dir).toLowerCase() === APP_FOLDER.toLowerCase() ? dir : path.join(dir, APP_FOLDER);
}

async function doInstall({ dir, desktop, startMenu, removeOriginal }) {
  if (typeof dir !== 'string' || !/^[a-zA-Z]:\\/.test(dir)) throw new Error('Choisis un dossier valide (ex : C:\\…).');
  const target = path.resolve(dir);
  const newExe = path.join(target, EXE_NAME);
  const alreadyThere = samePath(process.execPath, newExe);
  try {
    fs.mkdirSync(target, { recursive: true });
    if (!alreadyThere) fs.copyFileSync(process.execPath, newExe);
    if (!alreadyThere && fs.existsSync(TOKEN_PATH)) fs.copyFileSync(TOKEN_PATH, path.join(target, 'token.json'));
    if (!alreadyThere && fs.existsSync(CSS_PATH)) fs.copyFileSync(CSS_PATH, path.join(target, 'custom.css'));
    fs.writeFileSync(path.join(target, 'icon.ico'), readAsset('icon.ico'));
    fs.writeFileSync(path.join(target, 'config.json'), JSON.stringify({ ...config, installed: true, installSkipped: undefined, port: PORT }, null, 2));
  } catch (e) {
    if (['EPERM', 'EACCES'].includes(e.code)) throw new Error('Windows refuse d\'écrire dans ce dossier. Choisis-en un autre (par exemple dans tes Documents).');
    if (e.code === 'EBUSY') throw new Error('Un fichier de ce dossier est utilisé. Ferme l\'autre copie de l\'overlay et réessaie.');
    throw e;
  }
  const icon = path.join(target, 'icon.ico');
  const made = [];
  for (const [wanted, where] of [[desktop, 'desktop'], [startMenu, 'startmenu']]) {
    if (!wanted) continue;
    try { made.push(await runHelper(['-Action', 'shortcut', '-Where', where, '-Target', newExe, '-Icon', icon])); }
    catch (e) { console.error('Raccourci impossible :', e.message); }
  }
  console.log(`Installé dans ${target} (raccourcis : ${made.length})`);
  return { target, newExe, alreadyThere, removeOriginal: !!removeOriginal && !alreadyThere };
}

// Relance depuis le dossier d'installation et laisse la place
function relaunchFrom(newExe, cleanupPath) {
  const args = ['--after-install', ...(cleanupPath ? ['--cleanup', cleanupPath] : [])];
  try { server.close(); } catch {}
  stopRPC();
  if (tray) { try { tray.kill(); } catch {} tray = null; }
  spawn(newExe, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(newExe) }).unref();
  setTimeout(() => process.exit(0), 300);
}

// Après installation : supprime la copie restée dans Téléchargements (exe + ses fichiers)
function cleanupOldCopy(oldExe) {
  const dir = path.dirname(oldExe);
  if (samePath(dir, DATA_DIR) || !/\.exe$/i.test(oldExe)) return;
  const files = [oldExe, ...['config.json', 'token.json', 'custom.css', 'overlay.log'].map((f) => path.join(dir, f))];
  let tries = 0;
  const attempt = () => {
    const left = files.filter((f) => {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); return false; } catch { return true; }
    });
    if (left.length && ++tries < 15) setTimeout(attempt, 1000);
    else console.log(left.length ? `Impossible de supprimer : ${left.join(', ')}` : `Ancienne copie supprimée (${dir})`);
  };
  attempt();
}

// ---------------------------------------------------------------- point d'entrée
(async () => {
  // start.bat (node) : on relance une copie cachée puis la console se ferme
  if (IS_WIN && !BACKGROUND && !FORCE_CONSOLE) return launchInBackground();
  // Déjà lancé ? Un double-clic rouvre simplement la page.
  if (IS_WIN && !AFTER_INSTALL && await isAlreadyRunning()) {
    if (MANUAL) openBrowser(`http://localhost:${PORT}/setup`);
    setTimeout(() => process.exit(0), 800);
    return;
  }
  startServer();
})();
