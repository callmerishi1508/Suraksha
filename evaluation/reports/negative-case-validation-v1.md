# Negative and suppression validation

**Status: PASSED FOR CURRENT SINGLE-CAMERA CONTRACT**

The latest persisted real-video validation exercised four controls through the
capture and analysis APIs:

| Case                                  | Result                                    |
| ------------------------------------- | ----------------------------------------- |
| No authorization                      | One review situation; no suppression      |
| Confirmed matching authorization      | Zero situations; one explicit suppression |
| Ambiguous authorization               | One review situation; no suppression      |
| Stale authorization outside tolerance | One review situation; no suppression      |

The confirmed-access path explains why no incident was created. Ambiguous and
stale access remain human-review cases. This does not establish identity or
breach; it validates the configured temporal-correlation behavior only.
