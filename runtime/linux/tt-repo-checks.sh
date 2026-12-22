#!/usr/bin/env bash
# NanoMuck: run an exported Tiny Tapeout repository's own CI checks locally, with the
# commands of the shuttle's official workflows:
#   test     (.github/workflows/test.yaml)       cocotb RTL test, check_results
#   gl_test  (tt-gds-action/gl_test)             cocotb on the gate-level netlist + PDK cells
#   docs     (tt-gds-action/docs)                tt_tool.py --check-docs
#
# Usage: tt-repo-checks.sh <tt-support-tools commit> <PDK_ROOT> [PDK] [tt_tool flag, e.g. --gf]
# Run from a working copy of the exported repository with test/gate_level_netlist.v in place.
# Prints one "NANOMUCK-RESULT <check> pass|fail" line per check. Network is needed the
# first time (pinned Python packages, tt-support-tools).
# On IHP it runs in the process's own environment (ll-run.sh exec): the official gl_test uses
# Icarus 13 there, and the cell models stay undriven ("x") on the runtime's Icarus 12.
set -uo pipefail
rev="$1"
pdk_root="$2"
pdk="${3:-sky130A}"
tt_args="${4:-}"
repo="$(pwd)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/siliconbench"
mkdir -p "$cache"

# cocotb and pytest at the versions in the template's test/requirements.txt.
req_hash="$(sha256sum test/requirements.txt | cut -c1-12)"
cocotb_env="$cache/tt-cocotb-$req_hash"
# The simulator loads the Python of this environment into itself, so both come from one place.
if [[ "$(command -v python3)" != /usr/bin/python3 ]]; then
  cocotb_env+="-$(python3 -c 'import sys; print(sys.implementation.cache_tag)')"
fi
# The marker alone is not enough: NanoMuck 0.5.0-rc.1 and older wrote it after a failed install.
if [[ ! -f "$cocotb_env/.siliconbench-ready" ]] \
    || ! "$cocotb_env/bin/python" -c 'import cocotb, pytest' 2>/dev/null; then
  echo "[nanomuck] Installing the template's test requirements (one time)"
  rm -rf "$cocotb_env"
  python3 -m venv "$cocotb_env" \
    && "$cocotb_env/bin/pip" install --quiet --disable-pip-version-check -r test/requirements.txt \
    && touch "$cocotb_env/.siliconbench-ready" \
    || { echo "[nanomuck] The test requirements could not be installed; no check ran"; exit 75; }
fi
echo "[nanomuck] $(iverilog -V 2>&1 | head -1); cocotb $("$cocotb_env/bin/python" -c 'import cocotb; print(cocotb.__version__)')"

result() { echo "NANOMUCK-RESULT $1 $2"; }
failed_xml() { [[ ! -f "$1" ]] || grep -qE '<(failure|error)' "$1"; }

# test: RTL simulation exactly as test.yaml runs it.
(
  export PATH="$cocotb_env/bin:$PATH"
  cd test && rm -f results.xml && make clean >/dev/null && make \
    && python -m cocotb_tools.check_results results.xml
) && result test pass || result test fail
cp -f test/results.xml results-test.xml 2>/dev/null || true

# gl_test: gate-level simulation as tt-gds-action/gl_test runs it.
(
  export PATH="$cocotb_env/bin:$PATH" PDK_ROOT="$pdk_root" PDK="$pdk"
  cd test && rm -f tb.vcd tb.fst results.xml && make clean >/dev/null && GATES=yes make \
    && test -f results.xml && ! failed_xml results.xml
) && result gl_test pass || result gl_test fail
cp -f test/results.xml results-gl_test.xml 2>/dev/null || true

# docs: tt_tool.py --check-docs from the pinned tt-support-tools.
tools="$cache/tt-support-tools-docs-$rev"
if [[ ! -f "$tools/.siliconbench-ready" ]] \
    || ! "$tools/.venv/bin/python" -c 'import sys; sys.path.insert(0, sys.argv[1]); import project' \
         "$tools" 2>/dev/null; then
  echo "[nanomuck] Setting up tt-support-tools ${rev:0:7} for the docs check (one time)"
  rm -rf "$tools"
  git clone --quiet https://github.com/TinyTapeout/tt-support-tools "$tools" \
    && git -C "$tools" checkout --quiet "$rev" \
    && /usr/bin/python3 -m venv "$tools/.venv" \
    && "$tools/.venv/bin/pip" install --quiet --disable-pip-version-check -r "$tools/requirements.txt" \
    && touch "$tools/.siliconbench-ready" \
    || { echo "[nanomuck] tt-support-tools could not be installed; the docs check did not run"; exit 1; }
fi
rm -rf tt && cp -r "$tools" tt && rm -rf tt/.venv
"$tools/.venv/bin/python" ./tt/tt_tool.py --check-docs $tt_args && result docs pass || result docs fail
