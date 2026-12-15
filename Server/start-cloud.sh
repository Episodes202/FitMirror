#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .venv-cloud/bin/python ]; then
  echo '请先创建 .venv-cloud 并安装 requirements-cloud.txt，详见 CLOUD_API.md。' >&2
  exit 1
fi
exec .venv-cloud/bin/python -m fitmirror.cloud_app
