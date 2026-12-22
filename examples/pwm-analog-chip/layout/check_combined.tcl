set source layout/combined/placement.gds
if {[info exists env(SB_LAYOUT)]} {set source $env(SB_LAYOUT)}
gds read $source
load tt_um_siliconbench_pwm
select top cell
expand
drc check
drc catchup
set errors [drc list count total]
puts "COMBINED_GDS_DRC=$errors"
if {$errors != 0} {error "Combined GDS has DRC violations"}
quit -noprompt
