#!/usr/bin/env bash
# One stand-in for every command that runtime/windows/provision-eda.sh would use to change a Linux
# system. tests/daemon/test_setup_scripts.py copies it under each command's name; it notes the call
# in $STATE/calls and changes files below $ROOT only. git is the real one, limited to local folders.
# $STATE/cut holds "name words": the matching call leaves its work half done and the script is
# killed, as in a power cut. $STATE/broken holds names of tools that fail.
set -u
name="${0##*/}"
echo "$name $*" >>"$STATE/calls"
cut_here() {
  [[ -f "$STATE/cut" && "$name $*" == *"$(cat "$STATE/cut")"* ]] || return 1
  mv "$STATE/cut" "$STATE/cut-done"
}
power_cut() { kill -9 "$SCRIPT_PID"; exit 1; }

case "$name" in
  apt-get)
    if [[ -f "$STATE/half-configured" ]]; then
      echo "E: dpkg was interrupted, you must manually run 'dpkg --configure -a' to correct the problem."
      exit 100
    fi
    if cut_here "$@"; then touch "$STATE/half-configured"; power_cut; fi ;;
  dpkg)
    [[ ! -f "$STATE/locked" ]] || { echo "dpkg: error: the frontend lock is held"; exit 2; }
    rm -f "$STATE/half-configured" ;;
  fallocate)
    echo "empty" >"$3"
    if cut_here "$@"; then power_cut; fi
    [[ ! -f "$STATE/no-swap" ]] || { echo "fallocate failed: No space left on device"; exit 1; } ;;
  mkswap)
    if cut_here "$@"; then power_cut; fi
    echo "swap" >"$1" ;;
  swapon)
    if [[ "$1" == --show* ]]; then cat "$STATE/swaps" 2>/dev/null; exit 0; fi
    if [[ "$(cat "$1" 2>/dev/null)" != swap ]]; then echo "swapon: $1: read swap header failed"; exit 255; fi
    echo "$1" >>"$STATE/swaps" ;;
  id)
    [[ -f "$STATE/account" ]] ;;
  useradd)
    touch "$STATE/account"
    if cut_here "$@"; then power_cut; fi ;;
  install)
    while (($#)); do
      case "$1" in -d) ;; -m | -o | -g) shift ;; *) mkdir -p "$1" ;; esac
      shift
    done ;;
  chmod)
    if [[ "$1" == 0755 ]]; then command -p chmod "$@"; fi ;;  # 0440 would lock the test's own file
  chown | systemctl) ;;
  curl)
    if cut_here "$@"; then power_cut; fi
    cat <<INSTALLER
mkdir -p "$ROOT/nix/var/nix/profiles/default/etc/profile.d" "$ROOT/nix/var/nix/profiles/default/bin" "$ROOT/etc/nix"
cp "$STAND_INS/nix" "$ROOT/nix/var/nix/profiles/default/bin/nix"
echo 'export PATH="$ROOT/nix/var/nix/profiles/default/bin:\$PATH"' >"$ROOT/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh"
echo "extra-experimental-features = nix-command flakes" >"$ROOT/etc/nix/nix.conf"
INSTALLER
    ;;
  git)
    if [[ "$*" == *checkout* ]] && cut_here "$@"; then  # no file was changed yet, and git's lock stays
      while [[ "$1" != -C ]]; do shift; done
      touch "$2/.git/index.lock"
      power_cut
    fi
    "$REAL_GIT" "$@"
    code=$?
    if cut_here "$@"; then
      if [[ "$1" == clone ]]; then  # the files come after the history, and the index last
        find "${!#}" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
        rm -f "${!#}/.git/index"
      fi
      power_cut
    fi
    exit $code ;;
  sudo)
    [[ "$1 $2 $3 $4" == "-u siliconbench bash -lc" ]] || { echo "sudo: not expected: $*"; exit 1; }
    exec bash -c "$5" ;;
  nix)
    if cut_here "$@"; then power_cut; fi
    folder="$PWD" profile=""
    [[ "$1" == develop ]] || exit 1
    shift
    while [[ "$1" != --command ]]; do
      case "$1" in --profile) profile="$2"; shift ;; --*) ;; *) folder="$1" ;; esac
      shift
    done
    tool="$2"
    [[ -f "$folder/flake.nix" ]] || { echo "error: path '$folder' does not contain a 'flake.nix'"; exit 1; }
    if grep -qx "$tool" "$STATE/broken" 2>/dev/null; then
      for line in 1 2 3 4 5 6 7; do echo "$tool message $line"; done
      exit 1
    fi
    case "$tool" in
      true) echo "$folder" >"$profile" ;;
      ciel)
        mkdir -p "$ROOT/opt/siliconbench/pdks/sky130A/libs.tech/openlane"
        echo "# ${!#}" >"$ROOT/opt/siliconbench/pdks/sky130A/libs.tech/openlane/config.tcl" ;;
      *) echo "$tool 1.2.3" ;;
    esac ;;
  verilator)
    echo "Verilator $(cat "$STATE/verilator" 2>/dev/null || echo 5.020) 2024-01-01 rev (Debian 5.020-1)" ;;
  *)
    echo "no stand-in for $name"; exit 98 ;;
esac
