# Security vital signs

A security dashboard drawn like a bedside patient monitor. Three traces sweep
across the screen, one sweep per 15-second update:

- **Activity**: something happened. Spike height shows how serious it is, and
  colour shows the plain answer (normal, keep an eye on it, act now).
- **Exposure**: openings that stay until fixed, such as weak settings or
  out-of-date software.
- **Health**: is monitoring working? One beat per check-in; a flat line when
  machines stop reporting.

Live at **https://securityvitalsigns.mareci.com**
(also https://vital-signs-demo.vercel.app).

The page has two views, switched at the top:

| View | Address | Data | Lines |
|---|---|---|---|
| Mockup | `/#mockup` (default) | Simulated, with "Try a situation" buttons | Activity, Exposure |
| Live | `/#live` | Real data from the test lab, via `/api/latest` | Activity, Exposure, Health |

The Mockup groups its 35 simulated machines into six clusters. The Live view
shows one card per real machine (no clusters), runs about one update behind
real time, and says so plainly when the feed is paused or not connected yet.
Until the feed exists it offers a preview with sample data, clearly labelled.

Address options:
- `?sweep=5` speeds up the Mockup (5-second sweeps).
- `?feed=sample` opens the Live view with sample data straight away.

The live data format is described in [docs/live-data-format.md](docs/live-data-format.md).

## Where the demo runs

| | Public site (securityvitalsigns.mareci.com) | Lab copy (Wazuh server, port 52686) |
|---|---|---|
| Site files | this repository's `main`, served by Vercel | the same files, from a clone updated with `git pull` |
| `/api/latest` | `api/latest.js` reads Upstash | wazuh_middleware's `vitals_server.py`, built from the middleware |
| `/api/history` | `api/history.js` reads Upstash | `vitals_server.py`, kept in memory (fills over 24 hours after a restart) |

The site files are never edited on the lab copy: every change comes through
this repository (branch, Vercel preview, merge), so both places run the same
page. Only the delivery of the Live data differs; both follow
`docs/live-data-format.md`. The lab copy's `/health` shows which commit it runs.

## Files

```
index.html        page, Mockup | Live switch
css/style.css     navy and gold styling
js/vs-level.js    Vital Signs (VS) levels 1-10 from Wazuh's 0-15 (same mapping as the middleware)
js/monitor.js     the monitor engine: traces, banner, machines, activity
js/simulator.js   made-up data for the Mockup
js/live.js        the Live view's model: turns live snapshots into traces
js/sample-feed.js sample data in the live format (preview and testing)
js/app.js         switches between the views; polls /api/latest, reads /api/history once
api/latest.js     the last 15 minutes of snapshots (public site)
api/history.js    the last 24 hours of activity lines (public site)
docs/             the live data format
```

No build step and no dependencies: it is plain HTML, CSS and JavaScript.

## Simulate an alert (Mockup)

The Mockup's "Simulate an alert" button walks through the middleware's
rule knowledge base, one entry per click on a machine picked at random,
and opens that machine with an "About this alert" panel: the entry's
plain-language explanation, a randomly chosen answer (its usual one, or one
of the cases its routine / act-now patterns recognise), and what to check
and do. The entries live in `js/kb-demo.js`, a cleaned-up copy made by:

    python3 tools/export_kb.py ../wazuh_middleware/kb/rules.json

Run it again after the knowledge base changes and commit `js/kb-demo.js`
and `js/kb-explain.js` (or add `--explain-only` to refresh only
`js/kb-explain.js`; see the script for why).

## About this activity (both views)

The "Activity in last 24 hours" card lists every line of the last 24 hours
for the machines in view, newest first; about six show and the rest scroll.
In the Live view the page starts with the last 24 hours from `/api/history`;
the Mockup's list starts empty and keeps its lines for 24 hours while open.

Clicking a line in Activity in last 24 hours puts its machine on the monitor
and shows, in place of that card, an "About this activity" panel ("Back to
Activity in last 24 hours" returns): when and where, the answer, and the
knowledge base's explanation (what it means, what to check, what to do, when
it's harmless and when to act). The page finds the explanation by the line's
title in `js/kb-explain.js`, made by the same `export_kb.py`. On the Live
view it also shows the alert's own user, program, parent program and file
under "This alert", when the publisher sends them (see
docs/live-data-format.md, `details`).

The same panel can show the team's private AI model's own answer to each
simulated alert, beside the knowledge base's (agreement marked). The answers
are made ahead of time on the Wazuh server by `ai_eval.py` (wazuh_middleware),
from lab alerts with every name and address swapped, then copied in with:

    python3 tools/export_ai.py path/to/mockup.json

which writes `js/ai-demo.js` (`window.AI_DEMO = null` until then: no AI section).
It drops anything not meant for a public page (addresses, people's names,
detail patterns) and stops if something slips through. Each rule's Wazuh
level comes from `tools/rule_levels.json`; its spike height is the matching
Vital Signs (VS) level 1-10 (`js/vs-level.js`), and both levels are shown.

## Preview on your own computer

```
cd vital-signs-demo
python3 -m http.server 8080
```

Then open http://localhost:8080 in a browser.

## Deploy on Vercel (Hobby plan)

1. On github.com, create a new repository named `vital-signs-demo`
   (empty: no README, no .gitignore), and push these files to it.
2. On vercel.com: **Add New… → Project**, import `vital-signs-demo`.
3. Leave **Framework Preset** as **Other**, with no build command and no
   output directory, then **Deploy**.
4. Vercel gives the site an address ending in `.vercel.app`. Every later push
   to `main` redeploys it; pushes to other branches get their own preview
   address.
5. Custom domain: in the project, add `securityvitalsigns.mareci.com`
   (Connect an existing domain → Connect to an environment → Production) and
   add the CNAME record Vercel shows at the DNS host for mareci.com (Directnic).

## Live data

`api/latest` returns the newest lab summary from Upstash Redis.
`demo_publisher.py` (in the wazuh_middleware repository) sends it every 15
seconds. Machine names follow the publisher's config: a name given in its
"names" list, or otherwise the real agent name (`"unnamed": "real"`, the
current setting). Only names, roles, counts, the plain diagnosis and
plain-language alert titles leave the lab: never IP addresses, user names,
file paths, commands or passwords.
