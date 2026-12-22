// Data memory of the Hack-compatible machine (docs/NAND_COURSE_ARCHITECTURE.md section 4).
//
//   0 .. 16383      RAM (16K words)
//   16384 .. 24575  screen (8K words): 512 x 256 monochrome pixels, 32 words per row;
//                   bit 0 of a word is the LEFTMOST of the 16 pixels it holds, 1 = black
//   24576           keyboard (read-only from the program's point of view): 0 when no key is down
//
// Every accessor range-checks. A bad address or value never produces undefined behaviour: a read
// returns 0, a write is ignored, and a MemoryFault describing the problem in plain English is
// recorded (the first MAX_RECORDED_FAULTS are kept, all are counted).

export const RAM_WORDS = 16384;
export const SCREEN_BASE = 16384;
export const SCREEN_WORDS = 8192;
export const KEYBOARD_ADDRESS = 24576;
/** Mapped words: RAM + screen + the keyboard word. Addresses 24577..32767 exist on the 15-bit bus but hold nothing. */
export const MEMORY_WORDS = 24577;
export const SCREEN_WIDTH = 512;
export const SCREEN_HEIGHT = 256;
export const SCREEN_ROW_WORDS = 32;
export const MAX_RECORDED_FAULTS = 32;

export type MemoryRegion = "ram" | "screen" | "keyboard";

/** Which region an address belongs to, or undefined when it is not a mapped address. */
export function memoryRegion(address: number): MemoryRegion | undefined {
  if (!Number.isInteger(address) || address < 0) return undefined;
  if (address < SCREEN_BASE) return "ram";
  if (address < KEYBOARD_ADDRESS) return "screen";
  if (address === KEYBOARD_ADDRESS) return "keyboard";
  return undefined;
}

export type MemoryFaultKind = "read-unmapped" | "write-unmapped" | "write-keyboard" | "bad-address" | "bad-value";

export interface MemoryFault {
  kind: MemoryFaultKind;
  address: number;
  message: string;
  hint: string;
}

/** The memory map in one phrase, for messages. */
export const MAP_DESCRIPTION = "RAM 0..16383, screen 16384..24575, keyboard 24576";

/** Builds the fault for a rejected access; `address` may be any number, including NaN. */
export function describeFault(kind: MemoryFaultKind, address: number): MemoryFault {
  switch (kind) {
    case "read-unmapped":
      return {
        kind, address,
        message: `Read of address ${address}: nothing is mapped there (${MAP_DESCRIPTION}). The read returned 0.`,
        hint: "M means RAM[A], so A must hold an address from 0 to 24576 when an instruction uses M.",
      };
    case "write-unmapped":
      return {
        kind, address,
        message: `Write to address ${address} ignored: nothing is mapped there (${MAP_DESCRIPTION}).`,
        hint: "M means RAM[A], so A must hold an address from 0 to 24576 when an instruction stores to M.",
      };
    case "write-keyboard":
      return {
        kind, address,
        message: "Write to address 24576 ignored: that word is the keyboard, which a program can only read.",
        hint: "The keyboard word changes when a key is pressed. Read it with @KBD followed by D=M.",
      };
    case "bad-address":
      return {
        kind, address,
        message: `${address} is not a memory address.`,
        hint: "Addresses are whole numbers from 0 to 24576.",
      };
    case "bad-value":
      return {
        kind, address,
        message: `Value for address ${address} is not a 16-bit word.`,
        hint: "Words are whole numbers from -32768 to 65535 (negative values are stored as their two's complement).",
      };
  }
}

function isWordValue(value: number): boolean {
  return Number.isInteger(value) && value >= -32768 && value <= 65535;
}

// ---- Screen helpers on a bare array of screen words (8192 words, 512 x 256 pixels) -------------

/** True when (x, y) is a pixel of the 512 x 256 screen. */
export function inScreen(x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < SCREEN_WIDTH && y >= 0 && y < SCREEN_HEIGHT;
}

/** 1 when the pixel is black, else 0. Pixels outside the screen are off. */
export function getPixel(screen: ArrayLike<number>, x: number, y: number): number {
  if (!inScreen(x, y)) return 0;
  return (screen[y * SCREEN_ROW_WORDS + (x >> 4)] >> (x & 15)) & 1;
}

/** Turns one pixel on (black) or off. Returns false, changing nothing, for a pixel outside the screen. */
export function putPixel(screen: Uint16Array, x: number, y: number, on: boolean | number): boolean {
  if (!inScreen(x, y)) return false;
  const index = y * SCREEN_ROW_WORDS + (x >> 4);
  const bit = 1 << (x & 15);
  screen[index] = on ? screen[index] | bit : screen[index] & ~bit;
  return true;
}

/** A copy of the 32 words of one pixel row; a row outside the screen reads as blank. */
export function getRowWords(screen: ArrayLike<number>, y: number): Uint16Array {
  const row = new Uint16Array(SCREEN_ROW_WORDS);
  if (!Number.isInteger(y) || y < 0 || y >= SCREEN_HEIGHT) return row;
  for (let i = 0; i < SCREEN_ROW_WORDS; i++) row[i] = screen[y * SCREEN_ROW_WORDS + i];
  return row;
}

