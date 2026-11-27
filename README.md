<p align="center">
  <img src="docs/banner.svg" alt="darkflag: pentest the code hiding behind your OFF feature flags" width="100%">
</p>

<p align="center">
  <img alt="Toggle Wars Track 02" src="https://img.shields.io/badge/Toggle%20Wars-Track%2002%20%C2%B7%20AI%20Agents%20%2B%20Flags-ff3d5a">
  <img alt="Flagsmith CLI v2" src="https://img.shields.io/badge/Flagsmith-CLI%20v2%20%C2%B7%20Cloud-4c6ef5">
  <img alt="Tests" src="https://img.shields.io/badge/tests-252%20passing-3ddc97">
  <img alt="Production writes during scan" src="https://img.shields.io/badge/Production%20writes%20during%20scan-0-3ddc97">
  <img alt="Node 23.6+" src="https://img.shields.io/badge/node-%E2%89%A523.6-339933?logo=node.js&logoColor=white">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-lightgrey">
</p>

<h3 align="center">Your pentest says the release is clean.<br>It never looked behind the flags that are OFF.</h3>

---

Teams merge unfinished, risky code into `main` behind a feature flag that is **OFF**. Every scanner and pentester then hits a `404` and signs the release off. Two weeks later someone flips the flag in the dashboard. There is no deploy and no new CI run, and the code nobody tested is live.

**darkflag tests tomorrow's flag state today.** It maps which routes hide behind which flags, then turns **every flag ON in a Sandbox environment** and attacks what appears. It reports only what it can prove with a real request. Then it proposes the fastest safe containment, a **Flagsmith kill switch**, and waits for a human to type `y`.

<p align="center">
  <img src="docs/demo-terminal.svg" alt="Animated terminal: darkflag finds a data leak hidden behind an OFF flag and proposes human-approved containment" width="92%">
</p>

## At a glance

| | |
|---|---|
| 🎯 **Finds** | Data leaks that exist **only** when a flag is ON: invisible to a scan of the current state |
| 🧪 **Proves** | Every finding is a real HTTP response with redacted evidence and a copy-paste `curl`. No proof, no finding |
| 🔒 **Contains** | **KILL** a live flag, **HOLD** a dark flag, or **WRAP** an unflagged route in a new kill switch with a PR |
| 🙋 **Asks** | Nothing touches Production or your code until a person types `y` in a real terminal |
| 🤖 **Explains** | `--explain`: Claude writes the incident report and fix diff, with no tools and untrusted data fenced off |

## The numbers

Measured on the bundled demo app against **Flagsmith Cloud** (Nov 28, 2026):

| Metric | Result |
|---|---|
| Hidden data leak found that a normal scan misses | **1 of 1** (`bulk_export` route) |
| End-to-end scan (map → 2 sandbox passes → restore) | **32 s** |
| Flagsmith CLI calls per scan | **24**: all logged in `.darkflag/audit.log` |
| Production calls per scan | **1**, a read-only `flag list` |
| **Production writes per scan** | **0** |
| Flag flipped ON → leak live in Production | **4 s** (measured) |
| `guard` KILL approved → route back to `404` | **5 s** (measured, no redeploy) |
| Automated tests | **252 passing** (`npm test`, ~11 s) |
| Agent source | **~1,000 lines**, 7 small modules, 2 runtime deps |

## How it works

```mermaid
flowchart LR
    A[Source code] -->|Babel AST| B(Route map<br/>route → flags → auth)
    B --> C{Sandbox env}
    C -->|pass 1: flags = Production| D[Probe every route]
    C -->|pass 2: every flag ON| E[Probe every route]
    D & E --> F[Proven findings<br/>2xx + secret/PII]
    F --> G[Plan containment]
    G -->|flag ON in prod| K[KILL]
    G -->|flag OFF| H[HOLD]
    G -->|no flag| W[WRAP + PR]
    K & H & W --> Y{{Human types y}}
    Y --> P[(Flagsmith Production)]
    style Y fill:#ff3d5a,color:#fff,stroke:#ff3d5a
    style P fill:#4c6ef5,color:#fff
```

1. **Map.** A Babel parser reads JS/TS and finds every Express route: inline or named handlers, `router.route()` chains, mount prefixes across files. It records the flags each handler checks and whether auth middleware sits in front.
2. **Probe twice in Sandbox.** Pass 1 copies Production's flag states, so it sees what users see today. Pass 2 turns every flag ON, so it sees what users get after the next toggle. Each pass starts the app against the Sandbox environment and sends one unauthenticated `GET` per route.
3. **Prove.** Only a `2xx` that carries a live key, a secret-named field or an email counts. Evidence is redacted before it is stored or shown.
4. **Restore.** Sandbox flags go back to how they were, even on errors or `Ctrl+C`.
5. **Contain, with approval.** darkflag builds one action per flag and shows the exact command, then waits for `y`.

## Where the agent stops and asks

