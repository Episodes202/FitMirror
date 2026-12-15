"""Project EC3D 3D poses (torso-normalized BODY_25) into 2D MediaPipe-33 sequences.

Gravity is not stored (each frame is rotated into a torso frame), so the up
vector is recovered per frame from the floor-contact plane: heels and big toes
for squats, wrists and big toes for the straight-arm plank; then lightly
smoothed over time. Views: 'side' (sagittal, camera azimuth 0), 'side+20' /
'side-20' (imperfect side placement) and 'front' (squat only).

Output: JSON lines, one sequence per line, with landmarks normalized to the
image size, plus 1 s of the first/last frame as padding so the engine can
confirm the start posture.
"""

import json
import sys

import numpy as np

import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import safe_pickle  # noqa: E402

FPS, PAD = 30, 30
# MediaPipe index <- BODY_25 index
MAP = {
    0: 0,
    2: 16,
    5: 15,
    7: 18,
    8: 17,
    11: 5,
    12: 2,
    13: 6,
    14: 3,
    15: 7,
    16: 4,
    17: 7,
    18: 4,
    19: 7,
    20: 4,
    21: 7,
    22: 4,
    23: 12,
    24: 9,
    25: 13,
    26: 10,
    27: 14,
    28: 11,
    29: 21,
    30: 24,
    31: 19,
    32: 22,
    1: 16,
    3: 16,
    4: 15,
    6: 15,
    9: 0,
    10: 0,
}
CONTACT = {"SQUAT": [19, 21, 22, 24], "Plank": [4, 7, 19, 22]}
LABELS = {
    1: "correct",
    2: "feet_too_wide",
    3: "knees_inward",
    4: "not_low_enough",
    5: "front_bended",
    10: "unknown",
    7: "banana_back",
    8: "rolled_back",
}


def unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def up_vectors(seq, act):
    ups = []
    for frame in seq:
        pts = frame[CONTACT[act]]
        n = np.linalg.svd(pts - pts.mean(0))[2][-1]
        ref = frame[1] - frame[8] if act == "SQUAT" else frame[1] - frame[19]
        ups.append(n if n @ ref > 0 else -n)
    ups = np.array(ups)
    k = 5  # moving average over ~0.17 s
    padded = np.pad(ups, ((k // 2, k // 2), (0, 0)), mode="edge")
    return unit(np.stack([padded[i : i + k].mean(0) for i in range(len(ups))]))


def project(seq, ups, azimuth_deg, frontal, act):
    out = []
    for frame, up in zip(seq, ups):
        lateral = frame[5] - frame[2]  # right->left shoulder
        lateral = unit(lateral - (lateral @ up) * up)
        forward = np.cross(up, lateral)
        a = np.radians(azimuth_deg)
        # camera horizontal axis: side view sees forward, front view sees lateral
        axis = lateral if frontal else np.cos(a) * forward + np.sin(a) * lateral
        # frames are hip-centred; re-anchor on the floor contacts, which stay still
        frame = frame - frame[CONTACT[act]].mean(0)
        out.append(np.stack([frame @ axis, -(frame @ up)], 1))
    return np.array(out)


def to_landmarks(xy, width, height):
    lo, hi = xy.reshape(-1, 2).min(0), xy.reshape(-1, 2).max(0)
    scale = min(0.8 * width / (hi[0] - lo[0]), 0.8 * height / (hi[1] - lo[1]))
    centre = (lo + hi) / 2
    pix = (xy - centre) * scale + [width / 2, height / 2]
    frames = []
    for f in pix:
        lm = [None] * 33
        for mp_i, b_i in MAP.items():
            lm[mp_i] = [round(f[b_i, 0] / width, 5), round(f[b_i, 1] / height, 5)]
        frames.append(lm)
    return frames


def main(src, dst):
    d = safe_pickle.load(src)
    labels, poses = d["labels"], d["poses"].transpose(0, 2, 1)
    keys = [tuple(r[:4]) for r in labels]
    starts = [0] + [i for i in range(1, len(keys)) if keys[i] != keys[i - 1]] + [len(keys)]
    n = 0
    with open(dst, "w") as out:
        for a, b in zip(starts, starts[1:]):
            act, sub, lab, rep = keys[a]
            if act not in CONTACT:
                continue
            seq = poses[a:b]
            seq = np.concatenate([np.repeat(seq[:1], PAD, 0), seq, np.repeat(seq[-1:], PAD, 0)])
            ups = up_vectors(seq, act)
            views = [("side", 0, False), ("side+20", 20, False), ("side-20", -20, False)]
            if act == "SQUAT":
                views.append(("front", 0, True))
            size = (720, 1280) if act == "SQUAT" else (1280, 720)
            for view, az, frontal in views:
                xy = project(seq, ups, az, frontal, act)
                out.write(
                    json.dumps(
                        {
                            "exercise": "squat" if act == "SQUAT" else "plank",
                            "subject": sub,
                            "label": LABELS.get(int(lab), lab),
                            "rep": int(rep),
                            "view": view,
                            "width": size[0],
                            "height": size[1],
                            "fps": FPS,
                            "frames": to_landmarks(xy, *size),
                        }
                    )
                    + "\n"
                )
                n += 1
    print("sequences written", n)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
