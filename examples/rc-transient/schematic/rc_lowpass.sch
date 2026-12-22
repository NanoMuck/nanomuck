v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {}
E {}
C {vsource.sym} 160 -10 0 0 {name=Vin value="PULSE(0 1 0 1u 1u 5m 10m)"}
C {res.sym} 300 -100 1 0 {name=R1 value=1k footprint=1206 device=resistor m=1}
C {capa.sym} 440 -10 0 0 {name=C1 m=1 value=1u footprint=1206 device="ceramic capacitor"}
C {gnd.sym} 160 80 0 0 {name=l1 lab=GND}
C {gnd.sym} 440 80 0 0 {name=l2 lab=GND}
C {lab_pin.sym} 160 -100 1 0 {name=p1 sig_type=std_logic lab=in}
C {lab_pin.sym} 440 -100 1 0 {name=p2 sig_type=std_logic lab=out}
N 160 -100 270 -100 {lab=in}
N 330 -100 440 -100 {lab=out}
N 160 -100 160 -40 {lab=in}
N 160 20 160 80 {lab=GND}
N 440 -100 440 -40 {lab=out}
N 440 20 440 80 {lab=GND}
