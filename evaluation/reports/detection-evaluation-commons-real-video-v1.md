# Detection evaluation — public real-video control

**Status: PUBLIC CONTROL ONLY**  
**Model state: REGISTERED**

The accepted control baseline covers 11 manually annotated objects across six
keyframes. It reports precision `0.6667`, recall `0.7273`, mean IoU `0.8205`,
and 11-point mAP `0.8636`.

Per-class results:

- `person`: precision `0.6364`, recall `0.7000`, F1 `0.6667`, mean IoU `0.8100`.
- `vehicle`: precision `1.0000`, recall `1.0000`, F1 `1.0000`, mean IoU `0.8935`.

Calibration ECE is approximately `0.2936` on this sparse public sample.

The measured four false positives and three false negatives require reviewed
representative frames before they can be classified as small-object, occlusion,
lighting, blur, class or annotation errors. No model replacement is justified by
this sample.
