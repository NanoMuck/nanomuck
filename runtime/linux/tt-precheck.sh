#!/usr/bin/env bash
# NanoMuck: run Tiny Tapeout's official precheck (tt-support-tools/precheck) on a tile.
#
# Usage: tt-precheck.sh <tt-support-tools commit> <PDK> <PDK revision> <relative path to <top>.gds>
# Run from a directory that holds info.yaml and submission/<top>.{gds,lef,v}.
#
# The official precheck action installs its own PDK revision (tt-gds-action/precheck), which
# can differ from the revision the tile was built with. This script does the same: the
# first run clones tt-support-tools at the pinned commit, installs the precheck's pinned
# Python requirements, and fetches the PDK revision with ciel into a private cache (network
# needed once per revision). The runtime's build PDK is never modified.
#
# IHP SG13CMOS5L runs inside ll-run.sh (its own LibreLane environment): the precheck then uses
# that environment's Magic and KLayout and the process kit the tile was built with, which is
# also the revision the official precheck installs.
set -euo pipefail
rev="$1"
pdk="$2"
pdk_rev="$3"
gds="$(realpath "$4")"  # absolute: the Verilog check mounts its directory
cache_root="${XDG_CACHE_HOME:-$HOME/.cache}/siliconbench"
cache="$cache_root/tt-support-tools-$rev"
if [[ ! -f "$cache/.siliconbench-ready" ]]; then
  echo "[nanomuck] Setting up Tiny Tapeout precheck (tt-support-tools ${rev:0:7}, one time)"
  rm -rf "$cache"
  mkdir -p "$cache_root"
  git clone --quiet https://github.com/TinyTapeout/tt-support-tools "$cache"
  git -C "$cache" checkout --quiet "$rev"
  # The system's Python, also inside a Nix environment: the pinned wheels need its libraries.
  /usr/bin/python3 -m venv "$cache/.venv"
  "$cache/.venv/bin/pip" install --quiet --disable-pip-version-check \
    -r "$cache/precheck/requirements.txt"
  touch "$cache/.siliconbench-ready"
fi
if [[ "$pdk" == ihp-sg13cmos5l ]]; then
  pdk_root="${PDK_ROOT:?the precheck of $pdk runs inside ll-run.sh}"
  grep -qs -- "$pdk_rev" "$pdk_root/$pdk/SOURCES" \
    || { echo "$pdk in $pdk_root is not revision $pdk_rev" >&2; exit 2; }
else
  case "$pdk" in
    sky130A) family=sky130 ;;
    gf180mcuD) family=gf180mcu ;;
    ihp-sg13g2) family=ihp-sg13g2 ;;
    *) echo "Unsupported precheck PDK: $pdk" >&2; exit 2 ;;
  esac
  pdk_root="$cache_root/precheck-pdks/$family-$pdk_rev"
  if [[ ! -f "$pdk_root/.siliconbench-ready" ]]; then
    echo "[nanomuck] Fetching $pdk ${pdk_rev:0:7} for the precheck (one time)"
    mkdir -p "$pdk_root"
    source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh 2>/dev/null || true
    (cd /opt/siliconbench/sources/librelane &&
     nix develop --accept-flake-config --quiet --command \
       ciel enable --pdk-root "$pdk_root" --pdk-family "$family" "$pdk_rev")
    touch "$pdk_root/.siliconbench-ready"
  fi
fi
# The precheck writes reports next to itself: run a private copy per build.
rm -rf tool
mkdir tool
cp -r "$cache/precheck" "$cache/tech" tool/
cd tool/precheck
export PATH="$cache/.venv/bin:$PATH"
PDK_ROOT="$pdk_root" PDK="$pdk" python precheck.py --gds "$gds"
