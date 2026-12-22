#!/usr/bin/env bash
# Build the KRV32 software for the chip: bootloader (-> rtl/asic/boot_rom.sv) and the
# example programs (-> sw/images/<name>.hex for the testbench and the UART loader).
#
# Run from the project folder in NanoMuck's terminal:   bash sw/build.sh
# The compiler is Clang/LLD from a pinned nixpkgs revision (fetched once, ~200 MB); no
# GCC cross toolchain is needed. Flags follow the original sw/Makefile (rv32im, ilp32).
set -euo pipefail
cd "$(dirname "$0")/.."
NIXPKGS=github:NixOS/nixpkgs/b3aad468604d3e488d627c0b43984eb60e75e782
if ! command -v clang >/dev/null || ! command -v ld.lld >/dev/null; then
  source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh 2>/dev/null || true
  exec nix shell --quiet "$NIXPKGS#llvmPackages.clang-unwrapped" "$NIXPKGS#llvmPackages.lld" \
    "$NIXPKGS#llvmPackages.llvm" "$NIXPKGS#python3" --command bash "$0" "$@"
fi
ARCH="--target=riscv32-unknown-elf -march=rv32im -mabi=ilp32"
CFLAGS="$ARCH -Os -ffreestanding -nostdlib -fno-builtin -msmall-data-limit=0 -ffunction-sections -fdata-sections -Isw -Wall"
OUT=sw/images                 # .elf (disassemble), .bin (UART upload), .hex (simulation)
OBJ="$(mktemp -d)"            # object files stay out of the project
trap 'rm -rf "$OBJ"' EXIT
mkdir -p "$OUT"

# Bootloader -> ROM image -> synthesizable boot_rom.sv
clang $CFLAGS -c sw/boot/boot.c -o "$OBJ/boot.o"
ld.lld -T sw/boot/boot.ld --gc-sections "$OBJ/boot.o" -o "$OUT/boot.elf"
llvm-objcopy -O binary "$OUT/boot.elf" "$OUT/boot.bin"
python3 scripts/bin2hex.py "$OUT/boot.bin" "$OUT/boot.hex"
python3 scripts/gen_boot_rom.py "$OUT/boot.hex" rtl/asic/boot_rom.sv

# Runtime shared by every program
clang $CFLAGS -c sw/crt0.S -o "$OBJ/crt0.o"
clang $CFLAGS -c sw/hal.c -o "$OBJ/hal.o"

for dir in sw/examples/*/; do
  name="$(basename "$dir")"
  clang $CFLAGS -c "$dir/main.c" -o "$OBJ/$name.o"
  ld.lld -T sw/link.ld --gc-sections "$OBJ/crt0.o" "$OBJ/hal.o" "$OBJ/$name.o" -o "$OUT/$name.elf"
  llvm-objcopy -O binary "$OUT/$name.elf" "$OUT/$name.bin"
  python3 scripts/bin2hex.py "$OUT/$name.bin" "$OUT/$name.hex" >/dev/null
  printf '%-14s %5d bytes\n' "$name" "$(stat -c %s "$OUT/$name.bin")"
done
