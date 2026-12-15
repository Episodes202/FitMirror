"""Build the on-device MediaPipe pose landmark models for the Mini Program.

Two variants, both pruned to the landmark + score outputs and stored as fp16:
- heavy: official MediaPipe pose_landmark_heavy.tflite (Apache-2.0), converted
  with tf2onnx. The TFLite file already stores fp16 weights, so fp16 ONNX loses
  nothing; the runtime computes in fp16 anyway (precisionLevel 1).
- lite: the OpenCV Zoo ONNX conversion of the lite model used since the start.

Steps: verify pinned source -> (heavy) TFLite -> ONNX -> keep only
Identity [1,195] and Identity_1 [1,1] -> fp16 weights with fp32 inputs/outputs
(adds Cast) -> check operators -> split into raw .bin chunks, one per subpackage.

A code package drops .onnx files, and on phones FileSystemManager cannot read
files inside subpackages. Each chunk is therefore the data segment of a minimal
WebAssembly module (model.wasm, kept byte for byte by the packager): the runtime
loads the subpackage, instantiates it with WXWebAssembly and copies the bytes out
of the exported memory, appends the chunks into one file in
wx.env.USER_DATA_PATH, checks MD5 and hands that file to wx.createInferenceSession.
Package limits: 2 MiB per subpackage, 30 MiB for the whole mini program.

Usage (needs onnx, onnxconverter-common; heavy also tensorflow + tf2onnx):
    python tools/mediapipe-onnx/build_model.py [--source-lite F] [--source-heavy F] [--onnx-out DIR]
"""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zlib
from pathlib import Path

import onnx
from onnxconverter_common import float16

ROOT = Path(__file__).resolve().parents[2] / "MiniProgram"
INPUT, OUTPUTS = "input_1", ["Identity", "Identity_1"]  # [1,195] landmarks, [1,1] pose score
CHUNK = 2_000_000  # bytes per subpackage (limit 2 MiB)
TOTAL_LIMIT = 30 * 1024 * 1024
VARIANTS = {
    "heavy": {
        "url": "https://storage.googleapis.com/mediapipe-assets/pose_landmark_heavy.tflite",
        "sha256": "59e42d71bcd44cbdbabc419f0ff76686595fd265419566bd4009ef703ea8e1fe",
        "format": "tflite",
        "version": "mediapipe-pose-landmark-heavy-pruned-fp16-1",
        "prefix": "packageHeavy",
        "ops": {
            "Add",
            "Cast",
            "Clip",
            "Conv",
            "MaxPool",
            "Pad",
            "Reshape",
            "Resize",
            "Sigmoid",
            "Transpose",
        },
    },
    "lite": {
        "url": "https://huggingface.co/opencv/pose_estimation_mediapipe/resolve/8cd55743af63a8578effaf144a68cb58f6450fe9/pose_estimation_mediapipe_2023mar.onnx",
        "sha256": "9d89c599319a18fb7d2e28451a883476164543182bafca5f09eb2cf767ed2f3f",
        "format": "onnx",
        "version": "mediapipe-pose-landmark-lite-2023mar-pruned-fp16-1",
        "prefix": "packageLite",
        "ops": {"Add", "Cast", "Clip", "Conv", "MaxPool", "Pad", "Reshape", "Sigmoid", "Transpose"},
    },
}


def source_bytes(spec, path):
    data = (
        Path(path).read_bytes() if path else urllib.request.urlopen(spec["url"], timeout=300).read()
    )
    digest = hashlib.sha256(data).hexdigest()
    if digest != spec["sha256"]:
        raise SystemExit(f"{spec['url']}: source SHA-256 mismatch {digest}")
    return data


def build(name, spec, source):
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp, "src.onnx")
        if spec["format"] == "tflite":
            Path(tmp, "src.tflite").write_bytes(source)
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "tf2onnx.convert",
                    "--tflite",
                    str(Path(tmp, "src.tflite")),
                    "--output",
                    str(src),
                    "--opset",
                    "13",
                ],
                check=True,
                capture_output=True,
            )
        else:
            src.write_bytes(source)
        pruned = Path(tmp, "pruned.onnx")
        onnx.utils.extract_model(str(src), str(pruned), [INPUT], OUTPUTS)
        model = float16.convert_float_to_float16(onnx.load(str(pruned)), keep_io_types=True)
    onnx.checker.check_model(model)
    ops = {node.op_type for node in model.graph.node}
    if not ops <= spec["ops"]:
        raise SystemExit(f"{name}: unexpected operators {sorted(ops - spec['ops'])}")
    return model.SerializeToString(), sorted(ops)


