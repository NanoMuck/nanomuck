#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e '.[dev]'
npm install
python -m nanomuckd &
daemon_pid=$!
trap 'kill "$daemon_pid" 2>/dev/null || true' EXIT

for _ in $(seq 1 40); do
  if python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8765/api/v1/health")' 2>/dev/null; then
    break
  fi
  sleep 0.25
done

npm run tauri -- dev

