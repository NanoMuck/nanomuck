# Extract the actual composed, mask-repaired final GDS, not the routing draft.
gds maskhints yes
gds read layout/combined/routed.gds
# GDS has no explicit pwell mask here (bulk outside nwell). Magic imports
# pwell only beneath taps, leaving a hole under the poly resistor. Restore
# the implicit bulk inside each verified guard ring for device extraction.
# This is an extraction view only; never write it back over the checked GDS.
foreach {cell half_height} {pwm_filter_res 57.41 pwm_bias_res 68.91} {
    load $cell
    box values -1.005um -${half_height}um 1.005um ${half_height}um
    paint pwell
}
load pwm4
property GDS_FILE [file normalize layout/digital/pwm4.gds]
property LEFview true
load tt_um_siliconbench_pwm
select top cell
expand
drc euclidean on
drc style drc(full)
drc check
drc catchup
set errors [drc list count total]
puts "FINAL_FULL_DRC=$errors"
if {$errors != 0} {puts [drc listall why]; error "Final GDS failed full DRC"}
flatten -novendor -dotoplabels extracted_top
load extracted_top
save .siliconbench/extracted_top.mag
select top cell
expand
file mkdir .siliconbench/integration-extraction
set destination [file normalize layout/combined/final.spice]
set pex_destination [file normalize layout/combined/extracted-capacitance.spice]
cd .siliconbench/integration-extraction
extract do all
extract do capacitance
extract do coupling
# The digital macro is an explicit black box in this reduced analog view.
# Parent/child compensation requires its omitted interior capacitances and
# otherwise creates negative capacitors to floating internal digital nodes.
# Full-chip RC extraction separately includes all digital geometry.
extract no adjust
set extraction_status [catch {extract all} extraction_message]
puts "EXTRACTION_STATUS=$extraction_status $extraction_message"
feedback save extraction-feedback.txt
ext2spice lvs
ext2spice blackbox on
ext2spice short resistor
ext2spice -o $destination extracted_top.ext
ext2spice cthresh 0.1
ext2spice resistor tee on
ext2spice -o $pex_destination extracted_top.ext
quit -noprompt
