gds maskhints yes
gds read layout/combined/protected.gds
foreach {cell half_height} {pwm_filter_res 57.41 pwm_bias_res 68.91} {
    load $cell
    box values -1.005um -${half_height}um 1.005um ${half_height}um
    paint pwell
}
load tt_um_siliconbench_pwm
select top cell
expand
drc style drc(full)
drc check
drc catchup
puts "PROTECTED_DRC [drc list count total]"
puts "PROTECTED_DRC_DETAILS [drc listall why]"
flatten -dotoplabels protected_flat
load protected_flat
save .siliconbench/protected_flat.mag
set destination [file normalize .siliconbench/protected-flat.spice]
set antenna [file normalize .siliconbench/protected-antenna.txt]
file mkdir .siliconbench/protected-extraction
cd .siliconbench/protected-extraction
save protected_flat.mag
extract path .
extract do local
extract no resistance
extract no capacitance
extract no coupling
extract all
ext2spice lvs
ext2spice short resistor
ext2spice -o $destination protected_flat.ext
feedback clear
antennacheck debug
antennacheck
puts "PROTECTED_ANTENNA [feedback count]"
feedback save $antenna
quit -noprompt
