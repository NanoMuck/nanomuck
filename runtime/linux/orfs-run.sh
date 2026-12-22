#!/usr/bin/env bash
# NanoMuck: run one OpenROAD-flow-scripts stage for an ASAP7 (learning-only) design,
# with the OpenROAD/Yosys/KLayout LibreLane already provides in the managed runtime.
#
# Usage: orfs-run.sh <ORFS commit> <stage: synth|floorplan|place|cts|route|finish>
# Run from the job's design directory, which holds config.mk and constraint.sdc. Results,
# logs and reports are written under ./orfs (ORFS WORK_HOME), never into the ORFS checkout.
#
# ORFS is pinned to the revision whose OpenROAD matches LibreLane 3.0.14's; newer ORFS
# runs synthesis inside a newer OpenROAD and fails. The first run makes a sparse checkout
# of the flow scripts and the ASAP7 platform (~220 MB, network needed once).
set -euo pipefail
commit="$1"
stage="$2"
work="$(pwd)"
base=/opt/siliconbench/sources/orfs
if [[ "$(git -C "$base" rev-parse HEAD 2>/dev/null)" != "$commit" ]]; then
  echo "[nanomuck] Fetching OpenROAD-flow-scripts ${commit:0:7} with the ASAP7 platform"
  if [[ ! -d $base/.git ]]; then
    git clone --depth 1 --filter=blob:none --no-checkout \
      https://github.com/The-OpenROAD-Project/OpenROAD-flow-scripts.git "$base"
  fi
  git -C "$base" sparse-checkout set flow/scripts flow/util flow/platforms/asap7 \
    flow/platforms/common
  git -C "$base" fetch -q --depth 1 --filter=blob:none origin "$commit"
  git -C "$base" checkout -q --detach "$commit"
fi
source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
cd /opt/siliconbench/sources/librelane
WORK="$work" STAGE="$stage" nix develop --accept-flake-config --quiet --command bash -c '
  set -euo pipefail
  cd /opt/siliconbench/sources/orfs/flow
  export YOSYS_EXE=$(command -v yosys) OPENROAD_EXE=$(command -v openroad)
  export KLAYOUT_CMD=$(command -v klayout) FLOW_HOME=$PWD
  # LEC_CHECK=0: ORFS equivalence checking needs kepler-formal, which is not provisioned.
  make DESIGN_CONFIG="$WORK/config.mk" WORK_HOME="$WORK/orfs" LEC_CHECK=0 "$STAGE"
'
