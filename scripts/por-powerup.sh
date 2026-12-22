#!/usr/bin/env bash
# Power-up characterisation of sky130_sw_ip__por on its layout-extracted netlist, against
# upstream's own specification (cace/sky130_ef_ip__bgrref_por.txt, Vreset1..4):
#
#   Vreset = v(avdd) when the reset output por crosses 0.9 V (rising);
#   spec 2.4 V (min) .. 2.7 V (typ) .. 3.0 V (max), at tt/ss/ff and -40/27/85 C.
#
#   PDK_ROOT=/opt/siliconbench/pdks-por bash scripts/por-powerup.sh [parallel jobs]
#
# Stimulus is upstream's startup_sim bench: avdd 0 -> 3.3 V in 1 ms and dvdd 0 -> 1.8 V in
# 1.1 ms, both starting together; ngspice default tolerances (forcing gear integration and
# a small maximum step made the same case take hours instead of minutes). Extra cases:
# sf/fs corners, 125 C stress, and 0.1 ms / 10 ms ramps at tt 27 C.
set -uo pipefail
export PDK_ROOT=${PDK_ROOT:-/opt/siliconbench/pdks} PDK=sky130A
D=${POR_DIR:-$HOME/sb-por}
NET=$D/sb-qualify/sky130_sw_ip__por.lvs.spice
W=$D/sb-powerup
JOBS=${1:-16}
test -f "$NET" || { echo "Run scripts/qualify-por-ip.sh first ($NET missing)"; exit 1; }
rm -rf "$W" && mkdir -p "$W" && cd "$W"
cp "$PDK_ROOT/$PDK/libs.tech/ngspice/spinit" .spiceinit

write_case() {  # name corner temp ramp_seconds
  local name=$1 corner=$2 temp=$3 ramp=$4
  local dramp stop
  dramp=$(python3 -c "print($ramp * 1.1)")
  stop=$(python3 -c "print($ramp * 1.5)")
  cat > "$name.cir" <<EOF
* POR power-up ($corner, $temp C): avdd 0->3.3 V in $ramp s, dvdd 0->1.8 V in $dramp s
.lib "$PDK_ROOT/$PDK/libs.tech/ngspice/sky130.lib.spice" $corner
.include "$NET"
.option TEMP=$temp
Vavdd avdd 0 PULSE(0 3.3 10n $ramp $ramp 100 200)
Vdvdd dvdd 0 PULSE(0 1.8 10n $dramp $dramp 100 200)
X1 por 0 avdd dvdd porb 0 ph0 ph1 sky130_sw_ip__por
.control
tran $(python3 -c "print($ramp / 1000)") $stop
meas tran vreset FIND v(avdd) WHEN v(por)=0.9 RISE=1
meas tran t_reset WHEN v(por)=0.9 RISE=1
meas tran por_end FIND v(por) AT=$stop
meas tran porb_end FIND v(porb) AT=$stop
meas tran porbh_end FIND v(ph0) AT=$stop
quit
.endc
.end
EOF
}

for corner in tt ss ff sf fs; do
  for temp in -40 27 85 125; do
    write_case "${corner}_${temp}C" $corner $temp 1e-3
  done
done
write_case tt_27C_ramp100us tt 27 1e-4
write_case tt_27C_ramp10ms tt 27 1e-2

ls ./*.cir | xargs -P "$JOBS" -I{} sh -c 'ngspice -b "{}" > "$(basename "{}" .cir).log" 2>&1'
echo "case | Vreset (spec 2.4..3.0 V) | t | final por / porb / porb_h"
for log in ./*.log; do
  name=$(basename "$log" .log)
  value() { grep -E "^$1 " "$log" | awk '{print $3}'; }
  vreset=$(value vreset)
  verdict="NO RESULT"
  if [[ -n "$vreset" ]]; then
    verdict=$(python3 -c "v=$vreset; print('PASS' if 2.4 <= v <= 3.0 else 'FAIL')")
  fi
  echo "$name | ${vreset:-?} $verdict | $(value t_reset) | $(value por_end) / $(value porb_end) / $(value porbh_end)"
done
