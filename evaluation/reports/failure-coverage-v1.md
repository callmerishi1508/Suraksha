# Failure coverage

**Status: PARTIAL**

Core bad-frame, corrupted-input, missing-model, timeout, slow-inference, queue
invalid-dimension and invalid-geometry paths are covered. Duplicate access
event IDs are rejected before analysis admission. Authorized access suppression,
ambiguous-access review and stale-access no-suppression behavior are also
covered.

Camera disconnect/stall, missing-frame continuity, provider load failure,
tracking loss, confidence filtering and duplicate/stale events have dedicated
local evidence or explicit source controls. Database/storage fault injection and
broader resource exhaustion remain incomplete. Source/storage paths still need
Windows RTSP execution and user-visible operator evidence.
