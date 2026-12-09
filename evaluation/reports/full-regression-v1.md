# Full regression result

**Status: ENVIRONMENT BLOCKED**

The Node 24 full test command completed with:

- 294 tests
- 274 passed
- 13 failed
- 7 skipped

The immediately previous Node 24 run was 294 tests, 265 passed, 22 failed and 7
skipped. Nine previously blocked decoder-dependent tests now pass in this
environment. The retention/orphan test also passes after its assertion was
changed to observe bounded asynchronous cleanup completion; that test change
is not evidence of an operational SLA.
The exact current failure list is recorded in `regression-audit.json`.

The failures are confined to environment-bound groups:

- Windows race-safe backup/publication and related recovery tests.

The targeted semantic regression set passed, including semantic persistence,
provider-load retry/audit, persisted low-confidence no-event recovery,
persisted tracking-loss metrics/audit,
confirmed/ambiguous/stale access controls, model-unavailable behavior,
inference timeout, invalid frames, HOTA and evaluation harness tests.

The full suite must be repeated on Windows Node 24 with the approved local media
and publication tooling before these failures can be changed to passed.
