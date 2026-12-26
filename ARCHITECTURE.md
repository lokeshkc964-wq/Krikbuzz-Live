# Krikbuzz Live architecture

## System diagram

![Krikbuzz Live system architecture](docs/Krikbuzz-System.png)

<details>
<summary>View Mermaid source</summary>

```text
flowchart TD
    Fan["Mobile or desktop browser"] -->|HTTP requests| API["Node.js API"]
    Fan -->|Last sequence on reconnect| Hub["WebSocket hub"]
    Timer["Demo simulator"] --> Writer["Score and settle predictions"]
    API -->|Admin simulation| Writer
    API -->|Accounts, chat and predictions| DB[("PostgreSQL or local SQLite")]
    Writer -->|Commit delivery and state| DB
    Writer -->|After commit| Hub
    DB -->|Replay missing deliveries| Hub
    Hub -->|Replay then live events| Fan
    Writer -->|Background task| AI["Commentary and highlights"]
    AI -->|Approved text| DB
    AI -->|Commentary updates and summaries| Hub
    AI -->|Within quota| Model["External language model"]
    API -->|Moderation and selected questions| Model
```

</details>

The simulator, API, writer and hub share one process. The browser never receives database credentials or the model key. A delivery can reach fans before the model responds.

## Data model

![Krikbuzz Live database tables and relationships](docs/Krikbuzz-Data-Model.png)

<details>
<summary>View Mermaid source</summary>

```text
erDiagram
    users ||--o{ wicket_devices : registers
    wicket_devices {
        text endpoint PK
        text user_id FK
        text auth_key
        text device_key
    }
    users ||--o{ predictions : makes
    users ||--o{ chat : sends
    users {
        text id PK
        text email UK
        text name
        text hash
        text role
    }
    predictions {
        text user_id PK, FK
        int cycle PK
        int innings PK
        int over PK
        text bucket
        int points
    }
    chat {
        int id PK
        text user_id FK
        text name
        text text
        bigint created
    }
    balls {
        int seq PK
        text body
        text commentary
    }
    summaries {
        int cycle PK
        int innings PK
        text body
    }
    settings {
        text key PK
        text value
    }
    model_calls {
        bigint at
    }
```

</details>

The diagram shows the enforced foreign keys. The remaining links use match identifiers in code. A cycle is one game in the looping demo. The delivery JSON contains the cycle, innings and over. These identify the predictions to settle. A summary covers one cycle and innings. Chat belongs to the single demo stream and is retained across cycles.

The four prediction key fields together prevent duplicate picks. Points remain null until settlement. The leaderboard aggregates these points per fan for the current cycle. The settings table holds the latest match state, saved wording choices and other runtime settings. The model_calls table records commentary request times in milliseconds for the rolling budget.

## Design trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Single writer and in-process hub | One order for scoring and replay | A restart interrupts sockets. Scaling requires coordination across instances. |
| Compact deliveries and a recent in-memory buffer | Less storage and faster short reconnects | Older replay can require rebuilding state from earlier deliveries. |
| Constrained AI choices and local fallback | Scores stay factual and independent of model latency | Wording can repeat. Local moderation can miss unfamiliar abuse. |

## One match, one authoritative writer

The mobile browser loads HTML, CSS and JavaScript from the same Node.js service that handles HTTP and WebSockets. The match ID is demo. A cycle identifies one game within the repeating simulation. A single process schedules a delivery every 2.5 seconds. A pending flag prevents overlapping timer ticks. A sleeping host or slow database can delay the next ball.

The server serializes writes through storage.mjs. PostgreSQL holds hosted data and SQLite supports local development. A transaction records the delivery, new match state and completed-over points before publication. Every delivery increments seq, including wides and no-balls. Only legal deliveries advance overs. Run rate equals six times total runs divided by legal balls, with zero used before the first legal ball.

## Compact delivery history

The settings table holds the latest full state. Each new balls row retains seq as its primary key, commentary as a separate column and indexed cycle, innings and over in its JSON body. The body also stores the commentary source and a versioned v1 array containing ball number, runs, outcome, batter, timestamp, total, wickets, legal balls and server clock offset. Existing full records remain readable without rewriting or deleting them.

