// GET /api/latest - the last 15 minutes of the lab summary, for the Live view.
//
// demo_publisher.py (on the lab's Wazuh server) writes each 15-second update
// into one of 60 numbered slots in Upstash Redis (vitalsigns:snap:0 ... 59, in
// turn), so each write is small. This function reads all 60 slots in one
// command with a READ-ONLY token, keeps the newest 15 minutes, and returns
// them in the format described in docs/live-data-format.md. Vercel caches the
// answer for 15 seconds, so however many people are watching, Redis is read
// at most a few times a minute.
//
// The lab copy of the demo (port 52686 on the Wazuh server) answers
// /api/latest with wazuh_middleware's vitals_server.py instead, built from the
// middleware without Upstash. Both must return the format in
// docs/live-data-format.md - change them together.
//
// Older publishers wrote the whole 15 minutes into one key,
// vitalsigns:latest; that is still read when no slots exist yet.
//
// Settings (Vercel project -> Settings -> Environment Variables; connecting
// Upstash Redis from the Marketplace adds them):
//   KV_REST_API_URL               or UPSTASH_REDIS_REST_URL
//   KV_REST_API_READ_ONLY_TOKEN   or UPSTASH_REDIS_REST_READ_ONLY_TOKEN
//   (falls back to KV_REST_API_TOKEN / UPSTASH_REDIS_REST_TOKEN if no
//   read-only token is set)

const SLOTS = 60;
const SLOT_KEY = (n) => 'vitalsigns:snap:' + n;
const OLD_KEY = 'vitalsigns:latest';
const INTERVAL_S = 15;

function setting(...names) {
  for (const n of names) {
    if (process.env[n]) return process.env[n];
  }
  return null;
}

async function redis(url, token, command) {
  const r = await fetch(url.replace(/\/$/, ''), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command)
  });
  if (!r.ok) throw new Error('Redis answered ' + r.status);
  const body = await r.json();
  return body ? body.result : null;
}

function parse(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

// The slots hold the newest 60 updates, but after a pause some may be older:
// keep only the updates within 15 minutes of the newest one.
function fromSlots(values) {
  const snaps = (values || []).map(parse)
    .filter((s) => s && typeof s.seq === 'number' && Array.isArray(s.machines));
  if (!snaps.length) return null;
  const newest = Math.max(...snaps.map((s) => s.seq));
  const kept = snaps.filter((s) => s.seq > newest - SLOTS).sort((a, b) => a.seq - b.seq);
  return { v: 1, interval_s: INTERVAL_S, snapshots: kept };
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const url = setting('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL');
  const token = setting('KV_REST_API_READ_ONLY_TOKEN', 'UPSTASH_REDIS_REST_READ_ONLY_TOKEN',
    'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN');

  if (!url || !token) {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'The live feed is not set up yet.' }));
    return;
  }

  try {
    const keys = [];
    for (let n = 0; n < SLOTS; n++) keys.push(SLOT_KEY(n));
    let data = fromSlots(await redis(url, token, ['MGET', ...keys]));
    if (!data) {
      const old = parse(await redis(url, token, ['GET', OLD_KEY]));
      if (old && Array.isArray(old.snapshots)) data = old;
    }
    if (!data) {
      res.setHeader('Cache-Control', 'public, s-maxage=15');
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'No live data yet.' }));
      return;
    }
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=5');
    res.statusCode = 200;
    res.end(JSON.stringify(data));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Could not read the live feed.' }));
  }
};
