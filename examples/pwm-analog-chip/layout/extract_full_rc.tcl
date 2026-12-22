# Full flattened transistor/interconnect RC extraction. Generate full_flat
# from the current routed GDS with extract_flat_full.tcl immediately first.
if {![file exists .siliconbench/full_flat.mag]} {error "Run flat extraction first"}
load .siliconbench/full_flat
select top cell
expand
set destination [file normalize layout/combined/fullchip-rc.spice]
file mkdir .siliconbench/full-rc-extraction
cd .siliconbench/full-rc-extraction
save full_flat.mag
extract path .
extract do all
extract do unique
extract do resistance
extresist threshold 10000
extresist mindelay 0
extresist minres 1000
extract all
feedback save extraction-feedback.txt
ext2spice lvs
ext2spice cthresh 0.1
ext2spice extresist on
ext2spice -o $destination full_flat.ext
quit -noprompt
