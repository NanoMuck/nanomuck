/** Whether the timing page was opened for its wires ("Show the wires" of a finding). The page goes to them once, and then forgets it. */
let wanted = false;
export const wishWires = (): void => { wanted = true; };
export const takeWiresWish = (): boolean => { const was = wanted; wanted = false; return was; };
