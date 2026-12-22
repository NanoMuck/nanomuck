#!/usr/bin/env bash
# Regenerate the Yosys JSON fixtures for tests/daemon/test_cdc.py (run inside the runtime).
set -euo pipefail
cd "$(dirname "$0")"
for module in single unsynced synced asyncreset; do
  yosys -q -p "read_verilog -sv $module.v; hierarchy -top $module; proc; flatten; opt_clean; write_json $module.json"
done
ls -la ./*.json
