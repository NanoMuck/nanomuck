import { describe, expect, it } from "vitest";
import { circuitNames, inCircuit } from "./circuitNodes";

const CIRCUIT = `* an amplifier with a node called title
.param rl=10k
Vdd VDD 0 1.8
Vin in gnd dc 0.9 ; and here a remark with ghost
XM1 out in tail 0 sky130_fd_pr__nfet_01v8 w=2 l=0.15
M2 mir
+ mir vdd vdd pmod w=2u
* R9 left 0 1k
R1 vdd out {rl} $ load ghost
E1 ref 0 sense 0 2
Q1 qc qb qe qmod
K1 L1 L2 0.9
B1 calc 0 V=v(formula)*2
C1 in+ out 1p
.subckt inv a y vdd vss
Xn y inner vss vss nch
Vm inner 0 0
.ends
.if (rl > 1)
R7 sometimes 0 1k
.endif
.control
let made = 1
.endc
.end
R8 behind 0 1k
`;
const has = (signal: string, text = CIRCUIT) => inCircuit(signal, circuitNames(text)).has;

describe("whether a circuit has the node of a signal", () => {
  it("says yes only for a node that stands at a part, outside of every block", () => {
    for (const name of ["vdd", "in", "out", "tail", "mir", "ref", "qc", "qb", "qe", "calc", "OUT"]) expect([name, has(`v(${name})`)]).toEqual([name, "yes"]);
    // Ground is no curve; the others are a value, a model, an input of a formula, a coil, or stand where nobody can be sure.
    for (const name of ["0", "gnd", "rl", "pmod", "sky130_fd_pr__nfet_01v8", "sense", "formula", "l1", "inner", "a", "sometimes", "made", "behind", "x1.inner", "in+"]) expect([name, has(`v(${name})`)]).toEqual([name, "unsure"]);
  });
  it("says no only when the name is no word of the circuit", () => {
    for (const name of ["vout", "bias", "ghost", "left", "title"]) expect([name, has(`v(${name})`)]).toEqual([name, "no"]);
    expect(has("v(vout)", `${CIRCUIT.replace(".param rl=10k", ".include supply.cir")}`)).toBe("unsure");
    expect(has("v(vout)", `.lib models.lib tt\n${CIRCUIT}`)).toBe("unsure");
    expect(has("v(out)", CIRCUIT.replace(".param rl=10k", ".include supply.cir"))).toBe("yes");
  });
  it("never takes the first line for a part: ngspice reads it as the title", () => {
    expect(has("v(a)", "R1 a b 1k\nV1 b 0 1\n")).toBe("unsure");
    expect(has("v(b)", "\nR1 a b 1k\nV1 b 0 1\n")).toBe("yes");
    expect(has("v(a)", "\uFEFF\r\n* t\r\nR1 a b 1k\r\n")).toBe("yes");
  });
  it("knows the current of a voltage source only", () => {
    expect(has("i(Vdd)")).toBe("yes");
    expect([has("i(r1)"), has("i(vm)"), has("i(out)"), has("i(vx)")]).toEqual(["unsure", "unsure", "unsure", "no"]);
  });
  it("names the signal that was probably meant", () => {
    const instead = (signal: string) => inCircuit(signal, circuitNames(CIRCUIT)).instead;
    expect(["v(vout)", "v(output)", "V(tall)", "i(vddd)"].map(instead)).toEqual(["v(out)", "v(out)", "V(tail)", "i(Vdd)"]);
    expect(["v(q)", "v(zz)", "v(comparator)"].map(instead)).toEqual([undefined, undefined, undefined]);
  });
  it("is unsure without a circuit", () => {
    expect(inCircuit("v(out)", null)).toEqual({ has: "unsure" });
    expect(has("v(out)", "")).toBe("no");
  });
});
