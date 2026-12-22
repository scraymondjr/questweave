# Decisions and spec interpretations

## M1 Core queue

### Data
- **cause_id is on every table**, including those whose field list in the spec omits it (parts, task_parts, leases, results, events), because the spec also says "cause_id on every row". Composite foreign keys make SQLite itself refuse cross-cause links. On `events` it is null when the refused request named no known cause.
- **Ids are integers** counted by SQLite, and times are integer milliseconds.
- **Deliverable kind, task type and branch are opaque strings.** The core never interprets them.
- **`results` has no tokens or cost yet.** Submitting does not need them; M4 (metrics) adds them.
- **Tasks have no instruction or input field**, because the spec's task table has none. A work packet is the task row plus its parts. M2 will probably need one.
- **A cause may exist without a deliverable.** Refusing such a charter is the M2 check.

### Leases
- **A lease is expired once now >= expires_at.** At exactly the deadline it is already lost.
- **Expiry is applied by the next operation, not by a timer.** Every node operation first expires all overdue leases, in the same transaction. `expireStale()` does the same on demand. Until something runs, an overdue row still reads `active`.
- **"Expired leases are reclaimed first"** means they are expired before a task is picked, as in the spec's allocation rule. Returned tasks get no special priority: the order is priority, then oldest task.
- **The clock is read after the write lock is won.** A submit that waited for the lock past its deadline is late.
- **The clock is wall time** (`Date.now`), shared by processes on one machine. If the system clock is set back, live leases last longer; an expired lease never revives.
- **A heartbeat sets the deadline to now + TTL.** There is one TTL per opened queue and no maximum total lease time.
- **A node may hold several leases**, and nothing limits how often a task is retried or stops a node re-leasing a task it released. Limits can come with allocation (M5).

### Results and refusals
- **An accepted result puts the task in state `submitted`, not done.** Only checked outcomes count, and checking is M3.
- **Node operations return refusals; create operations throw `QueueError`.** A refusal is an expected answer to a node, while a bad create is a caller mistake.
- **A submit without model, version or payload is refused, but the lease is kept** so the node can correct it. A release without a reason is treated the same way.
- **Every refused submit, heartbeat, release and task creation is logged.** Other invalid create calls only throw.
- **A refused result's payload is not kept**, only its reason, node, model and version.

### Event log
- **Every state change is logged, including heartbeats**, so lease history can be replayed from the log alone. The scripts do this as an independent check.
- **Append-only is enforced by triggers** against UPDATE, DELETE and INSERT OR REPLACE from any connection. They cannot stop someone with the file from dropping the table or triggers.

### Storage and tooling
- **WAL mode, BEGIN IMMEDIATE for every write, 5 s busy timeout.** After 5 s of waiting for the lock an operation throws `SQLITE_BUSY` and changes nothing. A partial unique index also forbids two active leases on one task.
- **No HTTP layer.** It was optional, and nothing in M1 needs it.
- **Dev dependencies are `typescript` and `@types/bun` only**, both needed by `bun run typecheck`. There are no runtime dependencies.
- **`package.json` has no name**, so the project name stays only in `src/name.ts`.
