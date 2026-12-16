import concurrent.futures as cf
import hashlib
import json
import time
import urllib.request as ur
from pathlib import Path

commit = "38094763b71f57945ca4e409f241892d15c4a32c"
index = Path("cf.json")
if not index.exists():
    with ur.urlopen(
        "https://api.github.com/repos/lc-leonardo/CFRep/git/trees/" + commit + "?recursive=1",
        timeout=60,
    ) as response:
        index.write_bytes(response.read())
meta = json.loads(index.read_text(encoding="utf8"))
assert meta["sha"] == commit and not meta["truncated"]


def fetch(entry):
    name = entry["path"]
    f = Path("private") / Path(name).name
    f.parent.mkdir(exist_ok=True)
    url = "https://raw.githubusercontent.com/lc-leonardo/CFRep/" + meta["sha"] + "/" + name

    def valid(b):
        return (
            len(b) == entry["size"]
            and hashlib.sha1(b"blob " + str(len(b)).encode() + b"\0" + b).hexdigest()
            == entry["sha"]
        )

    if f.exists() and valid(f.read_bytes()):
        return
    for i in range(3):
        try:
            with ur.urlopen(
                ur.Request(url, headers={"User-Agent": "FitMirror-Academic-Eval"}), timeout=35
            ) as res:
                b = res.read(entry["size"] + 1)
            if valid(b):
                f.write_bytes(b)
                print(f.suffix, entry["sha"][:7], len(b), flush=True)
                return
            print("bad", name, len(b), flush=True)
        except Exception as e:
            print(name, repr(e), flush=True)
        time.sleep(2)
    raise RuntimeError(name)


jobs = [
    x
    for x in meta["tree"]
    if x["path"].endswith(".csv")
    or (
        "squat" in x["path"]
        and x["path"].endswith((".mp4", "ViTPose-huge-simple_8xb64-210e_coco-256x192.json"))
    )
]
jobs.sort(key=lambda x: (x["size"] > 1e6, "diag" in x["path"]))
assert len(jobs) == 45
with cf.ThreadPoolExecutor(6) as pool:
    list(pool.map(fetch, jobs))
