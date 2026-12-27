#!/usr/bin/env bash
set -euo pipefail

install_sky130=true
install_toolchain=true
librelane_release="3.0.14"
# The commit this release was checked with (runtime/toolchains/lts-candidate.json). A tag can move.
librelane_commit="f24e0ea5db2260719e9a0c7d51d07db74a87fa23"
checked_verilator="5.020"
cace_commit="d71c8da5f8d8a5bfb4cfb2640714bdd374a9b84a"
for option in "$@"; do
  if [[ "$option" == "--no-sky130" ]]; then install_sky130=false; fi
  if [[ "$option" == "--minimal" ]]; then install_toolchain=false; fi
done

export DEBIAN_FRONTEND=noninteractive
echo "[nanomuck] Installing base packages"
# A setup that was cut off may have left packages half installed: finish those first. Ubuntu's own
# background update may hold the lock: dpkg gives up at once, apt-get waits for up to ten minutes.
dpkg --configure -a || true
apt_get=(apt-get -o DPkg::Lock::Timeout=600 -o Acquire::Retries=3)
"${apt_get[@]}" update
"${apt_get[@]}" install -y ca-certificates curl git sudo xz-utils python3 python3-venv python3-pip verilator iverilog \
  xvfb x11vnc novnc python3-websockify xdotool graphviz xdot
verilator_version="$(verilator --version 2>/dev/null | awk '{ print $2 }' || true)"
if [[ "$verilator_version" != "$checked_verilator" ]]; then
  echo "[nanomuck] Warning: Verilator ${verilator_version:-(no answer)} was installed, this release was checked with $checked_verilator. If a project's lock file records another Verilator than yours, an RTL to GDS run that also simulates is refused; nothing else compares it."
fi

# Large LibreLane closures can exceed WSL's default memory plus 2 GiB swap on
# 16 GiB hosts. Keep extra swap inside this distribution's user-selected VHD.
install -d -m 0700 /var/lib/siliconbench
swap_file=/var/lib/siliconbench/swapfile
make_swap() {  # under another name until it is complete, so that a cut-off setup leaves no half file
  fallocate -l 8G "$swap_file.new" && chmod 0600 "$swap_file.new" &&
    mkswap "$swap_file.new" && mv -f "$swap_file.new" "$swap_file"
}
if ! swapon --show=NAME --noheadings | grep -Fxq "$swap_file"; then
  if [[ ! -f "$swap_file" ]]; then make_swap || true; fi
  # Make a file that Linux refuses once more: an older setup may have left it half made.
  swapon "$swap_file" || { make_swap && swapon "$swap_file"; } || {
    rm -f "$swap_file.new"
    echo "[nanomuck] Warning: the 8 GB swap file could not be turned on. Large designs may run out of memory."
  }
fi
if ! grep -Fq "$swap_file none swap sw 0 0" /etc/fstab; then
  printf '%s none swap sw 0 0\n' "$swap_file" >>/etc/fstab
fi
# Under WSL, systemd ignores swap entries in /etc/fstab ("Running in a container"), so
# the swap file was active only until the distribution first restarted. Enable it at boot.
cat >/etc/systemd/system/siliconbench-swap.service <<EOF
[Unit]
Description=NanoMuck swap file (systemd ignores fstab swap under WSL)
ConditionPathExists=$swap_file

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'swapon --show=NAME --noheadings | grep -Fxq $swap_file || swapon $swap_file'

[Install]
WantedBy=multi-user.target
EOF
systemctl enable siliconbench-swap.service

if ! id siliconbench >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash siliconbench
fi
printf 'siliconbench ALL=(ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/siliconbench
chmod 0440 /etc/sudoers.d/siliconbench
cat >/etc/wsl.conf <<'EOF'
[boot]
systemd=true
[user]
default=siliconbench
EOF

# WSL runs every session in systemd's init.scope. With systemd's default OOMPolicy=stop,
# one process killed by the kernel's OOM killer (a large STA or synthesis run) made
# systemd stop the whole scope: every session, and every later one, was killed after the
# 90 s stop timeout until the distribution restarted. Let the killed process fail alone.
install -d /etc/systemd/system.conf.d
cat >/etc/systemd/system.conf.d/siliconbench.conf <<'EOF'
[Manager]
DefaultOOMPolicy=continue
EOF

if ! $install_toolchain; then
  echo "[nanomuck] Managed Linux runtime configured without EDA tools"
  exit 0
fi

