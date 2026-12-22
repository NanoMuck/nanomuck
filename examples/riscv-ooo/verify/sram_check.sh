#!/usr/bin/env bash
# Check the SRAM-macro view of rtl/asic/ram_copy.sv against the PDK's functional model of
# gf180mcu_fd_ip_sram__sram512x8m8wm1 (random reads, writes and byte writes).
#
#   bash verify/sram_check.sh [ops]
#
# Uses the gf180mcuD PDK that the wafer.space target fetched (/opt/siliconbench/pdks-ws/);
# build the chip once, or set SRAM_MODEL to the model's path.
set -euo pipefail
cd "$(dirname "$0")/.."
MODEL="${SRAM_MODEL:-$(ls /opt/siliconbench/pdks-ws/*/gf180mcuD/libs.ref/gf180mcu_fd_ip_sram/verilog/gf180mcu_fd_ip_sram__sram512x8m8wm1.v 2>/dev/null | head -1)}"
if [[ -z "$MODEL" || ! -f "$MODEL" ]]; then
  echo "SRAM model not found: build the chip once (it fetches the PDK) or set SRAM_MODEL" >&2
  exit 2
fi
WORK="${WORK:-/tmp/krv32-sram}"
mkdir -p "$WORK"
iverilog -g2012 -DSYNTHESIS -o "$WORK/tb.vvp" verify/sram/tb_ram_copy.sv rtl/asic/ram_copy.sv "$MODEL"
vvp -n "$WORK/tb.vvp" +OPS="${1:-20000}" | grep -v "MESSAGE: CEN is just reset"