/** One byte per pixel (0 or 1), row by row: index = y * 512 + x. */
export function unpackScreen(screen: ArrayLike<number>): Uint8Array {
  const pixels = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  for (let word = 0; word < SCREEN_WORDS; word++) {
    const value = screen[word];
    if (value === 0) continue;
    const base = word * 16;
    for (let bit = 0; bit < 16; bit++) pixels[base + bit] = (value >> bit) & 1;
  }
  return pixels;
}

/** True when no pixel is black. */
export function isScreenBlank(screen: ArrayLike<number>): boolean {
  for (let i = 0; i < SCREEN_WORDS; i++) if (screen[i] !== 0) return false;
  return true;
}

// ---- The memory itself ---------------------------------------------------------------------------

export class HackMemory {
  /** All 24577 mapped words. RAM, screen and keyboard are windows onto this one array. */
  readonly words = new Uint16Array(MEMORY_WORDS);
  /** The 8192 screen words (a live view of `words`, not a copy). */
  readonly screen: Uint16Array = this.words.subarray(SCREEN_BASE, KEYBOARD_ADDRESS);
  /** The first MAX_RECORDED_FAULTS rejected accesses. */
  readonly faults: MemoryFault[] = [];
  /** Total rejected accesses since the last clearFaults(), including ones that were not recorded. */
  faultCount = 0;

  isMapped(address: number): boolean {
    return memoryRegion(address) !== undefined;
  }

  /** The word at `address`, or 0 for an unmapped address. Records nothing: for display code and chips that report their own faults. */
  peek(address: number): number {
    return memoryRegion(address) === undefined ? 0 : this.words[address];
  }

  /** The word at `address`. An unmapped address reads as 0 and records a fault. */
  read(address: number): number {
    if (memoryRegion(address) === undefined) {
      this.record(describeFault(Number.isInteger(address) && address >= 0 ? "read-unmapped" : "bad-address", address));
      return 0;
    }
    return this.words[address];
  }

  /**
   * Stores a 16-bit word (-32768..65535, kept as its unsigned two's complement). Returns true when
   * the word was stored. An unmapped address, the read-only keyboard word, or a value that is not a
   * 16-bit integer leaves memory unchanged and records a fault.
   */
  write(address: number, value: number): boolean {
    const region = memoryRegion(address);
    if (region === undefined) {
      this.record(describeFault(Number.isInteger(address) && address >= 0 ? "write-unmapped" : "bad-address", address));
      return false;
    }
    if (region === "keyboard") {
      this.record(describeFault("write-keyboard", address));
      return false;
    }
    if (!isWordValue(value)) {
      this.record(describeFault("bad-value", address));
      return false;
    }
    this.words[address] = value & 0xffff;
    return true;
  }

  /** The keyboard word: the code of the key being held, or 0. */
  get keyboard(): number {
    return this.words[KEYBOARD_ADDRESS];
  }

  /** Sets the keyboard word (0..65535). Returns false and records a fault for anything else. */
  setKeyboard(code: number): boolean {
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) {
      this.record(describeFault("bad-value", KEYBOARD_ADDRESS));
      return false;
    }
    this.words[KEYBOARD_ADDRESS] = code;
    return true;
  }

  pixel(x: number, y: number): number {
    if (!inScreen(x, y)) this.record(describePixelFault(x, y));
    return getPixel(this.screen, x, y);
  }

  setPixel(x: number, y: number, on: boolean | number): boolean {
    if (!putPixel(this.screen, x, y, on)) {
      this.record(describePixelFault(x, y));
      return false;
    }
    return true;
  }

  /** A copy of the 32 words of screen row `y` (0..255). */
  rowWords(y: number): Uint16Array {
    if (!Number.isInteger(y) || y < 0 || y >= SCREEN_HEIGHT) {
      this.record({
        kind: "bad-address", address: y,
        message: `Screen row ${y} does not exist: rows are 0..255.`,
        hint: "The screen is 512 pixels wide and 256 rows high.",
      });
    }
    return getRowWords(this.screen, y);
  }

  /** One byte (0 or 1) per pixel, row by row: index = y * 512 + x. */
  pixels(): Uint8Array {
    return unpackScreen(this.screen);
  }

  screenIsBlank(): boolean {
    return isScreenBlank(this.screen);
  }

  /** Zeroes RAM, screen and keyboard and forgets recorded faults. */
  clear(): void {
    this.words.fill(0);
    this.clearFaults();
  }

  clearFaults(): void {
    this.faults.length = 0;
    this.faultCount = 0;
  }

  private record(fault: MemoryFault): void {
    this.faultCount++;
    if (this.faults.length < MAX_RECORDED_FAULTS) this.faults.push(fault);
  }
}

function describePixelFault(x: number, y: number): MemoryFault {
  return {
    kind: "bad-address", address: y * SCREEN_WIDTH + x,
    message: `Pixel (${x}, ${y}) is not on the screen: x is 0..511 and y is 0..255.`,
    hint: "The screen is 512 pixels wide and 256 rows high; (0, 0) is the top-left corner.",
  };
}
