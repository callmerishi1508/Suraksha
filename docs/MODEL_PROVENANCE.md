# Local semantic model provenance

## OpenCV Zoo YOLOX-S

SURAKSHA's first semantic detector slice uses the OpenCV Zoo YOLOX-S COCO
artifact for local development and controlled pilot evaluation.

| Field            | Value                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| Provider         | OpenCV Zoo / Megvii YOLOX contribution                                                           |
| Model            | `yolox-s-coco`                                                                                   |
| Version          | `2022nov`                                                                                        |
| Promotion state  | `REGISTERED`                                                                                     |
| Source           | <https://github.com/opencv/opencv_zoo/tree/main/models/object_detection_yolox>                   |
| Artifact         | `object_detection_yolox_2022nov.onnx`                                                            |
| Artifact size    | 35,858,002 bytes                                                                                 |
| Artifact SHA-256 | `c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063`                               |
| License          | Apache License 2.0                                                                               |
| License evidence | <https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/object_detection_yolox/LICENSE> |
| Local cache      | `.local/models/opencv-yolox/object_detection_yolox_2022nov.onnx`                                 |

The model directory states that all files in the directory are licensed under
Apache 2.0 and includes the Megvii copyright and attribution notice. The local
artifact was downloaded from the repository's Git LFS media endpoint and its
digest and byte count were checked before use. The binary is intentionally kept
out of git and release output; a deployment must install the approved artifact
through its model-installation process while preserving this attribution and
license record.

The model is cleared for this local development and controlled pilot slice under
the recorded Apache-2.0 terms. That clearance does not establish site-specific
accuracy, safety, identity capability or operational promotion. A separate
authorized evaluation receipt is required before treating the detector as a
validated site model.

The SURAKSHA canonical `vehicle` category is mapped from the underlying COCO
classes `car`, `motorcycle`, `bus`, `train` and `truck`. The canonical `phone`
category is mapped from COCO `cell phone`. These mappings remain visible in
model output and evaluation reports; they are not direct model classes.

The initial runtime thresholds are confidence `0.35`, class-aware NMS IoU
`0.50`, zone dwell `5,000 ms` and access correlation `5,000 ms`. They are
configuration defaults, not calibrated production thresholds.

Lifecycle transitions are explicit:

```text
REGISTERED → EVALUATING → EVALUATED → APPROVED → PRODUCTION
                 ↘ REJECTED       ↘ DEPRECATED / ROLLED_BACK
```

Approval requires a recorded approver, evaluation ID, dataset/version,
benchmark ID, model hash, thresholds and runtime. A synthetic control report
cannot satisfy that promotion gate.

To install or re-verify the local artifact reproducibly, run
`npm run semantic:model:install`. Set `SURAKSHA_SEMANTIC_MODEL_PATH` when the
approved artifact is stored outside the development cache.
