"""Recompute published values from the distributed files. No raw videos needed."""
import csv, json, math
from pathlib import Path

ROOT = Path(__file__).resolve().parent
A, E = ROOT / "analysis-output", ROOT / "extra"
R = E / "results"

def rows(folder, name):
    with (folder / (name + ".csv")).open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))

def close(x,y):
    assert math.isclose(float(x), float(y), abs_tol=1e-5), (x,y)

source = rows(A,"clips") + rows(A,"sensitivity")
for method,expected in {"ours":72, "B0":27, "both":46}.items():
    group = [c for c in source if c["view"]!="diag" and c["method"]==method]
    delta = [int(c["full"])+int(c["partial"])-int(c["reference_attempts"]) for c in group]
    assert len(delta)==15 and sum(map(abs,delta))==expected
    if method=="ours":
        assert sum(int(c["reference_attempts"]) for c in group)==182 and sum(delta)==-72
print("Squat: 15 views, absolute error 72, 27, 46")
catalog = json.loads((E/"video-list.json").read_text(encoding="utf8"))
screen = rows(R,"screening")
assert len({c["sha256"] for c in catalog}) == len(screen) == 63
assert all(r["reported"]==r["decoded"] for r in screen)
assert sum(int(r["decoded"]) for r in screen)==19820
ref = {r["id"]:r for r in rows(E,"reference")}
assert set(ref)=={r["id"] for r in screen if r["use"]=="scored"}
counts = rows(R,"pushup")
for method, target in {"ours":(17,11,13), "B0":(31,10,13), "B1":(17,11,13),
                       "fast":(23,16,7), "low":(19,13,11), "both":(23,16,7)}.items():
    sub=[r for r in counts if r["method"]==method]
    assert len(sub)==len({r["id"] for r in sub})==20
    errors=[int(r["reps"])-int(ref[r["id"]]["ref_reps"]) for r in sub]
    values=(sum(int(r["reps"]) for r in sub), errors.count(0), sum(map(abs,errors)))
    assert values==target
    stat=next(r for r in rows(R,"comparison") if r["method"]==method)
    close(stat["mae"],values[2]/20)
    if method=="ours":
        assert sum(int(r["valid_frames"]) for r in sub)==2350
        assert sum(int(r["frames"]) for r in sub)==2862
print("Push-up: 20 clips, six variants verified")
h = rows(R,"plank")
assert len(h)==len({r["id"] for r in h})==7
summary=json.loads((R/"summary.json").read_text(encoding="utf8"))
for r in h:
    close(r["visible"],(float(r["last_ms"])-float(r["first_ms"]))/1000)
    close(r["visible"],sum(float(r[k]) for k in ["held","quality","hip","knee","waiting"]))
    close(r["difference"],float(r["visible"])-float(r["held"]))
for key,target in {"visible":53.53,"held":39.63,"hip":11.31,"difference":13.90}.items():
    total=sum(float(r[key]) for r in h)
    close(summary[key],total)
    assert round(total,2)==target
close(summary["equal_percent"],sum(100*float(r["held"])/float(r["visible"]) for r in h)/7)
close(summary["weighted_percent"],100*summary["held"]/summary["visible"])
print("Plank: 7 windows, timing and gap breakdown verified")