The track asks *"what does the agent do on its own, and where does it stop to ask a person?"* Our answer is one rule: **the agent can break things all day in Sandbox. Anything that touches Production or your code needs a human.**

| The agent does this **on its own** | A **human must approve** this |
|---|---|
| Parse the code and map routes to flags | `KILL`: `flagsmith flag disable <flag> -e <prod>` |
| Read Production flag states (read-only) | `HOLD`: write a security warning onto the flag |
| Toggle flags **in Sandbox** and restore them | `WRAP`: create a kill-switch flag, patch the route, commit, open a PR |
| Start the app and probe it | |
| Redact evidence and write the report | |

The approval gate is deliberately hard to fool:

- It refuses to run at all when stdin is not a real terminal, so `echo y | darkflag` changes **nothing**.
- `Ctrl+D` or `Ctrl+C` at the prompt means **no**.
- Every preview shows the **exact** executable and arguments, including the `--no-input --yes` darkflag appends.
- Text from the scanned app (route names, response bodies) is escaped, so it cannot redraw the approval screen.

## Quickstart

```bash
git clone https://github.com/Ritesh-Root/darkflag && cd darkflag
npm install

# Flagsmith CLI v2
brew install Flagsmith/tap/flagsmith      # or: npm i -g @flagsmith/cli
flagsmith login

# One Flagsmith project with two environments: Production and Sandbox
# Create a flag `bulk_export`, OFF in both. Then:
cat > .env <<'EOF'
DARKFLAG_PROD_ENV=<Production client-side key>
DARKFLAG_SANDBOX_ENV=<Sandbox client-side key>
EOF
flagsmith init --project <your-project> --environment <Sandbox key>

npm run darkflag -- scan --explain   # find, prove, explain, then ask
npm run darkflag -- guard            # later: did someone flip a vulnerable flag ON?
npm test                             # 252 tests
```

<details>
<summary><b>All commands and options</b></summary>

| Command | What it does |
|---|---|
| `darkflag scan [--app demo/app.js] [--port 3917] [--explain]` | Map, probe as shipped, probe with all flags ON, restore Sandbox, report, propose containment |
| `darkflag guard` | Re-read Production. Any flag with an open finding that is now ON gets a KILL proposal |

| Variable | Meaning |
|---|---|
| `DARKFLAG_PROD_ENV` / `DARKFLAG_SANDBOX_ENV` | Client-side environment keys. darkflag refuses to run if they are the same |
| `DARKFLAG_MODEL` | Model for `--explain` (default `claude-opus-5-5`) |
| `DARKFLAG_SETTLE` | Matching edge reads required before probing (default 3) |
| `DARKFLAG_OPEN_PR` | `1` lets an approved WRAP push its branch and open a PR (publishing is opt-in) |
| `FLAGSMITH_BIN` | Path to the Flagsmith CLI |

Files written: `.darkflag/findings.json`, `.darkflag/report.md`, `.darkflag/audit.log`. darkflag refuses to write through a symlink.

</details>

## How darkflag uses Flagsmith

Flagsmith is the brain of both halves. It decides **what gets tested** (flag states drive the Sandbox passes) and **how a proven exploit is stopped** (a flag flip, with no redeploy).

| Flagsmith feature | Used for |
|---|---|
| **CLI v2** (`flag list`, `flag enable/disable`, `evaluate`, `feature create/update`) | Every read and write. Each call is audit-logged |
| **Environments** (Production + Sandbox) | Production is the read-only source of truth, and Sandbox is where flags get forced ON |
| **`flagsmith evaluate`** (edge API) | Confirms the SDK really serves the new state before probing: 3 matching reads in a row |
| **Flags as kill switches** | KILL turns a live vulnerable flag OFF instantly. WRAP creates a new one for unflagged routes |
| **Feature descriptions** | HOLD writes a visible `SECURITY HOLD` warning where the person who would flip the flag sees it |
| **Node SDK** (`@flagsmith/nodejs`) | The demo app evaluates flags per request and fails closed if Flagsmith is unreachable |
| **`flagsmith.json`** | Binds the repo to the project, so feature commands name `--project` explicitly |

<details>
<summary><b>The three containment actions, in detail</b></summary>

**KILL**: the vulnerable code is behind a flag that is **ON in Production**.
```
▶ KILL bulk_export in Production
  why: bulk_export is ON in Production right now and exposes GET /api/admin/export (pii-exposure).
  $ flagsmith flag disable bulk_export -e <prod-key> --no-input --yes
  Approve? [y/N]
```

**HOLD**: the flag is **OFF**. Nothing is exposed yet, but the next toggle would expose it. darkflag writes the warning into the flag's description in the dashboard.

**WRAP**: the route has **no flag**, so nothing can turn it off without a deploy. darkflag:
1. creates `sec_guard_<route>` (OFF by default),
2. inserts `if (!(await isOn('sec_guard_…'))) return res.status(404).end();` as the handler's first line,
3. commits on `darkflag/sec_guard_…`, and with `DARKFLAG_OPEN_PR=1` pushes the branch and opens a PR.

