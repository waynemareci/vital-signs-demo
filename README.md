# Security vital signs

A security dashboard drawn like a bedside patient monitor. Three traces sweep
across the screen, one sweep per 15-second update:

- **Events**: something happened. Spike height shows how serious it is, and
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
| Mockup | `/#mockup` (default) | Simulated, with "Try a situation" buttons | Events, Exposure |
| Live | `/#live` | Real data from the test lab (coming next) | Events, Exposure, Health |

Add `?sweep=5` to the address for a faster demo (5-second sweeps).

## Files

```
index.html        page, Mockup | Live switch
css/style.css     navy and gold styling
js/monitor.js     the monitor engine: traces, banner, machines, activity
js/simulator.js   made-up data for the Mockup
js/app.js         switches between the two views
```

No build step and no dependencies: it is plain HTML, CSS and JavaScript.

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

## Coming next

- `api/latest`: a small Vercel function that returns the newest lab summary.
- The Live view, fed by `api/latest`.
- On the lab side, `demo_publisher.py` (in the wazuh_middleware repository)
  sends a cleaned-up summary every 15 seconds. Only demo names, counts and
  plain-language alert titles leave the lab: never IP addresses, user names,
  file paths or passwords.
