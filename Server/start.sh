#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo '请先使用 Python 3.12 创建 .venv 并安装 requirements.txt，详见 README.md。' >&2
  exit 1
fi
exec .venv/bin/python -m fitmirror
