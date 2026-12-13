// Room and lap-trial record endpoint.
//
// POST /api/records { action, ... }   -> write one lifecycle event
// GET  /api/records?code=ABCDE        -> room + participants + laps
// GET  /api/records                   -> 50 most recent rooms
//
// Actions:
//   room_create   create (or backfill) a room; body carries name/track/mode
//   room_players  upsert a roster (or a single participant)
//   room_player   upsert one participant
//   room_start    mark the race started and latch the track / laps / mode
//   room_results  store every finisher's time, laps and position
//   room_finish   alias for room_results
//   room_close    mark the room closed
//   mp_lap        append one multiplayer lap
//   solo_lap      append one single-player Lap Trial lap
'use strict';

const { jsonBody, hasDb } = require('../lib/neon');
const { record, readRecords } = require('../lib/records');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!hasDb) {
    res.status(503).json({ error: 'db_unavailable' });
    return;
  }

  try {
    if (req.method === 'GET') {
      res.status(200).json(await readRecords(req.query || {}));
      return;
    }

    if (req.method === 'POST') {
      const body = jsonBody(req);
      const result = await record(body);
      res.status(200).json(result || { ok: true });
      return;
    }

    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    console.error('records error', e);
    res.status(500).json({
      error: 'records_failed',
      message: String((e && e.message) || e).slice(0, 200),
    });
  }
};
