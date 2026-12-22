import { describe, expect, it } from "vitest";
import {
  getPixel, getRowWords, HackMemory, inScreen, isScreenBlank, KEYBOARD_ADDRESS, MAX_RECORDED_FAULTS,
  MEMORY_WORDS, memoryRegion, putPixel, RAM_WORDS, SCREEN_BASE, SCREEN_HEIGHT, SCREEN_ROW_WORDS,
  SCREEN_WIDTH, SCREEN_WORDS, unpackScreen,
} from "./memory";
import { createRng } from "./prng";

describe("memory map", () => {
  it("has the documented sizes and addresses", () => {
    expect(RAM_WORDS).toBe(16384);
    expect(SCREEN_BASE).toBe(16384);
    expect(SCREEN_WORDS).toBe(8192);
    expect(KEYBOARD_ADDRESS).toBe(24576);
    expect(MEMORY_WORDS).toBe(24577);
    expect(SCREEN_WIDTH).toBe(512);
    expect(SCREEN_HEIGHT).toBe(256);
    expect(SCREEN_ROW_WORDS).toBe(32);
    expect(SCREEN_WIDTH * SCREEN_HEIGHT).toBe(SCREEN_WORDS * 16);
    expect(new HackMemory().words).toHaveLength(24577);
    expect(new HackMemory().words).toBeInstanceOf(Uint16Array);
  });

  it("classifies addresses at every region boundary", () => {
    expect(memoryRegion(0)).toBe("ram");
    expect(memoryRegion(16383)).toBe("ram");
    expect(memoryRegion(16384)).toBe("screen");
    expect(memoryRegion(24575)).toBe("screen");
    expect(memoryRegion(24576)).toBe("keyboard");
    expect(memoryRegion(24577)).toBeUndefined();
    expect(memoryRegion(32767)).toBeUndefined();
    expect(memoryRegion(-1)).toBeUndefined();
    expect(memoryRegion(1.5)).toBeUndefined();
    expect(memoryRegion(Number.NaN)).toBeUndefined();
    expect(memoryRegion(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe("HackMemory read and write", () => {
  it("stores and returns words in RAM, screen and the cells at the region edges", () => {
    const memory = new HackMemory();
    for (const address of [0, 1, 16383, 16384, 16385, 24575]) {
      expect(memory.write(address, address + 7)).toBe(true);
      expect(memory.read(address)).toBe(address + 7);
    }
    expect(memory.faultCount).toBe(0);
  });

  it("keeps negative values as their 16-bit two's complement", () => {
    const memory = new HackMemory();
    expect(memory.write(5, -1)).toBe(true);
    expect(memory.read(5)).toBe(0xffff);
    expect(memory.write(5, -32768)).toBe(true);
    expect(memory.read(5)).toBe(0x8000);
    expect(memory.write(5, 65535)).toBe(true);
    expect(memory.read(5)).toBe(0xffff);
  });

  it("rejects a value that is not a 16-bit integer and leaves the word alone", () => {
    const memory = new HackMemory();
    memory.write(9, 1234);
    for (const bad of [65536, -32769, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(memory.write(9, bad), String(bad)).toBe(false);
    }
    expect(memory.read(9)).toBe(1234);
    expect(memory.faults.every((f) => f.kind === "bad-value")).toBe(true);
    expect(memory.faultCount).toBe(5);
  });

  it("an unmapped read returns 0 and records a plain-English fault, never undefined", () => {
    const memory = new HackMemory();
    for (const address of [24577, 30000, 32767, 40000]) {
      const value = memory.read(address);
      expect(value).toBe(0);
    }
    expect(memory.faultCount).toBe(4);
    expect(memory.faults[0]).toMatchObject({ kind: "read-unmapped", address: 24577 });
    expect(memory.faults[0].message).toMatch(/Read of address 24577: nothing is mapped there/);
    expect(memory.faults[0].message).toMatch(/keyboard 24576/);
    expect(memory.faults[0].hint).toMatch(/0 to 24576/);
  });

  it("a read of a non-address (negative, fractional, NaN) returns 0 and records bad-address", () => {
    const memory = new HackMemory();
    for (const address of [-1, 2.5, Number.NaN]) expect(memory.read(address)).toBe(0);
    expect(memory.faults.map((f) => f.kind)).toEqual(["bad-address", "bad-address", "bad-address"]);
  });

  it("an unmapped write is ignored and recorded", () => {
    const memory = new HackMemory();
    expect(memory.write(24577, 5)).toBe(false);
    expect(memory.write(-3, 5)).toBe(false);
    expect(memory.faults.map((f) => f.kind)).toEqual(["write-unmapped", "bad-address"]);
    expect(memory.words.every((w) => w === 0)).toBe(true);
  });

  it("the keyboard word is read-only through write() but can be set through setKeyboard()", () => {
    const memory = new HackMemory();
    expect(memory.write(KEYBOARD_ADDRESS, 65)).toBe(false);
    expect(memory.keyboard).toBe(0);
    expect(memory.faults[0].kind).toBe("write-keyboard");
    expect(memory.faults[0].message).toMatch(/keyboard/);
    expect(memory.setKeyboard(65)).toBe(true);
    expect(memory.keyboard).toBe(65);
    expect(memory.read(KEYBOARD_ADDRESS)).toBe(65);
    expect(memory.setKeyboard(0)).toBe(true);
    expect(memory.keyboard).toBe(0);
    expect(memory.setKeyboard(65536)).toBe(false);
    expect(memory.setKeyboard(-1)).toBe(false);
    expect(memory.setKeyboard(2.5)).toBe(false);
    expect(memory.keyboard).toBe(0);
  });

  it("peek returns the word, or 0 for an unmapped address, without recording anything", () => {
    const memory = new HackMemory();
    memory.write(3, 77);
    expect(memory.peek(3)).toBe(77);
    expect(memory.peek(50000)).toBe(0);
    expect(memory.peek(-4)).toBe(0);
    expect(memory.faultCount).toBe(0);
  });

  it("keeps the first 32 faults and counts all of them", () => {
    const memory = new HackMemory();
    for (let i = 0; i < 100; i++) memory.read(30000 + i);
    expect(memory.faults).toHaveLength(MAX_RECORDED_FAULTS);
    expect(memory.faultCount).toBe(100);
    expect(memory.faults[0].address).toBe(30000);
    memory.clearFaults();
    expect(memory.faults).toHaveLength(0);
    expect(memory.faultCount).toBe(0);
  });

  it("clear() zeroes RAM, screen and keyboard and forgets faults", () => {
    const memory = new HackMemory();
    memory.write(100, 5);
    memory.write(20000, 6);
    memory.setKeyboard(7);
    memory.read(30000);
    memory.clear();
    expect(memory.words.every((w) => w === 0)).toBe(true);
    expect(memory.faultCount).toBe(0);
  });
});

/** Independent model of the screen: rows of booleans, converted to words by the definition of the layout. */
function modelWords(model: boolean[][]): Uint16Array {
  const words = new Uint16Array(SCREEN_WORDS);
  for (let y = 0; y < 256; y++) {
    for (let w = 0; w < 32; w++) {
      let value = 0;
      for (let b = 0; b < 16; b++) if (model[y][w * 16 + b]) value += 2 ** b; // bit 0 = leftmost pixel
      words[y * 32 + w] = value;
    }
  }
  return words;
}

describe("screen helpers", () => {
  it("bit 0 of a word is the leftmost pixel and bit 15 the rightmost of its 16", () => {
    const memory = new HackMemory();
    memory.write(SCREEN_BASE, 0b0000_0000_0000_0001);
    expect(memory.pixel(0, 0)).toBe(1);
    expect(memory.pixel(1, 0)).toBe(0);
    memory.write(SCREEN_BASE, 0x8000);
    expect(memory.pixel(0, 0)).toBe(0);
    expect(memory.pixel(15, 0)).toBe(1);
    expect(memory.pixel(14, 0)).toBe(0);
    memory.write(SCREEN_BASE + 1, 1);
    expect(memory.pixel(16, 0)).toBe(1);
  });

  it("32 words per row: row y starts at word 16384 + 32*y", () => {
    const memory = new HackMemory();
    memory.write(SCREEN_BASE + 32, 1);
    expect(memory.pixel(0, 1)).toBe(1);
    expect(memory.pixel(0, 0)).toBe(0);
    memory.write(SCREEN_BASE + 31, 0x8000);
    expect(memory.pixel(511, 0)).toBe(1);
    expect(memory.pixel(511, 1)).toBe(0);
    memory.write(24575, 0x8000);
    expect(memory.pixel(511, 255)).toBe(1);
  });

  it("setPixel turns exactly one bit of exactly one word on and off", () => {
    const memory = new HackMemory();
    expect(memory.setPixel(3, 2, true)).toBe(true);
    expect(memory.words[SCREEN_BASE + 2 * 32 + 0]).toBe(8);
    expect(memory.setPixel(20, 2, 1)).toBe(true);
    expect(memory.words[SCREEN_BASE + 2 * 32 + 1]).toBe(1 << 4);
    expect(memory.setPixel(3, 2, false)).toBe(true);
    expect(memory.words[SCREEN_BASE + 2 * 32 + 0]).toBe(0);
    expect(memory.words[SCREEN_BASE + 2 * 32 + 1]).toBe(1 << 4);
    memory.setPixel(511, 255, true);
    expect(memory.words[24575]).toBe(0x8000);
  });

  it("the screen window is a live view of the memory words, not a copy", () => {
    const memory = new HackMemory();
    memory.words[SCREEN_BASE + 5] = 0x1234;
    expect(memory.screen[5]).toBe(0x1234);
    memory.screen[6] = 0x4321;
    expect(memory.words[SCREEN_BASE + 6]).toBe(0x4321);
    expect(memory.screen).toHaveLength(8192);
  });

  it("an off-screen pixel reads as 0, cannot be set, and is reported", () => {
    const memory = new HackMemory();
    expect(memory.pixel(512, 0)).toBe(0);
    expect(memory.pixel(0, 256)).toBe(0);
    expect(memory.pixel(-1, 0)).toBe(0);
    expect(memory.setPixel(512, 0, true)).toBe(false);
    expect(memory.setPixel(0, -1, true)).toBe(false);
    expect(memory.setPixel(0.5, 0, true)).toBe(false);
    expect(memory.faultCount).toBe(6);
    expect(memory.faults[0].message).toMatch(/Pixel \(512, 0\) is not on the screen/);
    expect(memory.screenIsBlank()).toBe(true);
  });

  it("rowWords returns a copy of the 32 words of a row and reports a row that does not exist", () => {
    const memory = new HackMemory();
    for (let i = 0; i < 32; i++) memory.words[SCREEN_BASE + 7 * 32 + i] = 100 + i;
    const row = memory.rowWords(7);
    expect(row).toHaveLength(32);
    expect(Array.from(row)).toEqual(Array.from({ length: 32 }, (_, i) => 100 + i));
    row[0] = 0;
    expect(memory.words[SCREEN_BASE + 7 * 32]).toBe(100);
    expect(Array.from(memory.rowWords(256))).toEqual(new Array(32).fill(0));
    expect(Array.from(memory.rowWords(-1))).toEqual(new Array(32).fill(0));
    expect(memory.faultCount).toBe(2);
  });

  it("pixels() agrees with an independent 2D model after 600 seeded random pixel writes", () => {
    const rng = createRng(2024);
    const model: boolean[][] = Array.from({ length: 256 }, () => new Array<boolean>(512).fill(false));
    const memory = new HackMemory();
    for (let i = 0; i < 600; i++) {
      const x = rng.int(0, 511);
      const y = rng.int(0, 255);
      const on = rng.int(0, 3) !== 0;
      model[y][x] = on;
      expect(memory.setPixel(x, y, on)).toBe(true);
    }
    expect(Array.from(memory.screen)).toEqual(Array.from(modelWords(model)));
    const pixels = memory.pixels();
    expect(pixels).toHaveLength(512 * 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 512; x++) {
        if (pixels[y * 512 + x] !== (model[y][x] ? 1 : 0)) throw new Error(`pixel (${x}, ${y}) differs`);
      }
    }
    for (let i = 0; i < 300; i++) {
      const x = rng.int(0, 511);
      const y = rng.int(0, 255);
      expect(memory.pixel(x, y)).toBe(model[y][x] ? 1 : 0);
    }
    expect(memory.screenIsBlank()).toBe(false);
  });

  it("screenIsBlank is true only when every screen word is 0", () => {
    const memory = new HackMemory();
    expect(memory.screenIsBlank()).toBe(true);
    memory.write(24575, 1);
    expect(memory.screenIsBlank()).toBe(false);
    memory.write(24575, 0);
    memory.write(100, 5); // RAM does not count
    memory.setKeyboard(9); // neither does the keyboard
    expect(memory.screenIsBlank()).toBe(true);
  });
});

describe("standalone screen functions (used by the Screen chip)", () => {
  it("inScreen accepts exactly x 0..511, y 0..255 integers", () => {
    expect(inScreen(0, 0)).toBe(true);
    expect(inScreen(511, 255)).toBe(true);
    expect(inScreen(512, 0)).toBe(false);
    expect(inScreen(0, 256)).toBe(false);
    expect(inScreen(-1, 5)).toBe(false);
    expect(inScreen(1.5, 5)).toBe(false);
    expect(inScreen(Number.NaN, 5)).toBe(false);
  });

  it("getPixel/putPixel/getRowWords/unpackScreen/isScreenBlank work on a bare 8192-word array", () => {
    const screen = new Uint16Array(SCREEN_WORDS);
    expect(isScreenBlank(screen)).toBe(true);
    expect(putPixel(screen, 17, 3, true)).toBe(true);
    expect(screen[3 * 32 + 1]).toBe(2);
    expect(getPixel(screen, 17, 3)).toBe(1);
    expect(getPixel(screen, 16, 3)).toBe(0);
    expect(putPixel(screen, 600, 3, true)).toBe(false);
    expect(getPixel(screen, 600, 3)).toBe(0);
    expect(getRowWords(screen, 3)[1]).toBe(2);
    expect(Array.from(getRowWords(screen, 999))).toEqual(new Array(32).fill(0));
    const pixels = unpackScreen(screen);
    expect(pixels[3 * 512 + 17]).toBe(1);
    expect(pixels.reduce((sum, p) => sum + p, 0)).toBe(1);
    expect(isScreenBlank(screen)).toBe(false);
  });

  it("an all-black screen unpacks to 131072 ones", () => {
    const screen = new Uint16Array(SCREEN_WORDS).fill(0xffff);
    const pixels = unpackScreen(screen);
    expect(pixels).toHaveLength(131072);
    expect(pixels.every((p) => p === 1)).toBe(true);
  });
});
