# M1 evidence

Written by `bun run matrix:m1`; do not edit by hand.

Run 2026-12-22T05:57:04.018Z on Bun 1.4.4, linux, 8 CPUs: **39 passed, 0 failed, 6 not applicable**.

| Scenario | in-memory DB, nodes share one connection | file DB, one connection per node, one process | file DB, one OS process per node |
|---|---|---|---|
| Task naming no valid part is rejected (`no-part`) | **PASS** 5/5 bad tasks rejected and logged | **PASS** 5/5 bad tasks rejected and logged | **PASS** 5/5 bad tasks rejected and logged |
| 2 nodes race for one task (`race-2`) | **PASS** 3000 rounds, 0 double leases (claims back to back, not parallel) | **PASS** 3000 rounds, 0 double leases (claims back to back, not parallel) | **PASS** 3000 rounds, 0 double leases, all claims in flight at once in 2971 |
| 8 nodes race for one task (`race-8`) | **PASS** 1000 rounds, 0 double leases (claims back to back, not parallel) | **PASS** 1000 rounds, 0 double leases (claims back to back, not parallel) | **PASS** 1000 rounds, 0 double leases, all claims in flight at once in 940 |
| Control: a broken claim is caught (`race-control`) | **n/a** one thread cannot interrupt a synchronous claim | **n/a** one thread cannot interrupt a synchronous claim | **PASS** broken claim caught: 997/1000 double claims |
| Lease expires exactly at its TTL (`expiry`) | **PASS** active at TTL-1 ms, expired and re-leased at TTL | **PASS** active at TTL-1 ms, expired and re-leased at TTL | **PASS** active at TTL-1 ms, expired and re-leased at TTL |
| Holder vanishes, task returns (`vanish`) | **PASS** 25/25 recovered on the real clock (went silent) | **PASS** 25/25 recovered on the real clock (went silent) | **PASS** 25/25 recovered on the real clock (killed with SIGKILL) |
| Heartbeat keeps the lease (`heartbeat`) | **PASS** kept for 5x TTL by heartbeats; late heartbeat told to stop | **PASS** kept for 5x TTL by heartbeats; late heartbeat told to stop | **PASS** kept for 5x TTL by heartbeats; late heartbeat told to stop |
| Late result after expiry (`late-expired`) | **PASS** rejected and logged; task open again | **PASS** rejected and logged; task open again | **PASS** rejected and logged; task open again |
| Late result after re-lease (`late-released`) | **PASS** old holder rejected, new holder accepted, 1 result stored | **PASS** old holder rejected, new holder accepted, 1 result stored | **PASS** old holder rejected, new holder accepted, 1 result stored |
| Submit and claim collide at the deadline (`deadline-race`) | **PASS** 1000 rounds at the deadline, never both | **PASS** 1000 rounds at the deadline, never both | **PASS** 1000 rounds at the deadline, never both |
| Submit waits for the lock past the deadline (`lock-wait`) | **n/a** one thread cannot wait for a lock it holds itself | **n/a** one thread cannot wait for a lock it holds itself | **PASS** judged when the lock is won, so rejected |
| Release returns the task (`release`) | **PASS** task open again, reason logged, re-leased | **PASS** task open again, reason logged, re-leased | **PASS** task open again, reason logged, re-leased |
| Event log cannot be rewritten (`append-only`) | **PASS** 5/5 ways to rewrite the log refused | **PASS** 5/5 ways to rewrite the log refused | **PASS** 5/5 ways to rewrite the log refused |
| 8 processes create the database at once (`first-open`) | **n/a** needs several processes creating one file | **n/a** needs several processes creating one file | **PASS** 320/320 simultaneous first opens succeeded |
| Soak with misbehaving nodes (`soak`) | **PASS** 1000 tasks, 1000 results, 0 problems | **PASS** 1000 tasks, 1000 results, 0 problems | **PASS** 1000 tasks, 1000 results, 103 processes killed, 0 problems |

## Output per cell

### no-part / memory: PASS (0.0s)

