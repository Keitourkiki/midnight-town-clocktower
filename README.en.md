# Midnight Town · Blood on the Clocktower (multiplayer web edition)

**English** · [简体中文](README.md)

A zero-dependency Chinese-language web edition of *Blood on the Clocktower* for multiplayer same-room play, with an AI Storyteller. It relies on no overseas static resources and can run on a domestic cloud server, a LAN, or a local machine; the single-file build opens with a double click.

- **Trouble Brewing** （暗流涌动）: 5–15 players, all 22 characters, production-ready.
- **Sects & Violets** （梦殒春宵）: 25 characters, **experimental**. Rules, setup balancing, and live game-state estimation are wired into the AI Storyteller; coefficients still come mainly from self-play and need real games for calibration (labelled in the UI as well).
- **Bad Moon Rising** （黯月初升） is the third script: 5–15 players, 25 characters. Currently experimental; the AI Storyteller's setup and win-rate coefficients come from simulated games.

> **Quick navigation**: [Quick start](#quick-start) · [Core features](#core-features) · [Deployment](#deployment) · [Testing & development](#testing--development) · [Project layout](#project-layout) · [Documentation](#documentation) · [Disclaimer & license](#disclaimer--license)
>
> The AI Storyteller's design and validation are documented in the technical reports (in Chinese): [Phase 1](docs/AI说书人技术论文.md) · [Phase 2 (v2)](docs/AI说书人技术论文-v2.md) · [Phase 3 (Bad Moon Rising)](docs/AI说书人技术论文-v3.md).

---

## Quick start

Requires **Node.js 20+**; no `npm install` needed (the cross-network cloud bridge and browser end-to-end tests need Node 22+).

```bash
node server.mjs            # or npm start; on Windows double-click start-windows.bat, on Linux/macOS run ./start-linux.sh
```

- Open `http://localhost:3000` locally; phones on the same Wi-Fi open the LAN address printed at startup (`http://192.168.x.x:3000`).
- Any device can create a room and host; the machine running the server does not need to open the web page.
- **No server**: open the single-file build at the repo root, `午夜镇-血染钟楼-跨网联机单文件版.html` (identical to `index.html`; no LLM, no game records, cross-network sync via public MQTT).
- Test preset room codes (e.g. `IMP001` locks seat 1 as the Imp): set `ENABLE_PRESETS=1` on the server, or append `?dev=1` to the single-file URL.

All configuration is via environment variables; see [.env.example](.env.example) for descriptions and defaults. `server.mjs` does not read `.env` files — inject them with systemd `EnvironmentFile`, `docker run --env-file`, pm2, etc. Startup validates configuration: an invalid port or a placeholder admin password refuses to start; other suspicious settings produce warnings.

## Core features

1. **One-click start**: the home page leads with "Start solo now" and "Invite friends"; newcomers don't need to understand player counts, styles, or seat-filling first. The in-game action bar stays pinned above the table; on mobile, the current action and the circle come first, then identity and chat.
2. **Multiplayer rooms**: join with a 6-character room code or invite link; humans pick seats freely, empty seats can be filled by AI; a dedicated Storyteller seat doesn't take a player slot. Joining mid-game needs host approval and takes over an AI-hosted seat.
3. **Information isolation & onboarding**: each player receives only their own identity and private information (the server filters by token, and tokens travel only in request headers); the identity panel shows beginner tips for the current character. Night deaths and information are announced together at dawn. Cross-network cloud sync encrypts commands and host-signs snapshots.
4. **Complete rules**: all 22 Trouble Brewing characters, official night order, nominations / execution block / ties, dead-vote, and every win condition (Saint, Mayor, Virgin, Slayer, Scarlet Woman, Imp self-kill succession, etc.); Recluse/Spy register per official rules each time. Rules and per-character play tips: [玩法指南 (Play guide)](docs/玩法指南.md).
5. **End-game review**: everyone's identity, MVP, full timeline, Storyteller ruling log, and a ten-second anonymous survey.

### Supported scripts

| Script | Status | Players | Characters | Notes |
|---|---|---|---|---|
| **Trouble Brewing** | Production-ready | 5–15 | 22 | Complete rules: official night order, nominations/executions/ties, dead vote, and every win condition; AI Storyteller coefficients calibrated against self-play baselines |
| **Sects & Violets** | Experimental | 5–15 | 25 | Madness judging and script-specific hooks; the AI Storyteller handles setup strength and live game-state estimation, with coefficients mainly from self-play pending real-game calibration |
| **Bad Moon Rising** | Experimental | 5–15 | 25 | Feigned death, revival, and public-claim mechanics with a dedicated win-rate model; AI Storyteller coefficients from simulated games |

The host picks a script in the lobby. Per-script play notes:

- **Trouble Brewing**: follows the official rules; Recluse/Spy register per official rules each time, and every win condition (Saint, Mayor, Virgin, Slayer, Scarlet Woman, Imp self-kill succession, etc.) is implemented. Per-character play tips: [玩法指南 (Play guide)](docs/玩法指南.md).
- **Sects & Violets**: madness is judged by the AI Storyteller from public words and actions; the Artist's free-form questions are translated by the LLM into rule-judgeable ones and Savant statements are proposed by the LLM, with truth and legality judged by the rules engine (without an LLM, Artist/Savant use structured flows).
- **Bad Moon Rising**: the Godfather adds or removes an Outsider, with Townsfolk adjusted accordingly; a human Storyteller confirming a non-standard setup sees a notice, and such games don't feed calibration. During discussion, a living player can tap a dead seat on the circle to nominate — even if someone was already executed, watch whether they were dead then and later revived. Public claims go below the table, one counted claim per player per day; structured claims are always available, and free text is also accepted when there is a human Storyteller or the server's LLM adjudicates. After learning of a death, the Moonchild has 30 seconds to publicly choose another living player; on timeout the system chooses, and only the choice is announced. A human Storyteller can select the Tinker and click "Tinker dies", and can preset the Pacifist to be left to the AI, protect good players, or resolve normally.

### AI Storyteller

Judges the game only from data the system holds: the Grimoire truth, every piece of information the system sent, and public events (deaths, executions, vote counts, Slayer shots, Virgin). It does not read private chats (those happen offline) and ignores public identity claims.

- **Setup & seating**: Trouble Brewing picks a setup by player count and character strength, then assigns identities by human/AI distribution, player history, and identity rotation (official random seating is also available); Sects & Violets picks by player count, opening strength, game target, and demon diversity, with seating that likewise favours human engagement and rotation.
- **Night information**: wherever the rules leave discretion to the Storyteller, it enumerates every legal option, estimates the good team's win rate after each, samples with target weighting, and keeps a floor of randomness so it can't be reverse-engineered. False information for drunk/poisoned players avoids obvious contradiction with public facts, and the whole room stays consistent with one "cover world". Healthy, sober players always receive true information.
- **Human-like trade-offs**: win rate still leads, but the AI also weighs suspense, naturalness, consistency, player engagement, and pacing: static false information tends to keep one fictional world, the same player isn't toyed with repeatedly, a manipulated information role occasionally gets true information, near-useless repeat drunk/poison is avoided, rubber-banding eases near the endgame, and breaking madness carries deterrence.
- **Styles**: balanced / beginner-friendly / hard challenge / pure random, with three intervention levels. Trouble Brewing self-play results: [docs/baseline/tb-v3.md](docs/baseline/tb-v3.md).
- **Human Storyteller**: the AI suggests, the human decides — one-click confirm or per-seat adjust at setup; at night the main button/Enter adopts a suggestion, or rewrite each item in the console. Every recommendation carries an explainable badge (close to target, keeps suspense, stays consistent, gives a player a breather, upholds rule deterrence, etc.); Grimoire tools can send private information, announce deaths/revivals, set poisoning, change identities, and rule on wins.
- **LLM (optional, server-side)**: second opinions for the human Storyteller; adjudication between close win-rate options when there is none; dawn narration and end-game storytelling. In Sects & Violets it also translates the Artist's free-form questions into rule-judgeable ones and proposes Savant statements (truth and legality are judged by the rules engine). Prompts contain seat numbers only; daily caps and room unlock codes guard costs. Compatible with DeepSeek / Qwen / Moonshot / Zhipu / OpenAI.
- **Real-data loop**: every game is recorded automatically (anonymous, qualifying games only), plus the end-game survey; the `calibrate` script calibrates the model with real games and community experience.

## Deployment

See [docs/部署与API.md (Deployment & API)](docs/部署与API.md) (reverse proxy, HTTPS, rate limiting, admin endpoints, LLM cost guards, HTTP API). Shortest path:

```bash
# Run directly (add TRUST_PROXY=1 behind Nginx / Caddy)
# Admin endpoints are off by default. To enable them, provide a random ADMIN_PASSWORD of at least 32 characters via environment variable first.
DATA_DIR=/var/lib/midnight-town node server.mjs

# Docker (data in /data — mount a persistent volume; image runs as non-root with a /health healthcheck)
docker build -t midnight-town .
docker run -d --name midnight-town -p 3000:3000 -v midnight-data:/data --env-file .env midnight-town
```

After going live, run `TARGET_URL=https://your-domain ADMIN_PASSWORD=... npm run smoke` to walk the real flow end to end (Node 22+).

## Testing & development

```bash
npm test               # all unit & integration tests (rules, anti-leak, Storyteller, crypto & cloud bridge, server & LLM orchestration, deployment config, all golden scenarios, independent legality checker)
npm run check          # = single-file freshness + npm test; run this before committing (CI runs the same two steps)
npm run build          # generate the two single-file HTML builds from dist/ and shared modules (never hand-edit the single-file builds; npm run build:check only verifies)
npm run golden         # golden checks, Trouble Brewing by default; add -- --edition snv for Sects & Violets
node scripts/golden.mjs check --edition bmr  # Bad Moon Rising's 13 scenarios; add --bundle to verify the single-file build
node scripts/baseline.mjs --edition bmr --sizes 5,7,10,13,15 --calibrate 0
npm run e2e            # five modes; needs Node 22+ and Chrome/Edge (CHROME_PATH overrides)
npm run simulate       # self-play: good-team win rates by style and player count (--seed reproducible, per-game pairing)
npm run calibrate      # calibration: --sim self-play / --records real records / --csv offline history
npm run baseline       # baseline reports: seeded self-play with per-game results; --compare old-report.json for paired comparison; --perf times a single ruling
npm run coverage       # test coverage
```

After changing frontend-loaded modules (`core/` `rules/` `ai/` `editions/`, the root facade modules, `dist/`), you must run `npm run build`, or the single-file check and the single-file subset of golden checks will fail. More conventions (globally unique top-level names, byte-identical Trouble Brewing views, golden re-recording flow, etc.): [CONTRIBUTING.md](CONTRIBUTING.md).

## Project layout

```
server.mjs            HTTP/SSE server: rooms, persistence, rate limiting, admin endpoints, cloud bridge (server-only)
llm.mjs               LLM integration (OpenAI-compatible API, server-only; keys never reach the browser)
records.mjs           Game-record reading & aggregation (server-only)
cloud.mjs             Cross-network cloud sync: encrypted commands, signed snapshots, MQTT (shared browser/server)
core.mjs knowledge.mjs storyteller.mjs engine.mjs
                      Facade modules: forwarding only, export names unchanged
core/                 Random sources, clock, text utilities
rules/                Rules engine: rooms, seats, night, day, wins, view filtering, logs & interlude markers
ai/                   AI Storyteller: possible worlds, public beliefs, win-rate model, discretion scoring, setup
editions/tb/          Trouble Brewing: characters, night order, information, evidence registration, play-guide data
editions/bmr/         Bad Moon Rising (experimental): feigned death, revival, public claims, dedicated win-rate model
editions/snv/         Sects & Violets (experimental): as above, plus madness judging and script-specific hooks
dist/                 Frontend (index.html, app.js, style.css); site root in server mode
index.html, 午夜镇-血染钟楼-跨网联机单文件版.html
                      Single-file builds generated by scripts/build.mjs (identical; never hand-edit)
scripts/              Build, golden checks, self-play, calibration, baselines, e2e, go-live smoke; lib/ holds shared drivers & the independent legality checker
test/                 node:test tests; golden/ holds recorded golden checks & UI-text snapshots
docs/                 Technical reports, deployment & API, play guide, data & calibration notes; baseline/ holds current baseline reports
.data/                Runtime data (default DATA_DIR; not in repo or image)
```

## Version history

| Version | Date | Highlights |
|---|---|---|
| [3.0.0](https://github.com/Keitourkiki/midnight-town-clocktower/releases/tag/v3.0.0) | 2026-12-14 | Third script Bad Moon Rising (25 characters): rules engine, AI Storyteller, 13 golden scenarios & formal baseline; fixed the golden checks' timezone dependency |
| [2.1.0](https://github.com/Keitourkiki/midnight-town-clocktower/releases/tag/v2.1.0) | 2026-12-12 | Sects & Violets multi-objective AI Storyteller deepening, LLM tasks, refit on corrected win labels (P5 baseline); server & cloud-bridge hardening (security hotfixes, anti-leak, resource reclamation, deployment self-checks) |
| [2.0.0](https://github.com/Keitourkiki/midnight-town-clocktower/releases/tag/v2.0.0) | 2026-12-10 | Measurement infrastructure (seeded random streams, golden checks, independent checker, paired comparison), modular refactor, Trouble Brewing algorithm v2, Sects & Violets rules engine & first AI Storyteller |
| 1.0.0 | 2026-12-06 | Trouble Brewing's 22 characters, multiplayer rooms, AI Storyteller, single-file build & cross-network cloud sync (tag `v1.0`) |

Full record: [CHANGELOG.md](CHANGELOG.md) (in Chinese).

## Documentation

| Document | Contents |
|---|---|
| [docs/AI说书人技术论文.md](docs/AI说书人技术论文.md) | Phase 1 technical report (originally embedded at the top of the Chinese README; content unchanged) |
| [docs/AI说书人技术论文-v2.md](docs/AI说书人技术论文-v2.md) | Phase 2 technical report: measurement infrastructure, structural refactor, Trouble Brewing algorithm v2, Sects & Violets rules & AI Storyteller; §12 gives final metrics & acceptance results |
| [Phase 3 technical report](docs/AI说书人技术论文-v3.md) | Bad Moon Rising rule conventions, inference model, calibration process & acceptance data |
| [docs/部署与API.md](docs/部署与API.md) | Deploying to a personal site, security settings, LLM integration & cost guards, HTTP API |
| [docs/玩法指南.md](docs/玩法指南.md) | Rules & per-character play tips (generated by `scripts/guide.mjs`) |
| [docs/社区经验与真实数据.md](docs/社区经验与真实数据.md) | Community experience & real data, survey notes, calibration commands & required game counts |
| [docs/baseline/](docs/baseline/) | Current reports: Trouble Brewing `tb-v3`, Sects & Violets `snv-p5`, [Bad Moon Rising `bmr-v1`](docs/baseline/bmr-v1.md) — win rates, prediction deviation, legality checks, single-ruling latency. Compare per-game with `--compare` |
| [CHANGELOG.md](CHANGELOG.md) | Version change record |
| [.env.example](.env.example) | All environment variables |

## Disclaimer & license

- **Unofficial project**: this is an unofficial fan and technical-research project for *Blood on the Clocktower*, with no affiliation or cooperation with The Pandemonium Institute or its official team. The name, rules, and related trademarks of *Blood on the Clocktower* belong to their respective owners. This project is for learning, research, and offline/friends entertainment only, and must not be used commercially.
- **License**: the code is open-sourced under the [MIT License](LICENSE).