Before any of that it checks that the route is still at that line, the file has no uncommitted edits, the branch is free, and the path is inside the repo. If a check fails, nothing is created.

</details>

## Battle-tested: the QA report

We did not just write tests. We tried to break darkflag.

**5 independent AI testers (`gpt-6.2-sol` via Codex) ran in parallel.** Each got one area and a strict brief: no access to the real Flagsmith, no edits to the code, and every bug needs a reproduction. A 6th round ran **live** against Flagsmith Cloud, using a real terminal (`expect`) to drive the approval prompt.

| Area | Tests written | Failing at first | Now |
|---|---:|---:|---:|
| Route scanner | 37 | 21 | ✅ 0 |
| Probe + redaction | 76 | 22 | ✅ 0 |
| Containment (KILL / HOLD / WRAP) | 74 | 25 | ✅ 0 |
| CLI + Flagsmith wrapper | 38 | 13 | ✅ 0 |
| Security / abuse | 20 | 16 | ✅ 0 |
| darkflag's own unit tests | 7 | n/a | ✅ 0 |
| **Total** | **252** | **97** | **✅ 0** |

<details>
<summary><b>The bugs that mattered, and what we changed</b></summary>

| Found by | Bug | Why it mattered | Fix |
|---|---|---|---|
| Live test | Probe port already in use, so darkflag probed the **wrong server** | A **false all-clear** | Refuse to start unless the port can be bound |
| Live test | One stale Flagsmith edge read, so the dark pass missed the hidden route | A **false negative** | Require 3 matching edge reads in a row |
| Live test | `Ctrl+C` mid-scan | Sandbox flags left ON | Restore on `SIGINT` and kill the app |
| Live test | Flagsmith CLI v2.0.0 **exits 0 on errors** | Failed writes looked successful | Treat `Error:` on stderr as failure |
| Probe tester | Evidence was cut **before** masking | Half a secret leaked into reports | Mask the whole body, then cut |
| Probe tester | Mixed-case keys, `\u`-escaped JSON, apostrophe emails | 14 of 44 secret shapes leaked | Mask JSON fields by decoded key name |
| Security tester | Response text could include terminal escape codes | Could **redraw the approval screen** | Escape control characters everywhere |
| Security tester | The target app inherited the operator's environment | Your **API keys** went to untrusted code | The app gets only `PATH`, `PORT` and its env key |
| Live test | WRAP's `gh pr create` could prompt or publish on its own | Unasked-for public PR | PR is opt-in (`DARKFLAG_OPEN_PR=1`) on top of the approval |
| Containment tester | A stale line number could patch the **neighbouring** handler | Wrong code changed | Guard names are bound to their route, and a stale finding is refused |
| CLI tester | A finding seen only as shipped was dropped | A missed containment | Keep the union of both passes |
| Scan tester | Regex scanner: multi-line routes, named handlers, mounts | Routes missed or mislabelled | Rewritten on the Babel AST |

The full reports are in [`qa/reports/`](qa/reports).

</details>

## Claude incident reports (`--explain`)

The model writes, darkflag decides. After the scan, Claude (`claude-opus-5-5`) receives:
- each **proven** finding,
- the handler's source,
- the redacted response,
- darkflag's planned actions.

It writes `.darkflag/report.md`: what leaks, the root cause, the blast radius if the flag is flipped, and a minimal fix as a diff.

It runs headless with **no tools** (`claude -p --tools ''`), and the app's code and responses are fenced as `<untrusted>` data. Text injected into the target can at most change the report's wording. It can never take an action. On the demo, Claude also pointed out that the leaked key sits in git history and must be rotated at the provider.

## Project layout

```
agent/
  cli.ts        scan / guard orchestration and the autonomy boundary
  scan.ts       Babel AST: route → flags → auth, mount prefixes across files
  probe.ts      run the app in Sandbox, prove findings, redact evidence
  contain.ts    KILL / HOLD / WRAP planning and the approval gate
  flagsmith.ts  Flagsmith CLI v2 wrapper: audit log, error detection, edge settle
  explain.ts    Claude incident report (no tools)
  state.ts      .darkflag/ writes that refuse symlinks
demo/app.js     the deliberately vulnerable target
qa/             245 adversarial tests + fixtures + reports
docs/           banner + animated terminal
```

## Honest limits

- **Express-style JavaScript/TypeScript only.** Other frameworks need a new mapper in `scan.ts`.
- Probes are unauthenticated `GET`s. darkflag proves exposure to anonymous callers, not deeper logic bugs.
- WRAP auto-patches one common handler shape, `(req, res) => {`. Anything else is refused instead of guessed.
- The demo app is deliberately vulnerable. Do not deploy it.

## License

MIT. Built for **Toggle Wars: The Flagsmith Experimentation Hackathon** (WeMakeDevs, Nov 2026).