```text
5/5 bad tasks rejected and logged
no part: rejected with no_part
unknown part: rejected with unknown_part
part of another cause: rejected with unknown_part
one good, one foreign: rejected with unknown_part
unknown cause: rejected with unknown_cause
tasks rows: 0, task_parts rows: 0
event #7 at=1797918971120 owner task.reject task:none - -> {"reason":"no_part","cause_id":1,"type":"any","part_ids":[]}
event #8 at=1797918971120 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[999]}
event #9 at=1797918971120 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[2]}
event #10 at=1797918971120 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[1,2]}
event #11 at=1797918971120 owner task.reject task:none - -> {"reason":"unknown_cause","cause_id":999,"type":"any","part_ids":[1]}
control: task naming its own cause's part accepted as task 1
```

### no-part / file: PASS (0.0s)

```text
5/5 bad tasks rejected and logged
no part: rejected with no_part
unknown part: rejected with unknown_part
part of another cause: rejected with unknown_part
one good, one foreign: rejected with unknown_part
unknown cause: rejected with unknown_cause
tasks rows: 0, task_parts rows: 0
event #7 at=1797918971124 owner task.reject task:none - -> {"reason":"no_part","cause_id":1,"type":"any","part_ids":[]}
event #8 at=1797918971125 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[999]}
event #9 at=1797918971126 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[2]}
event #10 at=1797918971127 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[1,2]}
event #11 at=1797918971128 owner task.reject task:none - -> {"reason":"unknown_cause","cause_id":999,"type":"any","part_ids":[1]}
control: task naming its own cause's part accepted as task 1
```

### no-part / process: PASS (0.0s)

```text
5/5 bad tasks rejected and logged
no part: rejected with no_part
unknown part: rejected with unknown_part
part of another cause: rejected with unknown_part
one good, one foreign: rejected with unknown_part
unknown cause: rejected with unknown_cause
tasks rows: 0, task_parts rows: 0
event #7 at=1797918971132 owner task.reject task:none - -> {"reason":"no_part","cause_id":1,"type":"any","part_ids":[]}
event #8 at=1797918971133 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[999]}
event #9 at=1797918971134 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[2]}
event #10 at=1797918971134 owner task.reject task:none - -> {"reason":"unknown_part","cause_id":1,"type":"any","part_ids":[1,2]}
event #11 at=1797918971135 owner task.reject task:none - -> {"reason":"unknown_cause","cause_id":999,"type":"any","part_ids":[1]}
control: task naming its own cause's part accepted as task 1
```

### race-2 / memory: PASS (6.0s)

```text
3000 rounds, 0 double leases (claims back to back, not parallel)
round 0 (open task): only node-1 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-1 won task 3
round 3 (expired lease): only node-1 won task 4
wins: {"node-1":3000}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":3000,"lease.grant":4500,"result.accept":3000,"lease.expire":1500}, 0 problems
one JS thread, so the claims ran one after another; only the process condition is a real race
```

### race-2 / file: PASS (7.6s)

```text
3000 rounds, 0 double leases (claims back to back, not parallel)
round 0 (open task): only node-1 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-1 won task 3
round 3 (expired lease): only node-1 won task 4
wins: {"node-1":3000}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":3000,"lease.grant":4500,"result.accept":3000,"lease.expire":1500}, 0 problems
one JS thread, so the claims ran one after another; only the process condition is a real race
```

### race-2 / process: PASS (10.8s)

```text
3000 rounds, 0 double leases, all claims in flight at once in 2971
round 0 (open task): only node-2 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-1 won task 3
round 3 (expired lease): only node-1 won task 4
wins: {"node-2":1475,"node-1":1525}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":3000,"lease.grant":4500,"result.accept":3000,"lease.expire":1500}, 0 problems
rounds where all 2 claims were in flight at once: 2971/3000
```

### race-8 / memory: PASS (2.0s)

```text
1000 rounds, 0 double leases (claims back to back, not parallel)
round 0 (open task): only node-1 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-1 won task 3
round 3 (expired lease): only node-1 won task 4
wins: {"node-1":1000}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1500,"result.accept":1000,"lease.expire":500}, 0 problems
one JS thread, so the claims ran one after another; only the process condition is a real race
```

