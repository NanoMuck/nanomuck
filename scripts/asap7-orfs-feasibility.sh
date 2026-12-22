#!/usr/bin/env bash
# ASAP7 (predictive 7 nm, learning only) through OpenROAD-flow-scripts, using the
# OpenROAD/Yosys/KLayout that LibreLane 3.0.14 already provides in the managed runtime.
# Not part of the IDE: a reproducible feasibility run for docs/PDKS.md.
#
#   wsl -d NanoMuck -u siliconbench -- bash scripts/asap7-orfs-feasibility.sh [design]
#
# design defaults to gcd (flow/designs/asap7/<design>).
set -euo pipefail

design="${1:-gcd}"
base=/opt/siliconbench/sources/orfs
# The ORFS revision whose pinned OpenROAD is closest to LibreLane 3.0.14's
# (OpenROAD dcf36133, 2026-02-17). Newer ORFS runs synthesis inside OpenROAD and fails.
orfs_commit=a0baaefbb57b81d5be93d47a0bbf876a87effc4c

if [[ ! -d $base/.git ]]; then
  git clone --depth 1 --filter=blob:none --no-checkout \
    https://github.com/The-OpenROAD-Project/OpenROAD-flow-scripts.git "$base"
fi
cd "$base"
git sparse-checkout set flow/scripts flow/util flow/platforms/asap7 flow/platforms/common \
  "flow/designs/asap7/$design" "flow/designs/src/$design"
git fetch -q --depth 1 --filter=blob:none origin "$orfs_commit"
git checkout -q --detach "$orfs_commit"

source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
cd /opt/siliconbench/sources/librelane
DESIGN="$design" nix develop --accept-flake-config --quiet --command bash -c '
  set -euo pipefail
  cd /opt/siliconbench/sources/orfs/flow
  export YOSYS_EXE=$(command -v yosys) OPENROAD_EXE=$(command -v openroad)
  export KLAYOUT_CMD=$(command -v klayout) FLOW_HOME=$PWD
  # LEC_CHECK=0: ORFS equivalence checking needs kepler-formal, which is not provisioned.
  # That check is SKIPPED, so the result is not equivalence-checked.
  make DESIGN_CONFIG=./designs/asap7/$DESIGN/config.mk LEC_CHECK=0
  ls -la results/asap7/$DESIGN/base/6_final.gds
  grep -hE "\"finish__(timing__setup__ws|timing__hold__ws|design__instance__count|design__die__area)\"|detailedroute__route__drc_errors" \
    logs/asap7/$DESIGN/base/*.json | sort -u
'
