import { joinStake, stakesConfigured } from './arc-stakes.js';

let workerUrl = '';
const handlers = new Map();
let socket = null;
let playerId = 0;
let roomConfig = null;
let lastConnect = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
globalThis.__stkMpMyKart = '';
globalThis.__stkMpResults = '';
globalThis.__stkMpSession = '';

export function configureMultiplayer(url) {
  workerUrl = String(url || '').replace(/\/$/, '');
}

export function on(event, callback) {
  if (!handlers.has(event)) handlers.set(event, []);
  handlers.get(event).push(callback);
}

function emit(event, payload) {
  for (const cb of handlers.get(event) || []) {
    try { cb(payload); } catch (e) { console.error('multiplayer handler failed', event, e); }
  }
}

function api(path, options) {
  if (!workerUrl) throw new Error('multiplayer Worker URL is not configured');
  return fetch(workerUrl + path, options).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  });
}

globalThis.__stkMpStart = null;
globalThis.__stkMpBuf = [];

let uiVersion = 0;
globalThis.__stkMpUiVersion = 0;
globalThis.__stkMpUiBlob = '';

let browserVersion = 0;
globalThis.__stkMpBrowserVersion = 0;
globalThis.__stkMpBrowserBlob = '';
let browserStatus = 'Loading open rooms...';
let browserRooms = [];
let browserRefreshTimer = null;

const JOINABLE_PHASES = ['CREATED', 'WAITING'];

function syncLocalKart(players) {
  const own = (players || []).find((p) => p.id === playerId);
  const kart = own && own.kart;
  if (kart && kart !== globalThis.__stkMpMyKart) {
    globalThis.__stkMpMyKart = kart;
    publishUi();
  }
  return kart || globalThis.__stkMpMyKart || '';
}

// Elapsed time of each player's previous lap, used to turn the absolute race
// clock the Worker broadcasts into a per-lap duration. Only the player who
// completed the lap writes its row, so each client owns its own history.
const mpLapElapsed = new Map();
function resetMpLaps() { mpLapElapsed.clear(); }

function recordMpLap(message) {
  if (!uiCode || message.from !== playerId) return;
  const raw = Number(message.time) || 0;
  // Lap Trial counts down from the time target, so elapsed = target - clock.
  const elapsed = uiMode === 'lap_trial' && uiTimeTarget > 0
    ? Math.max(0, uiTimeTarget - raw)
    : Math.max(0, raw);
  const elapsedMs = Math.round(elapsed * 1000);
  const prev = mpLapElapsed.get(message.from);
  const lapMs = prev == null ? elapsedMs : Math.max(0, elapsedMs - prev);
  mpLapElapsed.set(message.from, elapsedMs);
  logRecord(Object.assign(roomMeta(), {
    action: 'mp_lap',
    player: message.name || displayName('RACER'),
    identity: selfIdentity(),
    kart: globalThis.__stkMpMyKart || '',
    lap: Math.max(1, Number(message.lap) || 1),
    lapTimeMs: lapMs,
    elapsedMs: elapsedMs,
  }));
}

function publishBrowser() {

  const visible = (browserRooms || []).filter((r) =>
    r.public !== false && JOINABLE_PHASES.includes(r.phase || 'WAITING'));
  const lines = [browserStatus];
  for (const r of visible) {
    lines.push([
      r.code || '',
      r.name || r.host || 'HOST',
      r.host || 'HOST',
      r.track || 'any',
      r.quality || 'low',
      String(r.players ?? r.seats ?? 0),
      String(r.maxPlayers || 4),
      String(r.laps || 3),
      r.phase || 'WAITING',
      r.public === false ? '0' : '1',
    ].join('|'));
  }
  globalThis.__stkMpBrowserBlob = lines.join('\n');
  globalThis.__stkMpBrowserVersion = ++browserVersion;
}

function refreshBrowserRooms(quiet) {
  return listRooms().catch(function (e) {
    browserStatus = 'Server list unavailable: ' + e.message;
    publishBrowser();

    return [];
  });
}

function startBrowserAutoRefresh() {
  if (browserRefreshTimer) return;
  browserRefreshTimer = setInterval(function () {
    refreshBrowserRooms(true);
  }, 5000);
}

