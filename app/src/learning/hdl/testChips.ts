// Test support for the engine tests: small circuits made up for this repository, plus damaged copies of some of
// them. None of them is an exercise of the course, so they can be in the public source: a test that only needs SOME
// working circuit uses one of these. Where a job is an exercise of the course (an inverter, an AND, an XOR ...) the
// chips below use the engine's built-in reference chip and do not show how to build it.
// Imported by *.test.ts files only, never by the application.

/** "a implies b": 0 only for a = 1, b = 0. The order of the inputs matters, so mixed-up wires show. */
export const IMPLY = `CHIP Imply {
    IN a, b;
    OUT out;
    PARTS:
    Nand(a=a, b=b, out=n);
    Nand(a=a, b=n, out=out);
}`;

/** One column of a subtraction: diff = a - b - c (low bit), borrow = 1 when that is negative. */
export const TAKE_BIT = `CHIP TakeBit {
    IN a, b, c;
    OUT diff, borrow;
    PARTS:
    Xor(a=a, b=b, out=x);
    Xor(a=x, b=c, out=diff);
    Imply(a=b, b=a, out=p);
    Imply(a=c, b=x, out=q);
    Nand(a=p, b=q, out=borrow);
}`;

/** out = a - b - bin on 4 bits, bout = 1 when the true result is negative. */
export const SUB4 = `CHIP Sub4 {
    IN a[4], b[4], bin;
    OUT out[4], bout;
    PARTS:
    TakeBit(a=a[0], b=b[0], c=bin, diff=out[0], borrow=k0);
    TakeBit(a=a[1], b=b[1], c=k0, diff=out[1], borrow=k1);
    TakeBit(a=a[2], b=b[2], c=k1, diff=out[2], borrow=k2);
    TakeBit(a=a[3], b=b[3], c=k2, diff=out[3], borrow=bout);
}`;

/** Which of two bits is the larger: over = 1 for a > b, under = 1 for a < b. */
export const ORDER = `CHIP Order {
    IN a, b;
    OUT over, under;
    PARTS:
    Imply(a=a, b=b, out=notOver);
    Not(in=notOver, out=over);
    Imply(a=b, b=a, out=notUnder);
    Not(in=notUnder, out=under);
}`;

/** out = a, but while en is 1 only together with b. */
export const GUARD = `CHIP Guard {
    IN a, b, en;
    OUT out;
    PARTS:
    Imply(a=en, b=b, out=open);
    And(a=a, b=open, out=out);
}`;

/** Goes to 1 in a cycle with set = 1 and stays there until a cycle with clear = 1 (clear wins). */
export const STICKY = `CHIP Sticky {
    IN set, clear;
    OUT out;
    PARTS:
    Or(a=set, b=out, out=any);
    Not(in=clear, out=keep);
    And(a=any, b=keep, out=next);
    DFF(in=next, out=out);
}`;

/** A 4-bit word, one cycle later. */
export const DELAY4 = `CHIP Delay4 {
    IN in[4];
    OUT out[4];
    PARTS:
    DFF(in=in[0], out=out[0]);
    DFF(in=in[1], out=out[1]);
    DFF(in=in[2], out=out[2]);
    DFF(in=in[3], out=out[3]);
}`;

/** Counts down by one every cycle (0, 15, 14, ...); restart = 1 sends the next value to 0. */
export const DOWN4 = `CHIP Down4 {
    IN restart;
    OUT out[4];
    PARTS:
    Sub4(a=out, b=false, bin=true, out=less);
    Not(in=restart, out=run);
    And(a=less[0], b=run, out=d0);
    And(a=less[1], b=run, out=d1);
    And(a=less[2], b=run, out=d2);
    And(a=less[3], b=run, out=d3);
    Delay4(in[0]=d0, in[1]=d1, in[2]=d2, in[3]=d3, out=out);
}`;

/** out[0] is the newest bit, out[3] the oldest: each stage delays the one before by a cycle. */
export const SHIFT_REGISTER4 = `CHIP ShiftRegister4 {
    IN in;
    OUT out[4];
    PARTS:
    DFF(in=in, out=out[0]);
    DFF(in=out[0], out=out[1]);
    DFF(in=out[1], out=out[2]);
    DFF(in=out[2], out=out[3]);
}`;

