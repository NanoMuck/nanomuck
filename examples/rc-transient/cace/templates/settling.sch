v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {
.include "CACE\{DUT_path\}"
.param rval=CACE\{resistance\}
.param cval=CACE\{capacitance\}
Vin IN 0 PULSE(0 CACE\{voltage\} 0 1u 1u 10m 20m)
Xdut IN OUT 0 CACE\{DUT_name\}
.control
tran 10u 5m
meas tran settled find v(OUT) at=5m
echo $&settled > CACE\{filename\}_CACE\{N\}.data
quit
.endc
}
E {}
