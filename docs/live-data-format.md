# Live data format

What `GET /api/latest` returns to the Live view, and what `demo_publisher.py`
(in the wazuh_middleware repository) produces. The publisher writes one
**snapshot** every 15 seconds; the site keeps the last 60 (15 minutes) so a new
visitor sees a full trace and recent activity straight away.

Everything in it has already been cleaned up on the lab side: demo names only,
plain-language titles from the rule knowledge base, and never IP addresses,
user names, file paths, passwords or Wazuh rule numbers.

```json
{
  "v": 1,
  "interval_s": 15,
  "snapshots": [
    {
      "seq": 1042,
      "at": "2026-11-26T11:12:15Z",
      "machines": [
        { "name": "Server 1", "role": "Security server", "online": true, "open": 14 }
      ],
      "items": [
        {
          "at": "2026-11-26T11:12:07Z",
          "machine": "Server 1",
          "kind": "event",
          "level": 5,
          "answer": "watch",
          "title": "Several failed sign-ins in a row"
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
| `at` | When the snapshot was made (UTC) |
| `machines` | Every machine, every time (the page draws one card per machine) |
| `items` | What happened since the previous snapshot |

**Machine**

| Field | Meaning |
|---|---|
| `name` | Demo name, e.g. "Server 1" (set in the publisher's config) |
| `role` | Short description, e.g. "Windows Server" |
| `online` | Is the machine reporting to Wazuh? Drives the Health line |
| `open` | Open exposure issues (weak settings, out-of-date software) |

**Item**

| Field | Meaning |
|---|---|
| `at` | When it happened (UTC) |
| `machine` | Demo name of the machine |
| `kind` | `event`, `exposure` or `health` (the knowledge base's signal kind) |
| `level` | Wazuh level 0–15; sets the spike height on the Events line |
| `answer` | `none` (no action needed), `watch` (keep an eye on it), `act` (act now), or `good` (an exposure fixed) |
| `title` | Plain-language title from the knowledge base |

Only `event` items draw a spike. `exposure` and `health` items appear in Recent
activity; the Exposure and Health lines follow `open` and `online`.
