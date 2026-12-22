# Top-level native SKY130 routing experiment. Must pass DRC and full-chip LVS.
gds read layout/combined/placement.gds
load pwm4
property LEFview true
load tt_um_siliconbench_pwm
proc rect {layer x1 y1 x2 y2} {
    box values ${x1}um ${y1}um ${x2}um ${y2}um
    paint $layer
}
proc wire {layer x1 y1 x2 y2 {width 0.4}} {
    set r [expr {$width / 2.0}]
    if {$x1 != $x2 && $y1 != $y2} {error "Non-Manhattan route"}
    rect $layer [expr {min($x1,$x2)-$r}] [expr {min($y1,$y2)-$r}] [expr {max($x1,$x2)+$r}] [expr {max($y1,$y2)+$r}]
}
proc via {lower cut upper x y} {
    set half 0.15
    set surround 0.25
    if {$cut eq "via3"} {set half 0.20; set surround 0.30}
    rect $lower [expr {$x-$surround}] [expr {$y-$surround}] [expr {$x+$surround}] [expr {$y+$surround}]
    rect $cut [expr {$x-$half}] [expr {$y-$half}] [expr {$x+$half}] [expr {$y+$half}]
    rect $upper [expr {$x-$surround}] [expr {$y-$surround}] [expr {$x+$surround}] [expr {$y+$surround}]
}
proc v12 {x y} {via metal1 m2contact metal2 $x $y}
proc v23 {x y} {via metal2 m3contact metal3 $x $y}
proc v34 {x y} {via metal3 via3 metal4 $x $y}
proc input_top {x y} {wire metal4 $x 225.26 $x $y 0.3; v34 $x $y}

# Full-height, 1.6um-wide supply ports, outside the macro interiors.
rect metal4 1.2 0 2.8 225.76
rect metal4 157.2 0 158.8 225.76
box values 1.2um 0um 2.8um 225.76um
label VGND center metal4
port VGND make 52
port VGND class bidirectional
port VGND use ground
box values 157.2um 0um 158.8um 225.76um
label VDPWR center metal4
port VDPWR make 53
port VDPWR class bidirectional
port VDPWR use power

# Supply handoff to the standard-cell macro's existing power grid.
foreach x {20.52 50.52 80.52} {wire metal4 $x 120.64 $x 100 1.2; v34 $x 100}
foreach x {31.62 61.62 91.62} {wire metal4 $x 120.64 $x 102 1.2; v34 $x 102}
wire metal3 20.52 100 158 100 1.2
wire metal3 2 102 91.62 102 1.2
v34 158 100
v34 2 102

# Clock and reset enter through the official template pins.
input_top 143.98 106
wire metal3 43.35 106 143.98 106
wire metal2 43.35 106 43.35 110.14 0.28
v23 43.35 106
input_top 141.22 104
wire metal3 48.87 104 141.22 104
wire metal2 48.87 104 48.87 110.14 0.28
v23 48.87 104

# Four duty inputs; channels remain outside the digital macro.
input_top 138.46 218
wire metal3 6 218 138.46 218
v34 6 218
wire metal4 6 164.74 6 218
v34 6 164.74
wire metal3 6 164.74 10.3 164.74
input_top 135.70 220
wire metal3 8 220 135.70 220
v34 8 220
wire metal4 8 167.46 8 220
v34 8 167.46
wire metal3 8 167.46 10.3 167.46
input_top 132.94 212
wire metal3 69.11 212 132.94 212
wire metal2 69.11 209.86 69.11 212 0.28
v23 69.11 212
input_top 130.18 216
wire metal3 114 216 130.18 216
v34 114 216
wire metal4 114 167.46 114 216
v34 114 167.46
wire metal3 109.7 167.46 114 167.46

# PWM monitor and physical filter resistor input.
input_top 94.30 214
wire metal2 65.43 209.86 65.43 214 0.28
v23 65.43 214
wire metal3 65.43 214 125 214
v23 125 214
wire metal2 125 196.405 125 214
v12 125 196.405

# Parallel MIM array: three pairs, with each pair containing two capacitors.
foreach x {23.63 59.12 94.61} {
    wire metal4 $x 4 $x 34
    v34 $x 4
}
foreach x {40.33 75.82 111.31} {wire metal3 $x 14 $x 34}
wire metal3 2 14 111.31 14
v34 2 14
wire metal3 23.63 4 132.94 4
wire metal4 132.94 0.5 132.94 4
v34 132.94 4

# Filter output to OTA positive input and ua[1].
v12 125 83.595
v23 125 83.595
wire metal3 118 83.595 125 83.595
v34 118 83.595
wire metal4 118 4 118 83.595
v34 118 4
v23 121.5 30.35
wire metal3 118 30.35 121.5 30.35
v34 118 30.35

# OTA follower feedback and ua[0] analog output.
v23 132.5 37.5
v23 142.5 30.35
wire metal3 132.5 37.5 152.26 37.5
wire metal3 142.5 30.35 142.5 37.5
v34 152.26 37.5
wire metal4 152.26 0.5 152.26 37.5

# Physical bias resistor replaces the ideal 10uA simulation current source.
v12 145 207.905
v23 145 207.905
wire metal3 145 207.905 158 207.905
v34 158 207.905
v12 145 72.095
v23 145 72.095
wire metal3 145 72.095 156 72.095
v23 156 72.095
wire metal2 156 20 156 72.095
wire metal2 152.5 20 156 20
wire metal2 127.5 55 127.5 60
v23 127.5 60
wire metal3 127.5 60 158 60
v34 158 60
wire metal3 2 8 132.5 8
v34 2 8
foreach {x y route_y} {125 82.855 81 145 71.355 70} {
    via locali viali metal1 $x $y
    wire metal1 $x $y $x $route_y
    v12 $x $route_y
    v23 $x $route_y
    wire metal3 2 $route_y $x $route_y
    v34 2 $route_y
}

# No floating unused digital outputs: derive coordinates from the pinned DEF.
set file [open submission/upstream/tt_analog_1x2.def r]
set text [read $file]
close $file
set active ""
set tieoff_max 2
foreach line [split $text "\n"] {
    set line [string trim $line]
    if {[regexp {^- (uo_out\[[0-9]+\]|uio_out\[[0-9]+\]|uio_oe\[[0-9]+\]) \+ NET} $line whole name]} {
        set active $name
    } elseif {$active ne "" && [regexp {\+ PLACED \( ([0-9]+) ([0-9]+) \)} $line whole x y]} {
        if {$active ne {uo_out[0]}} {
            set x [expr {$x/1000.0}]
            input_top $x 222
            set tieoff_max [expr {max($tieoff_max,$x)}]
            puts "TIEOFF=$active"
        }
        set active ""
    }
}
wire metal3 2 222 $tieoff_max 222
v34 2 222

save layout/combined/routed.mag
select top cell
expand
drc style drc(full)
drc check
drc catchup
puts "ROUTED_DRC=[drc list count total]"
puts "ROUTED_DRC_DETAILS=[drc listall why]"
if {![info exists env(SB_EXTRACT)] || $env(SB_EXTRACT) ne "0"} {
    extract do local
    extract no capacitance
    extract no coupling
    extract all
    ext2spice lvs
    ext2spice blackbox on
    ext2spice short resistor
    ext2spice -o layout/combined/routed.spice
}
gds abstract allow
gds write layout/combined/routed.gds
lef write layout/combined/routed.lef -pinonly
quit -noprompt