### race-8 / file: PASS (2.5s)

```text
1000 rounds, 0 double leases (claims back to back, not parallel)
round 0 (open task): only node-1 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-1 won task 3
round 3 (expired lease): only node-1 won task 4
wins: {"node-1":1000}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1500,"result.accept":1000,"lease.expire":500}, 0 problems
one JS thread, so the claims ran one after another; only the process condition is a real race
```

### race-8 / process: PASS (24.8s)

```text
1000 rounds, 0 double leases, all claims in flight at once in 940
round 0 (open task): only node-1 won task 1
round 1 (expired lease): only node-1 won task 2
round 2 (open task): only node-3 won task 3
round 3 (expired lease): only node-7 won task 4
wins: {"node-1":134,"node-3":146,"node-7":121,"node-5":150,"node-2":124,"node-6":101,"node-8":72,"node-4":152}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1500,"result.accept":1000,"lease.expire":500}, 0 problems
rounds where all 8 claims were in flight at once: 940/1000
```

### race-control / process: PASS (2.8s)

```text
broken claim caught: 997/1000 double claims
claim without a transaction: both nodes got the same task in 997 of 1000 rounds
```

### expiry / memory: PASS (0.0s)

```text
active at TTL-1 ms, expired and re-leased at TTL
t=0: node-1 leases task 1, deadline t=1000
t=999: node-2 gets nothing, lease 1 is active
t=1000: lease 1 is expired, task 1 is open
t=1000: node-2 leases task 1 as lease 2
event #5 at=1000000 node-1 lease.grant lease:1 - -> {"state":"active","task_id":1,"expires_at":1001000}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
```

### expiry / file: PASS (0.0s)

```text
active at TTL-1 ms, expired and re-leased at TTL
t=0: node-1 leases task 1, deadline t=1000
t=999: node-2 gets nothing, lease 1 is active
t=1000: lease 1 is expired, task 1 is open
t=1000: node-2 leases task 1 as lease 2
event #5 at=1000000 node-1 lease.grant lease:1 - -> {"state":"active","task_id":1,"expires_at":1001000}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
```

### expiry / process: PASS (0.0s)

```text
active at TTL-1 ms, expired and re-leased at TTL
t=0: node-1 leases task 1, deadline t=1000
t=999: node-2 gets nothing, lease 1 is active
t=1000: lease 1 is expired, task 1 is open
t=1000: node-2 leases task 1 as lease 2
event #5 at=1000000 node-1 lease.grant lease:1 - -> {"state":"active","task_id":1,"expires_at":1001000}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
```

### vanish / memory: PASS (1.5s)

```text
25/25 recovered on the real clock (went silent)
TTL 60 ms, real clock, holder went silent
re-leased this many ms after the deadline: 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
event #125 at=1797918980550 victim-24 lease.grant lease:49 - -> {"state":"active","task_id":25,"expires_at":1797918980610}
event #126 at=1797918980610 engine lease.expire lease:49 {"state":"active","expires_at":1797918980610} -> {"state":"expired","task_id":25,"node_id":"victim-24"}
event #127 at=1797918980610 node-1 lease.grant lease:50 - -> {"state":"active","task_id":25,"expires_at":1797918980670}
event #128 at=1797918980610 node-1 result.accept lease:50 {"state":"active"} -> {"state":"submitted","task_id":25,"result_id":25,"model":"scripted","model_version":"1"}
```

### vanish / file: PASS (1.6s)

```text
25/25 recovered on the real clock (went silent)
TTL 60 ms, real clock, holder went silent
re-leased this many ms after the deadline: 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 0, 2, 1, 1, 0, 0, 1, 0, 1, 1
event #125 at=1797918982681 victim-24 lease.grant lease:49 - -> {"state":"active","task_id":25,"expires_at":1797918982741}
event #126 at=1797918982741 engine lease.expire lease:49 {"state":"active","expires_at":1797918982741} -> {"state":"expired","task_id":25,"node_id":"victim-24"}
event #127 at=1797918982741 node-1 lease.grant lease:50 - -> {"state":"active","task_id":25,"expires_at":1797918982801}
event #128 at=1797918982742 node-1 result.accept lease:50 {"state":"active"} -> {"state":"submitted","task_id":25,"result_id":25,"model":"scripted","model_version":"1"}
```

