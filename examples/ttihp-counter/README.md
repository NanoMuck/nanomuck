# Tiny Tapeout IHP Tile Lab: your first tile for a real shuttle

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

Tiny Tapeout collects many small designs and has them made together on one chip. Each design gets a
tile: a place of a fixed size with fixed pins. This sample is a counter in such a tile, for the shuttle
TTIHP27a on IHP's SG13CMOS5L process.

| Pin | Meaning |
| --- | --- |
| `ui_in[0]` | Count at every clock edge while it is 1 |
| `ui_in[1]` | 0 counts up, 1 counts down |
| `uo_out` | The count, eight bits |
| `uio` | Not used |

**The first build downloads about 1.7 GB** (6.5 GB on disk): this process needs a LibreLane of its
own. The tools that are already installed stay as they are.

## One recorded build

Run with real tools on 17 December 2026, with this circuit and before it had a timing file of its own:
112 seconds, setup slack 13.711 ns, hold slack 0.120 ns, all 43 pins in place, all 10 checks of Tiny
Tapeout's own precheck passed, and the tests of the exported repository (`test`, `gl_test`, `docs`)
passed. Your numbers can differ.

## Limits

- NanoMuck makes the tile and checks it. It does not book a place, pay or submit: that happens on
  Tiny Tapeout's website, and their own review decides.
- Cells and supply voltages of SKY130, GF180 and IHP must not be mixed.
- IHP calls this process kit a preview.
