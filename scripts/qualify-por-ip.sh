#!/usr/bin/env bash
# Qualify sky130_sw_ip__por (efabless Chipalooza, Apache-2.0, commit a6e726a) in the managed
# runtime: Magic DRC, GDS/LEF export, extraction, Netgen LVS against the schematic, and the
# foundry KLayout deck on the exported GDS.
#
#   git clone https://github.com/efabless/sky130_sw_ip__por ~/sb-por && git -C ~/sb-por checkout a6e726a
#   PDK_ROOT=/opt/siliconbench/pdks-por bash scripts/qualify-por-ip.sh
#
# The IP uses sky130_fd_sc_ls. PDK_ROOT can point at a separate install of the same pinned
# SKY130 revision that adds it (docs/POR.md), so the main PDK is never modified.
#
# Every Magic step runs in its own clean session, as upstream's scripts do. Doing DRC,
# export and extraction in one session after addpath calls silently produced a GDS with
# no urpm (79/20) on the 2 kOhm/sq poly resistors and an extraction without HV nfets,
# native nfets or resistors.
set -uo pipefail
export PDK_ROOT=${PDK_ROOT:-/opt/siliconbench/pdks} PDK=sky130A
D=${POR_DIR:-$HOME/sb-por}
O=$D/sb-qualify
CELL=sky130_sw_ip__por
RC=$PDK_ROOT/$PDK/libs.tech/magic/$PDK.magicrc
rm -rf "$O" && mkdir -p "$O/extfiles"
cd "$D/mag"

echo "== Magic DRC (upstream drc/run_drc.sh settings)"
magic -dnull -noconsole -rcfile "$RC" > "$O/drc.log" 2>&1 <<EOF
load $CELL
select top cell
expand
drc style drc(full)
drc on
drc check
drc catchup
drc count total
quit -noprompt
EOF
grep -E "Total DRC errors found|No errors found" "$O/drc.log" | tail -2

echo "== GDS and LEF"
magic -dnull -noconsole -rcfile "$RC" > "$O/export.log" 2>&1 <<EOF
load $CELL
gds write $O/$CELL.gds
lef write $O/$CELL.lef -hide
quit -noprompt
EOF
ls -la "$O" | grep -E "\.gds|\.lef"

echo "== Extraction (upstream mag/run_extract_lay.sh)"
magic -dnull -noconsole -rcfile "$RC" > "$O/extract.log" 2>&1 <<EOF
load $CELL
select top cell
extract path $O/extfiles
extract all
ext2spice lvs
ext2spice -p $O/extfiles -o $O/$CELL.lvs.spice
quit -noprompt
EOF
grep -oE "sky130_fd_pr__[a-z0-9_]+ " "$O/$CELL.lvs.spice" | sort | uniq -c

echo "== Netgen LVS against the schematic"
cd "$O"
cat > lvs.tcl <<T
set setup $PDK_ROOT/$PDK/libs.tech/netgen/${PDK}_setup.tcl
set c1 [readnet spice $O/$CELL.lvs.spice]
set c2 [readnet spice $PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_hvl/spice/sky130_fd_sc_hvl.spice]
readnet spice $PDK_ROOT/$PDK/libs.ref/sky130_fd_sc_ls/spice/sky130_fd_sc_ls.spice \$c2
readnet spice $D/netlist/schematic/$CELL.spice \$c2
lvs "\$c1 $CELL" "\$c2 $CELL" \$setup $O/lvs.out -json
quit
T
netgen -batch source lvs.tcl > netgen.log 2>&1
grep "Final result" lvs.out

echo "== KLayout foundry deck on the exported GDS"
klayout -b -zz -r "$PDK_ROOT/$PDK/libs.tech/klayout/drc/sky130A_mr.drc" -rd input="$O/$CELL.gds" \
  -rd topcell=$CELL -rd report="$O/klayout.lyrdb" -rd feol=1 -rd beol=1 -rd floating_metal=0 \
  -rd offgrid=1 -rd seal=0 -rd threads=8 > klayout.log 2>&1
python3 - <<'PY'
import collections
import xml.etree.ElementTree as ET
root = ET.parse("klayout.lyrdb").getroot()
found = collections.Counter(((item.findtext("category") or "").strip("'"), item.findtext("cell"))
                            for item in root.iter("item"))
print("klayout total", sum(found.values()))
for (category, cell), count in found.most_common(10):
    print(f"  {count} {category} in {cell}")
PY
