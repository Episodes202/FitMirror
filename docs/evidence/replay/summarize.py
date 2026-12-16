"""Build descriptive summaries and figures, without reading original videos."""

from pathlib import Path
import os
import csv
import json
import statistics as st
import itertools
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm
import numpy as np

root = Path(__file__).parent
out = root / "analysis-output"
figs = out / "figures"
figs.mkdir(exist_ok=True)
data = []
for f in ("clips", "sensitivity"):
    with (out / (f + ".csv")).open(encoding="utf-8-sig") as stream:
        for x in csv.DictReader(stream):
            assert x["has_output"] == "1", (
                "Use available-case MAE and unconditional exact count if a run has missing predictions"
            )
            data.append(
                {
                    k: (int(v) if k not in ["clip", "view", "engine_view", "method", "fps"] else v)
                    for k, v in x.items()
                }
            )
assert len(set((r["clip"], r["method"]) for r in data)) == len(data) == 132


def save_csv(name, rows):
    with (out / name).open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def sel(view, method):
    return [
        r
        for r in data
        if (r["view"] == view or (view == "main" and r["view"] != "diag")) and r["method"] == method
    ]


rows = []
for view in ("main", "side", "front", "diag"):
    for method in ("B0", "B1", "ours", "lower", "short", "both"):
        a = sel(view, method)

        def tot(k):
            return sum(r[k] for r in a)

        measures = {}
        for k in ["attempt", "pass"]:
            delta = [r[k + "_delta"] for r in a]
            ae = list(map(abs, delta))
            leave = [st.mean(ae[:i] + ae[i + 1 :]) for i in range(len(ae))]
            stats = {
                "exact": ae.count(0),
                "off_by_one": sum(d <= 1 for d in ae),
                "signed_mean": st.mean(delta),
                "mae": st.mean(ae),
                "sd": st.stdev(ae),
                "median": st.median(ae),
                "q1": np.quantile(ae, 0.25),
                "q3": np.quantile(ae, 0.75),
                "leave_min": min(leave),
                "leave_max": max(leave),
            }
            measures.update({k + "_" + key: round(v, 5) for key, v in stats.items()})
        rows.append(
            dict(
                view=view,
                method=method,
                n=len(a),
                frame_coverage=round(tot("usable_frames") / tot("frames"), 5),
                **measures,
                **{
                    k: tot(k)
                    for k in (
                        "frames",
                        "usable_frames",
                        "reference_attempts",
                        "reference_pass",
                        "attempts",
                        "full",
                        "partial",
                        "n_intervals",
                        "matches50",
                        "matches30",
                        "pass_full",
                        "pass_partial",
                        "invalid_full",
                        "invalid_partial",
                    )
                },
            )
        )
save_csv("summary.csv", rows)
font = os.environ.get("FITMIRROR_FONT", "C:/Windows/Fonts/msyh.ttc")
fm.fontManager.addfont(font)
plt.rcParams.update(
    {
        "font.family": fm.FontProperties(fname=font).get_name(),
        "axes.spines.right": False,
        "axes.spines.top": False,
        "axes.edgecolor": "#BDCFCE",
        "axes.labelcolor": "#123739",
        "text.color": "#123739",
        "xtick.color": "#355655",
        "ytick.color": "#355655",
        "font.size": 11.5,
        "axes.unicode_minus": False,
    }
)
green = "#08776A"
brown = "#B35424"
gray = "#617C86"


def export(fig, name):
    fig.savefig(figs / (name + ".png"), dpi=185, pad_inches=0.13, bbox_inches="tight")
    plt.close(fig)


def style(ax):
    ax.set_axisbelow(True)
    ax.grid(axis="y", color="#DEEBE8", lw=0.8)
    ax.tick_params(length=0, pad=7)


