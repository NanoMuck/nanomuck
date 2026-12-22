# Generate physical passive macros from the installed SKY130A PDK.
# Run from the project root with native Magic and sky130A.magicrc.
# These macros still require top-level routing and LVS against the full circuit.
file mkdir layout/passives
foreach {name device parameters} {
    pwm_filter_res sky130_fd_pr__res_high_po_0p35 {w 0.35 l 109 guard 1 doports 1}
    pwm_bias_res sky130_fd_pr__res_high_po_0p35 {w 0.35 l 132 guard 1 doports 1}
    pwm_filter_cap sky130_fd_pr__cap_mim_m3_1 {w 30 l 30 nx 3 ny 2 doports 1}
} {
    set cell [magic::gencell_makecell sky130::$device {*}$parameters]
    load $cell
    save layout/passives/$name.mag
    drc catchup
    set errors [drc list count total]
    puts "$name: $errors DRC errors"
    if {$errors != 0} {error "$name failed native DRC"}
    extract all
    ext2spice lvs
    ext2spice -o layout/passives/$name.spice
    gds write layout/passives/$name.gds
}
quit -noprompt
