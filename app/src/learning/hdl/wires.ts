// Packing bit wires into bus numbers and back. The simulator stores one byte per wire; a bus value
// (up to 32 bits) exists only at the edges: the machine's pins and the pins of built-in parts.

/** The unsigned value of the wires `ids` (bit 0 first) in the wire array `w`. */
export function gather(w: Uint8Array, ids: Int32Array): number {
  let value = 0;
  for (let i = 0; i < ids.length; i++) value |= w[ids[i]] << i;
  return value >>> 0;
}

/** Write the low bits of `value` onto the wires `ids` (bit 0 first). */
export function scatter(w: Uint8Array, ids: Int32Array, value: number): void {
  for (let i = 0; i < ids.length; i++) w[ids[i]] = (value >>> i) & 1;
}