let uiStatus = 'Enter a name, then Create or Join a room.';
let uiCode = '';
let uiRoomName = '';
let uiHostName = '';
let uiTrack = 'ravenbridge_mansion';
let uiQuality = 'low';
let uiLaps = 3;
let uiPhase = 'CREATED';
let uiPublic = true;
let uiMaxPlayers = 4;
let uiSeats = 0;
let uiMode = 'race';
let uiTimeTarget = 0;
let uiStakeUsdc = 0;
let uiSettlement = '';
let uiCountdownEnds = 0;
let uiInRoom = false;
let uiIsHost = false;
let uiRoster = [];
let lastRosterSig = '';

function pageQuality() {
  return 'low';
}

function formatUsdc(units) {
  const n = Number(units) || 0;
  return (n / 1e6).toFixed(2).replace(/\.00$/, '');
}

function settlementText(settlement) {
  if (!settlement) return '';
  if (settlement.incomplete)
    return 'Pot ' + formatUsdc(settlement.pot) +
      ' USDC - settlement pending three staked finishers';
  if (!Array.isArray(settlement.winners) || !settlement.winners.length)
    return 'Pot refunded';
  const parts = settlement.winners.map((w, i) =>
    ['1st', '2nd', '3rd'][i] + ' ' + (w.name || 'RACER') + ' ' + formatUsdc(w.amount) + ' USDC');
  return 'Pot ' + formatUsdc(settlement.pot) + ' USDC - ' + parts.join(', ');
}

function publishUi() {
  const lines = [
    uiStatus,
    uiCode,
    uiRoomName,
    uiHostName,
    uiTrack,
    uiQuality,
    String(uiLaps),
    uiPhase,
    uiInRoom ? '1' : '0',
    uiIsHost ? '1' : '0',
    uiPublic ? '1' : '0',
    String(uiMaxPlayers),
    String(uiSeats),
    String(uiCountdownEnds ? Math.max(0, Math.ceil((uiCountdownEnds - Date.now()) / 1000)) : 0),
    globalThis.__stkMpResults || '',
    [uiMode, String(uiTimeTarget), String(uiStakeUsdc), uiSettlement].join('|'),
  ];
  for (const p of uiRoster) {
    lines.push([
      p.id,
      p.name,
      p.isHost ? 'HOST' : '',
      p.ready ? 'READY' : '',
      p.kart || (p.id === playerId ? (globalThis.__stkMpMyKart || '') : ''),
      p.connected === false ? 'OFFLINE' : 'ONLINE',
    ].join('|'));
  }
  globalThis.__stkMpUiBlob = lines.join('\n');
  globalThis.__stkMpUiVersion = ++uiVersion;
}

function say(text) {
  uiStatus = String(text || '');
  publishUi();
}

