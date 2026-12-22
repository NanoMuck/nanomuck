v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {
.lib "CACE\{PDK_ROOT\}/CACE\{PDK\}/libs.tech/ngspice/sky130.lib.spice" CACE\{corner\}
.include "CACE\{DUT_path\}"
.temp CACE\{temperature\}
VDD vdd 0 CACE\{vdd\}
IREF vdd iref 10u
VINP vinp 0 dc CACE\{vcm\} ac 1
* At DC the huge inductor makes a follower. For signals the huge capacitor holds VINM still.
LFB vout vinm 1e9
CFB vinm 0 1
CLOAD vout 0 100f
Xdut vinp vinm vout vdd 0 iref CACE\{DUT_name\}
.control
op
let itot = -i(VDD)
set supply = $&itot
ac dec 20 100 10g
let mdb = db(v(vout))
let phd = 180/pi*cph(v(vout))
meas ac a0 find mdb at=1000
meas ac gbw when mdb=0 fall=1
meas ac phu find phd when mdb=0 fall=1
let pm = 180 + phu
echo $&a0 $&gbw $&pm $supply > CACE\{filename\}_CACE\{N\}.data
quit
.endc
}
E {}
