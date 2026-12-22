v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {}
E {}
N 0 -400 0 -350 {lab=vdd}
N 0 -290 0 -260 {lab=0}
N 160 -260 160 -170 {lab=in}
N 160 -260 340 -260 {lab=in}
N 160 -110 160 -80 {lab=0}
N 340 -260 380 -260 {lab=in}
N 380 -320 380 -200 {lab=in}
N 420 -400 420 -350 {lab=vdd}
N 420 -360 500 -360 {lab=vdd}
N 500 -360 500 -320 {lab=vdd}
N 420 -320 500 -320 {lab=vdd}
N 420 -290 420 -230 {lab=out}
N 420 -260 600 -260 {lab=out}
N 420 -200 500 -200 {lab=0}
N 500 -200 500 -160 {lab=0}
N 420 -170 420 -140 {lab=0}
N 420 -160 500 -160 {lab=0}
N 600 -260 600 -230 {lab=out}
N 600 -170 600 -140 {lab=0}
C {devices/lab_pin.sym} 0 -400 0 0 {name=p1 lab=vdd}
C {devices/lab_pin.sym} 420 -400 0 0 {name=p2 lab=vdd}
C {devices/lab_pin.sym} 600 -260 0 0 {name=p3 lab=out}
C {devices/lab_pin.sym} 160 -260 0 0 {name=p4 lab=in}
C {devices/gnd.sym} 0 -260 0 0 {name=g1 lab=0}
C {devices/gnd.sym} 160 -80 0 0 {name=g2 lab=0}
C {devices/gnd.sym} 420 -140 0 0 {name=g3 lab=0}
C {devices/gnd.sym} 600 -140 0 0 {name=g4 lab=0}
C {devices/vsource.sym} 0 -320 0 0 {name=VDD value=1.8}
C {devices/vsource.sym} 160 -140 0 0 {name=Vin value="PULSE(0 1.8 0 20p 20p 1n 2n)"}
C {devices/capa.sym} 600 -200 0 0 {name=Cload value=5f m=1}
C {sky130_fd_pr/pfet_01v8.sym} 400 -320 0 0 {name=M_P L=0.15 W=1.0 nf=1 mult=1 model=pfet_01v8 spiceprefix=X ad=0.29 as=0.29 pd=2.58 ps=2.58 nrd=0.29 nrs=0.29 sa=0 sb=0 sd=0}
C {sky130_fd_pr/nfet_01v8.sym} 400 -200 0 0 {name=M_N L=0.15 W=0.42 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.1218 as=0.1218 pd=1.42 ps=1.42 nrd=0.690476 nrs=0.690476 sa=0 sb=0 sd=0}
