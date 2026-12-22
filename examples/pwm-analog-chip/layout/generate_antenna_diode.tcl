set cell [magic::gencell_makecell sky130::sky130_fd_pr__diode_pw2nd_05v5 w 0.45 l 0.45 doports 1]
load $cell
save layout/passives/pwm_antenna_diode.mag
extract all
ext2spice lvs
ext2spice -o layout/passives/pwm_antenna_diode.spice
gds write layout/passives/pwm_antenna_diode.gds
quit -noprompt
