#!/usr/bin/env bash
# Optional process nodes beyond SKY130: GF180MCU and IHP SG13G2 at LibreLane's pins,
# plus the compiled Verilog-A (OSDI) models IHP's ngspice setup needs.
#
# Run as root inside the NanoMuck runtime:
#   wsl -d NanoMuck -u root -- bash runtime/linux/install-pdk-nodes.sh [gf180mcu] [ihp-sg13g2]
#   wsl -d NanoMuck -u root -- bash runtime/linux/install-pdk-nodes.sh osdi <PDK>...
# With no arguments both nodes are installed. "osdi" only compiles the models of a PDK that is
# already there: ihp-sg13g2, or ihp-sg13cmos5l after its first ASIC build.
#
# Before a download the script says what it is, where it comes from and how large it is. Each file
# is checked against the SHA-256 below before it is unpacked. The digests are the ones GitHub lists
# for the release files; they show that a file did not change, not that the PDK is free of errors.
# Safe to re-run: what is there is not downloaded again (and not checked again). See docs/PDKS.md.
set -euo pipefail

pdk_root=/opt/siliconbench/pdks
own_pdk_root=/opt/siliconbench/pdks-ll
tools=/opt/siliconbench/tools
librelane_src=/opt/siliconbench/sources/librelane
kit_releases=https://github.com/fossi-foundation/ciel-releases/releases/download
openvaf_version=v24.0.2mob
openvaf_url="https://github.com/OpenVAF/OpenVAF-Reloaded/releases/download/${openvaf_version}/openvaf-r-${openvaf_version}-linux-x86_64.tar.gz"
openvaf_sha256=b12b7b1726d103e18c2588c3a1f91f8475cf03df8a3bde14d919797d221e3110
openvaf="$tools/openvaf-r-$openvaf_version/openvaf-r-$openvaf_version-linux-x86_64/bin/openvaf-r"

say() { echo "[nanomuck] $*"; }
stop() { echo "[nanomuck] $*" >&2; exit 1; }
as_user() { sudo -u siliconbench "$@"; }
megabytes() { echo "$((($1 + 999999) / 1000000)) MB"; }

# Files of the pinned release: bytes, SHA-256, name, and the folder the file fills.
kit_files() {
  case "$1" in
    gf180mcu) cat <<'FILES'
170189754 e1d31855c7de9f5aa73a01b6a288b72f74a3338caad2711b7a8fcd00f5d63162 common libs.tech
25225541 5875e8bfd7f6a12fcf26d2cd61dbbc0043e8bd2de999745fc4252613ac10a314 gf180mcu_fd_io libs.ref/gf180mcu_fd_io
50776 86a6ffdaad229aef38f005ddbf2a4672747743d29a518e393081ce96be85f929 gf180mcu_fd_pr libs.ref/gf180mcu_fd_pr
180129421 dcacb088f91d71a399a733e0cda749aa5ad3c7ec41d15b2cc32856d39cdbe678 gf180mcu_fd_sc_mcu7t5v0 libs.ref/gf180mcu_fd_sc_mcu7t5v0
179966491 96c79dee32428300f396c6c869fb36f132898688ee37559825436c6d1c5c3378 gf180mcu_fd_sc_mcu9t5v0 libs.ref/gf180mcu_fd_sc_mcu9t5v0
27113343 7997263ec6798c6dd78dff0df2763693e19f07af4f6aaac7fc7299702acafb8a gf180mcu_fd_ip_sram libs.ref/gf180mcu_fd_ip_sram
FILES
      ;;
    ihp-sg13g2) cat <<'FILES'
