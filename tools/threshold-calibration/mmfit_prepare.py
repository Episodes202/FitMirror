"""MM-Fit COCO-18 2D pose -> MediaPipe-33 JSONL, one line per squat/push-up set (+-1 s)."""

import csv, glob, json, os, sys
import numpy as np

COCO_TO_MP = {
    0: 0,
    11: 5,
    12: 2,
    13: 6,
    14: 3,
    15: 7,
    16: 4,
    23: 11,
    24: 8,
    25: 12,
    26: 9,
    27: 13,
    28: 10,
    2: 15,
    5: 14,
    7: 17,
    8: 16,
}
out = open(sys.argv[2], "w")
for p in sorted(glob.glob(os.path.join(sys.argv[1], "*/*_pose_2d.npy"))):
    w = os.path.basename(p)[:3]
    a = np.load(p, allow_pickle=False)
    fr = a[0, :, 0].astype(int)
    J = a[:, :, 1:]
    for s, e, n, ex in csv.reader(open(p.replace("pose_2d.npy", "labels.csv"))):
        if ex not in ("squats", "pushups"):
            continue
        m = (fr >= int(s) - 30) & (fr <= int(e) + 30)
        X = J[:, m]
        F = fr[m]
        sh = np.median(
            np.abs(X[0, :, 2] - X[0, :, 5])
            / np.maximum(
                np.hypot(
                    X[0, :, 1] - (X[0, :, 8] + X[0, :, 11]) / 2,
                    X[1, :, 1] - (X[1, :, 8] + X[1, :, 11]) / 2,
                ),
                1,
            )
        )
        frames = []
        for k in range(X.shape[1]):
            lm = []
            for i in range(33):
                j = (
                    COCO_TO_MP.get(i, 4 if i % 2 == 0 else 7)
                    if i not in (29, 30, 31, 32)
                    else (13 if i % 2 else 10)
                )
                x, y = X[0, k, j], X[1, k, j]
                lm.append([round(x / 1280, 5), round(y / 720, 5), 0 if x == 0 and y == 0 else 0.95])
            frames.append(lm)
        out.write(
            json.dumps(
                {
                    "workout": w,
                    "exercise": "squat" if ex == "squats" else "pushup",
                    "reps_true": int(n),
                    "shoulder_ratio": round(float(sh), 2),
                    "frame_ids": F.tolist(),
                    "width": 1280,
                    "height": 720,
                    "fps": 30,
                    "frames": frames,
                }
            )
            + "\n"
        )