### vanish / process: PASS (1.8s)

```text
25/25 recovered on the real clock (killed with SIGKILL)
TTL 60 ms, real clock, holder killed with SIGKILL
re-leased this many ms after the deadline: 1, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 2
event #125 at=1797918989292 victim-24 lease.grant lease:49 - -> {"state":"active","task_id":25,"expires_at":1797918989352}
event #126 at=1797918989352 engine lease.expire lease:49 {"state":"active","expires_at":1797918989352} -> {"state":"expired","task_id":25,"node_id":"victim-24"}
event #127 at=1797918989352 node-1 lease.grant lease:50 - -> {"state":"active","task_id":25,"expires_at":1797918989412}
event #128 at=1797918989354 node-1 result.accept lease:50 {"state":"active"} -> {"state":"submitted","task_id":25,"result_id":25,"model":"scripted","model_version":"1"}
```

### heartbeat / memory: PASS (0.0s)

```text
kept for 5x TTL by heartbeats; late heartbeat told to stop
t=999: heartbeat -> continue, new deadline t=1999; node-2 gets nothing
t=1998: heartbeat -> continue, new deadline t=2998; node-2 gets nothing
t=2997: heartbeat -> continue, new deadline t=3997; node-2 gets nothing
t=3996: heartbeat -> continue, new deadline t=4996; node-2 gets nothing
t=4995: heartbeat -> continue, new deadline t=5995; node-2 gets nothing
t=5995: late heartbeat -> {"action":"stop","reason":"lease_expired"}
```

### heartbeat / file: PASS (0.0s)

```text
kept for 5x TTL by heartbeats; late heartbeat told to stop
t=999: heartbeat -> continue, new deadline t=1999; node-2 gets nothing
t=1998: heartbeat -> continue, new deadline t=2998; node-2 gets nothing
t=2997: heartbeat -> continue, new deadline t=3997; node-2 gets nothing
t=3996: heartbeat -> continue, new deadline t=4996; node-2 gets nothing
t=4995: heartbeat -> continue, new deadline t=5995; node-2 gets nothing
t=5995: late heartbeat -> {"action":"stop","reason":"lease_expired"}
```

### heartbeat / process: PASS (0.0s)

```text
kept for 5x TTL by heartbeats; late heartbeat told to stop
t=999: heartbeat -> continue, new deadline t=1999; node-2 gets nothing
t=1998: heartbeat -> continue, new deadline t=2998; node-2 gets nothing
t=2997: heartbeat -> continue, new deadline t=3997; node-2 gets nothing
t=3996: heartbeat -> continue, new deadline t=4996; node-2 gets nothing
t=4995: heartbeat -> continue, new deadline t=5995; node-2 gets nothing
t=5995: late heartbeat -> {"action":"stop","reason":"lease_expired"}
```

### late-expired / memory: PASS (0.0s)

```text
rejected and logged; task open again
t=1000: submit -> {"accepted":false,"reason":"lease_expired"}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
```

### late-expired / file: PASS (0.0s)

```text
rejected and logged; task open again
t=1000: submit -> {"accepted":false,"reason":"lease_expired"}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
```

### late-expired / process: PASS (0.0s)

```text
rejected and logged; task open again
t=1000: submit -> {"accepted":false,"reason":"lease_expired"}
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
```

### late-released / memory: PASS (0.0s)

