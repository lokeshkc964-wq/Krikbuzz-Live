# Krikbuzz Live
A mobile-first, real-time cricket match centre for the India AI Open Full Stack Developer Round 2. A pair of fictional teams plays an endlessly looping T20 demo, with every delivery recorded and pushed to connected fans.

[Live match](https://krikbuzz-live-wrd0.onrender.com) · [Architecture](ARCHITECTURE.md)

## Run locally
Install Node.js 24 or newer. Install dependencies from the lockfile. PostgreSQL uses the pg driver.

```sh
npm ci
npm start
```

Open http://localhost:3000. The start script runs `server-mobile.mjs` and automatically reads a local `.env` if present. Stop with Ctrl+C. For a configured admin / AI provider, copy `.env.example` to `.env`, edit it locally, and run:

```sh
npm start
```

Local development uses SQLite in DATA_DIR by default. For hosted operation set DATABASE_URL to your PostgreSQL URI, REQUIRE_POSTGRES=1 and DATABASE_CA to the provider certificate if required. Configure these on the host. Check for "Storage: PostgreSQL" in startup logs. Keep the same database and signing secret across deployments. Never run two simulators against one database.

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

## Real LLM setup
Provide a provider's **chat-completions endpoint** in LLM_URL, an allowed model in LLM_MODEL and private key in LLM_API_KEY. These are server-only. The app sends a standard chat-completions request with Authorization: Bearer and messages.
- Without working credentials, deterministic match-data fallback keeps scoring and chat usable. The fallback is not claimed as an LLM.
- Commentary selects an exact grounded sentence; Q&A selects an exact answer key. Numeric facts are calculated on the server, so generated prose cannot fabricate scores.
- A 5-second timeout and an eight-request concurrency cap prevent external AI calls from blocking ball broadcasts.
- Use an endpoint supporting max_completion_tokens and low reasoning effort. The previously tested configuration used Groq with openai/gpt-oss-20b. Keep credentials server-side. When enabled, chat messages for moderation and match questions may be sent to that provider.
- One server shares a rolling budget of eight external requests per minute and 90 per day. Background tasks can only start while fewer than four calls have occurred in the last minute. This leaves room for questions and chat. Other applications and provider token limits can still trigger throttling.
- Each rolling day the local database allows up to 12 commentary requests, 6 highlights requests, 36 questions and 36 moderation requests. Provider limits may differ. A 429 pauses calls for at least 15 minutes. During fallback, moderation relies on a limited local word filter.
- Repeated delivery types use the stored style with current data (llm-cache). For an unseen type, local-bigram commentary is sent immediately and the model can select a factual line (llm) within budget. Set COMMENTARY_DAILY_LIMIT=0 to disable both external and cached commentary. Summaries use model ordering of three calculated facts when available. Some common questions use direct answers, including live run rate and chase figures in the browser.
- **Live check** — With credentials configured, use Speak your question in a supported browser on localhost or HTTPS. Allow microphone access and ask “How many wickets have fallen?” Compare the answer to the scoreboard at that delivery. Look for `AI response received ask` in the terminal to confirm a provider response. A correct answer alone can come from fallback. If access is denied or speech is unsupported, use typed input. The startup label only indicates configuration.

## Verification
```sh
npm test
```
The consolidated suite runs against this release in temporary databases. The AI cache and 429 checks use a local mock provider. The voice check simulates a recognition result and an error. Neither requires a key or microphone. The contract suite verifies health, signup/login, role protection, scoring with wides, exact/adjacent prediction scores, locking, duplicate prevention, chat abuse/rate limits, grounded answers, reconnect ordering, storage restart, innings transitions, and the automatic simulator. It also verifies quota sharing across restarts and checks recent and older replay paths. It opens 50 real WebSocket clients and asserts delivery to all within one second. This is a local test, not a public deployment benchmark.

## Deploy
Use an always-on Node 24 host with HTTP and WebSocket upgrades, HTTPS/WSS, a persistent writable volume at DATA_DIR, and environment-variable secrets. The Dockerfile is also provided:

```sh
docker build -t krikbuzz-live .
docker run --env-file .env -e DATA_DIR=/app/data -e PORT=3000 -p 3000:3000 -v krikbuzz-data:/app/data krikbuzz-live
```

Keep exactly one simulator and application instance. Provision disk for the retained delivery history and monitor storage growth. Avoid a host which sleeps or clears local data. Test the public URL and /api/health, then run a network-side 50-client check. Keep the project running until the contest's required retention date.

## Release checklist
- Configure a working live LLM API key and verify all AI features against the deployed host.
- Verify keyboard accessibility, mobile layout and install/offline behavior in actual browsers.
- Confirm the evaluator's exact response shape where the problem statement did not specify envelopes.
- Run a live-link 50-client latency/replay test. Set up monitored always-on deployment.
- Verify the public repository, docs and live URL before submission. Keep the service available through 31 January.
- Multi-instance Redis fan-out and true background Web Push are not implemented in this version. The optional wicket alert only works while a page is connected; offline scorecard caching and browser-supported voice input are included but require device testing.

## Three-line project description

Krikbuzz Live streams a simulated T20 match to multiple fans and replays missed deliveries after reconnects.  
Fans explore interactive over charts, ask questions by voice or text, chat and predict the next over.  
Node.js and PostgreSQL store match history. Next I would scale WebSocket delivery with Redis and test reconnect spikes.

## Interview walkthrough
1. Demonstrate live score changes in two windows.
2. Disconnect one window and show sequence-based catch-up.
3. Explain why legal-ball counting is separate from delivery sequence.
4. Demonstrate duplicate prediction rejection and over settlement.
5. Show fan/admin role enforcement and blocked abusive chat.
6. Ask the match for a top scorer and an unsupported question.
7. Explain how AI is decoupled from the live feed.
8. Run the test suite and describe the difference between local and hosted performance.