// Persist room and lap-trial history next to the leaderboard. This is
// fire-and-forget: a record failure must never interrupt a race. `keepalive`
// lets the last event of a closing tab reach the endpoint.
function logRecord(payload) {
  try {
    fetch('/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(function () {});
  } catch (e) {
    /* records are best-effort */
  }
}

function selfIdentity() {
  return String((lastConnect && lastConnect.identity) || walletAddress() || '');
}

function roomMeta() {
  return {
    code: uiCode,
    name: uiRoomName,
    mode: uiMode === 'lap_trial' ? 'lap_trial' : 'race',
    track: uiTrack,
    laps: uiLaps,
    timeTargetS: uiTimeTarget,
    quality: uiQuality,
    maxPlayers: uiMaxPlayers,
    public: uiPublic,
    entry: uiStakeUsdc > 0 ? 'staked' : 'free',
    stakeUsdc: uiStakeUsdc,
    creator: uiHostName,
  };
}

function logRoster() {
  if (!uiCode || !uiInRoom) return;
  const players = (uiRoster || []).map((p) => ({
    name: p.name,
    identity: p.id === playerId ? selfIdentity() : '',
    kart: p.kart || (p.id === playerId ? (globalThis.__stkMpMyKart || '') : ''),
    entry: p.entry || 'free',
    isHost: !!p.isHost,
  }));
  if (!players.length) return;
  const sig = uiCode + '|' + uiHostName + '|' + uiRoomName + '|' + uiTrack + '|' +
    JSON.stringify(players);
  if (sig === lastRosterSig) return;
  lastRosterSig = sig;
  logRecord(Object.assign(roomMeta(), { action: 'room_players', players }));
}

function isSignedIn() {
  const api = globalThis.solrallyArkiv;
  return !!(api && typeof api.isSignedIn === 'function' && api.isSignedIn());
}

function displayName(fallback) {
  const api = globalThis.solrallyArkiv;
  const nick = api && typeof api.sessionNickname === 'function'
    ? api.sessionNickname() : '';
  return String(nick || fallback || 'RACER');
}

function requireSignedIn() {
  if (isSignedIn()) return true;
  say('Sign in with your Player Account to play online.');
  if (typeof globalThis.__solrallyShowAccountOverlay === 'function')
    globalThis.__solrallyShowAccountOverlay();
  return false;
}

function walletAddress() {
  const api = globalThis.__solrallyPrivy;
  if (api && typeof api.isSignedIn === 'function' && !api.isSignedIn()) return '';
  return api && typeof api.walletAddress === 'function'
    ? String(api.walletAddress() || '') : '';
}

function resetRoomState(status) {
  uiInRoom = false;
  uiIsHost = false;
  uiRoster = [];
  uiCode = '';
  uiPhase = 'CREATED';
  uiSeats = 0;
  uiMode = 'race';
  uiTimeTarget = 0;
  uiStakeUsdc = 0;
  uiSettlement = '';
  uiCountdownEnds = 0;
  globalThis.__stkMpSession = '';
  globalThis.__stkMpResults = '';
  globalThis.__stkMpStart = null;
  globalThis.__stkMpBuf.length = 0;
  resetRemoteKarts();
  resetMpLaps();
  lastRosterSig = '';
  playerId = 0;
  roomConfig = null;
  say(status);
}

function decode(ptr) {
  let end = ptr;
  while (HEAPU8[end] !== 0) end++;

  const bytes = new Uint8Array(HEAPU8.subarray(ptr, end));
  return new TextDecoder().decode(bytes);
}

const LOCAL_STATE_INTERVAL_MS = 100;
const LOCAL_STATE_HEARTBEAT_MS = 1000;
let lastLocalStateAt = 0;
let lastLocalState = null;
let lastLocalLap = -1;

function q3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }
function near(a, b, eps) { return Math.abs(a - b) < eps; }

