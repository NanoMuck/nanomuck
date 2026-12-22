#!/usr/bin/env bash
# NanoMuck: run the wafer.space toolchain for a GF180MCU run target.
#
# Usage:
#   ws-run.sh <flake dir> <PDK commit> librelane [librelane arguments...]
#   ws-run.sh <flake dir> <PDK commit> precheck <precheck dir> <gds> <slot> <top> <out dir> [cob]
#
# Each step runs in the Nix environment wafer.space itself uses: the project template's
# flake for the build (it locks a LibreLane 3.1 development revision; the runtime's LibreLane
# 3.0.14 rejects the template configuration) and the precheck's flake for the precheck (it
# adds qrcode/pillow for the ID cells and procps for the density deck). <flake dir> holds
# only that pinned flake.nix and flake.lock. Nothing replaces the runtime's own toolchain:
#   /opt/siliconbench/sources/ws-flakes/<lock hash>   the flake, copied out of the project
#   /opt/siliconbench/pdks-ws/<commit>                gf180mcu open_pdks enabled with ciel
# The first run downloads both (network needed once; the Nix toolchain is several GB).
set -euo pipefail
flake_src="$1"
pdk_rev="$2"
mode="$3"
shift 3
source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
export PATH="/nix/var/nix/profiles/default/bin:/usr/bin:/bin"

lock_hash="$(cat "$flake_src/flake.nix" "$flake_src/flake.lock" | sha256sum | cut -c1-16)"
flake="/opt/siliconbench/sources/ws-flakes/$lock_hash"
if [[ ! -f "$flake/flake.lock" ]]; then
  echo "[nanomuck] Preparing the wafer.space Nix environment $lock_hash (first use downloads it)"
  mkdir -p "$flake"
  cp "$flake_src/flake.nix" "$flake_src/flake.lock" "$flake/"
fi
pdk_root="/opt/siliconbench/pdks-ws/${pdk_rev:0:12}"
# The LibreLane commit the flake.lock pins. The template's lock (1.5.8) records a NAR hash
# that neither GitHub's archive nor a git checkout of that commit reproduces, so Nix would
# refuse it; pinning the input to the same commit recomputes the hash from the real source.
librelane_rev="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["nodes"]["librelane"]["locked"]["rev"])' "$flake/flake.lock")"
run() {
  nix develop --accept-flake-config --quiet "path:$flake"     --override-input librelane "github:librelane/librelane/$librelane_rev" --command "$@"
}
if [[ ! -d "$pdk_root/gf180mcuD" ]]; then
  echo "[nanomuck] Fetching gf180mcuD ${pdk_rev:0:7} for the wafer.space target (one time)"
  mkdir -p "$pdk_root"
  run ciel enable "$pdk_rev" --pdk-root "$pdk_root" --pdk-family gf180mcu --include-libraries all
fi

case "$mode" in
  librelane)
    # The versions go into the record of the run, as in ll-run.sh.
    run bash -c '
      name() { printf "[nanomuck] tool %s: %s\n" "$1" "$("${@:2}" </dev/null 2>/dev/null | head -n 1)"; }
      name yosys yosys --version
      name openroad openroad -version
      name klayout klayout -v
      name magic magic --version
      name netgen netgen -batch quit
      exec librelane --manual-pdk --pdk-root "$1" "${@:2}"' ws-run "$pdk_root" "$@"
    ;;
  precheck)
    precheck_dir="$1"; gds="$2"; slot="$3"; top="$4"; out="$5"; cob="${6:-no-cob}"
    extra=()
    # Chip-on-board packaging: the precheck also checks the ID cells and the pad mask.
    [[ "$cob" == "cob" ]] && extra+=(--cob)
    mkdir -p "$out"
    gds="$(realpath "$gds")"
    out="$(realpath "$out")"
    cd "$precheck_dir"
    # COLUMNS: without a window LibreLane breaks every line after 80 characters.
    COLUMNS=500 PDK_ROOT="$pdk_root" PDK=gf180mcuD \
      run python3 precheck.py --input "$gds" --top "$top" --slot "$slot" --dir "$out" \
      --run-tag precheck --threads "${SB_CHECK_THREADS:-max}" --workers "${SB_CHECK_WORKERS:-1}" "${extra[@]}"
    ;;
  *)
    echo "unknown mode $mode" >&2
    exit 2
    ;;
esac
