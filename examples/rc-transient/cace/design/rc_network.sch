v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {}
E {}
C {ipin.sym} 100 -100 0 0 {name=p1 lab=IN}
C {opin.sym} 400 -100 0 0 {name=p2 lab=OUT}
C {iopin.sym} 400 100 0 0 {name=p3 lab=VSS}
C {res.sym} 250 -100 1 0 {name=R1 value=\{rval\} m=1}
C {capa.sym} 400 0 0 0 {name=C1 value=\{cval\} m=1}
N 100 -100 220 -100 {lab=IN}
N 280 -100 400 -100 {lab=OUT}
N 400 -100 400 -30 {lab=OUT}
N 400 30 400 100 {lab=VSS}
