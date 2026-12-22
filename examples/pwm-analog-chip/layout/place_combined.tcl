# Native hierarchical placement experiment. Routing/signoff are separate gates.
# Run from the example root with SKY130A Magic and PDK_ROOT configured.
set core layout/digital/pwm4.gds
if {![file exists $core]} {error "Build layout/digital-core.json first"}
file mkdir layout/combined
gds read $core
def read submission/upstream/tt_analog_1x2.def
cellname rename tt_um_template tt_um_siliconbench_pwm
load tt_um_siliconbench_pwm
# getcell coordinates use lambda (0.01 micron), not the internal paint grid.
getcell pwm4 child 0 0 parent 1000 11000
getcell layout/sky130_ota child 0 0 parent 11000 1500
getcell layout/passives/pwm_filter_cap child 0 0 parent 6000 5000
getcell layout/passives/pwm_filter_res child 0 0 parent 12500 14000
getcell layout/passives/pwm_bias_res child 0 0 parent 14500 14000
save layout/combined/tt_um_siliconbench_pwm.mag
select top cell
expand
drc check
drc catchup
puts "COMBINED_PLACEMENT_DRC=[drc list count total]"
gds write layout/combined/placement.gds
quit -noprompt
