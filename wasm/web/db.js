(function () {
  'use strict';

  function refreshLeaderboardUI(track) {
    if (typeof globalThis.updateLeaderboard === 'function') {
      globalThis.updateLeaderboard(track);
    }
  }

  const AUTH = 'https://ep-soft-truth-bbpw28eb.neonauth.c-15.us-east-1.aws.neon.tech/neondb/auth';
  const AUTH_RELAY = '/api/auth';
  const ORIGIN = (typeof window !== 'undefined' && window.location && window.location.origin)
    ? window.location.origin : 'http://localhost:8000';
  const IS_LOCAL = /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:|$)/i.test(ORIGIN);

  function authUrl(path) {
    return IS_LOCAL ? (AUTH + '/' + path) : (AUTH_RELAY + '?path=' + encodeURIComponent(path));
  }

  async function apiJson(path, options) {
    const opts = Object.assign({ cache: 'no-store' }, options || {});
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const res = await fetch(path, opts);
    const text = await res.text();
    let data = {};
    if (text) { try { data = JSON.parse(text); } catch (e) { data = {}; } }
    if (!res.ok) {
      const err = new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function loadSession() { try { const r = localStorage.getItem('solrally_session'); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function saveSession(s) { try { localStorage.setItem('solrally_session', JSON.stringify(s)); } catch (e) {} }
  function clearSession() { try { localStorage.removeItem('solrally_session'); } catch (e) {} }

  let session = loadSession();

  globalThis.__acctResult = 0;
  globalThis.__acctReady = 0;
  globalThis.__solrallyStatus = '';
  globalThis.__solrallyStatusReady = 0;
  globalThis.__solrallyWallet = '';
  globalThis.__solrallyWallets = [];
  globalThis.__solrallyLinesReady = 0;
  globalThis.__solrallyLinesPending = 0;

  function setStatus(msg) { globalThis.__solrallyStatus = String(msg || ''); globalThis.__solrallyStatusReady = 1; }
  function setResult(code) { globalThis.__acctResult = code; globalThis.__acctReady = 1; }

  function isGuest(name) {
    const n = String(name || '').trim().toLowerCase();
    return !n || n === 'guest' || n === 'anonymous' || n === 'anon';
  }

  const api = {};
  globalThis.solrallyArkiv = api;

globalThis.refreshLeaderboardUI = function(track) {
  if(window.updateLeaderboard) {
    window.updateLeaderboard(track);
  }
};

  function fmtTime(ms) {
    ms = Number(ms) || 0;
    const m = Math.floor(ms / 60000);
    const sec = (ms % 60000) / 1000;
    const s = sec.toFixed(3);
    return m > 0 ? (m + ':' + (sec < 10 ? '0' : '') + s) : (s + 's');
  }

  const LB_KEY = 'solrally_leaderboard';
  function loadLB() { try { const r = localStorage.getItem(LB_KEY); return r ? JSON.parse(r) : []; } catch (e) { return []; } }
  function saveLB(list) { try { localStorage.setItem(LB_KEY, JSON.stringify(list)); } catch (e) {} }

  const ACCOUNTS_KEY = 'solrally_accounts';
  function loadAccounts() { try { const r = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '{}'); return (r && typeof r === 'object') ? r : {}; } catch (e) { return {}; } }
  function saveAccounts(accounts) { try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts)); } catch (e) {} }

  const KNOWN_PRIVY_KEY = 'solrally_known_privy_users';
  const PENDING_NICK_KEY = 'solrally_pending_nickname';
  function privyKey(id) {
    const raw = String(id || '');
    return raw.indexOf('privy:') === 0 ? raw : ('privy:' + raw);
  }

  function liveSession() {
    session = loadSession() || null;
    return session;
  }
  function loadKnownPrivy() { try { const r = JSON.parse(localStorage.getItem(KNOWN_PRIVY_KEY) || '{}'); return (r && typeof r === 'object') ? r : {}; } catch (e) { return {}; } }
  function saveKnownPrivy(map) { try { localStorage.setItem(KNOWN_PRIVY_KEY, JSON.stringify(map)); } catch (e) {} }

  function registerLocal(nick, em, pw) {
    const accounts = loadAccounts();
    const key = String(nick).toLowerCase();
    if (accounts[key]) { setResult(4); setStatus('That nickname is already taken.'); return Promise.resolve({ ok:false, reason:'name_taken' }); }
    accounts[key] = { email: em, password: pw, createdAt: new Date().toISOString() };
    saveAccounts(accounts);
    session = { nickname: nick, email: em, password: pw, account: 'local:' + key, token: '' };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0); setStatus('Registered locally as ' + nick + '.');
    return Promise.resolve({ ok:true });
  }

  function loginLocal(nick, pw) {
    const accounts = loadAccounts();
    const key = String(nick || '').toLowerCase();
    const entry = accounts[key];
    if (!entry) { setResult(2); setStatus('No account found. Register first.'); return Promise.resolve({ ok:false, reason:'no_user' }); }
    const storedPw = (typeof entry === 'string') ? '' : (entry.password || '');
    if (storedPw && pw && storedPw !== pw) { setResult(3); setStatus('Wrong password.'); return Promise.resolve({ ok:false, reason:'bad_password' }); }
    const em = (typeof entry === 'string') ? entry : (entry.email || '');
    session = { nickname: nick, email: em, password: pw || storedPw, account: 'local:' + key, token: '' };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0); setStatus('Signed in locally as ' + nick + '.');
    return Promise.resolve({ ok:true });
  }

  api.readCString = function (ptr) {
    let s = ''; const heap = (typeof HEAPU8 !== 'undefined') ? HEAPU8 : null; if (!heap) return '';
    for (let i = 0; heap[ptr + i] !== 0 && i < 4096; i++) s += String.fromCharCode(heap[ptr + i]);
    return s;
  };
  api.connectWallet = function () { const a = 'db-user'; globalThis.__solrallyWallet = a; setStatus('Connected (DB mode).'); return Promise.resolve(a); };
  api.getAccount = function () { return globalThis.__solrallyWallet || (session ? session.account : ''); };
  api.connectedAccount = function () { return api.getAccount(); };
  api.markPrivyUserKnown = function (id, nick) {
    const map = loadKnownPrivy();
    map[privyKey(id)] = { nickname: String(nick || ''), at: new Date().toISOString() };
    saveKnownPrivy(map);
    return true;
  };
  api.privyUserNickname = function (id) {
    const entry = loadKnownPrivy()[privyKey(id)];
    return entry && entry.nickname ? String(entry.nickname) : '';
  };

  api.privySessionNickname = function (id) {
    const rec = loadSession();
    if (!rec || rec.provider !== 'privy') return '';
    if (id && rec.account !== privyKey(id)) return '';
    return rec.nickname ? String(rec.nickname) : '';
  };

  api.isKnownPrivyUser = function (id) {
    const key = privyKey(id);
    const local = loadKnownPrivy()[key];
    if (local && local.nickname) return Promise.resolve(true);
    return apiJson('/api/users?id=' + encodeURIComponent(key))
      .then(function (data) {
        if (data && data.found && data.nickname) {
          api.markPrivyUserKnown(key, data.nickname);
          return true;
        }

        return false;
      })
      .catch(function () { return !!local; });
  };

  api.setPendingNickname = function (nick, id) {
    try {
      if (nick) {
        const rec = { id: id ? privyKey(id) : '', nickname: String(nick).slice(0, 24) };
        localStorage.setItem(PENDING_NICK_KEY, JSON.stringify(rec));
      } else {
        localStorage.removeItem(PENDING_NICK_KEY);
      }
    } catch (e) {}
    return String(nick || '');
  };
  api.pendingNickname = function (id) {
    try {
      const raw = localStorage.getItem(PENDING_NICK_KEY);
      if (!raw) return '';
      let rec = null;
      try { rec = JSON.parse(raw); } catch (e) { rec = { nickname: raw }; }
      if (!rec || !rec.nickname) return '';
      if (id && rec.id && rec.id !== privyKey(id)) return '';
      return String(rec.nickname).slice(0, 24);
    } catch (e) { return ''; }
  };

  api.syncNickname = function (nick) {
    nick = String(nick || '').trim().slice(0, 24);
    const rec = liveSession();
    if (rec) { rec.nickname = nick; saveSession(rec); }
    globalThis.__currentNickname = nick;
    try { if (nick) localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    return nick;
  };

  api.setNickname = async function (nick) {
    let finalNick = api.syncNickname(nick);
    try { localStorage.removeItem(PENDING_NICK_KEY); } catch (e) {}

    const rec = liveSession();
    if (rec && rec.provider === 'privy') {
      const id = rec.account;
      api.markPrivyUserKnown(id, finalNick);
      const stored = await api.registerPrivyUser({
        id: id, nickname: finalNick,
        email: rec.email, provider: rec.providerLabel || 'Privy'
      });
      if (stored && stored !== finalNick) {
        finalNick = api.syncNickname(stored);
        api.markPrivyUserKnown(id, finalNick);
      }
    }
    return finalNick;
  };

  api.sessionNickname = function () {
    const s = loadSession();
    if (s && s.nickname) return s.nickname;
    return globalThis.__currentNickname || (function () {
      try { return localStorage.getItem('solrally_last_nick') || ''; } catch (e) { return ''; }
    })();
  };

  api.clearPrivySession = function () {
    session = null; clearSession();
    globalThis.__currentNickname = '';
    globalThis.__solrallyWallet = ''; globalThis.__solrallyWallets = [];
  };
  api.isSignedIn = function () { return !!loadSession(); };
  api.signOut = function () {
    session = null; clearSession(); globalThis.__solrallyWallet = ''; globalThis.__solrallyWallets = []; setStatus('Signed out.');
    try {
      if (typeof globalThis.__solrallyPrivySignOut === 'function') {
        globalThis.__solrallyPrivySignOut().catch(function () {});
      }
    } catch (e) {}
    if (!IS_LOCAL) fetch(authUrl('sign-out'), { method: 'POST', headers: { 'Origin': ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }).catch(function(){});
  };

  api.setPrivySession = function (info) {
    info = info || {};
    let nick = String(info.nickname || 'Racer').trim().slice(0, 24);
    if (nick.length < 2) nick = 'Racer';
    const accounts = loadAccounts();
    const existing = accounts[nick.toLowerCase()];
    if (existing && String(existing.email || '') !== String(info.email || '')) {
      nick = (nick + '-' + String(info.id || '').slice(0, 4)).slice(0, 24);
    }
    session = {
      nickname: nick,
      email: String(info.email || ''),
      password: '',
      account: 'privy:' + String(info.id || ''),
      token: String(info.token || ''),
      provider: 'privy',
      providerLabel: String(info.providerLabel || 'Privy')
    };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0);
    setStatus('Signed in as ' + nick + (info.providerLabel ? ' via ' + info.providerLabel : '') + '.');
    refreshLeaderboardUI();

    if (info.deferRegistration) return Promise.resolve(false);
    return api.registerPrivyUser({
      id: session.account,
      nickname: session.nickname,
      email: session.email,
      provider: info.providerLabel || 'Privy'
    });
  };

  api.registerPrivyUser = async function (info) {
    info = info || {};
    const id = String(info.id || '');
    if (!id) return '';
    try {
      const desired = String(info.nickname || 'Racer').trim().slice(0, 24) || 'Racer';
      const data = await apiJson('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          id: id,
          nickname: desired,
          email: String(info.email || ''),
          provider: String(info.provider || 'Privy')
        })
      });
      const finalNick = String((data && data.nickname) || desired).slice(0, 24) || desired;
      if (finalNick !== desired && session && session.account === id)
        api.syncNickname(finalNick);
      return finalNick;
    } catch (e) {
      console.warn('Neon user registration failed:', e);
      return '';
    }
  };

  api.listPrivyUsers = function () {
    return apiJson('/api/users?list=1')
      .then(function (data) { return (data && data.users) || []; })
      .catch(function () { return []; });
  };

  api.setPrivyWallets = function (wallets) {
    globalThis.__solrallyWallets = Array.isArray(wallets) ? wallets : [];
    const primary = globalThis.__solrallyWallets.find(function (w) { return w && w.chain === 'ethereum'; }) || globalThis.__solrallyWallets[0];
    globalThis.__solrallyWallet = primary && primary.address ? primary.address : '';
    if (primary) setStatus('Wallet ready: ' + primary.address.slice(0, 8) + '…');
    return globalThis.__solrallyWallets;
  };

  api.registerAccount = function (name, email, password) {
    const nick = (typeof name === 'string') ? name : String(name || '');
    let em = (typeof email === 'string' && email.indexOf('@') >= 0) ? email : '';
    let pw = (typeof password === 'string' && password.length >= 4) ? password : '';
    if (!nick || nick.length < 2) { setResult(5); setStatus('Nickname must be at least 2 characters.'); return Promise.resolve({ ok:false, reason:'bad_name' }); }
    if (!em) em = String(nick).toLowerCase().replace(/[^a-z0-9]/g, '') + '@solrally.local';
    if (!pw) pw = 'neon-solrally';
    if (pw.length < 4) pw = 'neon-solrally';
    if (IS_LOCAL) return registerLocal(nick, em, pw);
    return fetch(authUrl('sign-up/email'), { method:'POST', headers:{'Content-Type':'application/json','Origin':ORIGIN}, body: JSON.stringify({email:em, password:pw, name:nick}) })
      .then(function (res) { return res.json().then(function (data) {
        if (data && data.user) {
          session = { nickname: nick, email: em, password: pw, account: data.user.id, token: data.token };
          saveSession(session);
          try { const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}'); c[nick.toLowerCase()] = { email: em, password: pw }; localStorage.setItem('solrally_accounts', JSON.stringify(c)); } catch(e){}
          globalThis.__currentNickname = nick;
          try { localStorage.setItem('solrally_last_nick', nick); } catch(e){}
          setResult(0); setStatus('Registered as ' + nick + '.'); return { ok:true };
        }
        const code = (data && data.code) ? data.code : '';
        if (code === 'INVALID_ORIGIN') { return registerLocal(nick, em, pw); }
        if (code === 'USER_ALREADY_EXISTS') { setResult(4); setStatus('That nickname is already taken.'); return { ok:false, reason:'name_taken' }; }
        setResult(8); setStatus('Registration failed: ' + ((data && data.message)?data.message:'')); return { ok:false, reason:'failed' };
      }); })
      .catch(function (e) { console.warn('Neon Auth relay failed; using local account:', e); return registerLocal(nick, em, pw); });
  };

  api.loginAccount = function (name, password, emailOverride) {
    let nick = (typeof name === 'string') ? name : String(name || '');
    if (!nick && globalThis.__currentNickname) nick = globalThis.__currentNickname;
    if (!nick) { try { nick = localStorage.getItem('solrally_last_nick') || ''; } catch (e) {} }
    if (!nick && session && session.nickname) nick = session.nickname;
    let pw = (typeof password === 'string') ? password : String(password || '');
    let email = (typeof emailOverride === 'string' && emailOverride.indexOf('@') >= 0) ? emailOverride : '';
    if (!email) {
      try {
        const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}');
        const entry = c[nick.toLowerCase()];
        if (typeof entry === 'string') { email = entry; }
        else if (entry && entry.email) { email = entry.email; if (!pw && entry.password) pw = entry.password; }
      } catch(e){}
    }
    if (!email && session && session.nickname === nick) email = session.email || '';
    if (!pw) {
      try {
        const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}');
        const entry = c[nick.toLowerCase()];
        if (entry && entry.password) pw = entry.password;
      } catch(e){}
    }
    if (session && session.nickname === nick && session.password) pw = pw || session.password;
    if (!pw) pw = 'neon-solrally';
    if (!email) email = String(nick).toLowerCase().replace(/[^a-z0-9]/g, '') + '@solrally.local';
    if (!email) { setResult(2); setStatus('No account found. Register first.'); return Promise.resolve({ ok:false, reason:'no_user' }); }
    if (IS_LOCAL) return loginLocal(nick, pw);
    return fetch(authUrl('sign-in/email'), { method:'POST', headers:{'Content-Type':'application/json','Origin':ORIGIN}, body: JSON.stringify({email:email, password:pw}) })
      .then(function (res) { return res.json().then(function (data) {
        if (data && data.user) {
          session = { nickname: nick, email: email, password: pw, account: data.user.id, token: data.token };
          saveSession(session);
          globalThis.__currentNickname = nick;
          try { localStorage.setItem('solrally_last_nick', nick); } catch(e){}
          setResult(0); setStatus('Signed in as ' + nick + '.'); return { ok:true };
        }
        const code = (data && data.code) ? data.code : '';
        if (code === 'INVALID_ORIGIN') { return loginLocal(nick, pw); }
        if (code === 'INVALID_EMAIL_OR_PASSWORD') { setResult(3); setStatus('Wrong password.'); return { ok:false, reason:'bad_password' }; }
        setResult(8); setStatus('Sign in failed: ' + ((data && data.message)?data.message:'')); return { ok:false, reason:'failed' };
      }); })
      .catch(function (e) { console.warn('Neon Auth relay failed; using local account:', e); return loginLocal(nick, pw); });
  };

  const KART_NAMES = {
    emule: 'Sonic', newkart3: 'Havoc', newkart4: 'Kiki',
    newkart5: 'Rabbi', newkart6: 'Nitro', newkart7: 'Phantom', piratefox: 'Foxy'
  };
  function kartName(v) {
    const raw = String(v == null ? '' : v).trim();
    if (!raw) return 'Kart';
    return KART_NAMES[raw.toLowerCase()] || raw;
  }

  const MODE_LABELS = {
    normal: 'Race', 'time-trial': 'Time Trial', 'lap-trial': 'Lap Trial',
    'follow-the-leader': 'Follow the Leader', battle: 'Battle', ffa: 'Free-for-all',
    ctf: 'Capture the Flag', soccer: 'Soccer', 'egg-hunt': 'Easter Egg'
  };
  function normMode(v) {
    const raw = String(v == null ? '' : v).trim().toLowerCase();
    if (!raw || raw === 'race') return 'normal';
    return raw;
  }
  function modeLabel(v) {
    const key = normMode(v);
    return MODE_LABELS[key] || 'Race';
  }

  function lapMsOf(e) {
    const ms = (e.lap_time_ms != null) ? e.lap_time_ms : e.lapTimeMs;
    return Number(ms) || 0;
  }

  function bestPerPlayer(list) {
    const seen = {};
    const out = [];
    list.filter(function (e) { return !isGuest(e.player); })
      .sort(function (a, b) { return lapMsOf(a) - lapMsOf(b); })
      .forEach(function (e) {
        const key = String(e.trackId || e.track || '').toLowerCase() + '|' +
          normMode(e.mode) + '|' + String(e.player || '').trim().toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        out.push(e);
      });
    return out;
  }

  function leaderboardLine(e, trackId) {
    const tail = kartName(e.kart) + '  |  ' + fmtTime(lapMsOf(e));
    if (trackId) return e.player + '  |  ' + tail;
    return (e.track || 'Track') + '  |  ' + modeLabel(e.mode) + '  |  ' +
      e.player + '  |  ' + tail;
  }

  api.leaderboardLines = function (trackId, mode) {
    const qs = '/api/leaderboard?limit=200' +
      (trackId ? '&track_id=' + encodeURIComponent(String(trackId)) : '') +
      (mode ? '&mode=' + encodeURIComponent(String(mode)) : '');
    return apiJson(qs)
      .then(function (data) {
        const rows = (data && data.rows) || [];
        return rows.map(function (e) { return leaderboardLine(e, trackId); }).join('\n');
      })
      .catch(function (e) {

        console.warn('Neon leaderboard read failed, using local cache:', e);
        const list = loadLB().filter(function (e) {
          if (trackId && e.trackId && e.trackId !== trackId) return false;
          if (mode && normMode(e.mode) !== normMode(mode)) return false;
          return true;
        });
        return bestPerPlayer(list)
          .map(function (e) { return leaderboardLine(e, trackId); })
          .join('\n');
      });
  };

  const SUBMIT_LOG_KEY = 'solrally_submit_log';
  function logSubmit(entry) {
    try {
      const log = JSON.parse(localStorage.getItem(SUBMIT_LOG_KEY) || '[]');
      log.push(entry);
      while (log.length > 30) log.shift();
      localStorage.setItem(SUBMIT_LOG_KEY, JSON.stringify(log));
    } catch (e) {}
  }

  const OUTBOX_KEY = 'solrally_outbox';
  function loadOutbox() { try { const r = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); return Array.isArray(r) ? r : []; } catch (e) { return []; } }
  function saveOutbox(list) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(list)); } catch (e) {} }

  function cleanLapMs(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : 0;
  }

  function insertRow(row, player) {
    return apiJson('/api/leaderboard', {
      method: 'POST',
      body: JSON.stringify({
        track: row.track,
        trackId: row.trackId,
        kart: kartName(row.kart),
        mode: normMode(row.mode),
        lapTimeMs: cleanLapMs(row.lapTimeMs),
        player: player
      })
    });
  }

  function queueLocal(row, player, finishedAt) {
    const list = loadLB();
    list.push({ track: row.track, trackId: row.trackId, kart: kartName(row.kart),
      mode: normMode(row.mode), position: 1,
      lapTimeMs: row.lapTimeMs, player: player, finishedAt: finishedAt || new Date().toISOString() });
    if (list.length > 200) list.splice(0, list.length - 200);
    saveLB(list);
    const ob = loadOutbox();
    ob.push({ row: row, player: player });
    saveOutbox(ob);
  }

  api.flushOutbox = function () {
    const ob = loadOutbox();
    if (!ob.length) return Promise.resolve(0);
    let sent = 0;
    const left = [];
    return ob.reduce(function (chain, item) {
      return chain.then(function () {
        return insertRow(item.row, item.player).then(function () { sent++; }, function (e) {
          const status = Number((e && e.status) || 0);
          // Drop rejects (a guest name cannot become valid by retrying);
          // keep real outages in the queue.
          if (!(status >= 400 && status < 500)) left.push(item);
        });
      });
    }, Promise.resolve()).then(function () {
      saveOutbox(left);
      if (sent) logSubmit({ at: new Date().toISOString(), event: 'outbox_flush', sent: sent, remaining: left.length });
      return sent;
    });
  };

  api.submitRaceResult = function (r) {
    r = r || {};
    console.log('submitRaceResult called', r);
    const player = (function () {
      const rec = liveSession();
      if (rec && rec.nickname) return rec.nickname;
      return (r && r.player) ? r.player
        : (globalThis.__currentNickname || (typeof api.sessionNickname === 'function' ? api.sessionNickname() : '') || 'Guest');
    })();
    const row = {
      track: r.track || r.trackId || 'Track',
      trackId: r.trackId || '',
      kart: kartName(r.kart || 'Kart'),
      mode: normMode(r.mode),
      lapTimeMs: r.lapTimeMs || 0
    };
    const trace = {
      at: new Date().toISOString(),
      player: player,
      inGamePlayer: r.player || '',
      sessionNick: (session && session.nickname) || '',
      signedIn: !!session,
      track: row.track,
      lapTimeMs: row.lapTimeMs
    };
    logSubmit(trace);
    const pending = insertRow(row, player)
      .then(function () {
        return { txHash: 'neon-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs };
      })
      .catch(function (e) {
        trace.error = String((e && e.message) || e).slice(0, 200);
        const status = Number((e && e.status) || 0);
        if (status >= 400 && status < 500) {
          // A rejection (for example "guest") is not an outage: retrying the
          // same payload would fail again, so do not fill the outbox with it.
          trace.outcome = 'rejected';
          logSubmit(trace);
          return { txHash: 'guest-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs };
        }
        console.warn('Leaderboard unreachable, queued for retry:', e);
        queueLocal(row, player, r.finishedAt);
        return { txHash: 'local-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs };
      });
    return pending.then(function (res) {
      trace.outcome = String((res && res.txHash) || '').slice(0, 5);
      logSubmit(trace);
      return res;
    }).catch(function (e) {
      trace.outcome = 'error';
      trace.error = String((e && e.message) || e).slice(0, 200);
      logSubmit(trace);
      throw e;
    });
  };

  // Single-player Lap Trial: every completed lap inside the time target is a
  // record of its own, not just the final best lap. The multiplayer path
  // writes its own laps from multiplayer.js, so both modes end up in the same
  // `lap_trial_laps` table with an explicit scope.
  api.submitLapTrialLap = function (r) {
    r = r || {};
    const player = (session && session.nickname) ? session.nickname
      : (r && r.player) ? r.player
      : (globalThis.__currentNickname || (typeof api.sessionNickname === 'function' ? api.sessionNickname() : '') || 'Guest');
    const payload = {
      action: 'solo_lap',
      player: player,
      identity: (typeof api.connectedAccount === 'function' ? api.connectedAccount() : '') || '',
      trackId: r.trackId || '',
      track: r.track || r.trackId || 'Track',
      kart: r.kart || 'Kart',
      lap: Number(r.lap) || 0,
      lapTimeMs: cleanLapMs(r.lapTimeMs),
      elapsedMs: cleanLapMs(r.elapsedMs),
      timeTargetS: Number(r.timeTargetS) || 0
    };
    if (!payload.lap) return Promise.resolve({ ok: false, reason: 'no_lap' });
    return fetch('/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true
    }).then(function (res) {
      return res.json().catch(function () { return {}; });
    }).then(function (data) {
      if (!data || data.error) {
        throw new Error((data && (data.message || data.error)) || 'record failed');
      }
      return { ok: true };
    }).catch(function (e) {
      console.warn('Lap Trial lap record failed:', e);
      return { ok: false, error: String((e && e.message) || e) };
    });
  };

  setTimeout(function () { api.flushOutbox().catch(function () {}); }, 5000);
  setInterval(function () { api.flushOutbox().catch(function () {}); }, 30000);

  api.moduleReady = function () { return globalThis.solrallyArkivLoaded === true; };

  globalThis.__solrallyArkivLoading = false;
  globalThis.__solrallyArkivError = null;
  setTimeout(function () { globalThis.solrallyArkivLoaded = true; }, 0);

  globalThis.solrallyMidnight = globalThis.solrallyArkiv;

  console.log('db.js (Neon Auth) loaded');
})();
