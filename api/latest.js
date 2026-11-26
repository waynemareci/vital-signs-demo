// GET /api/latest - the newest lab summary for the Live view.
//
// demo_publisher.py (on the lab's Wazuh server) writes the summary to Upstash
// Redis every 15 seconds; this function reads it back with a READ-ONLY token
// and passes it on. Vercel caches the answer for 10 seconds, so however many
// people are watching, Redis is read at most a few times a minute.
//
// Settings (Vercel project -> Settings -> Environment Variables; connecting
// Upstash Redis from the Marketplace adds them):
//   KV_REST_API_URL               or UPSTASH_REDIS_REST_URL
//   KV_REST_API_READ_ONLY_TOKEN   or UPSTASH_REDIS_REST_READ_ONLY_TOKEN
//   (falls back to KV_REST_API_TOKEN / UPSTASH_REDIS_REST_TOKEN if no
//   read-only token is set)

const KEY = 'vitalsigns:latest';

function setting(...names) {
  for (const n of names) {
    if (process.env[n]) return process.env[n];
  }
  return null;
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
    const r = await fetch(url.replace(/\/$/, '') + '/get/' + encodeURIComponent(KEY), {
      headers: { Authorization: 'Bearer ' + token }
    });
    if (!r.ok) throw new Error('Redis answered ' + r.status);
    const body = await r.json();
    if (!body || body.result == null) {
      res.setHeader('Cache-Control', 'public, s-maxage=10');
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'No live data yet.' }));
      return;
    }
    const data = JSON.parse(body.result);
    if (!data || !Array.isArray(data.snapshots)) throw new Error('unexpected data');
    res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=5');
    res.statusCode = 200;
    res.end(JSON.stringify(data));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Could not read the live feed.' }));
  }
};
