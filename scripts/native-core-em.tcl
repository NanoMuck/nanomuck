# Read-only replay of the recorded core's native OpenROAD power analysis.
# Does not modify routing or claim whole-chip/shuttle qualification.
set root $::env(NANOMUCK_PROJECT_ROOT)
set scripts $::env(NANOMUCK_LIBRELANE_SCRIPTS)
set output "$root/work/native-core-em"
file mkdir $output
set channel [open "$root/work/pwm-core-physical-runs/integrated-core-v4/56-openroad-irdropreport/_env.tcl" r]
set settings [read $channel]
close $channel
set settings [string map [list "$root/examples/pwm-analog-chip/layout/runs" "$root/work/pwm-core-physical-runs"] $settings]
eval $settings
set ::env(SCRIPTS_DIR) $scripts
set ::env(STEP_DIR) $output
set ::env(_TCL_ENV_IN) /dev/null
set ::env(_LIB_CORNER_0) [list $::env(DEFAULT_CORNER) /opt/siliconbench/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/sky130_fd_sc_hd__tt_025C_1v80.lib]
set ::env(_PNR_EXCLUDED_CELLS) {}
set ::env(_SDC_IN) "$root/work/pwm-core-physical-runs/integrated-core-v4/52-openroad-fillinsertion/pwm4.sdc"
source $scripts/openroad/common/io.tcl
read_current_odb
source $scripts/openroad/common/set_power_nets.tcl
source $scripts/openroad/common/set_rc.tcl
read_spef $::env(CURRENT_SPEF_DEFAULT_CORNER)
foreach net $::env(VDD_NETS) {
    set_pdnsim_net_voltage -net $net -voltage $::env(LIB_VOLTAGE)
    analyze_power_grid -net $net -enable_em -em_outfile "$output/$net-em.csv" -voltage_file "$output/$net-voltage.csv"
}
foreach net $::env(GND_NETS) {
    set_pdnsim_net_voltage -net $net -voltage 0
    analyze_power_grid -net $net -enable_em -em_outfile "$output/$net-em.csv" -voltage_file "$output/$net-voltage.csv"
}
exit