384869154 ed6b5583b8607a6c3f03011bc8fc1735a3e35e1191bee335bcff6f5a5340ffd1 common libs.tech
12837819 0abc1a6c269f064a9fb31252f751f04a2e63098523b96d0659c05c5296262db6 sg13g2_io libs.ref/sg13g2_io
175934 95c328dd7486cccab4d48fdc5370f628dccd461a9fe266739523a629a5544f1a sg13g2_pr libs.ref/sg13g2_pr
2418451 185f266584d85a316dcc518af46a04f20f46a47deda040946d43cbce81dac6af sg13g2_sram libs.ref/sg13g2_sram
6262256 c3dec00ae2cc4a894c5d2478c9e049e38ae0bc1635a55a7d5e0993b1c73879ab sg13g2_stdcell libs.ref/sg13g2_stdcell
FILES
      ;;
  esac
}

# A package of the Ubuntu archive; apt checks its signature.
need_package() {
  dpkg -s "$1" >/dev/null 2>&1 && return
  say "$1 from the Ubuntu archive (about $2)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y "$1"
}

# The unpacker. LibreLane's own environment has one already, so Ubuntu's is only the second choice.
find_zstd() {
  zstd="$(command -v zstd || compgen -G '/nix/store/*-zstd-*-bin/bin/zstd' | tail -n 1 || true)"
  [[ -x "$zstd" ]] && return
  need_package zstd "1 MB"
  zstd="$(command -v zstd)"
}

install_kit() {
  local family="$1" title revision repository pinned release folder file part variant
  local size digest name total=0
  local -a variants missing=()
  case "$family" in
    gf180mcu)
      title="GF180MCU process kit"
      revision=54435919abffb937387ec956209f9cf5fd2dfbee
      repository=open_pdks
      variants=(gf180mcuA gf180mcuB gf180mcuC gf180mcuD)
      ;;
    ihp-sg13g2)
      title="IHP SG13G2 process kit"
      revision=c4b8b4e5e7a05f375cca3815d51b3a37721fbf5c
      repository=IHP-Open-PDK
      variants=(ihp-sg13g2)
      ;;
  esac
  pinned="$(awk -v key="$family:" '$1 == key { print $2 }' "$librelane_src/librelane/pdk_hashes.yaml")"
  [[ "$pinned" == "$revision" ]] ||
    stop "LibreLane asks for $family ${pinned:-(not listed)}, but this script knows the files of $revision only. Nothing was downloaded."

  release="$kit_releases/$family-$revision"
  folder="$pdk_root/ciel/$family/versions/$revision"
  while read -r size digest name part; do
    [[ -d "$folder/${variants[0]}/$part" && ! -e "$folder/.unpacking-$name" ]] && continue
    missing+=("$size $digest $name")
    total=$((total + size))
  done < <(kit_files "$family")

  if ((${#missing[@]} == 0)); then
    say "$title ${revision:0:12} is already there"
  else
    say "$title ${revision:0:12}: ${#missing[@]} files, $(megabytes "$total") in all"
    say "  from $release"
    find_zstd
    as_user mkdir -p "$folder"
    for part in "${missing[@]}"; do
      read -r size digest name <<<"$part"
      file="$folder/.download-$name.tar.zst"
      say "  $name.tar.zst, $(megabytes "$size")"
      as_user curl --proto '=https' --tlsv1.2 -fsSL "$release/$name.tar.zst" -o "$file"
      if ! echo "$digest  $file" | sha256sum -c --quiet -; then
        rm -f "$file"
        stop "$name.tar.zst does not have the expected SHA-256. It was deleted and not unpacked."
      fi
      # The mark stays when unpacking is cut off, so the next run does this file again.
      as_user touch "$folder/.unpacking-$name"
      as_user tar --use-compress-program="$zstd" -xf "$file" -C "$folder"
      rm -f "$file" "$folder/.unpacking-$name"
    done
    # ciel writes this note only for files it downloaded itself.
    for variant in "${variants[@]}"; do
      [[ -f "$folder/$variant/SOURCES" ]] ||
        as_user bash -c 'echo "$1" >"$2"' note "$repository $revision" "$folder/$variant/SOURCES"
    done
  fi

  say "Enabling $family with LibreLane's ciel"
  as_user FAMILY="$family" PDK_ROOT="$pdk_root" REVISION="$revision" SOURCE="$librelane_src" bash -lc '
    source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
    cd "$SOURCE"
    nix develop --command ciel enable --pdk-root "$PDK_ROOT" --pdk-family "$FAMILY" "$REVISION"
  '
}

install_openvaf() {
  need_package libllvm18 "28 MB"
  [[ -x "$openvaf" ]] && return
  local dest="$tools/openvaf-r-$openvaf_version"
  say "OpenVAF-reloaded $openvaf_version, the compiler for the models: 27 MB"
  say "  from $openvaf_url"
  install -d -o siliconbench -g siliconbench "$dest"
  curl --proto '=https' --tlsv1.2 -fsSL "$openvaf_url" -o "$dest/openvaf.tar.gz"
  echo "$openvaf_sha256  $dest/openvaf.tar.gz" | sha256sum -c -
  tar -xzf "$dest/openvaf.tar.gz" -C "$dest"
  chown -R siliconbench:siliconbench "$dest"
}

# The models that the PDK's .spiceinit loads, from the PDK's own Verilog-A files.
compile_models() {
  local pdk="$1" kit out source name
  local -a sources=(psp103/psp103.va psp103/psp103_nqs.va r3_cmc/r3_cmc.va mosvar/mosvar.va)
  case "$pdk" in
    ihp-sg13g2) kit="$pdk_root/ihp-sg13g2" ;;
    ihp-sg13cmos5l)
      kit="$own_pdk_root/e73adb404573/ihp-sg13cmos5l"
      sources+=(cap_cmomi/cap_cmomi.va cap_cmomf/cap_cmomf.va)
      ;;
  esac
  for source in "${sources[@]}"; do
    [[ -f "$kit/libs.tech/verilog-a/$source" ]] ||
      stop "$kit/libs.tech/verilog-a/$source is missing. Install the PDK first; for ihp-sg13cmos5l the first ASIC build does that."
  done
  install_openvaf
  say "Compiling ${#sources[@]} Verilog-A models of $pdk"
  out="$kit/libs.tech/ngspice/osdi"
  install -d -o siliconbench -g siliconbench "$out"
  for source in "${sources[@]}"; do
    name="$(basename "${source%.va}")"
    # -D__NGSPICE__ as in the PDK's own openvaf-compile-va.sh
    as_user "$openvaf" -D__NGSPICE__ "$kit/libs.tech/verilog-a/$source" -o "$out/$name.osdi"
    test -s "$out/$name.osdi"
  done
}

