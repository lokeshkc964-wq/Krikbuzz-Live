# Krikbuzz Live architecture

## One match, one authoritative writer

The mobile browser loads HTML, CSS and JavaScript from the same Node.js service that handles HTTP and WebSockets. The match ID is demo. A cycle identifies one game within the repeating simulation. A single process schedules a delivery every 2.5 seconds. A pending flag prevents overlapping timer ticks. A sleeping host or slow database can delay the next ball.

The server serializes writes through storage.mjs. PostgreSQL holds hosted data and SQLite supports local development. A transaction records the delivery, new match state and completed-over points before publication. Every delivery increments seq, including wides and no-balls. Only legal deliveries advance overs. Run rate equals six times total runs divided by legal balls, with zero used before the first legal ball.

## Live updates and recovery

A client subscribes to /ws?matchId=demo&since=N using the last sequence it has processed. The server reads rows after N in ascending batches of 100, waits for socket backpressure when necessary, and checks for newer rows before registering the socket for live events. The final check and registration occur without an asynchronous yield. The HTTP balls endpoint also supports since. New cycles keep sequence numbers increasing.

The service worker caches static files. Local storage keeps a snapshot of the scorecard and recent feed. An offline screen can show stale information until connectivity returns.

## Users, predictions and chat

Passwords use scrypt with a random salt. Signup creates fans. Admin credentials come from the environment. The server verifies the bearer token and checks the stored role before simulation. Prediction uniqueness uses user, cycle, innings and over. The first delivery closes that over. Scoring awards 10 for the correct bucket, 3 for a neighboring bucket and 0 otherwise.

Chat accepts five attempts per user per rolling ten seconds. This limiter is in process memory. Local filters run before model classification. A block returns 422 before insertion or broadcast. When a model call is unavailable, the local filter alone decides. It can miss unfamiliar insults or flag innocent phrases.

## AI and factual accuracy

A local model writes a line with every delivery. The server broadcasts the ball before requesting external commentary. Only an exact match to a supplied sentence is accepted. The settings table stores the approved sentence index by event type. Reusing that index renders a fresh sentence with the current batter and runs. A cached selection is not a fresh provider response.

The question API recognizes supported whole questions. It computes statistics from the match snapshot and stored deliveries. For questions sent to the model, the model may refuse but cannot substitute a different statistic or supply numeric text. Unrecognized wording gets a refusal. Some valid paraphrases may therefore be refused. Innings summaries use three calculated highlights with optional model ordering.

## Scaling and operations

The hub holds sockets in one process. At 100,000 fans, likely limits include outbound bandwidth, socket buffers and database reads during reconnect bursts. The current implementation has no distributed fan-out. A future design would elect one simulator, publish committed sequence numbers through Redis, and let multiple gateways replay from durable storage. Share rate limits between gateways, bound slow-client queues and reconnect with jitter. Measure latency and missed sequences before claiming capacity.

Use an always-on host. Monitor database size, delivery intervals, replay latency, model quotas and errors. Run npm test on an isolated database. Check /api/health and the live 50-client test separately after deployment. A healthy HTTP response alone cannot verify timely delivery.
