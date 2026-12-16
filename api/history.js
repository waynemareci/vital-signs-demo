// GET /api/history - every Activity line of the last 24 hours, for the Live
// view's "Activity in last 24 hours" list.
//
// /api/latest carries only the last 15 minutes (60 snapshots), which the
// traces need. The list keeps lines for 24 hours, so demo_publisher.py also
// adds every line to one Upstash sorted set, vitalsigns:activity (score = the
// line's time in milliseconds), and trims it to the last 24 hours. This
// function reads that set with the READ-ONLY token and returns the lines in
// the format described in docs/live-data-format.md ("History").
//
// The page fetches it once, when the Live view opens; after that the lines
// arrive through /api/latest. Vercel caches the answer for 5 minutes, so
// Redis is read at most 12 times an hour however many people visit.
//
// The lab copy of the demo answers /api/history with wazuh_middleware's
// vitals_server.py instead. Both must return the same format - change them
// together.
//
// Settings: the same as api/latest.js.

const HISTORY_KEY = 'vitalsigns:activity';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LINES = 5000;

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
    const since = Date.now() - DAY_MS;
    // Newest first, so the cap keeps the most recent lines.
    const values = await redis(url, token,
      ['ZREVRANGEBYSCORE', HISTORY_KEY, '+inf', String(since), 'LIMIT', '0', String(MAX_LINES)]);
    const items = (values || []).map(parse)
      .filter((it) => it && typeof it.at === 'string' && typeof it.seq === 'number')
      .reverse();
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=60');
    res.statusCode = 200;
    res.end(JSON.stringify({ v: 1, hours: 24, items }));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Could not read the activity history.' }));
  }
};
