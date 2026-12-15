"""Encode three synthetic engine replays and a continuous 65 s presentation.

Requirements: Python 3.12, Pillow, imageio-ffmpeg, Node 22+, CJK fonts.
No rendered text or motion depends on a camera recording.
"""

import json
import math
import os
import subprocess
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from imageio_ffmpeg import get_ffmpeg_exe

HERE = Path(__file__).resolve().parent
RATE = 20
OUTRO = 100
FF = get_ffmpeg_exe()
REGULAR = os.getenv("FITMIRROR_FONT", "C:/Windows/Fonts/msyh.ttc")
BOLD = os.getenv("FITMIRROR_FONT_BOLD", "C:/Windows/Fonts/msyhbd.ttc")
INK, GREEN, GRAY, BG = "#102F32", "#0B7468", "#526D70", "#F4F8F5"
SUN, LIME, LIGHT, WHITE = "#FFC36A", "#6AE1C2", "#B9D1CE", "#FFFFFF"
CAPTIONS = [
    ("回到起始位置后，完整次数才增加。", "最后两次幅度较小，系统单独记录为半程。"),
    ("观察撑起时的计数，再看这次动作有哪些提示。", "同一个完整周期可以触发多条姿态提示。"),
    ("髋部偏移超出判断区间时，计时暂停。", "姿态恢复后，系统从已有时长继续累计。"),
]
NAMES = ["01-squat", "02-pushup", "03-plank"]


@lru_cache(None)
def font(size, bold):
    return ImageFont.truetype(BOLD if bold else REGULAR, size)


