// Persistent records for online rooms and lap trials.
//
// The multiplayer Worker owns the live room, but Cloudflare Durable Objects
// cannot reach Neon directly. The browser therefore posts the room lifecycle
// (create / join / kart / start / finish / close) and its own lap events to
// this same-origin endpoint, which writes them next to the leaderboard data.
//
// Every write is idempotent:
//   - a room is upserted by code, so joiners can backfill a room whose creator
//     never got its POST through;
//   - a participant is upserted by (room_code, player_key), so repeated roster
//     broadcasts and reconnects update one row instead of piling up;
//   - laps are append-only: the game emits each lap exactly once.
'use strict';

const { sql } = require('./neon');

function text(value, max) {
  const s = String(value == null ? '' : value).trim();
  return s.slice(0, max || 128);
}

function int(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// Participants are keyed by their racer name so that every client can write
// the whole roster without knowing the other players' account identities.
// Each client fills in its own `identity` column; names are stable for the
// lifetime of a room.
function playerKey(name, identity) {
  const n = text(name, 64).toLowerCase();
  if (n) return n;
  return text(identity, 128).toLowerCase() || 'unknown';
}

// The Neon HTTP endpoint is stateless, so the schema is created lazily on the
// first request that reaches a warm function instance. The promise is cached
// per isolate; a failure clears it so the next request retries.
let schemaPromise = null;

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mp_rooms (
     id SERIAL PRIMARY KEY,
     code TEXT UNIQUE NOT NULL,
     name TEXT,
     mode TEXT DEFAULT 'race',
     track_id TEXT,
     track TEXT,
     laps INTEGER DEFAULT 3,
     time_target_s INTEGER DEFAULT 0,
     quality TEXT DEFAULT 'low',
     max_players INTEGER DEFAULT 4,
     is_public BOOLEAN DEFAULT TRUE,
     entry TEXT DEFAULT 'free',
     stake_usdc INTEGER DEFAULT 0,
     creator_name TEXT,
     creator_identity TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     started_at TIMESTAMPTZ,
     closed_at TIMESTAMPTZ
   )`,
  `CREATE TABLE IF NOT EXISTS mp_room_players (
     id SERIAL PRIMARY KEY,
     room_code TEXT NOT NULL,
     player_key TEXT NOT NULL,
     name TEXT,
     identity TEXT,
     kart TEXT,
     entry TEXT DEFAULT 'free',
     is_host BOOLEAN DEFAULT FALSE,
     joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     kart_at TIMESTAMPTZ,
     finished_at TIMESTAMPTZ,
     finish_time_ms INTEGER,
     laps INTEGER,
     progress DOUBLE PRECISION,
     position INTEGER,
     UNIQUE (room_code, player_key)
   )`,
  `CREATE TABLE IF NOT EXISTS lap_trial_laps (
     id SERIAL PRIMARY KEY,
     scope TEXT NOT NULL DEFAULT 'solo',
     room_code TEXT,
     player TEXT,
     player_key TEXT,
     track_id TEXT,
     track TEXT,
     kart TEXT,
     lap INTEGER NOT NULL,
     lap_time_ms INTEGER,
     elapsed_ms INTEGER,
     time_target_s INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS mp_room_players_room_idx
     ON mp_room_players (room_code)`,
  `CREATE INDEX IF NOT EXISTS lap_trial_laps_track_idx
     ON lap_trial_laps (track_id, player_key, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS mp_rooms_created_idx
     ON mp_rooms (created_at DESC)`,
];

function ensureSchema() {
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    for (const statement of STATEMENTS) await sql(statement);
    return true;
  })().catch((e) => {
    schemaPromise = null;
    throw e;
  });
  return schemaPromise;
}

async function upsertRoom(body) {
  const code = text(body.code, 16).toUpperCase();
  if (!code) return null;
  const room = {
    code,
    name: text(body.name || body.roomName, 64) || 'Room',
    mode: body.mode === 'lap_trial' ? 'lap_trial' : 'race',
    trackId: text(body.trackId || body.track, 128),
    track: text(body.trackName || body.track, 128),
    laps: int(body.laps, 1, 99, 3),
    timeTargetS: int(body.timeTargetS != null ? body.timeTargetS : body.timeTarget,
      0, 3600, 0),
    quality: text(body.quality, 16) || 'low',
    maxPlayers: int(body.maxPlayers, 2, 8, 4),
    isPublic: body.public !== false,
    entry: body.entry === 'staked' ? 'staked' : 'free',
    stakeUsdc: int(body.stakeUsdc, 0, 100, 0),
    creator: text(body.creator || body.host || body.player, 64),
    creatorIdentity: text(body.identity, 128),
  };

  await sql(
    `INSERT INTO mp_rooms
       (code, name, mode, track_id, track, laps, time_target_s, quality,
        max_players, is_public, entry, stake_usdc, creator_name,
        creator_identity)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (code) DO UPDATE SET
       name = COALESCE(NULLIF(mp_rooms.name, ''), EXCLUDED.name),
       mode = COALESCE(mp_rooms.mode, EXCLUDED.mode),
       track_id = COALESCE(NULLIF(mp_rooms.track_id, ''), EXCLUDED.track_id),
       track = COALESCE(NULLIF(mp_rooms.track, ''), EXCLUDED.track),
       laps = COALESCE(mp_rooms.laps, EXCLUDED.laps),
       time_target_s = CASE WHEN COALESCE(mp_rooms.time_target_s, 0) = 0
                            THEN EXCLUDED.time_target_s
                            ELSE mp_rooms.time_target_s END,
       quality = COALESCE(mp_rooms.quality, EXCLUDED.quality),
       max_players = COALESCE(mp_rooms.max_players, EXCLUDED.max_players),
       is_public = COALESCE(mp_rooms.is_public, EXCLUDED.is_public),
       entry = COALESCE(mp_rooms.entry, EXCLUDED.entry),
       stake_usdc = COALESCE(mp_rooms.stake_usdc, EXCLUDED.stake_usdc),
       creator_name = COALESCE(NULLIF(mp_rooms.creator_name, ''),
                               EXCLUDED.creator_name),
       creator_identity = COALESCE(NULLIF(mp_rooms.creator_identity, ''),
                                   EXCLUDED.creator_identity)`,
    [room.code, room.name, room.mode, room.trackId, room.track, room.laps,
     room.timeTargetS, room.quality, room.maxPlayers, room.isPublic,
     room.entry, room.stakeUsdc, room.creator, room.creatorIdentity]
  );
  return room;
}

async function upsertPlayer(roomCode, body) {
  const name = text(body.name || body.player, 64);
  if (!name) return;
  const identity = text(body.identity, 128);
  const key = playerKey(name, identity);
  const kart = text(body.kart, 64);
  const entry = body.entry === 'staked' ? 'staked' : 'free';
  const isHost = body.isHost === true;
  // Room results carry a finish time in seconds (`world->getTime()`), while an
  // explicit finishTimeMs is already in milliseconds.
  const hasFinishMs = body.finishTimeMs != null;
  const hasFinishSeconds = body.time != null && Number.isFinite(Number(body.time));
  const finished = hasFinishMs || hasFinishSeconds;
  const finishMs = finished
    ? int(hasFinishMs ? body.finishTimeMs : Number(body.time) * 1000,
        0, 24 * 60 * 60 * 1000, 0)
    : null;
  const laps = body.laps != null ? int(body.laps, 0, 100000, 0) : null;
  const progress = body.progress != null ? num(body.progress, 0) : null;
  const position = body.position != null ? int(body.position, 0, 64, 0) : null;

  await sql(
    `INSERT INTO mp_room_players
       (room_code, player_key, name, identity, kart, entry, is_host, kart_at,
        finished_at, finish_time_ms, laps, progress, position)
     VALUES ($1, $2, $3, $4, $5, $6, $7,
             CASE WHEN NULLIF($5, '') IS NOT NULL THEN now() ELSE NULL END,
             CASE WHEN $9::boolean THEN now() ELSE NULL END,
             $8, $10, $11, $12)
     ON CONFLICT (room_code, player_key) DO UPDATE SET
       name = COALESCE(NULLIF(EXCLUDED.name, ''), mp_room_players.name),
       identity = COALESCE(NULLIF(EXCLUDED.identity, ''),
                           mp_room_players.identity),
       kart = COALESCE(NULLIF(EXCLUDED.kart, ''), mp_room_players.kart),
       entry = CASE WHEN mp_room_players.entry = 'staked' THEN 'staked'
                    ELSE COALESCE(NULLIF(EXCLUDED.entry, ''),
                                  mp_room_players.entry) END,
       is_host = mp_room_players.is_host OR EXCLUDED.is_host,
       kart_at = CASE
         WHEN NULLIF(EXCLUDED.kart, '') IS NOT NULL
          AND mp_room_players.kart IS DISTINCT FROM EXCLUDED.kart
         THEN now() ELSE mp_room_players.kart_at END,
       finished_at = CASE WHEN $9::boolean THEN now()
                          ELSE mp_room_players.finished_at END,
       finish_time_ms = COALESCE(EXCLUDED.finish_time_ms,
                                 mp_room_players.finish_time_ms),
       laps = COALESCE(EXCLUDED.laps, mp_room_players.laps),
       progress = COALESCE(EXCLUDED.progress, mp_room_players.progress),
       position = COALESCE(EXCLUDED.position, mp_room_players.position)`,
    [roomCode, key, name, identity, kart, entry, isHost, finishMs,
     finished, laps, progress, position]
  );
}

async function insertLap(body, scope) {
  const lap = int(body.lap, 0, 100000, 0);
  if (!lap) return;
  const roomCode = scope === 'multiplayer'
    ? text(body.code || body.roomCode, 16).toUpperCase() : null;
  await sql(
    `INSERT INTO lap_trial_laps
       (scope, room_code, player, player_key, track_id, track, kart, lap,
        lap_time_ms, elapsed_ms, time_target_s)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [scope, roomCode, text(body.player || body.name, 64),
     playerKey(body.player || body.name, body.identity),
     text(body.trackId || body.track, 128), text(body.trackName || body.track, 128),
     text(body.kart, 64), lap,
     int(body.lapTimeMs, 0, 24 * 60 * 60 * 1000, 0),
     int(body.elapsedMs, 0, 24 * 60 * 60 * 1000, 0),
     int(body.timeTargetS != null ? body.timeTargetS : body.timeTarget,
         0, 3600, 0)]
  );
}

async function record(body) {
  await ensureSchema();
  const action = text(body.action, 32);

  if (action === 'room_create' || action === 'room_players' ||
      action === 'room_player') {
    const room = await upsertRoom(body);
    if (!room) throw new Error('missing room code');

    const players = Array.isArray(body.players)
      ? body.players
      : (body.player ? [{
          name: body.player,
          identity: body.identity,
          kart: body.kart,
          entry: body.entry,
          isHost: body.isHost,
          time: body.time,
          laps: body.laps,
          progress: body.progress,
          position: body.position,
        }] : []);
    for (const p of players) {
      if (!p || typeof p !== 'object') continue;
      // Room metadata is supplied by the caller; the participant fields live
      // on each entry. Merge nothing else: player names/karts are explicit.
      await upsertPlayer(room.code, p);
    }
    return { ok: true, code: room.code };
  }

  if (action === 'room_start') {
    const room = await upsertRoom(body);
    const code = room ? room.code : text(body.code, 16).toUpperCase();
    if (!code) throw new Error('missing room code');
    await sql(
      `UPDATE mp_rooms SET
         started_at = COALESCE(started_at, now()),
         track_id = COALESCE(NULLIF($2, ''), track_id),
         track = COALESCE(NULLIF($3, ''), track),
         laps = COALESCE($4::integer, laps),
         mode = COALESCE(NULLIF($5, ''), mode),
         time_target_s = CASE WHEN COALESCE($6::integer, 0) > 0
                              THEN $6::integer ELSE time_target_s END
       WHERE code = $1`,
      [code, text(body.trackId || body.track, 128),
       text(body.trackName || body.track, 128),
       body.laps != null ? int(body.laps, 1, 99, 3) : null,
       body.mode === 'lap_trial' ? 'lap_trial' : (body.mode ? 'race' : ''),
       body.timeTargetS != null ? int(body.timeTargetS, 0, 3600, 0) : 0]
    );
    return { ok: true };
  }

  if (action === 'room_results' || action === 'room_finish') {
    const room = await upsertRoom(body);
    const code = room ? room.code : text(body.code, 16).toUpperCase();
    if (!code) throw new Error('missing room code');
    const results = Array.isArray(body.results) ? body.results : [body];
    let position = 0;
    for (const r of results) {
      if (!r || typeof r !== 'object') continue;
      position++;
      await upsertPlayer(code, {
        name: r.name || r.player,
        identity: r.identity,
        kart: r.kart,
        entry: r.entry,
        // The Worker reports `time` in seconds; only pass it as `time` so
        // upsertPlayer applies the seconds-to-milliseconds conversion once.
        time: r.time,
        finishTimeMs: r.finishTimeMs,
        laps: r.laps,
        progress: r.progress,
        position: r.position != null ? r.position : position,
      });
    }
    await sql(
      `UPDATE mp_rooms SET
         started_at = COALESCE(started_at, now()),
         mode = COALESCE(NULLIF($2, ''), mode)
       WHERE code = $1`,
      [code, body.mode === 'lap_trial' ? 'lap_trial' :
        (body.mode ? 'race' : '')]
    );
    return { ok: true };
  }

  if (action === 'room_close') {
    const code = text(body.code, 16).toUpperCase();
    if (!code) throw new Error('missing room code');
    await sql(
      `UPDATE mp_rooms SET closed_at = COALESCE(closed_at, now())
        WHERE code = $1`,
      [code]
    );
    return { ok: true };
  }

  if (action === 'mp_lap') {
    await insertLap(body, 'multiplayer');
    return { ok: true };
  }

  if (action === 'solo_lap' || action === 'lap_trial_lap') {
    await insertLap(body, 'solo');
    return { ok: true };
  }

  throw new Error('unknown action');
}

async function readRecords(body) {
  await ensureSchema();
  const code = text(body.code, 16).toUpperCase();
  if (code) {
    const rooms = await sql(
      `SELECT * FROM mp_rooms WHERE code = $1 LIMIT 1`, [code]);
    if (!rooms.length) return { room: null };
    const players = await sql(
      `SELECT * FROM mp_room_players WHERE room_code = $1
        ORDER BY joined_at ASC, id ASC`, [code]);
    const laps = await sql(
      `SELECT * FROM lap_trial_laps WHERE room_code = $1
        ORDER BY created_at ASC, id ASC`, [code]);
    return { room: rooms[0], players, laps };
  }

  const rooms = await sql(
    `SELECT r.*,
            (SELECT count(*)::int FROM mp_room_players p
              WHERE p.room_code = r.code) AS player_count
       FROM mp_rooms r
      ORDER BY r.created_at DESC
      LIMIT 50`
  );
  return { rooms };
}

module.exports = { record, readRecords, ensureSchema };