```text
old holder rejected, new holder accepted, 1 result stored
node-1 submits its expired lease -> {"accepted":false,"reason":"lease_expired"}
node-1 submits node-2's lease -> {"accepted":false,"reason":"not_holder"}
node-2 submits -> {"accepted":true,"resultId":1}
node-2 submits twice -> {"accepted":false,"reason":"lease_submitted"}
results table: [{"id":1,"cause_id":1,"lease_id":2,"payload":"{\"by\":\"node-2\"}","model":"scripted","model_version":"1","submitted_at":1001000}]
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
event #8 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
event #9 at=1001000 node-1 result.reject lease:2 - -> {"reason":"not_holder","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1001000 node-2 result.accept lease:2 {"state":"active"} -> {"state":"submitted","task_id":1,"result_id":1,"model":"scripted","model_version":"1"}
event #11 at=1001000 node-2 result.reject lease:2 - -> {"reason":"lease_submitted","task_id":1,"model":"scripted","model_version":"1"}
```

### late-released / file: PASS (0.0s)

```text
old holder rejected, new holder accepted, 1 result stored
node-1 submits its expired lease -> {"accepted":false,"reason":"lease_expired"}
node-1 submits node-2's lease -> {"accepted":false,"reason":"not_holder"}
node-2 submits -> {"accepted":true,"resultId":1}
node-2 submits twice -> {"accepted":false,"reason":"lease_submitted"}
results table: [{"id":1,"cause_id":1,"lease_id":2,"payload":"{\"by\":\"node-2\"}","model":"scripted","model_version":"1","submitted_at":1001000}]
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
event #8 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
event #9 at=1001000 node-1 result.reject lease:2 - -> {"reason":"not_holder","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1001000 node-2 result.accept lease:2 {"state":"active"} -> {"state":"submitted","task_id":1,"result_id":1,"model":"scripted","model_version":"1"}
event #11 at=1001000 node-2 result.reject lease:2 - -> {"reason":"lease_submitted","task_id":1,"model":"scripted","model_version":"1"}
```

### late-released / process: PASS (0.0s)

```text
old holder rejected, new holder accepted, 1 result stored
node-1 submits its expired lease -> {"accepted":false,"reason":"lease_expired"}
node-1 submits node-2's lease -> {"accepted":false,"reason":"not_holder"}
node-2 submits -> {"accepted":true,"resultId":1}
node-2 submits twice -> {"accepted":false,"reason":"lease_submitted"}
results table: [{"id":1,"cause_id":1,"lease_id":2,"payload":"{\"by\":\"node-2\"}","model":"scripted","model_version":"1","submitted_at":1001000}]
event #6 at=1001000 engine lease.expire lease:1 {"state":"active","expires_at":1001000} -> {"state":"expired","task_id":1,"node_id":"node-1"}
event #7 at=1001000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1002000}
event #8 at=1001000 node-1 result.reject lease:1 - -> {"reason":"lease_expired","task_id":1,"model":"scripted","model_version":"1"}
event #9 at=1001000 node-1 result.reject lease:2 - -> {"reason":"not_holder","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1001000 node-2 result.accept lease:2 {"state":"active"} -> {"state":"submitted","task_id":1,"result_id":1,"model":"scripted","model_version":"1"}
event #11 at=1001000 node-2 result.reject lease:2 - -> {"reason":"lease_submitted","task_id":1,"model":"scripted","model_version":"1"}
```

### deadline-race / memory: PASS (15.3s)

```text
1000 rounds at the deadline, never both
outcomes: {"holder accepted":520,"rival re-leased":232,"neither (rival came early)":248}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1480,"result.accept":1000,"lease.expire":480,"result.reject":480}, 0 problems
```

### deadline-race / file: PASS (15.9s)

```text
1000 rounds at the deadline, never both
outcomes: {"holder accepted":492,"rival re-leased":292,"neither (rival came early)":216}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1508,"lease.expire":508,"result.reject":508,"result.accept":1000}, 0 problems
```

### deadline-race / process: PASS (16.5s)

```text
1000 rounds at the deadline, never both
outcomes: {"holder accepted":459,"rival re-leased":278,"neither (rival came early)":263}
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1541,"lease.expire":541,"result.reject":541,"result.accept":1000}, 0 problems
```

### lock-wait / process: PASS (0.2s)