echo "[nanomuck] Installing Nix with the FOSSi binary cache"
if [[ ! -e /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh ]]; then
  curl --proto '=https' --tlsv1.2 -fsSL https://artifacts.nixos.org/nix-installer | sh -s -- install --no-confirm --extra-conf '
extra-substituters = https://nix-cache.fossi-foundation.org
extra-trusted-public-keys = nix-cache.fossi-foundation.org:3+K59iFwXqKsL7BNu6Guy0v+uTlwsxYQxjspXzqLYQs=
extra-experimental-features = nix-command flakes
'
fi
source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh

# Keep large EDA closures reliable on typical 16 GiB Windows hosts. Nix otherwise
# opens enough parallel cache transfers to exhaust WSL's default memory ceiling.
if ! grep -Eq "(NanoMuck|Wafersmith|SiliconBench) resource limits" /etc/nix/nix.conf; then
  cat >>/etc/nix/nix.conf <<'EOF'

# NanoMuck resource limits
max-jobs = 1
cores = 2
max-substitution-jobs = 1
http-connections = 1
download-buffer-size = 8388608
nar-buffer-size = 8388608
trusted-users = root siliconbench
EOF
fi
grep -q '^max-substitution-jobs =' /etc/nix/nix.conf || printf '%s\n' 'max-substitution-jobs = 1' >> /etc/nix/nix.conf
grep -q '^nar-buffer-size =' /etc/nix/nix.conf || printf '%s\n' 'nar-buffer-size = 8388608' >> /etc/nix/nix.conf
grep -q '^trusted-users =' /etc/nix/nix.conf || printf '%s\n' 'trusted-users = root siliconbench' >> /etc/nix/nix.conf
sed -i 's/^max-jobs = .*/max-jobs = 1/; s/^cores = .*/cores = 2/; s/^max-substitution-jobs = .*/max-substitution-jobs = 1/; s/^http-connections = .*/http-connections = 1/; s/^download-buffer-size = .*/download-buffer-size = 8388608/; s/^nar-buffer-size = .*/nar-buffer-size = 8388608/; s/^trusted-users = .*/trusted-users = root siliconbench/' /etc/nix/nix.conf
systemctl restart nix-daemon.service

install -d -o siliconbench -g siliconbench /opt/siliconbench/sources /opt/siliconbench/pdks
echo "[nanomuck] Downloading LibreLane $librelane_release"
librelane_git() { git -c safe.directory=/opt/siliconbench/sources/librelane -C /opt/siliconbench/sources/librelane "$@"; }
if [[ ! -f /opt/siliconbench/sources/librelane/.git/index ]]; then  # git writes it last: without it the copy is incomplete
  rm -rf /opt/siliconbench/sources/librelane
  git clone --depth 1 --branch "$librelane_release" https://github.com/librelane/librelane.git /opt/siliconbench/sources/librelane
fi
if [[ "$(librelane_git rev-parse HEAD)" != "$librelane_commit" ]]; then
  librelane_git fetch --depth 1 origin "+refs/tags/$librelane_release:refs/tags/$librelane_release"
  found_commit="$(librelane_git rev-parse "refs/tags/$librelane_release^{commit}")"
  if [[ "$found_commit" != "$librelane_commit" ]]; then
    echo "[nanomuck] Checking LibreLane $librelane_release: expected commit $librelane_commit, found $found_commit"
    exit 1
  fi
  rm -f /opt/siliconbench/sources/librelane/.git/index.lock
  librelane_git checkout --detach "$librelane_commit"
fi
chown -R siliconbench:siliconbench /opt/siliconbench

make_wrapper() {
  local tool="$1" source_dir="$2" version_args="$3"
  cat >"/usr/local/bin/$tool" <<EOF
#!/usr/bin/env bash
set -e
source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
# Do not let this wrapper resolve itself again if a development shell omits
# the requested tool. Nix adds the real package paths ahead of this base PATH.
export PATH="/nix/var/nix/profiles/default/bin:/usr/bin:/bin"
if [[ "\${1:-}" == "--version" ]]; then
  exec nix develop --accept-flake-config --quiet "$source_dir" --command "$tool" $version_args
fi
exec nix develop --accept-flake-config --quiet "$source_dir" --command "$tool" "\$@"
EOF
  chmod 0755 "/usr/local/bin/$tool"
}

make_wrapper librelane /opt/siliconbench/sources/librelane "--version"
make_wrapper yosys /opt/siliconbench/sources/librelane "-V"
make_wrapper openroad /opt/siliconbench/sources/librelane "-version"
make_wrapper klayout /opt/siliconbench/sources/librelane "-v"
make_wrapper magic /opt/siliconbench/sources/librelane "--version"
make_wrapper netgen /opt/siliconbench/sources/librelane "-batch version"

