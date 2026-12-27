# Pads, memories and finished blocks

A chip is more than your circuit. It needs **pads**, where the wires to the outside begin. It can also hold **finished blocks**: a memory, a part that was
built once and is placed several times, or a layout that you drew yourself. This page says where each of them is set.

| You want | Where |
| --- | --- |
| Pads and a pad ring of your own (SKY130) | Search (Ctrl+Shift+P) for **Chip & pads** |
| A memory (SRAM), or your own layout, in a wafer.space chip | Search (Ctrl+Shift+P) for **Memory, SRAM, macro or finished block**, or for **wafer.space target** |
| A part of your circuit, built once and placed several times | Search (Ctrl+Shift+P) for **Memory, SRAM, macro or finished block** |

## Pads of your own

**Chip & pads** makes a plan from the ports of your top module: one pad for each signal, the supply pads and the size of the chip. **Save chip plan** writes it into
the project. **Build chip** reads the ports of your circuit and makes the pad ring first. When the build stops there, the place says what is wrong:

| What is wrong | Where the build shows it | What helps |
| --- | --- | --- |
| The plan of the pads | On the pipeline page at *Floorplan & power grid*, in the panel *ASIC flow* at *Pad ring & floorplan* | **Open Chip & pads**, in Problems and in the panel *ASIC flow* |
| Your Verilog, or a setting of it | On the pipeline page at *Lint & clock-domain checks*, in the panel *ASIC flow* at *RTL & lint* | The message names the setting, or the file and the line when Yosys gives them |
| A tool, or a file of the process, that is missing. Or a tool that was stopped or crashed | At none of these steps: only the message of the build says it | The message says what to do first. Then **Open Setup and health**, in Problems, or search (Ctrl+Shift+P) for **Setup readiness** |

Yosys is the tool that reads your Verilog here. When the memory of the PC is full, the system can stop it. That is no mistake in your Verilog: close other programs and build again.

**The plan belongs to another circuit.** A plan names the ports of one module and how wide they are. When another module stands at the top now, or the ports were changed, the page
says which module the plan fits, and which signals the new one does not have. No size of the chip helps then. You have two ways:

- **Make a new plan for …** begins again with the ports of the module that is at the top now.
- **Take this plan over** keeps the supply pads, the settings and every pad whose signal is still there. The others go out, the new ports get pads. The chip grows only when the
  pads do not fit.

Both are saved only with **Save chip plan**.

**Remove the plan.** **Remove chip plan** asks once. After it a build makes your circuit without pads and without a pad ring. While the page is open, **Put it back** brings the
plan back. In Project settings the part *Chip finishing* belongs to the same plan: who removes it there removes the pads too, and the question says so.

## A memory, or your own layout, in a wafer.space chip

wafer.space brings its own pads. NanoMuck places the memory of its process (512 words of 8 bits) and your own finished layouts inside that frame. Both lists stand in
**Project settings**, part *Fabrication target*, and in the **wafer.space target** page, which also draws the places and says whether they fit.

| Field | What belongs there |
| --- | --- |
| Instance | The name of the part in your circuit, for example `u_ram`. Inside another part it is `u_soc.u_ram` |
| x, y | The lower left corner on the chip, in micrometres |
| Orientation | How the part is turned: N is upright, S upside down, E and W on its side. With F in front it is mirrored too (own blocks only) |
| GDS file | The layout. Own blocks only, like the fields below |
| LEF file | The outline of the block with its pins. NanoMuck reads the name of the cell, the size and the supply pins from it |
| Verilog file | The model: a module with the ports and nothing inside |
| Power pin, Ground pin | The names of the supply pins in the layout |

The file fields offer the files of the project that fit. **Make block files**, under a layout check that passed, writes all three from a layout of yours.
[wafer.space](../WAFER_SPACE.md) says which metal the supply pins need.

**Which signal is on which pad?** The page of the target shows beside each pad what reads it in your `chip_core`, for example `uart_rxd of u_soc`. *Nothing reads it* stands only
beside an input pad: your circuit does not use it. A pad for both ways (`bidir_PAD`) can also be an output, and NanoMuck does not look at that: when nothing reads such a pad, nothing
stands beside it. NanoMuck reads this in the text of the module. When it cannot tell, for example because a part of the module is in another file, nothing stands there either. The
table *Pin-out for bring-up* shows the same in the column *Read by*.

**The project has blocks of its own already.** wafer.space takes finished blocks only from these two lists. When the project still has blocks that it builds itself, or places for
them, a build stops. **Project settings**, *Set: Places of finished blocks*, names them, and **Take them out of the project** takes them out. The files of the blocks stay.

## A block that this project builds itself

A large circuit can be built in parts. Each part is built once by itself and then placed as often as you need it. This works with sky130A, gf180mcuD and ihp-sg13g2,
not in a tile of Tiny Tapeout and not in a wafer.space chip. Together with pads of your own it works only with sky130A.

1. Open the form (see the table above) and tick **Set: Places of finished blocks**.
2. Under **Blocks that this project builds itself**, write the name of the module and press **Add this block**. Choose its files, its clock input, the period, the width and the
   height. A file of the block must not be a file of the circuit too: the form says so and takes it out.
3. **Add a place** for each time the block stands in your circuit: its name there, the block, x, y and how it is turned.
4. Press **Validate & apply**. Then search (Ctrl+Shift+P) for **Build block** and start the build of the block.
5. Build the chip. It takes the newest build of the block. That one must have passed. When a file of the block changed since then, the build stops and says that the block must be built again.

Under **Edit as text** the same values stand as text. The form and the text always show the same. [From RTL to GDS](../RTL_TO_GDS.md#multi-block-assembly-hardened-digital-macros) has the
rules behind it.

## What is not possible

- A finished memory of the process in a SKY130 or IHP chip, or in GF180 without the frame of wafer.space.
- A block of which you have only the layout files, outside a wafer.space chip.
- A block inside a block.