globalThis.solrallyMp = {

  readCString: decode,

  setMyKart(kart) {
    const ident = String(kart || '');
    if (!ident) return false;
    globalThis.__stkMpMyKart = ident;
    if (uiInRoom) send({ t: 'kart', kart: ident, wallet: walletAddress() });
    publishUi();
    return true;
  },

  uiBrowse() {
    if (!requireSignedIn()) {
      browserStatus = 'Sign in with your Player Account to play online.';
      publishBrowser();
      return;
    }
    say('Enter a room code, create a room, or jump into an open race.');
    browserStatus = 'Loading open rooms...';
    publishBrowser();
    startBrowserAutoRefresh();
    refreshBrowserRooms(false);
  },

  uiQuickJoin(name, quality, identity, entry = 'free') {
    const staked = entry === 'staked';
    const room = browserRooms.find((r) => JOINABLE_PHASES.includes(r.phase || 'WAITING') &&
      (r.players ?? r.seats ?? 0) < (r.maxPlayers || 4) && r.public !== false &&
      (staked ? Number(r.stakeUsdc) > 0 : !(Number(r.stakeUsdc) > 0)));
    if (!room) {
      browserStatus = staked
        ? 'No open staked rooms right now.'
        : 'No joinable public rooms right now.';
      publishBrowser();
      return;
    }
    uiJoinRoom(room.code, name || browserName(), quality || room.quality || 'low',
      identity || '', entry);
  },

  uiJoinSelected(code, name, quality, identity, entry = 'free') {
    const room = browserRooms.find((r) => r.code === String(code || '').toUpperCase());
    if (!room) return;
    if (!JOINABLE_PHASES.includes(room.phase || 'WAITING') ||
        (room.players ?? room.seats ?? 0) >= (room.maxPlayers || 4))
    {
      browserStatus = 'This room is full or no longer joinable.';
      publishBrowser();
      return;
    }
    uiJoinRoom(room.code, name || browserName(), quality || room.quality || 'low',
      identity || '', entry);
  },

  publishLocalState(px, py, pz, qx, qy, qz, qw, vx, vy, vz, lap) {
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const lapNum = Number(lap) || 0;
    const lapChanged = lapNum !== lastLocalLap;
    if (!lapChanged && now - lastLocalStateAt < LOCAL_STATE_INTERVAL_MS) return;

    const p = [q3(px), q3(py), q3(pz)];
    const r = [q3(qx), q3(qy), q3(qz), q3(qw)];
    const v = [q3(vx), q3(vy), q3(vz)];
    const prev = lastLocalState;
    if (prev && !lapChanged && now - lastLocalStateAt < LOCAL_STATE_HEARTBEAT_MS &&
        near(p[0], prev.p[0], 0.005) && near(p[1], prev.p[1], 0.005) &&
        near(p[2], prev.p[2], 0.005) &&
        near(r[0], prev.r[0], 0.002) && near(r[1], prev.r[1], 0.002) &&
        near(r[2], prev.r[2], 0.002) && near(r[3], prev.r[3], 0.002) &&
        near(v[0], prev.v[0], 0.01) && near(v[1], prev.v[1], 0.01) &&
        near(v[2], prev.v[2], 0.01)) {
      return;
    }

    lastLocalStateAt = now;
    lastLocalLap = lapNum;
    lastLocalState = { p, r, v };
    sendState(p, r, v, lapNum, -1);
  },

  uiCreateRoom(name, roomName, isPublic, maxPlayers, track, quality, laps,
               autoStart, kart, identity, mode = 'race', timeTarget = 0,
               stakeUsdc = 0, entry = 'free') {
    if (!requireSignedIn()) return;
    const racer = displayName(name);
    const ident = String(kart || '');
    const stake = Math.max(0, Math.round(Number(stakeUsdc) || 0));
    const staked = entry === 'staked' || stake > 0;
    if (staked && stake === 0) {
      say('Pick a USDC stake amount for a staked room.');
      return;
    }
    if (staked && !stakesConfigured()) {
      say('Staked rooms are not live yet: the Arc escrow contract is not deployed.');
      return;
    }
    if (staked && !walletAddress()) {
      say('Connect an Arc USDC wallet before creating a staked room.');
      return;
    }
    uiQuality = String(quality || pageQuality());
    globalThis.__stkMpMyKart = ident;
    say(staked && stake > 0 ? 'Creating staked room...' : 'Creating room...');
    createRoom({
      host: racer,
      name: String(roomName || racer || 'Room'),
      public: !!isPublic,
      maxPlayers: Number(maxPlayers) || 4,
      track: String(track || 'ravenbridge_mansion'),
      quality: uiQuality,
      laps: Number(laps) || 3,
      autoStart: !!autoStart,
      kart: ident,
      identity: String(identity || ''),
      wallet: walletAddress(),
      mode: mode === 'lap_trial' ? 'lap_trial' : 'race',
      timeTarget: Number(timeTarget) || 0,
      stakeUsdc: stake,
      entry: staked ? 'staked' : 'free',
    }).then((data) => {
      logRecord({
        action: 'room_create',
        code: data && data.code,
        name: String(roomName || racer || 'Room'),
        mode: mode === 'lap_trial' ? 'lap_trial' : 'race',
        track: String(track || 'ravenbridge_mansion'),
        laps: Number(laps) || 3,
        timeTargetS: Number(timeTarget) || 0,
        quality: uiQuality,
        maxPlayers: Number(maxPlayers) || 4,
        public: !!isPublic,
        entry: staked ? 'staked' : 'free',
        stakeUsdc: stake,
        creator: racer,
        identity: String(identity || ''),
      });
      if (data) say('Room created. Waiting for racers.');
    }).catch((e) => say('Create failed: ' + (e && e.message ? e.message : e)));
  },

  uiJoinRoom(code, name, quality, identity, entry = 'free') {
    if (!requireSignedIn()) return;
    const c = String(code || '').trim().toUpperCase();
    if (!c) { say('Enter a room code first.'); return; }
    const racer = displayName(name);
    uiQuality = String(quality || pageQuality());
    say('Joining ' + c + '...');
    roomInfo(c).then(async (info) => {
      if (info.quality && info.quality !== uiQuality) {
        say('This room needs the ' + info.quality + ' texture pack. Match it before joining.');
        return;
      }
      if (info.phase && !JOINABLE_PHASES.includes(info.phase)) {
        say('This room is ' + info.phase + ' and cannot be joined.');
        return;
      }
      if ((info.players ?? info.seats ?? 0) >= (info.maxPlayers || 4)) {
        say('This room is full.');
        return;
      }
      const stakeUsdc = Number(info.stakeUsdc) || 0;
      const wantsStaked = entry === 'staked' && stakeUsdc > 0;
      if (wantsStaked && !stakesConfigured()) {
        say('This staked room needs the Arc escrow contract, which is not deployed yet.');
        return;
      }
      if (wantsStaked && !walletAddress()) {
        say('Connect an Arc USDC wallet to take a staked seat.');
        return;
      }
      if (wantsStaked) {
        say('Approving ' + stakeUsdc + ' USDC stake on Arc...');
        await joinStake(c, BigInt(stakeUsdc) * 1000000n);
      }
      uiTrack = info.track || uiTrack;
      uiLaps = Number(info.laps) || uiLaps;
      uiMode = info.mode || 'race';
      uiTimeTarget = Number(info.timeTarget) || 0;
      uiStakeUsdc = stakeUsdc;
      connect({ code: c, name: racer, quality: uiQuality,
                identity: String(identity || ''), wallet: walletAddress(),
                entry: wantsStaked ? 'staked' : 'free' });
    }).catch((e) => say('Join failed: ' + ((e && e.message) ? e.message : e)));
  },

  uiCreate(name, maxPlayers, track, quality, laps) {
    globalThis.solrallyMp.uiCreateRoom(name, name, true, maxPlayers, track, quality, laps, false, '', '');
  },
  uiJoin(code, name, quality) {
    globalThis.solrallyMp.uiJoinRoom(code, name, quality, '');
  },

  uiSetReady() {
    if (!setReady(true)) say('Join a room before readying up.');
  },

  uiLap(lap, time) { sendLap(lap, time); },
  uiFinish(time, laps = 0, progress = 0) { sendFinish(time, laps, progress); },

  uiSetTrack(track, laps) {
    if (!send({ t: 'track', track: String(track || ''), laps: Number(laps) || 0 }))
      say('Join a room before changing the track.');
  },

  uiStartRace() {
    if (!startRace()) say('Only the host can start the race.');
  },

  uiRematch() {
    if (!send({ t: 'rematch' })) say('Not connected to a room.');
  },

  uiCloseRoom() {
    if (!send({ t: 'close' })) say('Not connected to a room.');
  },

  uiLeaveRoom() {
    doLeave('Left room.');
  },

  uiCopyCode() {
    if (!uiCode) return;
    try { navigator.clipboard.writeText(uiCode); } catch (e) {  }
    say('Room code copied.');
  },
};