def leb(n):
    out = bytearray()
    while True:
        byte, n = n & 0x7F, n >> 7
        out.append(byte | (0x80 if n else 0))
        if not n:
            return bytes(out)


def wasm_with_data(payload):
    """Module with one memory exported as "m" holding `payload` at offset 0.
    The payload is the file's last bytes, so a plain file read can slice it too."""
    section = lambda sid, body: bytes([sid]) + leb(len(body)) + body
    pages = -(-len(payload) // 65536)
    memory = section(5, leb(1) + b"\x00" + leb(pages))
    export = section(7, leb(1) + leb(1) + b"m" + b"\x02" + leb(0))
    data = section(11, leb(1) + b"\x00\x41\x00\x0b" + leb(len(payload)) + payload)
    return b"\x00asm\x01\x00\x00\x00" + memory + export + data


def write_chunks(name, spec, model):
    for old in ROOT.glob(spec["prefix"] + "*"):
        shutil.rmtree(old)
    chunks = []
    for index in range(0, len(model), CHUNK):
        root = f"{spec['prefix']}{len(chunks) + 1:02d}"
        (ROOT / root).mkdir()
        payload = model[index : index + CHUNK]
        module = wasm_with_data(payload)
        (ROOT / root / "model.wasm").write_bytes(module)
        # Mini programs download a subpackage when one of its JS files is
        # require.async'ed (wx.loadSubpackage is a mini-game API).
        (ROOT / root / "index.js").write_text("module.exports='" + root + "';\n", encoding="ascii")
        chunks.append(
            {
                "name": f"{name}{len(chunks) + 1:02d}",
                "root": root,
                "file": root + "/model.wasm",
                "bytes": len(payload),
                "offset": len(module) - len(payload),
            }
        )
    return chunks


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-lite", help="local copy of the pinned lite ONNX")
    parser.add_argument("--source-heavy", help="local copy of the pinned heavy TFLite")
    parser.add_argument(
        "--onnx-out", help="also write each built .onnx into this directory (for tests)"
    )
    args = parser.parse_args()
    models, subpackages = {}, []
    for name, spec in VARIANTS.items():
        model, ops = build(name, spec, source_bytes(spec, getattr(args, "source_" + name)))
        if args.onnx_out:
            Path(args.onnx_out, f"{name}.onnx").write_bytes(model)
        chunks = write_chunks(name, spec, model)
        subpackages += [{"root": c["root"], "name": c["name"], "pages": []} for c in chunks]
        # md5 is checked natively on device (FileSystemManager.getFileInfo); crc32 is the JS fallback.
        models[name] = {
            "version": spec["version"],
            "bytes": len(model),
            "md5": hashlib.md5(model).hexdigest(),
            "crc32": zlib.crc32(model),
            "sha256": hashlib.sha256(model).hexdigest(),
            "input": INPUT,
            "outputs": OUTPUTS,
            "operators": ops,
            "precision": "fp16 weights, fp32 inputs/outputs",
            "source": spec["url"],
            "source_sha256": spec["sha256"],
            "license": "Apache-2.0",
            "chunks": chunks,
        }
    loaders = [
        f"  {json.dumps(c['name'])}:()=>require.async('../{c['root']}/index.js')"
        for m in models.values()
        for c in m["chunks"]
    ]
    (ROOT / "utils" / "mediapipe-model.js").write_text(
        "/* Generated by tools/mediapipe-onnx/build_model.py. Do not edit. */\n"
        "'use strict';\n"
        f"const MODELS={json.dumps(models, ensure_ascii=False, indent=1)};\n"
        "// Static paths so the compiler packages each chunk subpackage; requiring one downloads it.\n"
        "const LOADERS={\n" + ",\n".join(loaders) + "\n};\n"
        "module.exports={MODELS,LOADERS};\n",
        encoding="utf-8",
    )
    app_path = ROOT / "app.json"
    app = json.loads(app_path.read_text(encoding="utf-8"))
    keep = [
        s
        for s in app.get("subpackages", [])
        if not s["root"].startswith(("packagePose", "packageHeavy", "packageLite"))
    ]
    app["subpackages"] = keep + subpackages
    app_path.write_text(json.dumps(app, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for old in ROOT.glob("packagePose*"):
        shutil.rmtree(old)
    total = sum(m["bytes"] for m in models.values())
    if total > TOTAL_LIMIT - 1_000_000:  # leave room for the main package
        raise SystemExit(f"models use {total} bytes, too close to the 30 MiB package limit")
    print(
        json.dumps(
            {
                name: {"bytes": m["bytes"], "chunks": len(m["chunks"]), "operators": m["operators"]}
                for name, m in models.items()
            }
        )
    )


if __name__ == "__main__":
    main()
