# Rebuild from the installed SKY130A PDK. Run from this example's root.
# Coordinates are Magic internal units at the installed sky130A scale.
proc tile {layer x1 y1 x2 y2} {
    box values $x1 $y1 $x2 $y2
    paint $layer
}
proc wire {layer x1 y1 x2 y2} {
    set r 40
    if {$x1 == $x2} {
        tile $layer [expr {$x1-$r}] [expr {min($y1,$y2)-$r}] [expr {$x1+$r}] [expr {max($y1,$y2)+$r}]
    } elseif {$y1 == $y2} {
        tile $layer [expr {min($x1,$x2)-$r}] [expr {$y1-$r}] [expr {max($x1,$x2)+$r}] [expr {$y1+$r}]
    } else {
        error "Only Manhattan wires are supported"
    }
}
proc via12 {x y} {
    tile metal1 [expr {$x-40}] [expr {$y-40}] [expr {$x+40}] [expr {$y+40}]
    tile m2contact [expr {$x-30}] [expr {$y-30}] [expr {$x+30}] [expr {$y+30}]
    tile metal2 [expr {$x-40}] [expr {$y-40}] [expr {$x+40}] [expr {$y+40}]
}
proc via23 {x y} {
    tile metal2 [expr {$x-50}] [expr {$y-50}] [expr {$x+50}] [expr {$y+50}]
    tile m3contact [expr {$x-30}] [expr {$y-30}] [expr {$x+30}] [expr {$y+30}]
    tile metal3 [expr {$x-50}] [expr {$y-50}] [expr {$x+50}] [expr {$y+50}]
}
proc bulk12 {x via_y contact_y} {
    tile viali [expr {$x-17}] [expr {$contact_y-17}] [expr {$x+17}] [expr {$contact_y+17}]
    tile metal1 [expr {$x-40}] [expr {min($via_y,$contact_y)-40}] [expr {$x+40}] [expr {max($via_y,$contact_y)+40}]
    via12 $x $via_y
}
proc place {path x y halfheight} {
    box values [expr {$x-193}] [expr {$y-$halfheight}] [expr {$x-193}] [expr {$y-$halfheight}]
    getcell $path
}
proc pin {name layer x y index} {
    box values [expr {$x-40}] [expr {$y-40}] [expr {$x+40}] [expr {$y+40}]
    label $name center $layer
    port make $index
}

set n [magic::gencell_makecell sky130::sky130_fd_pr__nfet_01v8 w 2.0 l 0.5 nf 1 guard 1]
load $n
save layout/ota_n.mag
set p [magic::gencell_makecell sky130::sky130_fd_pr__pfet_01v8 w 4.0 l 0.5 nf 1 guard 1]
load $p
save layout/ota_p.mag

load sky130_ota
place layout/ota_p 1500 6000 566
place layout/ota_p 5500 6000 566
place layout/ota_n 1500 2800 357
place layout/ota_n 5500 2800 357
place layout/ota_n 3500 0 357
place layout/ota_n 7500 0 357

# P-channel current mirror and VDD rail.
foreach {x y} {1579 6000 5579 6000} {via12 $x $y}
wire metal2 1579 6000 1900 6000
wire metal2 1900 6000 1900 8000
wire metal2 5579 6000 5900 6000
wire metal2 5900 6000 5900 8000
wire metal2 1900 8000 5900 8000
foreach {x y contact} {1500 5410 5434 5500 5410 5434} {bulk12 $x $y $contact}
wire metal2 1500 5410 1800 5410
wire metal2 1800 5410 1800 6000
wire metal2 5500 5410 5800 5410
wire metal2 5800 5410 5800 6000

# Diode-connected M3 drain to M1 drain; mirror gates cross on metal3.
via12 1421 6000
via12 1421 2800
wire metal2 1421 6000 1300 6000
wire metal2 1300 2800 1300 7100
wire metal2 1300 2800 1421 2800
via12 1500 6480
via12 5500 6480
wire metal2 1500 6480 1500 7100
wire metal2 5500 6480 5500 7100
foreach x {1300 1500 5500} {via23 $x 7100}
wire metal3 1300 7100 5500 7100

# Right-side current mirror output at M4 and M2 drains.
via12 5421 6000
via12 5421 2800
wire metal2 5421 6000 5300 6000
wire metal2 5300 2800 5300 6000
wire metal2 5300 2800 5421 2800
wire metal2 4500 4500 5300 4500

# Differential pair input and shared tail node.
via12 1500 3070
via12 5500 3070
wire metal2 1500 3070 2300 3070
wire metal2 5500 3070 6500 3070
via12 1579 2800
via12 5579 2800
via12 3421 0
wire metal2 1579 2800 1900 2800
wire metal2 1900 2100 1900 2800
wire metal2 5579 2800 5900 2800
wire metal2 5900 2100 5900 2800
wire metal2 1900 2100 5900 2100
wire metal2 3421 0 3300 0
wire metal2 3300 0 3300 2100

# Diode-connected bias FET and current-mirror gate input.
via12 3500 270
via12 7500 270
via12 7421 0
wire metal2 3500 270 3500 1000
wire metal2 7500 270 7500 1000
wire metal2 7421 0 7200 0
wire metal2 7200 0 7200 1000
wire metal2 3500 1000 8500 1000

# VSS is routed on metal3 to cross the signal metal2 without shorts.
wire metal3 1000 -1400 8300 -1400
foreach {x y contact ystart} {1500 2420 2443 2250 5500 2420 2443 2250 3500 -380 -357 -600 7500 -380 -357 -600} {
    bulk12 $x $y $contact
    wire metal2 $x $y $x $ystart
    via23 $x $ystart
    wire metal3 $x $ystart $x -1400
}
foreach {x y branch} {3579 0 3900 7579 0 7900} {
    via12 $x $y
    wire metal2 $x $y $branch $y
    via23 $branch $y
    wire metal3 $branch $y $branch -1400
}

pin VINP metal2 2300 3070 1
pin VINM metal2 6500 3070 2
pin VOUT metal2 4500 4500 3
pin VDD metal2 3500 8000 4
pin VSS metal3 4500 -1400 5
pin IREF metal2 8500 1000 6
save layout/sky130_ota_hier.mag
select top cell
drc check
drc catchup
puts stdout "SB_DRC_HIER=[drc list count total]"
flatten ota_flat
load ota_flat
save layout/sky130_ota.mag
drc check
drc catchup
puts stdout "SB_DRC_FLAT=[drc list count total]"
extract all
ext2spice lvs
ext2spice cthresh infinite
ext2spice -o layout/sky130_ota_extracted.spice
quit -noprompt
