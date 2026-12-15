"""Rebuild charts from the archived summaries and the actual JS engine trace."""

from pathlib import Path
import json
import os
import re
import subprocess
import matplotlib

matplotlib.use("Agg")
from matplotlib import pyplot as plt, font_manager as fm
from matplotlib.ticker import PercentFormatter
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / "figures"
OUT.mkdir(exist_ok=True)
font = Path(os.environ.get("FITMIRROR_FONT", "C:/Windows/Fonts/msyh.ttc"))
fm.fontManager.addfont(str(font))
plt.rcParams.update(
    {
        "font.family": fm.FontProperties(fname=str(font)).get_name(),
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.spines.left": False,
        "axes.edgecolor": "#C2D4CE",
        "axes.labelcolor": "#254747",
        "axes.unicode_minus": False,
        "text.color": "#143536",
        "xtick.color": "#405E5D",
        "ytick.color": "#405E5D",
        "font.size": 12,
    }
)
GREEN, GRAY, ORANGE = "#097767", "#8EA8A5", "#B55C26"


def axis(a):
    a.set_axisbelow(True)
    a.grid(axis="y", color="#DAE6E3", lw=0.8)
    a.tick_params(axis="both", length=0, pad=7)


def save(fig, name):
    fig.savefig(OUT / (name + ".png"), bbox_inches="tight", pad_inches=0.12, dpi=200)
    plt.close(fig)


items = json.loads(
    subprocess.check_output(["node", str(ROOT / "demos/export.cjs"), "--full"])
)["results"]
for n, key in [(0, "squat"), (2, "plank")]:
    frames = items[n]["frames"]
    t = np.array([x["t"] for x in frames])
    v = np.array([x["v"] for x in frames], dtype=float)
    fig, ax = plt.subplots(figsize=(10, 3.3))
    axis(ax)
    ax.set(xlim=(0, t[-1]), xlabel="输入时间（秒）")
    if n == 0:
        ax.set(ylim=(65, 212), yticks=[80, 110, 140, 170, 200], ylabel="膝角（度）")
        ax.plot(t, v, c=GREEN, lw=2.8)
        for j, c in enumerate(items[n]["cycles"]):
            end = c["end"]
            begin = 0 if not j else items[n]["cycles"][j - 1]["end"]
            x = (begin + end) / 2
            ax.text(
                x,
                195,
                ("完整 " if c["complete"] else "半程 ")
                + str(j + 1 if j < 5 else j - 4),
                ha="center",
                color=GREEN if j < 5 else ORANGE,
            )
            if j == 4:
                ax.axvspan(end, t[-1], color="#FCF1E7", zorder=-1)
    else:
        ax.set(
            ylim=(-0.17, 0.17),
            ylabel="归一化髋偏移",
            yticks=[-0.12, -0.065, 0, 0.065, 0.12],
        )
        ax.axhspan(-0.065, 0.065, color="#DFF2EB")
        ax.plot(t, v, c=GREEN, lw=2.5)
        other = ax.twinx()
        other.spines["right"].set_visible(False)
        other.plot(t, [x["hold"] for x in frames], color=ORANGE, lw=2.6)
        other.tick_params(colors=ORANGE, length=0)
        other.set(ylim=(0, 9))
        other.set_ylabel("有效保持（秒）", color=ORANGE)
        ax.text(7, 0.146, "这段时间有效计时保持不变", ha="center", color=ORANGE)
    save(fig, key)

records = ROOT / "docs/evidence"
calibration = (records / "threshold-calibration-eval.txt").read_text(encoding="utf8")
revised = (records / "new-rules-eval.txt").read_text(encoding="utf8")
mm = re.findall(
    r"MM-Fit (?:before|after) pushup: framed (\d+)/\d+ reps \d+/\d+ exact (\d+)",
    calibration,
)
prior = calibration.split("  squat_knee_valgus\n")[1].split("  squat_trunk_lean")[0]
updated = revised.split("  squat_knee_valgus\n")[1].split("  squat_depth")[0]
pre, n = map(
    int, re.search(r"feet_too_wide\s+\d+/\d+ ->\s+(\d+)/(\d+)", prior).groups()
)
post, n2 = map(int, re.search(r"feet_too_wide\s+(\d+)/(\d+)", updated).groups())
assert mm[0][0] == mm[1][0] and n == n2
fig, axs = plt.subplots(1, 2, figsize=(10, 3.25))
for a, (before, after, total, title) in zip(
    axs,
    [
        (int(mm[0][1]), int(mm[1][1]), int(mm[0][0]), "MM-Fit  俯卧撑整组一致率"),
        (pre, post, n, "EC3D  宽站距样本触发内扣提示的比例"),
    ],
):
    axis(a)
    a.bar([0, 1], [before / total, after / total], width=0.54, color=[GRAY, GREEN])
    a.set(
        title=title,
        xticks=[0, 1],
        xticklabels=["调整前", "调整后"],
        ylim=(0, 0.58),
        xlim=(-0.6, 1.6),
    )
    a.yaxis.set_major_formatter(PercentFormatter(xmax=1, decimals=0))
    for i, value in enumerate([before, after]):
        a.text(
            i,
            value / total + 0.02,
            f"{value}/{total}  ({value / total:.1%})",
            ha="center",
            fontsize=11,
        )
fig.tight_layout(w_pad=2.3)
save(fig, "history")

data = json.loads((ROOT / "docs/evidence/summary.json").read_text("utf8"))
fig, a = plt.subplots(figsize=(10, 2.8))
axis(a)
vals = [
    data[k]["exact_count_cases"]
    for k in (
        "B0",
        "B1",
        "B2",
        "ours",
        "no_smoothing",
        "no_dtw",
        "no_calibration",
        "no_features",
    )
]
a.bar(
    np.arange(8), vals, color=[GRAY, GREEN, GREEN, GREEN] + ["#70AB9E"] * 4, width=0.63
)
a.set(
    xticks=np.arange(8),
    xticklabels=[
        "B0",
        "B1",
        "B2",
        "完整方法",
        "无平滑",
        "无 DTW",
        "无校准",
        "移除分项",
    ],
    ylim=(0, 21.5),
    yticks=[0, 6, 12, 18],
    ylabel="一致场景数",
)
for j, v in enumerate(vals):
    a.text(j, v + 0.65, f"{v}/18", ha="center")
save(fig, "methods")