```text
judged when the lock is won, so rejected
submit called 149.0 ms before the deadline, got the lock and ended 80.8 ms after it -> {"accepted":false,"reason":"lease_expired"}
```

### release / memory: PASS (0.0s)

```text
task open again, reason logged, re-leased
event #8 at=1000000 node-1 lease.release lease:1 {"state":"active"} -> {"state":"released","task_id":1,"reason":"source is offline"}
event #9 at=1000000 node-1 result.reject lease:1 - -> {"reason":"lease_released","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1000000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1001000}
```

### release / file: PASS (0.0s)

```text
task open again, reason logged, re-leased
event #8 at=1000000 node-1 lease.release lease:1 {"state":"active"} -> {"state":"released","task_id":1,"reason":"source is offline"}
event #9 at=1000000 node-1 result.reject lease:1 - -> {"reason":"lease_released","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1000000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1001000}
```

### release / process: PASS (0.0s)

```text
task open again, reason logged, re-leased
event #8 at=1000000 node-1 lease.release lease:1 {"state":"active"} -> {"state":"released","task_id":1,"reason":"source is offline"}
event #9 at=1000000 node-1 result.reject lease:1 - -> {"reason":"lease_released","task_id":1,"model":"scripted","model_version":"1"}
event #10 at=1000000 node-2 lease.grant lease:2 - -> {"state":"active","task_id":1,"expires_at":1001000}
```

### append-only / memory: PASS (0.0s)

```text
5/5 ways to rewrite the log refused
UPDATE events SET actor = 'x' WHERE seq = 1 -> events is append-only
DELETE FROM events WHERE seq = 1 -> events is append-only
DELETE FROM events -> events is append-only
INSERT OR REPLACE INTO events (seq, at, actor, op, object) VALUES (1, 0, 'x', 'x', 'x') -> events is append-only
UPDATE OR REPLACE events SET seq = 2 WHERE seq = 1 -> events is append-only
```

### append-only / file: PASS (0.0s)

```text
5/5 ways to rewrite the log refused
UPDATE events SET actor = 'x' WHERE seq = 1 -> events is append-only
DELETE FROM events WHERE seq = 1 -> events is append-only
DELETE FROM events -> events is append-only
INSERT OR REPLACE INTO events (seq, at, actor, op, object) VALUES (1, 0, 'x', 'x', 'x') -> events is append-only
UPDATE OR REPLACE events SET seq = 2 WHERE seq = 1 -> events is append-only
```

### append-only / process: PASS (0.0s)

```text
5/5 ways to rewrite the log refused
UPDATE events SET actor = 'x' WHERE seq = 1 -> events is append-only
DELETE FROM events WHERE seq = 1 -> events is append-only
DELETE FROM events -> events is append-only
INSERT OR REPLACE INTO events (seq, at, actor, op, object) VALUES (1, 0, 'x', 'x', 'x') -> events is append-only
UPDATE OR REPLACE events SET seq = 2 WHERE seq = 1 -> events is append-only
```

### first-open / process: PASS (6.9s)

```text
320/320 simultaneous first opens succeeded
40 rounds of 8 processes creating the same file and writing to it: 0 failures
```

### soak / memory: PASS (6.9s)

```text
1000 tasks, 1000 results, 0 problems
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1834,"result.accept":1000,"lease.release":264,"lease.heartbeat":387,"lease.expire":570,"result.reject":677}, 0 problems
integrity_check: ok
```

### soak / file: PASS (7.0s)

```text
1000 tasks, 1000 results, 0 problems
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1936,"lease.release":322,"result.accept":1000,"lease.expire":614,"result.reject":682,"lease.heartbeat":382}, 0 problems
integrity_check: ok
```

### soak / process: PASS (7.2s)

```text
1000 tasks, 1000 results, 103 processes killed, 0 problems
log audit: {"cause.create":1,"deliverable.create":1,"part.create":1,"task.create":1000,"lease.grant":1922,"lease.release":277,"result.accept":1000,"lease.heartbeat":344,"lease.expire":645,"result.reject":595}, 0 problems
integrity_check: ok
```