function browserName() {
  const el = document.getElementById('solrally_mp_name');
  return (el && el.value) || 'RACER';
}

const REMOTE_DELAY_MS = 140;
const REMOTE_STALE_MS = 5000;
const REMOTE_HISTORY = 5;
const remoteKarts = new Map();
let remoteFrame = 0;

const remoteSchedule = (typeof requestAnimationFrame === 'function')
  ? (fn) => requestAnimationFrame(fn)
  : (fn) => setTimeout(fn, 33);
const remoteCancel = (typeof cancelAnimationFrame === 'function')
  ? (id) => cancelAnimationFrame(id)
  : (id) => clearTimeout(id);

function remoteSample(message, now) {
  const p = message.p || [];
  const r = message.r || [];
  const v = message.v || [];
  return {
    t: now,
    p: [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0],
    r: [Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0,
        r[3] == null ? 1 : (Number(r[3]) || 0)],
    v: [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0],
    lap: message.lap | 0,
  };
}

function lerp(a, b, f) { return a + (b - a) * f; }

function pruneRemoteKarts(now) {
  for (const [id, entry] of remoteKarts) {
    if (now - entry.seen > REMOTE_STALE_MS) remoteKarts.delete(id);
  }
}

function pickRemoteSamples(samples, renderAt) {
  let a = samples[0];
  let b = samples[samples.length - 1];
  if (renderAt <= a.t) return { a, b: a };
  if (renderAt >= b.t) return { a: b, b };
  for (let i = 0; i < samples.length - 1; i++) {
    if (renderAt >= samples[i].t && renderAt <= samples[i + 1].t) {
      a = samples[i];
      b = samples[i + 1];
      break;
    }
  }
  return { a, b };
}