To replay a partial match, the reader starts at the beginning of the first relevant cycle and applies earlier outcomes to a temporary scorecard. It uses the same scoring logic as the live simulator without awarding points, writing state or triggering AI. Replaying a new cycle resets that temporary scorecard. HTTP history after a sequence streams in pages of 128 records, with a fixed ending sequence for each request.

Back up before rollout. Run a single writer. After compact rows are written, older releases cannot interpret them. Keep a compatible reader when rolling back unrelated features. Monitor the size of the table and indexes over time. Compression reduces growth and does not impose a storage ceiling.

## Live updates and recovery

A client subscribes to /ws?matchId=demo&since=N using the last sequence it has processed. The server holds the latest 64 committed ball frames in memory, loading them from storage on startup. It reuses these frames for short gaps. Older history comes from ordered database pages of up to 100 deliveries. Clients waiting for the same page share a pending read. Each socket waits independently for backpressure to clear. The server checks for newer rows before registering a socket for live events. The final check and registration occur without an asynchronous yield. The HTTP balls endpoint also supports since. New cycles keep sequence numbers increasing.

The service worker caches static files. Local storage keeps a snapshot of the scorecard and recent feed. An offline screen can show stale information until connectivity returns.

## Users, predictions and chat

Passwords use scrypt with a random salt. Signup creates fans. Admin credentials come from the environment. The server verifies the bearer token and checks the stored role before simulation. Prediction uniqueness uses user, cycle, innings and over. The first delivery closes that over. Scoring awards 10 for the correct bucket, 3 for a neighboring bucket and 0 otherwise.

Chat accepts five attempts per user per rolling ten seconds. This limiter is in process memory. Local filters run before model classification. A block returns 422 before insertion or broadcast. When a model call is unavailable, the local filter alone decides. It can miss unfamiliar insults or flag innocent phrases.

## AI and factual accuracy

An approved wording index for the event type is reused before making a new provider request. When no style exists, a local model supplies the immediate line. The server broadcasts the ball before requesting external commentary. Only an exact match to a supplied sentence is accepted. The settings table stores the approved sentence index by event type. Reusing that index renders a fresh sentence with the current batter and runs. A cached selection is not a fresh provider response.

The question API recognizes supported whole questions. It computes statistics from the match snapshot and stored deliveries. For questions sent to the model, the model may refuse but cannot substitute a different statistic or supply numeric text. Unrecognized wording gets a refusal. Some valid paraphrases may therefore be refused. Innings summaries use three calculated highlights with optional model ordering.

## Request limits

A single writer restores usage timestamps at startup and serializes reservations. The last 60 seconds can contain up to eight calls. Commentary and summaries stop requesting external calls after four total calls in that window. Questions and chat can still use the remaining slots. A rolling 24-hour cap of 90 calls also applies. Failed attempts count. Provider limits on tokens and usage by other clients are independent.

## Wicket delivery

When Web Push is configured, the server creates the wicket_devices table. Treat subscription endpoints and device keys as private. Signed-in fans can register up to five devices each. The browser can remove its own endpoint with its subscription auth value even after logout. After a wicket is committed and broadcast, a background task sends encrypted notifications to supported push providers. Each wicket uses up to five concurrent sends and a 60-second message lifetime. Responses 404 and 410 remove stale registrations. Delivery is best effort. There is no persistent retry queue.

## Scaling and operations

The primary runs one simulator and owns all state changes, moderation limits, predictions, AI calls and push delivery. It sends committed events to local sockets first, then publishes asynchronously on the configured Redis channel. The secondary has its own socket set and subscribes before accepting connections. Only HTTP requests and bounded replay reads go to the primary. Each live broadcast uses Redis Pub/Sub.

During replay the secondary buffers up to 256 events per client and reads up to 64 deliveries per page. It drains the buffer in order and skips already replayed sequences. Sequence gaps, slow sockets, Redis reconnects and missing publisher heartbeats close affected connections so clients can resume from their last sequence. A pulse every two seconds advertises the latest committed sequence. The secondary health endpoint returns 503 after eight seconds without a pulse. Pub/Sub is ephemeral. Only deliveries have guaranteed history replay, and primary failover is manual. Test bandwidth and simultaneous reconnects before extrapolating to 100,000 fans.

Use an always-on host. Monitor database size, delivery intervals, replay latency, model quotas and errors. Run npm test on an isolated database. Check /api/health and the live 50-client test separately after deployment. A healthy HTTP response alone cannot verify timely delivery.