if [[ "${1:-}" == osdi ]]; then
  shift
  [[ $# -gt 0 ]] || { echo "Name the PDK: osdi ihp-sg13g2 or osdi ihp-sg13cmos5l" >&2; exit 2; }
  for pdk in "$@"; do
    case "$pdk" in
      ihp-sg13g2|ihp-sg13cmos5l) ;;
      *) echo "$pdk has no models to compile (choose ihp-sg13g2 or ihp-sg13cmos5l)" >&2; exit 2 ;;
    esac
  done
  for pdk in "$@"; do compile_models "$pdk"; done
  say "Compiled models ready: $*"
  exit 0
fi

families=("$@")
[[ ${#families[@]} -gt 0 ]] || families=(gf180mcu ihp-sg13g2)
for family in "${families[@]}"; do
  case "$family" in
    gf180mcu|ihp-sg13g2) ;;
    *) echo "Unsupported node: $family (choose gf180mcu or ihp-sg13g2)" >&2; exit 2 ;;
  esac
done
for family in "${families[@]}"; do
  install_kit "$family"
  case "$family" in
    gf180mcu) test -d "$pdk_root/gf180mcuD/libs.ref/gf180mcu_fd_sc_mcu7t5v0" ;;
    ihp-sg13g2)
      test -d "$pdk_root/ihp-sg13g2/libs.ref/sg13g2_stdcell"
      compile_models ihp-sg13g2
      ;;
  esac
done
say "Process nodes ready: ${families[*]}"
