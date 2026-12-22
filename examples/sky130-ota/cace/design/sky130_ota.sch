v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {}
E {}
N 280 -560 520 -560 {lab=VDD}
N 280 -560 280 -530 {lab=VDD}
N 520 -560 520 -530 {lab=VDD}
N 320 -500 480 -500 {lab=MIRROR}
N 320 -500 320 -450 {lab=MIRROR}
N 280 -450 320 -450 {lab=MIRROR}
N 280 -470 280 -380 {lab=MIRROR}
N 520 -470 520 -380 {lab=VOUT}
N 520 -430 600 -430 {lab=VOUT}
N 600 -430 700 -430 {lab=VOUT}
N 200 -350 240 -350 {lab=VINP}
N 280 -320 280 -290 {lab=TAIL}
N 520 -320 520 -290 {lab=TAIL}
N 280 -290 520 -290 {lab=TAIL}
N 400 -290 400 -250 {lab=TAIL}
N 180 -220 360 -220 {lab=IREF}
N 180 -270 180 -220 {lab=IREF}
N 140 -270 180 -270 {lab=IREF}
N 140 -300 140 -250 {lab=IREF}
N 140 -190 140 -160 {lab=VSS}
N 400 -190 400 -160 {lab=VSS}
N 140 -160 400 -160 {lab=VSS}
N 560 -350 600 -350 {lab=VINM}
C {sky130_fd_pr/nfet_01v8.sym} 260 -350 0 0 {name=M1 L=0.5 W=2 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.58 as=0.58 pd=4.58 ps=4.58 nrd=0.145 nrs=0.145 sa=0 sb=0 sd=0}
C {sky130_fd_pr/nfet_01v8.sym} 540 -350 0 1 {name=M2 L=0.5 W=2 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.58 as=0.58 pd=4.58 ps=4.58 nrd=0.145 nrs=0.145 sa=0 sb=0 sd=0}
C {sky130_fd_pr/pfet_01v8.sym} 300 -500 0 1 {name=M3 L=0.5 W=4 nf=1 mult=1 model=pfet_01v8 spiceprefix=X ad=1.16 as=1.16 pd=8.58 ps=8.58 nrd=0.0725 nrs=0.0725 sa=0 sb=0 sd=0}
C {sky130_fd_pr/pfet_01v8.sym} 500 -500 0 0 {name=M4 L=0.5 W=4 nf=1 mult=1 model=pfet_01v8 spiceprefix=X ad=1.16 as=1.16 pd=8.58 ps=8.58 nrd=0.0725 nrs=0.0725 sa=0 sb=0 sd=0}
C {sky130_fd_pr/nfet_01v8.sym} 380 -220 0 0 {name=M5 L=0.5 W=2 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.58 as=0.58 pd=4.58 ps=4.58 nrd=0.145 nrs=0.145 sa=0 sb=0 sd=0}
C {sky130_fd_pr/nfet_01v8.sym} 160 -220 0 1 {name=M6 L=0.5 W=2 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.58 as=0.58 pd=4.58 ps=4.58 nrd=0.145 nrs=0.145 sa=0 sb=0 sd=0}
C {devices/lab_pin.sym} 280 -500 0 0 {name=p1 lab=VDD}
C {devices/lab_pin.sym} 520 -500 0 1 {name=p2 lab=VDD}
C {devices/lab_pin.sym} 280 -350 0 1 {name=p3 lab=VSS}
C {devices/lab_pin.sym} 520 -350 0 0 {name=p4 lab=VSS}
C {devices/lab_pin.sym} 400 -220 0 1 {name=p5 lab=VSS}
C {devices/lab_pin.sym} 140 -220 0 0 {name=p6 lab=VSS}
C {devices/lab_pin.sym} 280 -420 0 0 {name=p7 lab=MIRROR}
C {devices/lab_pin.sym} 280 -290 0 0 {name=p8 lab=TAIL}
C {devices/ipin.sym} 200 -350 0 0 {name=i1 lab=VINP}
C {devices/ipin.sym} 600 -350 0 1 {name=i2 lab=VINM}
C {devices/opin.sym} 700 -430 0 0 {name=o1 lab=VOUT}
C {devices/iopin.sym} 520 -560 0 0 {name=b1 lab=VDD}
C {devices/iopin.sym} 400 -160 0 0 {name=b2 lab=VSS}
C {devices/iopin.sym} 140 -300 0 1 {name=b3 lab=IREF}