if $install_sky130; then
  echo "[nanomuck] Downloading the LibreLane-pinned SKY130 PDK"
  sudo -u siliconbench bash -lc '
    source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
    cd /opt/siliconbench/sources/librelane
    export PDK_ROOT=/opt/siliconbench/pdks
    pdk_revision="$(awk '\''$1 == "sky130:" { print $2 }'\'' librelane/pdk_hashes.yaml)"
    test -n "$pdk_revision"
    nix develop --command ciel enable --pdk-root "$PDK_ROOT" --pdk sky130 "$pdk_revision"
  '
  test -f /opt/siliconbench/pdks/sky130A/libs.tech/openlane/config.tcl
fi

# Xschem, ngspice and CACE come last and only warn: digital design does not need them.
cace_git() { git -c safe.directory=/opt/siliconbench/sources/cace -C /opt/siliconbench/sources/cace "$@"; }
install_cace() {
  if [[ ! -d /opt/siliconbench/sources/cace/.git ]]; then
    rm -rf /opt/siliconbench/sources/cace
    git init /opt/siliconbench/sources/cace || return 1
  fi
  if [[ "$(cace_git rev-parse HEAD 2>/dev/null)" != "$cace_commit" ]]; then
    rm -f /opt/siliconbench/sources/cace/.git/index.lock
    cace_git remote add origin https://github.com/efabless/cace.git 2>/dev/null ||
      cace_git remote set-url origin https://github.com/efabless/cace.git || return 1
    cace_git fetch --depth 1 origin "$cace_commit" && cace_git checkout --detach "$cace_commit" || return 1
  fi
  chown -R siliconbench:siliconbench /opt/siliconbench/sources/cace
}
echo "[nanomuck] Downloading CACE for Xschem and ngspice"
if install_cace; then
  make_wrapper cace /opt/siliconbench/sources/cace "--version"
  make_wrapper xschem /opt/siliconbench/sources/cace "--version"
  make_wrapper ngspice /opt/siliconbench/sources/cace "--version"
else
  echo "[nanomuck] Warning: Xschem, ngspice and CACE could not be installed. Digital design works without them."
fi

# A Nix garbage collection must not remove the tool environments, least of all when opening a
# panel may not download or build them again (NANOMUCK_NIX_OFFLINE_READS=1): a profile in this
# folder keeps each one.
install -d -o siliconbench -g siliconbench /opt/siliconbench/gcroots
for environment in librelane cace; do
  if [[ ! -x "/usr/local/bin/$environment" ]]; then continue; fi  # not installed: warned above
  echo "[nanomuck] Installing $([ $environment = cace ] && echo 'Xschem, ngspice and CACE' || echo 'OpenROAD, KLayout, Magic and the other chip tools')"
  sudo -u siliconbench bash -lc "source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
    nix develop --accept-flake-config --quiet --profile /opt/siliconbench/gcroots/$environment \
      /opt/siliconbench/sources/$environment --command true" ||
    echo "[nanomuck] Warning: Nix may remove the $environment environment when it cleans up"
done

cat >/usr/local/bin/siliconbench-toolchain-doctor <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
missing=""
check() {
  local tool answer
  for tool in "$@"; do
    if ! command -v "$tool" >/dev/null; then
      printf '%-12s %s\n' "$tool" "not installed"
    elif answer="$("$tool" --version 2>&1)"; then
      printf '%-12s %s\n' "$tool" "${answer%%$'\n'*}"
      continue
    else
      printf '%-12s %s\n' "$tool" "did not answer. Its last lines:"
      tail -n 5 <<<"$answer"
    fi
    missing+="${missing:+, }$tool"
  done
}
check verilator librelane yosys openroad klayout magic netgen
if [[ -n "$missing" ]]; then
  echo "[nanomuck] Checking $missing"  # setup adds "failed with exit code 1" to its last step
  exit 1
fi
check xschem ngspice cace
test -f /opt/siliconbench/pdks/sky130A/libs.tech/openlane/config.tcl || {
  echo 'SKY130 PDK not installed (optional setup choice)'
}
# setup-wsl.ps1 looks for the first of these two lines, word for word.
if [[ -n "$missing" ]]; then
  echo "[nanomuck] Warning: analog tools are missing"
else
  echo "[nanomuck] All tools answered"
fi
EOF
chmod 0755 /usr/local/bin/siliconbench-toolchain-doctor

echo "[nanomuck] Toolchain provisioning complete"
