import { expect, it } from "vitest";
import { shortVersion } from "./toolVersion";

it("takes the number of a tool out of what the tool answers", () => {
  expect(shortVersion("Yosys", "Yosys 0.62 (git sha1 7326bb7d6641, clang++ 21.1.2 -fPIC -O3)")).toBe("0.62");
  expect(shortVersion("ngspice", "ngspice-44 : Circuit level simulation program")).toBe("44");
  expect(shortVersion("LibreLane", "LibreLane v3.0.0rc1")).toBe("3.0.0rc1");
  expect(shortVersion("LibreLane", "LibreLane 3.1.0.dev2, version of today")).toBe("3.1.0.dev2");
  expect(shortVersion("Xschem", "Using run time directory XSCHEM_SHAREDIR = /nix/store/0a1b2c-xschem-3.4.6-unstable/share/xschem")).toBe("3.4.6");
});
it("shortens the code of a build and leaves another answer as it is", () => {
  expect(shortVersion("OpenROAD", "dcf36133a3691b9f2f9b2d4e7bd6a5a9d1c0f3aa")).toBe("build dcf3613");
  expect(shortVersion("Magic", "8.3.573")).toBe("8.3.573");
  expect(shortVersion("Netgen", "Netgen, built by hand")).toBe("Netgen, built by hand");
});
it("never shows a folder of this PC", () => {
  for (const raw of ["/home/ada/tools/other-2.40/bin", "C:\\Users\\ada\\tools", "started from ~/tools/run", "  "]) expect(shortVersion("Xschem", raw)).toBeNull();
  expect(shortVersion("Magic", null)).toBeNull();
});