/** The simplest clocked chip: flips every cycle. */
export const TOGGLE = `CHIP Toggle {
    IN ;
    OUT out;
    PARTS:
    DFF(in=next, out=out);
    Not(in=out, out=next);
}`;

// ---- damaged copies (same chip names as the correct ones) -------------------------------------------

/** The output is always 1: the second Nand input is tied to false. */
export const IMPLY_STUCK_AT_ONE = `CHIP Imply {
    IN a, b;
    OUT out;
    PARTS:
    Nand(a=a, b=false, out=out);
}`;

/** One inverter too many: every output is wrong. */
export const IMPLY_INVERTED = `CHIP Imply {
    IN a, b;
    OUT out;
    PARTS:
    Nand(a=a, b=b, out=n);
    Nand(a=a, b=n, out=m);
    Not(in=m, out=out);
}`;

/** a and b change places: "b implies a", wrong only where a and b differ. */
export const IMPLY_BACKWARDS = `CHIP Imply {
    IN a, b;
    OUT out;
    PARTS:
    Nand(a=a, b=b, out=n);
    Nand(a=b, b=n, out=out);
}`;

/** en and b are ignored: out always equals a. */
export const GUARD_IGNORES_EN = `CHIP Guard {
    IN a, b, en;
    OUT out;
    PARTS:
    And(a=a, b=true, out=out);
}`;

/** The under output is wired like the over output. */
export const ORDER_UNDER_IS_OVER = `CHIP Order {
    IN a, b;
    OUT over, under;
    PARTS:
    Imply(a=a, b=b, out=notOver);
    Not(in=notOver, out=over);
    Not(in=notOver, out=under);
}`;

/** Bit 2 ignores the incoming borrow: exactly one output lane is wrong. */
export const SUB4_BIT2_IGNORES_BORROW = `CHIP Sub4 {
    IN a[4], b[4], bin;
    OUT out[4], bout;
    PARTS:
    TakeBit(a=a[0], b=b[0], c=bin, diff=out[0], borrow=k0);
    TakeBit(a=a[1], b=b[1], c=k0, diff=out[1], borrow=k1);
    TakeBit(a=a[2], b=b[2], c=k1, borrow=k2);
    Xor(a=a[2], b=b[2], out=out[2]);
    TakeBit(a=a[3], b=b[3], c=k2, diff=out[3], borrow=bout);
}`;

/** Result bits 1 and 2 are swapped. */
export const SUB4_SWAPPED_BITS = `CHIP Sub4 {
    IN a[4], b[4], bin;
    OUT out[4], bout;
    PARTS:
    TakeBit(a=a[0], b=b[0], c=bin, diff=out[0], borrow=k0);
    TakeBit(a=a[1], b=b[1], c=k0, diff=out[2], borrow=k1);
    TakeBit(a=a[2], b=b[2], c=k1, diff=out[1], borrow=k2);
    TakeBit(a=a[3], b=b[3], c=k2, diff=out[3], borrow=bout);
}`;

/** An extra flip-flop on the output: the stored bit shows up one cycle late. */
export const STICKY_ONE_CYCLE_LATE = `CHIP Sticky {
    IN set, clear;
    OUT out;
    PARTS:
    Or(a=set, b=q, out=any);
    Not(in=clear, out=keep);
    And(a=any, b=keep, out=next);
    DFF(in=next, out=q);
    DFF(in=q, out=out);
}`;

/** The set input is never used: the bit stays 0 forever. */
export const STICKY_NEVER_SETS = `CHIP Sticky {
    IN set, clear;
    OUT out;
    PARTS:
    Or(a=false, b=out, out=any);
    Not(in=clear, out=keep);
    And(a=any, b=keep, out=next);
    DFF(in=next, out=out);
}`;

/** The restart input is never used: the count goes on. */
export const DOWN4_IGNORES_RESTART = DOWN4.replace("Not(in=restart, out=run);", "Not(in=false, out=run);");

/** Chip name -> source, for makeLibrary({ learner }): every correct chip above. */
export const TEST_CHIPS: Record<string, string> = {
  Imply: IMPLY, TakeBit: TAKE_BIT, Sub4: SUB4, Order: ORDER, Guard: GUARD,
  Sticky: STICKY, Delay4: DELAY4, Down4: DOWN4, ShiftRegister4: SHIFT_REGISTER4, Toggle: TOGGLE,
};
