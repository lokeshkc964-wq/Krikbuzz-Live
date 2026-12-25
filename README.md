# Krikbuzz Live
A mobile-first, real-time cricket match centre for the India AI Open Full Stack Developer Round 2. A pair of fictional teams plays an endlessly looping T20 demo, with every delivery recorded and pushed to connected fans.

[Live match](https://krikbuzz-live-wrd0.onrender.com) · [Architecture](ARCHITECTURE.md)

## Try the demo

1. Open the [live match](https://krikbuzz-live-wrd0.onrender.com) in two windows. Compare the sequence number above the commentary in both windows. The free Render instance can take about a minute to wake after inactivity.
2. Use **Analytics** to inspect a played over. In **Ask the match**, try “Who is the top scorer?” and then “What is the stadium attendance?” The second question should be refused because the simulation has no attendance data.
3. Create a fan account to predict the next over and chat. After the over, check the leaderboard.
4. To test recovery, take one window offline for several deliveries and reconnect. Use **Review recovered deliveries** to inspect the missed sequence numbers.

Keyboard users can Tab to a section button and press Enter to move focus to that section. Escape closes the sign-in and delivery history dialogs. The feed preserves unchanged delivery rows when new balls arrive.

## Test logins

**Guest.** Open the live link in a private window. Scores, commentary, the leaderboard and Ask the match are available without an account.

**Fan.** Choose **Sign in → New fan? Create account**. Enter a name (1–50 characters), a unique test email and a new password (8–128 characters). For example, replace the digits in `fan-482901@example.com` with your own random suffix. Registration signs you in. Sign out and sign back in with the same email and password to verify login. Try a prediction in **Fan zone**. Use a fictional display name because other fans can see it.

**Admin (local test only).** In a fresh local checkout, leave `DATABASE_URL` blank, use local SQLite and set `ADMIN_EMAIL` to `admin@example.com` and `ADMIN_PASSWORD` to a unique random password of at least 12 characters in an untracked `.env`. Restart with `npm start`. The server provisions the admin on startup. Use a dedicated address because this can promote an existing user with the same email.

To verify roles locally, send the email and password as JSON to `POST /api/auth/login`. Use the returned token in `Authorization: Bearer <token>` on `POST /api/matches/demo/simulate` with body `{}`. An admin can advance the local match. A fan receives HTTP 403. Keep passwords and tokens private.

## Feature status

| Brief | Current behavior | How to check |
| --- | --- | --- |
| M1 · Accounts | Fans register and sign in. The server checks roles. | Follow the test logins above. |
| M2 · Live feed | Each delivery has a sequence number. Extras and legal balls are tracked separately. | Compare a wide with the overs counter. The simulator targets 2.5 seconds per delivery while the host is awake. |
| M3 · Realtime | WebSockets replay missed balls before switching to live updates. | Run the [50-client check](#test-the-deployed-service). Latency depends on the host and network. |
| M4 · Predictions | One pick per fan per over. The first delivery locks the over. | Verify the points on the live leaderboard after the over ends. |
| M5 · Chat | Five attempts per fan per ten seconds. Blocked messages return HTTP 422. | Local tests cover rate limits and abuse. If the model is unavailable, only the local filter runs. |
| M6 · AI | Each ball gets a factual line. Model choices can be reused. Unsupported questions are refused. | Inspect the delivery source and try the two demo questions above. |
| M7 · Usability | Mobile layout, keyboard focus, named dialogs and status messages. | Test Tab, Enter and Escape. Browser accessibility checks do not establish compatibility with every screen reader. |
| G1 · Redis | Two-instance delivery verified in GitHub Actions. Live Redis publisher connected successfully on Render. | See the Redis demo below. |
| G2 · Highlights | Three computed facts per completed innings. Optional AI ordering requires a connected fan and available quota. | Check **Innings highlights** after an innings ends. |
| Bonus · Wickets | Web Push with VAPID when configured. Otherwise alerts require a connected background tab. | Follow the device test below. Closed-tab delivery observed on Windows with Chrome. |
| Bonus · Offline | The PWA retains the last saved scorecard. | Load online, wait for a score, then go offline and reload. |
| Bonus · Voice | Speech input uses browser recognition when supported. | Allow microphone access and use **Speak your question**. Typed input remains available. |

## AI usage log

| Where AI helped | What was checked |
| --- | --- |
| ChatGPT and Codex assisted with implementation, debugging, tests and documentation for replay, storage, quota handling and accessibility. | All 22 automated tests passed in GitHub Actions (21 application tests and 1 Redis integration test). Browser checks covered keyboard navigation and a hosted test measured 50 clients. The results below describe a sample. |
| Groq with `openai/gpt-oss-20b` selected commentary wording. | The server accepts only an exact candidate. It reuses the choice with the current batter and ball facts. Live history showed both fresh and cached choices. |
| Model calls support question refusal, chat moderation and ordering innings highlights. | Match data supplies all numbers. Tests cover unsupported questions and blocked chat. A correct answer or three highlights alone cannot confirm a provider call. Check server logs for that request. |

Scoring, role checks, prediction points and replay order are calculated by application code. If the provider is rate limited, live scoring continues.

## Run locally
Use Node.js 24 or newer. From the repository root, run

```sh
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000). The default setup uses local SQLite and works without an AI key. To configure an admin or external AI, stop the server, copy `.env.example` to `.env`, fill in the relevant variables and restart with `npm start`. The start script loads `.env` when present.

For hosted operation set DATABASE_URL to your PostgreSQL URI, REQUIRE_POSTGRES=1 and DATABASE_CA to the provider certificate if required. Configure these on the host. Check for "Storage: PostgreSQL" in startup logs. Keep the same database and signing secret across deployments. Never run two simulators against one database.

Never commit your .env file or database. Admin accounts can only be provisioned through environment variables. Use a unique admin password of at least 12 characters.

## Architecture
- Browser: responsive HTML/CSS/JavaScript; live updates through native WebSocket; offline app shell and last saved scorecard.
- Node.js HTTP API and native RFC6455 WebSocket hub: exact public paths plus useful additional read endpoints.
- PostgreSQL or local SQLite WAL: users, match state, delivery log (monotonically increasing seq), predictions, chat, and innings summaries.
- Simulator: creates one delivery every 2.5 seconds, continuously; wides/no-balls add a run but not a legal delivery. New matches keep global sequence increasing.
- Grounded AI: optional OpenAI-compatible LLM selects from server-generated factual commentary, match-data answers and summary facts, or refuses unsupported questions; moderation uses a local blocklist plus LLM classification when configured. The ball event is committed and broadcast before AI completes.

Data flow: simulator → database transaction → live WebSocket broadcast → background commentary → commentary update. On reconnect, stream all missing deliveries in sequence, then subscribe to live messages. The same database transaction settles completed-over predictions and persists the score.

## API contract

| Method | Path | Input / output |
| --- | --- | --- |
| GET | /api/health | `{"status":"ok"}` |
| POST | /api/auth/signup | email, password, name → token, user |
| POST | /api/auth/login | email, password → token, user |
| GET | /api/matches | matches array in an object (always includes demo) |
| GET | /api/matches/demo/balls?since=0 | balls array, strictly ordered after since |
| WS | /ws?matchId=demo&since=0 | ball events with type, seq, scores and state |
| GET | /api/matches/demo/history | Newest first, up to 40 deliveries. Filter by cycle, innings, over, from, to and before. Use the oldest returned seq as before for the next page. |
| POST | /api/matches/demo/predictions | Bearer token; innings, over, bucket |
| GET | /api/matches/demo/leaderboard | leaderboard array |
| POST | /api/matches/demo/chat | Bearer token; text |
| POST | /api/matches/demo/ask | question → answer |
| POST | /api/matches/demo/simulate | admin Bearer token; optional forced delivery for deterministic testing |

Over numbers are 1-based. Prediction targets are the upcoming over in the current innings; they close on the first delivery, even if it is a wide. One prediction per user/cycle/innings/over. Correct bucket gets 10 points, nearest bucket gets 3, otherwise 0. For an innings ending mid-over, the partial over is settled using its actual runs. Prediction points are scoped to a demo match cycle.

Other read endpoints: /api/matches/demo, /api/matches/demo/chat, /api/matches/demo/summaries.

WebSocket events besides ball: commentary (with seq and source), leaderboard, chat, summary. Consumers should inspect the type field. Add `&report=1` to the WebSocket URL to receive a caught-up event with since and through after replay. Review recovered deliveries shows that interval. Select any played over in Analytics to open its history.

## Wicket alerts

Use HTTPS or localhost. Install dependencies including `web-push` 4. Set a matching `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` on the server. Keep the private key out of Git and use a stable pair across deployments. Set `VAPID_SUBJECT` to a public contact URL or mailto URI. The default is the repository URL. Look for `Wicket push enabled` at startup. The public config endpoint returns only the public key.

1. Sign in on a supported browser and choose **Wicket alerts**. Allow notifications. If an older tab-only preference is active, switch it off first.
2. Confirm **Push alerts on**. Close the site tab, keep the browser running and wait for a wicket while the simulator is active. Click the notification to return to the match.
3. Click **Push alerts on** to opt out. This is a device preference. Signing out alone does not switch it off. On shared devices, disable alerts before leaving.

Browser or OS policies can delay or suppress delivery. **Tab alerts on** indicates the connected-page fallback. Automated tests simulate notification delivery. Live wicket push delivery was observed on Windows with Chrome.

## Real LLM setup
Provide a provider's **chat-completions endpoint** in LLM_URL, an allowed model in LLM_MODEL and private key in LLM_API_KEY. These are server-only. The app sends a standard chat-completions request with Authorization: Bearer and messages.
- Without working credentials, deterministic match-data fallback keeps scoring and chat usable. The fallback is not claimed as an LLM.
- Commentary selects an exact grounded sentence; Q&A uses server rules to choose a stored fact. For selected questions the model can veto an answer by returning REFUSE. Numeric facts are calculated on the server, so generated prose cannot fabricate scores.
- A 5-second timeout and an eight-request concurrency cap prevent external AI calls from blocking ball broadcasts.
- Use an endpoint supporting max_completion_tokens and low reasoning effort. The previously tested configuration used Groq with openai/gpt-oss-20b. Keep credentials server-side. When enabled, chat messages for moderation and match questions may be sent to that provider.
- One server shares a rolling budget of eight external requests per minute and 90 per day. Background tasks can only start while fewer than four calls have occurred in the last minute. This leaves room for questions and chat. Other applications and provider token limits can still trigger throttling.
- Each rolling day the local database allows up to 12 commentary requests, 6 highlights requests, 36 questions and 36 moderation requests. Provider limits may differ. A 429 pauses calls for at least 15 minutes. During fallback, moderation relies on a limited local word filter.
- Repeated delivery types use the stored style with current data (llm-cache). For an unseen type, local-bigram commentary is sent immediately and the model can select a factual line (llm) within budget. Set COMMENTARY_DAILY_LIMIT=0 to disable both external and cached commentary. At innings end, the server calculates three highlights. When a fan is connected, the model can reorder them within budget. Otherwise the server uses the default order. Some common questions use direct answers, including live run rate and chase figures in the browser.
- **Live check** — With credentials configured, use Speak your question in a supported browser on localhost or HTTPS. Allow microphone access and ask “How many wickets have fallen?” Compare the answer to the scoreboard at that delivery. Look for `AI response received ask` in the terminal to confirm a provider response. A correct answer alone can come from fallback. If access is denied or speech is unsupported, use typed input. The startup label only indicates configuration.

## Verification
```sh
npm test
```
The consolidated suite runs against this release in temporary databases. The AI cache and 429 checks use a local mock provider. The voice check simulates a recognition result and an error. Neither requires a key or microphone. The contract suite verifies health, signup/login, role protection, scoring with wides, exact/adjacent prediction scores, locking, duplicate prevention, chat abuse/rate limits, grounded answers, reconnect ordering, storage restart, innings transitions, and the automatic simulator. It also verifies quota sharing across restarts and checks recent and older replay paths. It opens 50 real WebSocket clients and asserts delivery to all within one second. The suite also checks replay across old and compact delivery records after a restart.

### Test the deployed service

Run the [read-only live check](check-live.mjs) against your own deployment.

```sh
node check-live.mjs https://krikbuzz-live-wrd0.onrender.com
```

It measures six deliveries across 50 WebSocket clients, checks the order of all 300 messages, then reconnects one client to verify replay before live updates resume. The timing range accounts for clock uncertainty. A single run measures one network route and time window.

On 24 December 2026, the public demo at commit `3537a82` delivered all 300 messages in order. The estimated worst delay was 688–945 ms. The reconnecting client replayed three balls and resumed live updates.

## Deploy

The demo runs on Render with Supabase PostgreSQL. Set the health check path to `/api/health`. It checks HTTP responsiveness. To check scoring, confirm that `seq` advances across two requests to `/api/matches` several seconds apart. Free hosting can sleep, which pauses the simulator.

Use one Node.js instance with HTTPS and WebSocket upgrades. For continuous simulation choose always-on hosting. Use PostgreSQL for persistence or mount a persistent volume at DATA_DIR when running SQLite. The Docker example mounts a volume for SQLite.

```sh
docker build -t krikbuzz-live .
docker run --env-file .env -e DATA_DIR=/app/data -e PORT=3000 -p 3000:3000 -v krikbuzz-data:/app/data krikbuzz-live
```

Keep exactly one primary simulator. Provision disk for the retained delivery history and monitor storage growth. Avoid a host which sleeps or clears local data. Test the public URL and /api/health, then run a network-side 50-client check. Keep the project running until the contest's required retention date.

## Two-instance Redis demo (G1)

Run `docker compose -f compose.redis.yaml up --build` with Docker Compose. This local setup uses an isolated SQLite volume, local commentary and no production credentials. Open http://localhost:3000 and http://localhost:3001 and compare the live sequence. Allow a few seconds for the first heartbeat. Stop with `docker compose -f compose.redis.yaml down`.

With Node 24+, run `npm ci` and `npm test` for standalone coverage. With the local broker running, run `npm run test:redis` separately. It starts two temporary servers with a unique channel and disposable database, checks 25 sockets per instance, chat, replay and loss of the primary. It accepts TEST_REDIS_URL on 127.0.0.1 only and defaults to redis://127.0.0.1:6379.

For a manual setup set REDIS_URL and the same unique REDIS_CHANNEL on both instances. Run `node server-mobile.mjs` on the primary and `node redis-hub.mjs` on the secondary with PRIMARY_URL pointing directly at the primary and a separate PORT. The secondary needs no database, VAPID or AI secrets. Use a private broker, TLS for external connections and a trusted primary. Route WebSocket upgrades to healthy instances. The secondary forwards app and API requests to the primary. Leave REDIS_URL unset on a standalone deployment.

### Production verification - 25 December 2026

- Primary deployment: https://krikbuzz-live-wrd0.onrender.com
- Secondary Redis gateway: https://krikbuzz-hub.onrender.com
- Core automated tests: 21/21 passed.
- Redis integration test and GitHub Actions: passed.
- Production WebSocket checks: 5, 10, 25 and 50 concurrent clients passed with zero reported errors.
- Both deployed services passed health checks.
- Cross-instance verification: both servers received eight deliveries with identical sequence numbers and zero errors during a 20-second test.
- The secondary gateway was temporarily suspended after verification to conserve free hosting hours.
- Primary server health was verified again after suspension.
- Large-scale capacity and uninterrupted availability are not guaranteed by these tests.

## Scope and limitations

- The server stores new deliveries in a compact format and reconstructs earlier scorecards during replay. See [storage and replay details](ARCHITECTURE.md). Back up the database before changing storage formats.
- The simulator runs on one instance. Optional Redis gateways scale WebSocket delivery. The primary remains a single point of failure.
- A previously loaded scorecard is available offline. Voice input needs browser support and microphone permission. Web Push requires permission, a supported browser and an awake match simulator. The tab-only fallback stops when you close the page.
- The commentary source field identifies local generation, a cached model choice or a fresh model choice. An external request is not made for every ball.

## Three-line project description

Krikbuzz Live streams a simulated T20 match to multiple fans and replays missed deliveries after reconnects.  
Fans explore interactive over charts, ask questions by voice or text, chat and predict the next over.  
Node.js and PostgreSQL store match history. Redis Pub/Sub supports cross-instance delivery, ordered replay and publisher loss detection.


### Hosting status update - 25 December 2026

- The secondary Redis gateway has been resumed.
- Primary and secondary health endpoints both returned status ok.
- Both services are enabled on Render.
- Free hosting limits and cold starts may affect availability.
