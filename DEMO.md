# darkflag: demo video script (2 min 40 s)

**Goal:** in under 3 minutes, show the problem, what we built and where Flagsmith fits. That is the judges' demo-video criterion.
**Story:** *"The Friday 4 PM time bomb."* Code hiding behind an OFF flag passes every scan. darkflag finds it, proves it, and defuses it, with a human on the trigger.

## Before you record

```bash
cd ~/code/darkflag
export PATH="$(npm prefix -g)/bin:$PATH"   # flagsmith CLI on PATH
./scripts/demo-reset.sh                    # bulk_export OFF everywhere, clean main
```

- **Screen layout:** terminal on the left (font 18 pt or larger, dark theme), browser on the right with the Flagsmith dashboard → `darkflag-demo` → **Production** → Features.
- **Second terminal tab:** the demo app on Production, running `PORT=3000 FLAGSMITH_ENVIRONMENT_KEY=$DARKFLAG_PROD_ENV node demo/app.js` (after `set -a; source .env; set +a`).
- **Recorder:** macOS `Cmd+Shift+5`, record the whole screen at 1080p.
- **Do a full dry run once.** The scan takes about 30 s, so trim the waits in editing.

## Shot list

| Time | On screen | Say (voice-over) |
|---|---|---|
| **0:00–0:15** | Flagsmith dashboard: `bulk_export` is **OFF** in Production. Terminal: `curl -s -o /dev/null -w "%{http_code}\n" localhost:3000/api/admin/export` prints **404** | "Teams merge risky code behind a feature flag that's off. Every scanner sees a 404 and calls the release clean." |
| **0:15–0:25** | Show `demo/app.js` lines 45–49: the export route checks the flag but has **no auth** | "But this route has no auth check. The day someone flips that flag, every customer record goes public, with no deploy and no CI run." |
| **0:25–0:50** | Run `npm run darkflag -- scan --explain`. Point at *Mapped 4 routes*, *as shipped: 1*, *dark (every flag ON): 2*, *Sandbox flags restored* | "darkflag maps which routes hide behind which flags. In a Sandbox environment it probes twice: once as shipped, once with every flag on. Production is only read, never written." |
| **0:50–1:05** | The two findings: `[HIGH] … (hidden behind bulk_export)` with its `curl` proof and the redacted customer emails | "Two proven leaks, one invisible to a normal scan. Each one is a real response, with the secret masked." |
| **1:05–1:20** | Scroll the Claude incident report: root cause, blast radius, fix diff | "Claude writes the incident report and the fix. It runs with no tools, so text planted in the app can't make it act." |
| **1:20–1:40** | `▶ HOLD bulk_export` → type **y**. Switch to the dashboard and refresh: the flag's description now reads **SECURITY HOLD** | "Here's the line we drew: the agent can break things all day in Sandbox, but Production waits for a human. One y, and anyone about to flip this flag sees the warning." |
| **1:40–1:55** | `▶ WRAP GET /api/debug/config` shows the exact command and the inserted line → type **y**. Show the new `sec_guard_debug_config` flag in the dashboard and `git log -1` | "This leak has no flag at all, so nothing could switch it off without a deploy. darkflag creates a kill switch, patches the route and commits it on a branch." |
| **1:55–2:20** | **The time bomb:** in the dashboard, turn `bulk_export` **ON** in Production. `curl` the export: **200**, data leaking. Run `npm run darkflag -- guard` → `▶ KILL bulk_export in Production` → **y**. About 5 s later (measured) `curl` gives **404** again | "Two weeks later someone flips it anyway. darkflag guard catches it, and one keystroke kills it in Production. Five seconds, no redeploy." |
| **2:20–2:40** | README: the stats table and the QA report table | "252 tests, five AI testers trying to break it, and zero Production writes during a scan. darkflag tests tomorrow's flag state today." |

## Lines to land (judging criteria)

- **Use of Flagsmith:** "Flags decide what we test and how we stop it: CLI v2 for every read and write, a Sandbox environment for forcing flags on, `evaluate` to confirm the edge serves the change, and flags as kill switches."
- **Impact:** "Dark-launched code is a real blind spot, and a flag flip contains a leak in seconds instead of a redeploy in hours."
- **Creativity:** "Pentesting the future flag state, not the current one."
- **Track 02 criteria:** it uses the CLI, it saves real time, a human approves every change, and the output is clear.

## If something goes wrong on camera

- If a scan shows **only 1 finding**, the Flagsmith edge was slow. Run it again; darkflag waits for 3 matching edge reads.
- `port … is already in use`: add `--port 3950`.
- To start over, run `./scripts/demo-reset.sh`.
