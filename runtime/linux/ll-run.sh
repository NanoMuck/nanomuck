#!/usr/bin/env bash
# NanoMuck: run a process node that needs a newer LibreLane than the runtime's own.
#
# Usage:
#   ll-run.sh <LibreLane commit> <source hash> <PDK family> <PDK commit> <PDK> librelane [arguments...]
#   ll-run.sh <LibreLane commit> <source hash> <PDK family> <PDK commit> <PDK> exec <command> [arguments...]
#
# IHP SG13CMOS5L needs Magic 8.3.657 and ciel 3 (see TinyTapeout/tt-gds-action), which came
# with LibreLane 3.1; the runtime's LibreLane 3.0.14 has neither. Each step runs in that
# LibreLane's own Nix environment: its flake.lock pins every tool, and Nix refuses a source
# that does not match <source hash>. Nothing replaces the runtime's own toolchain or PDKs:
#   /nix/store                          the tools (LibreLane's published binaries)
#   /opt/siliconbench/pdks-ll/<commit>  the PDK, enabled with that environment's ciel
# The first run downloads both (network needed once). When that fails, the exit code is 75.
#   librelane  names the tools it uses, then runs LibreLane with this PDK
#   exec       runs any command with the environment's tools, PDK_ROOT and PDK
set -euo pipefail
rev="$1"
nar_hash="$2"
family="$3"
pdk_rev="$4"
pdk="$5"
mode="$6"
shift 6
[[ "$rev" =~ ^[0-9a-f]{40}$ && "$pdk_rev" =~ ^[0-9a-f]{40}$ ]] \
  || { echo "ll-run.sh needs full commit hashes" >&2; exit 2; }
unprepared() { echo "[nanomuck] $1" >&2; exit 75; }
nix_profile=/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
[[ -f "$nix_profile" ]] || unprepared "This runtime has no Nix, which $pdk needs for its own LibreLane"
source "$nix_profile"
caller_path="$PATH"
export PATH="/nix/var/nix/profiles/default/bin:/usr/bin:/bin"

# In a flake address the hash's "+", "/" and "=" must be escaped.
escaped="${nar_hash//+/%2B}"; escaped="${escaped//\//%2F}"; escaped="${escaped//=/%3D}"
flake="github:librelane/librelane/$rev?narHash=$escaped"
develop=(nix develop --accept-flake-config --quiet "$flake" --command)

pdk_root="/opt/siliconbench/pdks-ll/${pdk_rev:0:12}"
ready="$pdk_root/.siliconbench-ready-${rev:0:12}"
if [[ ! -f "$ready" ]]; then
  mkdir -p "$pdk_root" || unprepared "$pdk_root could not be created"
  # Two first builds at the same time: the second waits for the first one's download.
  exec 9>"$pdk_root/.siliconbench-lock"
  flock -n 9 || {
    echo "[nanomuck] Waiting for another download of $pdk and its LibreLane to finish"
    flock 9
  }
  if [[ ! -f "$ready" ]]; then
    echo "[nanomuck] Preparing $pdk ${pdk_rev:0:7} and LibreLane ${rev:0:7}: the first use" \
         "downloads them, which can take more than ten minutes"
    # The profile keeps the tools when Nix cleans up (as provision-eda.sh does for its own).
    gcroots=/opt/siliconbench/gcroots
    mkdir -p "$gcroots" || unprepared "$gcroots could not be created"
    nix develop --accept-flake-config --quiet --profile "$gcroots/ll-${rev:0:12}" "$flake" \
      --command ciel enable "$pdk_rev" --pdk-root "$pdk_root" --pdk-family "$family" \
      --include-libraries all \
      || unprepared "LibreLane ${rev:0:7} or $pdk could not be downloaded; the lines above say why"
    grep -qs -- "$pdk_rev" "$pdk_root/$pdk/SOURCES" \
      || unprepared "The PDK release ${pdk_rev:0:7} did not install $pdk"
    touch "$ready"
  fi
  exec 9>&-
fi

# exec: a stop signal has to reach the tool itself, not this script.
case "$mode" in
  librelane)
    exec "${develop[@]}" bash -c '
      name() { printf "[nanomuck] tool %s: %s\n" "$1" "$("${@:2}" </dev/null 2>/dev/null | head -n 1)"; }
      name yosys yosys --version
      name openroad openroad -version
      name klayout klayout -v
      name magic magic --version
      name netgen netgen -batch quit
      printf "[nanomuck] tool pdk: %s %s\n" "$2" "$(head -n 1 "$1/$2/SOURCES")"
      exec librelane --manual-pdk --pdk-root "$1" --pdk "$2" "${@:3}"' \
      ll-run "$pdk_root" "$pdk" "$@"
    ;;
  exec)
    export PDK_ROOT="$pdk_root" PDK="$pdk" PATH="$PATH:$caller_path"
    exec "${develop[@]}" "$@"
    ;;
  *)
    echo "unknown mode $mode" >&2
    exit 2
    ;;
esac