def page(seq, i, n):
    rows = seq["frames"]
    hold = n == 2
    stop = i >= len(rows)
    idx = min(len(rows) - 1, i)
    r = rows[idx]
    im = Image.new("RGB", (1280, 720), BG)
    d = ImageDraw.Draw(im)

    def t(x, y, msg, sz=24, fill=INK, b=False, anchor="lm"):
        d.text((x, y), str(msg), font=font(sz, b), fill=fill, anchor=anchor)

    def dot(x, y, rad, c):
        d.ellipse((x - rad, y - rad, x + rad, y + rad), fill=c)

    d.rectangle((0, 0, 566, 720), INK)
    t(44, 53, "FitMirror", 34, WHITE, True)
    t(522, 54, "合成骨架回放", 21, LIME, False, "rm")
    t(45, 126, seq["title"], 40, WHITE, True)
    t(521, 129, f"0{n + 1} / 03", 22, LIGHT, False, "rm")
    for y in range(200, 606, 50):
        d.line((48, y, 519, y), fill="#1B4143", width=1)
    for x in range(82, 519, 50):
        d.line((x, 190, x, 602), fill="#1B4143", width=1)

    # Screen-space points are projections of the exact fixture geometry.
    def project(f):
        z = 0.56 if n == 0 else 0.83
        ox, oy = [(65, 138), (-42, -45), (-42, -21)][n]
        return [(round(ox + x * z), round(oy + y * z)) for x, y in f["xy"]]

    pts = project(r)

    def joint_chain(points, color, w):
        for a, b in [(11, 13), (13, 15), (11, 23), (23, 25), (25, 27), (27, 31), (0, 11)]:
            d.line((points[a], points[b]), fill=color, width=w)
            for j in (a, b):
                dot(*points[j], w // 2, color)

    for delay, col in [(10, "#234B4D"), (5, "#326360")]:
        joint_chain(project(rows[max(0, idx - delay)]), col, 8)
    joint_chain(pts, "#286F68", 26)
    joint_chain(pts, LIME, 5)
    for k in [11, 13, 15, 23, 25, 27, 31]:
        dot(*pts[k], 7, WHITE)
    dot(*pts[0], 18, LIME)
    dot(*pts[0], 12, INK)
    focus = pts[[25, 13, 23][n]]
    dot(*focus, 12, SUN)
    dot(*focus, 6, INK)
    d.line((44, 620, 522, 620), fill="#406261", width=2)
    t(44, 664, "侧面机位", 21, LIGHT)
    t(522, 664, f"{r['t']:05.2f} s   /   {rows[-1]['t']:.2f} s", 24, WHITE, True, "rm")
    t(620, 54, "单组报告" if stop else "逐帧分析", 22, GREEN, True)
    t(1224, 54, "端侧 JS 引擎", 20, GRAY, False, "rm")
    t(618, 121, seq["question"], 34, INK, True)
    t(620, 196, "有效保持" if hold else "完整次数", 21, GRAY)
    t(919, 196, "目标时长" if hold else "半程尝试", 21, GRAY)
    t(620, 255, f"{r['hold']:.2f} 秒" if hold else str(r["reps"]) + " 次", 46, GREEN, True)
    t(919, 255, "10 秒" if hold else str(r["partial"]) + " 次", 46, INK, True)
    d.line((620, 307, 1224, 307), fill="#CEDDD7", width=2)
    t(620, 350, seq["metric"], 22, GRAY)
    val = r["v"]
    t(
        1224,
        350,
        ("—" if val is None else (f"{val:+.3f}" if hold else f"{val:.1f}°")),
        29,
        GREEN,
        True,
        "rm",
    )

    def pos(j):
        low, span = (-0.16, 0.32) if hold else (60, 130)
        return 620 + 604 * j / (len(rows) - 1), 521 - min(
            1, max(0, ((rows[j]["v"] or 0) - low) / span)
        ) * 132

    if hold:
        d.rectangle((620, 428, 1224, 482), fill="#D5ECE4")
    for y in [390, 455, 521]:
        d.line((620, y, 1224, y), fill="#C5D7CF")
    curve = [pos(j) for j in range(idx + 1) if rows[j]["v"] is not None]
    if len(curve) > 1:
        d.line(curve, fill=GREEN, width=4, joint="curve")
    if curve:
        dot(*curve[-1], 7, "#CD7728")
    for cy in seq["cycles"]:
        if cy["end"] <= r["t"]:
            xx = 620 + 604 * cy["end"] / rows[-1]["t"]
            dot(xx, 534, 5, GREEN if cy["complete"] else "#CD7728")
    stage = r["phase"] or "准备"
    if hold and r["state"] == "invalid_hold":
        stage += "，计时暂停"
    if stop:
        stage = [
            "5 次完整，另有 2 次半程",
            "5 次完整，系统给出 3 类姿态提示",
            "有效保持 6.60 秒，未达到 10 秒目标",
        ][n]
    elif r["active"]:
        stage += "    " + (
            " / ".join(
                {
                    "pushup_hip_sag": "塌腰",
                    "pushup_instability": "不稳定",
                    "pushup_depth": "幅度不足",
                    "plank_hip_sag": "髋部偏低",
                    "plank_hips_high": "髋部偏高",
                    "squat_depth": "深度不足",
                }.get(k, k)
                for k in r["active"][:2]
            )
        )
    t(620, 586, stage, 26, GREEN, True)
    caption = CAPTIONS[n][int(idx >= [285, 170, 225][n] or stop)]
    t(620, 642, caption, 23, INK)
    t(620, 689, "固定测试输入，未使用真人影像。曲线按输入时间绘制。", 17, GRAY)
    return im


def main():
    data = json.loads(subprocess.check_output(["node", str(HERE / "export.cjs"), "--full"]))
    assert data["synthetic"]
    observed = [
        (s["summary"]["complete"], s["summary"]["partial"], s["summary"]["hold"])
        for s in data["results"]
    ]
    if observed != [(5, 2, 0), (5, 0, 0), (0, 0, 6.6)]:
        raise ValueError("Engine output changed. Review the teaching captions before publishing.")
    videos = []
    for n, seq in enumerate(data["results"]):
        target = HERE / (NAMES[n] + ".mp4")
        videos.append(target)
        cmd = [
            FF,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            "1280x720",
            "-r",
            str(RATE),
            "-i",
            "-",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "17",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(target),
        ]
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
            for i in range(len(seq["frames"]) + 1):
                img = page(seq, i, n)
                if i == [306, 158, 131][n]:
                    img.save(HERE / (NAMES[n] + ".png"))
                buf = img.tobytes()
                for _ in range(OUTRO if i == len(seq["frames"]) else 1):
                    proc.stdin.write(buf)
            proc.stdin.close()
            if proc.wait():
                raise RuntimeError("encoding error")
        print(target.name, seq["summary"], flush=True)
    entries = "".join(f"file '{p.name}'\n" for p in videos)
    import tempfile

    with tempfile.TemporaryDirectory(dir=HERE) as tmp:
        playlist = Path(tmp) / "list.txt"
        playlist.write_text(entries.replace("file '", "file '../"), encoding="utf8")
        subprocess.run(
            [
                FF,
                "-loglevel",
                "error",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(playlist),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(HERE / "FitMirror.mp4"),
            ],
            check=True,
        )
    subprocess.run(
        [
            FF,
            "-loglevel",
            "error",
            "-y",
            "-ss",
            "12",
            "-t",
            "8",
            "-i",
            str(videos[0]),
            "-filter_complex",
            "fps=8,scale=640:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer",
            "-loop",
            "0",
            str(HERE / "preview.gif"),
        ],
        check=True,
    )


if __name__ == "__main__":
    main()
