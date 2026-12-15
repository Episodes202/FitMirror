# Threshold calibration (EC3D + MM-Fit)

See the [archived aggregate results](../../docs/evidence/threshold-calibration-eval.txt). Data is downloaded
outside the project and never committed: EC3D has no stated data licence;
MM-Fit videos are CC BY 4.0 and its code MIT.

Needs Python with numpy (and matplotlib only for plots) and Node.

```bash
D=/path/to/scratch   # outside the project
mkdir -p $D/ec3d $D/mmfit $D/work
# EC3D: 21 MB, git blob 6f8e4f94fbab92b6168534ad8edba492b76caabf
curl -L -o $D/ec3d/data_3D.pickle https://raw.githubusercontent.com/Jacoo-Zhao/3D-Pose-Based-Feedback-For-Physical-Exercises/master/data/EC3D/data_3D.pickle
python -I safe_pickle.py $D/ec3d/data_3D.pickle          # must list only numpy array reconstruction
# MM-Fit: pull only labels + 2D pose (~130 MB) out of the 1.74 GB zip by HTTP range
python -I remote_zip.py get $D/mmfit '*labels.csv' '*pose_2d.npy'
```

Pipeline:

```bash
python -I ec3d_project.py $D/ec3d/data_3D.pickle $D/work/ec3d_2d.jsonl
node run_engine.js $D/work/ec3d_2d.jsonl $D/work/eng.jsonl 2      # stride 2 = 15 fps, 3 = 10 fps
python -I calibrate.py $D/work/eng.jsonl                            # LOSO thresholds + grids
python -I mmfit_prepare.py $D/mmfit/mm-fit $D/work/mmfit_sets.jsonl
python -I mmfit_near_side.py $D/work/mmfit_sets.jsonl $D/work/mmfit_sets_side.jsonl
node run_mmfit.js $D/work/mmfit_sets_side.jsonl $D/work/mm.jsonl 2 front
```

Coaching reference ranges (writes `MiniProgram/utils/coach-norms.js`, used by
`MiniProgram/utils/coach.js` for the post-training report):

```bash
python -I derive_norms.py $D/work/eng.jsonl $D/work/mm.jsonl
```

`run_mmfit.js` takes an optional fifth argument to override counting parameters for the
grid search, e.g. `'{"exercise":"pushup","parameters":{"ready_angle":150,"descent_angle":145}}'`.

Notes:
- `safe_pickle.py` loads the pickle with an allow-list unpickler (numpy arrays only);
  never use a plain `pickle.load` on downloaded data.
- EC3D frames are hip-centred and rotated into a torso frame with uniform bone
  lengths. `ec3d_project.py` recovers gravity from the floor-contact plane
  (heels + big toes for squats, wrists + big toes for the straight-arm plank)
  and re-anchors each frame on those contacts before projecting.

More tools:

- `calibrate_new_rules.py eng.jsonl`: LOSO thresholds for the trunk-shin and stance-width rules.
- `build_shadow_template.py eng.jsonl`: writes `MiniProgram/utils/shadow-template.js` (trunk / shin tilt
  per knee angle from EC3D correct squats) for the live "standard movement" shadow.
- `evaluate_captures.py CAPTURE_DIR`: evaluates and recalibrates the rules on MediaPipe captures from the
  app's collection mode (diagnostic tables before / after, plank centre, push-up count vs target grid).
  Set `NODE=/path/to/node` if `node` is not on PATH.
- `../voice/build_voice.js`: renders the training voice clips (macOS `say`, Tingting) to
  `MiniProgram/assets/voice/`.