function pushRemoteFrame(now, buf) {
  const renderAt = now - REMOTE_DELAY_MS;

  for (const [id, entry] of remoteKarts) {
    const { a, b } = pickRemoteSamples(entry.samples, renderAt);
    let f = 0;
    if (b.t > a.t) f = (renderAt - a.t) / (b.t - a.t);
    f = Math.min(1, Math.max(0, f));

    let ar = a.r, br = b.r;
    if (ar[0] * br[0] + ar[1] * br[1] + ar[2] * br[2] + ar[3] * br[3] < 0) {
      br = [-br[0], -br[1], -br[2], -br[3]];
    }
    let qx = lerp(ar[0], br[0], f);
    let qy = lerp(ar[1], br[1], f);
    let qz = lerp(ar[2], br[2], f);
    let qw = lerp(ar[3], br[3], f);
    const len = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) || 1;
    qx /= len; qy /= len; qz /= len; qw /= len;

    buf.push(
      id,
      lerp(a.p[0], b.p[0], f), lerp(a.p[1], b.p[1], f), lerp(a.p[2], b.p[2], f),
      qx, qy, qz, qw,
      lerp(a.v[0], b.v[0], f), lerp(a.v[1], b.v[1], f), lerp(a.v[2], b.v[2], f),
      b.lap | 0
    );
  }
}

function pumpRemoteKarts() {
  remoteFrame = 0;
  const now = performance.now();
  pruneRemoteKarts(now);

  const buf = globalThis.__stkMpBuf;
  if (Array.isArray(buf) && buf.length === 0 && remoteKarts.size) {
    pushRemoteFrame(now, buf);
  }
  if (remoteKarts.size) remoteFrame = remoteSchedule(pumpRemoteKarts);
}

function resetRemoteKarts() {
  if (remoteFrame) remoteCancel(remoteFrame);
  remoteFrame = 0;
  remoteKarts.clear();
}

function queueRemoteState(message) {
  const id = message.from | 0;
  if (id <= 0) return;

  const now = performance.now();
  const sample = remoteSample(message, now);
  const entry = remoteKarts.get(id);
  if (entry) {
    entry.samples.push(sample);
    if (entry.samples.length > REMOTE_HISTORY) entry.samples.shift();
    entry.seen = now;
  } else {
    remoteKarts.set(id, { samples: [sample], seen: now });
  }
  if (!remoteFrame) remoteFrame = remoteSchedule(pumpRemoteKarts);
}

export async function createRoom({ host, name, public: isPublic = true, maxPlayers = 4,
                                   track = 'any', quality = 'low', laps = 3,
                                   autoStart = false, kart = '', identity = '',
                                   wallet = '', mode = 'race', timeTarget = 0,
                                   stakeUsdc = 0, entry = 'free' }) {
  const data = await api('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, name, public: isPublic, maxPlayers, track, quality,
                           laps, autoStart, kart, identity, wallet, mode,
                           timeTarget, stakeUsdc, entry }),
  });
  if (entry === 'staked' && Number(stakeUsdc) > 0) {
    await joinStake(data.code, BigInt(Math.round(Number(stakeUsdc))) * 1000000n);
  }
  connect({ code: data.code, name: host, quality, token: data.hostToken,
            identity, kart, wallet, entry, mode, timeTarget });
  return data;
}

export async function roomInfo(code) {
  return api('/api/rooms/' + encodeURIComponent(code));
}

export async function listRooms() {
  const data = await api('/api/rooms');
  browserRooms = (Array.isArray(data.rooms) ? data.rooms : []).filter((r) =>
    r && r.public !== false && JOINABLE_PHASES.includes(r.phase || 'WAITING'));
  if (!browserRooms.length)
  {

    browserStatus = ' ';
  }
  else
  {
    const n = browserRooms.length;
    browserStatus = n + ' open room' + (n === 1 ? '' : 's');
  }
  publishBrowser();
  return browserRooms;
}

function scheduleReconnect(reason) {
  if (!lastConnect || !globalThis.__stkMpSession || reconnectAttempts >= 3) return;
  if (reason === 'room closed' || reason === 'left room') return;
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectAttempts++;
    connect({ ...lastConnect, session: globalThis.__stkMpSession, isReconnect: true });
  }, 800 * reconnectAttempts);
}

