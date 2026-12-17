# Live data format

What `GET /api/latest` returns to the Live view, and what `demo_publisher.py`
(in the wazuh_middleware repository) produces. The publisher writes one
**snapshot** every 15 seconds; the site keeps the last 60 (15 minutes) so a new
visitor sees a full trace straight away. The page's "Activity in last 24
hours" list also needs older lines: those come from `GET /api/history`
(see [History](#history) below).

## Who delivers it

The demo runs in two places, and both deliver exactly this format:

| | Public site (Vercel) | Lab copy on the Wazuh server (port 52686) |
|---|---|---|
| `/api/latest` answered by | `api/latest.js` (this repository) | `vitals_server.py` (wazuh_middleware) |
| Snapshots come from | Upstash, written by `demo_publisher.py` | built on the server by the same code (`demo_publisher.Publisher.build`), kept in memory |

**Any change to this format updates this document, `api/latest.js`,
`api/history.js` and `vitals_server.py` together**, with commit messages that mention each other.
`vitals_server.py --check` builds one snapshot and checks it against this
format.

## How it's stored (public site)

Each snapshot is written on its own into one of 60 numbered Upstash Redis
keys, `vitalsigns:snap:0` … `vitalsigns:snap:59` (slot = `seq` mod 60), so a
write carries only the newest 15 seconds: a few KB. `api/latest` reads all 60
in one `MGET`, keeps those within 60 of the newest `seq`, and returns them in
order. (Older publishers wrote the whole 15 minutes into one key,
`vitalsigns:latest`, every 15 seconds; `api/latest` still reads it when no
slots exist. That made each write about 100 KB and would have used up the
free plan's monthly bandwidth.)

Everything in it has already been cleaned up on the lab side: machine names
as set in the publisher's config, plain-language titles from the rule knowledge
base, and never IP addresses, commands, passwords or Wazuh rule numbers. Since
15 Dec 2026 each alert may also carry its own user, program, parent program
and file (Wayne's choice; `"details": false` in the publisher's config turns
them off).

```json
{
  "v": 1,
  "interval_s": 15,
  "snapshots": [
    {
      "seq": 1042,
      "at": "2026-11-26T11:12:15Z",
      "machines": [
        { "name": "Server 1", "role": "Security server", "online": true, "open": 14 },
        { "name": "Laptop 1", "role": "Windows 10 laptop", "online": false, "open": 9,
          "last_seen": "2026-11-26T07:05:00Z",
          "why": { "cause": "Looks asleep or switched off",
                   "detail": "The laptop went quiet without saying goodbye, and the network can't see it either.",
                   "steps": ["Wake the laptop or switch it on.", "Check it's connected to the internet."],
                   "checks": ["It went quiet without a 'stopping' message."] } }
      ],
      "items": [
        {
          "at": "2026-11-26T11:12:07Z",
          "machine": "Server 1",
          "kind": "activity",
          "level": 5,
          "vs_level": 3,
          "answer": "watch",
          "title": "Several failed sign-ins in a row",
          "details": { "user": "WIN-121\\admin", "program": "C:\\Windows\\System32\\svchost.exe" }
        }
      ]
    }
  ]
}
```

## Fields

**Top level**

| Field | Meaning |
|---|---|
| `v` | Format version, currently 1 |
| `interval_s` | Seconds between snapshots (15) |
| `snapshots` | Oldest first, at most 60 |

**Snapshot**

| Field | Meaning |
|---|---|
| `seq` | Increases by one with every snapshot; the page uses it to spot new ones |
| `dropped` | Only on a very busy snapshot: how many less important lines were left out to keep it under 150 lines and 200 KB |
| `at` | When the snapshot was made (UTC) |
| `machines` | Every machine, every time (the page draws one card per machine) |
| `items` | What happened since the previous snapshot |

**Machine**

| Field | Meaning |
|---|---|
| `name` | The machine's name: one given in the publisher's `"names"` list, otherwise its real agent name (with `"unnamed": "real"`, the current setting) or "Machine N" (`"numbered"`) |
| `role` | Short description, e.g. "Windows Server" |
| `online` | Is the machine reporting to Wazuh? Drives the Health line |
| `open` | Open exposure issues (weak settings, out-of-date software) |
| `critical` | Present and true for machines that must always report. Silent critical machines show red; any other silent machine is assumed asleep or off and shows amber |
| `last_seen` | Only when not reporting: when it last checked in (UTC) |
| `why` | Only when not reporting: the lab's diagnosis (below) |

**Why** (a machine that isn't reporting; fixed wording from the middleware's
`machine_health.py`, never text from the machine itself)

| Field | Meaning |
|---|---|
| `cause` | Most likely cause, e.g. "Looks asleep or switched off" |
| `detail` | One or two sentences on why the monitor thinks so |
| `steps` | What to try, in plain words (at most 5) |
| `checks` | What the monitor checked by itself (at most 5) |

Clicking a machine that isn't reporting puts it on the monitor and opens a
"Why isn't it reporting?" panel with these. The Mockup has pretend versions
(the "Server goes silent" and "Laptop asleep" situations; the Mockup's
servers are marked critical).

**Item**

| Field | Meaning |
|---|---|
| `at` | When it happened (UTC) |
| `machine` | The machine's name, as in `machines` |
| `kind` | `activity`, `exposure` or `health` (the knowledge base's signal kind). `event` is the old name for `activity` (before 10 Dec 2026); the site still reads it as `activity` |
| `level` | Wazuh level 0–15 (the highest, for a combined line) |
| `vs_level` | Vital Signs level 1–10 for `level` (publishers from 17 Dec 2026; the mapping is in `js/vs-level.js` and the middleware's `vs_level.py`). Sets the spike height on the Activity line. When it's missing the page works it out from `level` |
| `count` | Only when more than 1: how many identical alerts (same machine, kind, answer and title) within this snapshot this line stands for. Shown as "Title ×N"; a bigger burst draws a taller spike, and it counts as N activity |
| `answer` | `none` (no action needed), `watch` (keep an eye on it), `act` (act now), or `good` (an exposure fixed) |
| `title` | Plain-language title from the knowledge base |
| `details` | Only when the alert has any (publishers from 15 Dec 2026): the alert's own `user`, `program`, `parent` (the program that started it) and `file`, as Wazuh recorded them, each at most 260 characters. A combined line carries its first alert's. Shown under "This alert" in About this activity |

Only `activity` items draw a spike. `exposure` and `health` items appear in Recent
activity; the Exposure and Health lines follow `open` and `online`.

## History

`GET /api/history` returns every line of the last 24 hours (at most 5000,
the newest kept), oldest first. The page reads it once, when the Live view
opens, right after its first `/api/latest`.

```json
{
  "v": 1,
  "hours": 24,
  "items": [
    { "seq": 1042, "at": "2026-11-26T11:12:07Z", "machine": "Server 1", "kind": "activity",
      "level": 5, "vs_level": 3, "answer": "watch", "title": "Several failed sign-ins in a row" }
  ]
}
```

Each item is exactly an item from a snapshot (above), plus `seq`: the
snapshot it came in. The page skips items whose `seq` is at or after the
oldest snapshot `/api/latest` gave it, since it already has those, so no
line shows twice.

Public site: `demo_publisher.py` adds each snapshot's items to one Upstash
sorted set, `vitalsigns:activity` (score = the item's time in milliseconds,
member = the item as JSON), once a minute, and trims it to the last 24 hours
and 5000 lines every 10 minutes. `api/history.js` reads it with
`ZREVRANGEBYSCORE` and Vercel caches the answer for 5 minutes. Lab copy:
`vitals_server.py` keeps the lines in memory, so after a restart its list
fills up over the next 24 hours.

Health lines ("Stopped reporting", "Reporting again") are made by the page
itself when a machine's `online` changes, so they aren't in the history:
they cover only the time the page has been open.
