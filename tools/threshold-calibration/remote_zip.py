"""Read a remote zip by HTTP range requests: list entries, extract selected ones.

usage: remote_zip.py list
       remote_zip.py get OUTDIR PATTERN...   (fnmatch patterns on entry names)
Members are written only under OUTDIR with sanitized relative paths.
"""

import fnmatch
import os
import struct
import subprocess
import sys
import zlib
from concurrent.futures import ThreadPoolExecutor

URL = "https://s3.eu-west-2.amazonaws.com/vradu.uk/mm-fit.zip"
SIZE = 1742309258


def fetch(start, end):  # inclusive range, split into parallel 4 MB parts
    parts = [(s, min(s + (4 << 20) - 1, end)) for s in range(start, end + 1, 4 << 20)]

    def one(r):
        for _ in range(5):
            out = subprocess.run(
                ["curl", "-sf", "-r", f"{r[0]}-{r[1]}", URL], capture_output=True
            ).stdout
            if len(out) == r[1] - r[0] + 1:
                return out
        raise RuntimeError(f"range {r} failed")

    with ThreadPoolExecutor(8) as pool:
        return b"".join(pool.map(one, parts))


def entries():
    tail = fetch(SIZE - 65536, SIZE - 1)
    i = tail.rfind(b"PK\x05\x06")
    cd_size, cd_off = struct.unpack("<II", tail[i + 12 : i + 20])
    if cd_off == 0xFFFFFFFF:  # zip64
        j = tail.rfind(b"PK\x06\x06")
        cd_size, cd_off = struct.unpack("<QQ", tail[j + 40 : j + 56])
    cd = fetch(cd_off, cd_off + cd_size - 1)
    out, p = [], 0
    while cd[p : p + 4] == b"PK\x01\x02":
        (method,) = struct.unpack("<H", cd[p + 10 : p + 12])
        crc, csize, usize = struct.unpack("<III", cd[p + 16 : p + 28])
        nlen, xlen, clen = struct.unpack("<HHH", cd[p + 28 : p + 34])
        (off,) = struct.unpack("<I", cd[p + 42 : p + 46])
        name = cd[p + 46 : p + 46 + nlen].decode("utf-8", "replace")
        extra = cd[p + 46 + nlen : p + 46 + nlen + xlen]
        q = 0
        while q < len(extra):
            hid, hl = struct.unpack("<HH", extra[q : q + 4])
            if hid == 1:
                vals, k = list(struct.unpack(f"<{hl // 8}Q", extra[q + 4 : q + 4 + hl // 8 * 8])), 0
                if usize == 0xFFFFFFFF:
                    usize = vals[k]
                    k += 1
                if csize == 0xFFFFFFFF:
                    csize = vals[k]
                    k += 1
                if off == 0xFFFFFFFF:
                    off = vals[k]
            q += 4 + hl
        out.append(dict(name=name, method=method, crc=crc, csize=csize, usize=usize, off=off))
        p += 46 + nlen + xlen + clen
    return out


def extract(entry, outdir):
    head = fetch(entry["off"], entry["off"] + 29)
    nlen, xlen = struct.unpack("<HH", head[26:30])
    start = entry["off"] + 30 + nlen + xlen
    data = fetch(start, start + entry["csize"] - 1) if entry["csize"] else b""
    if entry["method"] == 8:
        data = zlib.decompress(data, -15)
    elif entry["method"] != 0:
        raise RuntimeError(f"method {entry['method']}")
    if zlib.crc32(data) != entry["crc"]:
        raise RuntimeError("crc mismatch " + entry["name"])
    rel = os.path.normpath(entry["name"]).lstrip("/")
    if rel.startswith(".."):
        raise RuntimeError("unsafe path " + entry["name"])
    path = os.path.join(outdir, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


if __name__ == "__main__":
    items = entries()
    if sys.argv[1] == "list":
        for e in items:
            print(e["csize"], e["usize"], e["name"])
    else:
        outdir, pats = sys.argv[2], sys.argv[3:]
        for e in items:
            if not e["name"].endswith("/") and any(fnmatch.fnmatch(e["name"], p) for p in pats):
                extract(e, outdir)
                print("ok", e["usize"], e["name"], flush=True)