export function connect({ code, name, quality, token = '', identity = '', session = '',
                          kart = '', wallet = '', entry = 'free', mode = 'race',
                          timeTarget = 0, isReconnect = false }) {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (browserRefreshTimer) { clearInterval(browserRefreshTimer); browserRefreshTimer = null; }
  if (!isReconnect)
  {
    lastConnect = { code, name, quality, token, identity, kart, wallet, entry, mode, timeTarget };
    reconnectAttempts = 0;
  }
  if (socket) socket.close();
  const query = new URLSearchParams({ code, name, quality, token, identity, session, entry,
                                      wallet: wallet || (lastConnect && lastConnect.wallet) || '' });
  const url = workerUrl.replace(/^http/, 'ws') + '/ws?' + query;
  const thisSocket = new WebSocket(url);
  socket = thisSocket;

  thisSocket.onopen = () => emit('open');
  thisSocket.onmessage = (event) => {
    if (socket !== thisSocket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    switch (message.t) {
      case 'welcome':
        playerId = message.you;
        roomConfig = message.room;
        globalThis.__stkMpSession = message.session || '';
        reconnectAttempts = 0;
        uiCode = message.room.code || code;
        uiRoomName = message.room.name || uiRoomName;
        uiHostName = message.room.host || uiHostName;
        uiPublic = message.room.public !== false;
        uiMaxPlayers = Number(message.room.maxPlayers) || 4;
        uiTrack = message.room.track || uiTrack;
        uiLaps = Number(message.room.laps) || uiLaps;
        uiQuality = message.room.quality || uiQuality;
        uiMode = message.room.mode || 'race';
        uiTimeTarget = Number(message.room.timeTarget) || 0;
        uiStakeUsdc = Number(message.room.stakeUsdc) || 0;
        uiSettlement = '';
        uiPhase = message.room.phase || 'WAITING';
        uiSeats = Number(message.room.seats || message.players.length);
        uiInRoom = true;
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        syncLocalKart(message.players);
        say('In the room. Pick a kart and ready up.');
        if (globalThis.__stkMpMyKart)
          send({ t: 'kart', kart: globalThis.__stkMpMyKart, wallet: walletAddress() || lastConnect.wallet || '' });
        emit('welcome', { you: playerId, room: roomConfig, players: message.players });
        emit('roster', message.players);
        logRoster();
        break;
      case 'roster':
        uiRoster = message.players || [];
        uiSeats = uiRoster.length;
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        syncLocalKart(message.players);
        publishUi();
        emit('roster', message.players);
        logRoster();
        break;
      case 'room':
        roomConfig = { ...(roomConfig || {}), ...message.room };
        uiTrack = message.room.track || uiTrack;
        uiLaps = Number(message.room.laps) || uiLaps;
        if (message.room.mode) uiMode = message.room.mode;
        if (message.room.timeTarget != null) uiTimeTarget = Number(message.room.timeTarget) || 0;
        if (message.room.stakeUsdc != null) uiStakeUsdc = Number(message.room.stakeUsdc) || 0;
        publishUi();
        break;
      case 'countdown':
        uiPhase = 'COUNTDOWN';
        uiCountdownEnds = Number(message.endsAt) || Date.now() + 3000;
        uiTrack = message.track || uiTrack;
        uiLaps = Number(message.laps) || uiLaps;
        if (message.mode) uiMode = message.mode;
        if (message.timeTarget != null) uiTimeTarget = Number(message.timeTarget) || 0;
        say('Race starts in ' + Math.ceil((uiCountdownEnds - Date.now()) / 1000) + '...');
        emit('countdown', message);
        break;
      case 'phase':
        uiPhase = message.phase || uiPhase;
        if (uiPhase !== 'COUNTDOWN') uiCountdownEnds = 0;
        publishUi();
        emit('phase', message.phase);
        break;
      case 'start':
        roomConfig = { ...(roomConfig || {}), ...message };
        uiPhase = message.phase || 'RACING';
        uiCountdownEnds = 0;

        const localKart = syncLocalKart(message.players || uiRoster);
        globalThis.__stkMpStart = { track: message.track, laps: message.laps,
                                    kart: localKart,
                                    mode: message.mode || uiMode || 'race',
                                    timeTarget: Number(message.timeTarget) || uiTimeTarget || 0 };
        globalThis.__stkMpBuf.length = 0;
        resetRemoteKarts();
        uiMode = message.mode || uiMode || 'race';
        uiTimeTarget = Number(message.timeTarget) || uiTimeTarget || 0;
        uiStatus = uiMode === 'lap_trial'
          ? 'Lap Trial starting: ' + message.track + ' for ' + Math.round(uiTimeTarget / 60) + ' min.'
          : 'Race starting: ' + message.track + ', ' + message.laps + ' laps.';
        publishUi();
        resetMpLaps();
        logRecord(Object.assign(roomMeta(), {
          action: 'room_start',
          track: message.track || uiTrack,
          laps: Number(message.laps) || uiLaps,
          mode: message.mode || uiMode || 'race',
          timeTargetS: Number(message.timeTarget) || uiTimeTarget || 0,
        }));
        emit('start', message);
        break;
      case 'state':
        queueRemoteState(message);
        emit('state', message);
        break;
      case 'lap':
        uiStatus = 'Lap ' + message.lap + ' completed.';
        publishUi();
        recordMpLap(message);
        emit('lap', message);
        break;
      case 'results': {
        uiPhase = message.phase || 'RESULTS';
        uiMode = message.mode || uiMode;
        globalThis.__stkMpResults = (message.results || []).map((r) =>
          [r.id, r.name, r.time, Number(r.laps) || 0].join(':')).join(',');
        uiSettlement = settlementText(message.settlement);
        uiStatus = uiSettlement || 'Race finished.';
        publishUi();
        logRecord(Object.assign(roomMeta(), {
          action: 'room_results',
          results: (message.results || []).map((r, i) => ({
            id: r.id,
            name: r.name,
            identity: r.id === playerId ? selfIdentity() : '',
            time: r.time,
            laps: r.laps,
            progress: r.progress,
            entry: r.entry,
            position: i + 1,
          })),
        }));
        emit('results', message.results);
        break;
      }
      case 'rematch':
        uiPhase = message.phase || 'WAITING';
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        globalThis.__stkMpResults = '';
        globalThis.__stkMpStart = null;
        globalThis.__stkMpBuf.length = 0;
        resetRemoteKarts();
        resetMpLaps();
        say('Rematch lobby. Change karts and ready up.');
        emit('rematch', message);
        break;
      case 'close': {
        const closedCode = uiCode;
        if (closedCode) logRecord({ action: 'room_close', code: closedCode });
        resetRoomState('Room closed by the host.');
        emit('close', message);
        break;
      }
      case 'error':
        say(message.message || message.error || 'Room error');
        emit('error', message);
        break;
    }
  };
  thisSocket.onclose = (event) => {
    if (socket !== thisSocket) return;
    if (!uiInRoom) return;
    const reason = event.reason || '';
    uiInRoom = false;
    uiIsHost = false;
    uiRoster = [];
    say(reason ? 'Disconnected: ' + reason : 'Disconnected.');
    emit('close', { code: event.code, reason });
    scheduleReconnect(reason);
  };
  thisSocket.onerror = () => {
    if (socket !== thisSocket) return;
    say('Room socket error');
    scheduleReconnect('');
  };
  return thisSocket;
}

function send(object) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(object));
    return true;
  }
  return false;
}

export function setReady(value = true) { return send({ t: 'ready', value }); }
export function startRace() { return send({ t: 'start' }); }

function doLeave(status = 'Left room.') {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  send({ t: 'leave' });
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  lastConnect = null;
  reconnectAttempts = 0;
  resetRoomState(status);
}

export function leaveRoom() { return doLeave(); }

export function sendState(p, r, v, lap, item = -1) {
  return send({ t: 'state', p, r, v, lap, item });
}

export function sendLap(lap, time) { return send({ t: 'lap', lap, time }); }
export function sendFinish(time, laps = 0, progress = 0) {
  return send({ t: 'finish', time, laps, progress });
}

export function getPlayerId() { return playerId; }
export function getRoomConfig() { return roomConfig; }
export function isConnected() { return !!socket && socket.readyState === WebSocket.OPEN; }

setInterval(() => { if (uiCountdownEnds) publishUi(); }, 1000);

publishUi();
publishBrowser();

const inviteCode = new URLSearchParams(location.search).get('room');
if (inviteCode) globalThis.__stkMpInviteCode = inviteCode.toUpperCase();
