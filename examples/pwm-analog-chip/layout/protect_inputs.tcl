# Candidate antenna protection; retain routed.gds until DRC/LVS/precheck pass.
gds maskhints yes
gds read .siliconbench/unprotected.gds
load pwm4
property LEFview true
load layout/passives/pwm_antenna_diode
cellname rename layout/passives/pwm_antenna_diode pwm_antenna_diode
load tt_um_siliconbench_pwm
proc rect {layer x1 y1 x2 y2} {
    box values ${x1}um ${y1}um ${x2}um ${y2}um
    paint $layer
}
proc wire {layer x1 y1 x2 y2 {width 0.4}} {
    set r [expr {$width/2.0}]
    rect $layer [expr {min($x1,$x2)-$r}] [expr {min($y1,$y2)-$r}] [expr {max($x1,$x2)+$r}] [expr {max($y1,$y2)+$r}]
}
proc via {lower cut upper x y} {
    set half 0.15
    set s 0.25
    if {$cut eq "via3"} {set half 0.20; set s 0.30}
    rect $lower [expr {$x-$s}] [expr {$y-$s}] [expr {$x+$s}] [expr {$y+$s}]
    rect $cut [expr {$x-$half}] [expr {$y-$half}] [expr {$x+$half}] [expr {$y+$half}]
    rect $upper [expr {$x-$s}] [expr {$y-$s}] [expr {$x+$s}] [expr {$y+$s}]
}
proc stack {x y} {
    via metal1 m2contact metal2 $x $y
    via metal2 m3contact metal3 $x $y
    via metal3 via3 metal4 $x $y
}
foreach x {130.18 132.94 135.70 138.46 141.22 143.98} {
    set dx $x
    if {$x == 143.98} {set dx 150}
    getcell pwm_antenna_diode child 0 0 parent [expr {round($dx*100)}] 9400
    wire metal4 $x 94 $x 225.26 0.3
    wire metal4 $x 94 $dx 94 0.3
    stack $dx 94
    set gy 93.35
    via locali viali metal1 $dx $gy
    via metal1 m2contact metal2 $dx $gy
    wire metal2 $dx 90 $dx $gy
    via metal2 m3contact metal3 $dx 90
}
wire metal3 2 90 150 90
via metal3 via3 metal4 2 90
# Connect protection before metal4 etching for the two long metal3 input nets.
wire metal2 141.22 94 141.22 104 0.28
via metal2 m3contact metal3 141.22 104
wire metal2 132.94 94 132.94 212 0.28
via metal2 m3contact metal3 132.94 212
getcell pwm_antenna_diode child 0 0 parent 11800 8600
wire metal4 118 83.595 118 86
stack 118 86
via locali viali metal1 118 86.65
via metal1 m2contact metal2 118 86.65
wire metal2 118 86.65 118 90
via metal2 m3contact metal3 118 90
save .siliconbench/protected.mag
gds abstract allow
gds write layout/combined/protected.gds
quit -noprompt
