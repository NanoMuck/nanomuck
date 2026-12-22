# Independent flat extraction of all chip geometry, including digital cells.
gds maskhints yes
gds read layout/combined/routed.gds
foreach {cell half_height} {pwm_filter_res 57.41 pwm_bias_res 68.91} {
    load $cell
    box values -1.005um -${half_height}um 1.005um ${half_height}um
    paint pwell
}
load tt_um_siliconbench_pwm
flatten -dotoplabels full_flat
load full_flat
save .siliconbench/full_flat.mag
select top cell
expand
set destination [file normalize layout/combined/full-flat.spice]
file mkdir .siliconbench/full-flat-extraction
cd .siliconbench/full-flat-extraction
extract do all
extract no capacitance
extract no coupling
extract all
feedback save extraction-feedback.txt
ext2spice lvs
ext2spice short resistor
ext2spice -o $destination full_flat.ext
quit -noprompt