fig, ax = plt.subplots(figsize=(10, 3.5))
style(ax)
ind = np.arange(3)
for j, (m, tag, color) in enumerate(
    [
        ("B0", "固定阈值", gray),
        ("ours", "完整方法", green),
        ("both", "同时调整两项（事后探索）", brown),
    ]
):
    vals = [
        st.mean([abs(r["attempt_delta"]) for r in sel(k, m)]) for k in ("side", "front", "diag")
    ]
    x = ind + (j - 1) * 0.23
    ax.bar(x, vals, width=0.21, color=color, label=tag)
    for xx, yy in zip(x, vals):
        ax.text(xx, yy + 0.09, f"{yy:.3f}", ha="center", color=color, fontsize=11)
ax.set(
    xticks=ind,
    xticklabels=["侧面（8 段）", "正面（7 段）", "斜向（7 段，单列）"],
    ylabel="每段平均绝对误差（次）",
    ylim=(0, 9.1),
    yticks=[0, 2, 4, 6, 8],
)
ax.legend(ncol=3, loc="lower center", bbox_to_anchor=(0.5, 1), frameon=False)
export(fig, "comparison")

fig, ax = plt.subplots(figsize=(10, 3.35))
style(ax)
a = sel("side", "ours") + sel("front", "ours")
idx = np.arange(len(a))
for k, tag, c, marker in [
    ("reference_attempts", "裁判记录的尝试次数", gray, "o"),
    ("attempts", "系统记录的尝试次数", green, "x"),
]:
    ax.scatter(
        idx,
        [r[k] for r in a],
        label=tag,
        marker=marker,
        s=95 if k == "reference_attempts" else 39,
        linewidth=1.8,
        zorder=3,
        **({"facecolors": "none", "edgecolors": c} if k == "reference_attempts" else {"c": c}),
    )
for i, r in enumerate(a):
    ax.vlines(i, r["attempts"], r["reference_attempts"], colors="#9BBAB6", lw=2)

ax.axvline(7.5, color="#B6C8C3", ls="--")
ax.set(
    xticks=idx,
    xticklabels=[r["clip"] for r in a],
    yticks=[0, 3, 6, 9, 12, 15],
    ylim=(-0.9, 15.4),
    ylabel="尝试次数（次）",
)
ax.legend(ncol=2, loc="lower center", bbox_to_anchor=(0.5, 1), frameon=False)
export(fig, "errors")
preds = json.loads((root / "derived/predictions.json").read_text(encoding="utf8"))
frozen = [p for p in preds if p["method"] == "ours"]
report = []
for r, p in zip([x for x in data if x["method"] == "ours"], frozen, strict=True):
    t = p["trace"]
    assert len(t) == r["frames"] and sum(e[0] for e in t) == r["usable_frames"]
    flags = [valid and v is not None and v >= 162 for valid, v, *_ in t]
    report.append(
        dict(
            clip=r["clip"],
            ready_condition_frames=sum(flags),
            max_consecutive_ready=max(
                (len(list(run)) for cond, run in itertools.groupby(flags) if cond), default=0
            ),
            valid_in_prepare=sum(z[0] and z[2] == "prepare" for z in t),
            untracked=sum(n for k, n in p["invalid"].items() if k.startswith("尚未检测")),
            visibility=sum(n for k, n in p["invalid"].items() if "%" in k),
        )
    )
save_csv("diagnostics.csv", report)
f05 = next(q for q in report if q["clip"] == "F05")
assert f05["valid_in_prepare"] == 485 and f05["ready_condition_frames"] == 3
fig, ax = plt.subplots(figsize=(10, 2.65))
style(ax)
trace = frozen[[z["clip"] for z in report].index("F05")]["trace"]
x = np.arange(len(trace)) / 30
v = np.array([z[1] if z[0] else np.nan for z in trace])
ax.plot(x, v, color=green, lw=1.65)
ax.axhline(162, color=brown, ls="--", lw=1.25)
ax.scatter(x[v >= 162], v[v >= 162], s=35, color=brown, zorder=5)
ax.text(17.2, 169, "准备门槛 162", ha="right", color=brown)
ax.set(
    ylim=(15, 192),
    xlim=(0, 17.4),
    yticks=[40, 80, 120, 162],
    xlabel="输入时间（秒）",
    ylabel="正面动作特征值",
)
export(fig, "F05")
print("Wrote 3 figures and 24 summary rows.")
