# Full-chip antenna check using the target PDK extraction rules.
if {![file exists .siliconbench/full_flat.mag]} {error "Run flat extraction first"}
load .siliconbench/full_flat
select top cell
expand
set report [file normalize layout/combined/antenna-feedback.txt]
file mkdir .siliconbench/antenna-extraction
cd .siliconbench/antenna-extraction
extract do local
extract no resistance
extract all
feedback clear
antennacheck debug
antennacheck
puts "FULL_CHIP_ANTENNA_FEEDBACK [feedback count]"
feedback save $report
quit -noprompt
