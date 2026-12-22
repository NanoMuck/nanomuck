/**
 * The samples that New project offers: the only list of them in the window. The create card and "Learn the IDE" read it.
 *
 * The same ids stand in RELEASE of daemon/nanomuckd/projects/templates.py, in scripts/build-windows.ps1 and in pyproject.toml, which
 * pack them. tests/daemon/test_packaging.py reads this file and fails when one of these places differs, so keep one sample per line.
 */
interface Example {
  id: string;
  /** The group on the create card. */
  area: (typeof AREAS)[number];
  name: string;
  /** One line about it, beside the name and below the heading of the card. */
  type: string;
}

/** The groups of the create card, in their order. */
export const AREAS = ["Start", "Digital", "Analog", "Mixed signal", "Thin film", "MEMS and nano", "Processors", "AI hardware", "Process nodes", "Tape-out", "Whole chips"] as const;

export const PROJECT_EXAMPLES = [
  { id: "empty", area: "Start", name: "Empty project", type: "Only a project file: add your own files and settings" },
  { id: "counter", area: "Digital", name: "Counter Lab", type: "Sequential logic / counting" },
  { id: "digital-fifo", area: "Digital", name: "FIFO Lab", type: "Storage / flow control" },
  { id: "rc-transient", area: "Analog", name: "RC low-pass", type: "An ngspice RC circuit, transient analysis, and plotted voltage traces" },
  { id: "sky130-ota", area: "Analog", name: "SKY130 Op-Amp", type: "Six-transistor op-amp: layout, DRC, LVS, and a closed-loop waveform bench" },
  { id: "pwm-analog-lab", area: "Mixed signal", name: "PWM to Analog Lab", type: "A digital pulse becomes a voltage: Verilog, an RC filter and an op-amp" },
  { id: "sine-dac", area: "Mixed signal", name: "Sine DAC Lab", type: "Digital numbers become a sine wave of 16 voltage steps" },
  { id: "microfabrication-process", area: "Thin film", name: "Thin-film Resistor Lab", type: "Exploratory geometry / KLayout checks / GDS review, not lab approval" },
  { id: "optical-filter", area: "Thin film", name: "Optical Filter Lab", type: "A mirror for red light from 11 thin films on glass" },
  { id: "pressure-sensor", area: "MEMS and nano", name: "Pressure Sensor Lab", type: "A silicon membrane with four resistors: process, masks, measurement" },
  { id: "nanowire-sensor", area: "MEMS and nano", name: "Nanowire Sensor Lab", type: "A silicon wire, 100 nm wide: electron-beam writing, masks, measurement" },
  { id: "ttihp-mcu", area: "Processors", name: "Tiny RISC-V Microcontroller", type: "A small computer on a Tiny Tapeout IHP tile, from the program to the chip files; the first build downloads its own tools" },
  { id: "tiny8-processor", area: "Processors", name: "Tiny8 Processor", type: "Stored-program processor / gates" },
  { id: "inference-mac", area: "AI hardware", name: "Portable inference MAC", type: "Signed dot product / FPGA-to-ASIC core" },
  { id: "build-experiment", area: "AI hardware", name: "Build Experiment Lab", type: "Compare floorplan / placement / synthesis settings" },
  { id: "gf180-node", area: "Process nodes", name: "GF180MCU Node Lab", type: "Counter RTL-to-GDS + transistor inverter on GF180MCU-D" },
  { id: "ihp-node", area: "Process nodes", name: "IHP SG13G2 Node Lab", type: "Counter RTL-to-GDS + transistor inverter on IHP SG13G2" },
  { id: "ttihp-counter", area: "Tape-out", name: "Tiny Tapeout IHP Tile Lab", type: "Tiny Tapeout IHP SG13CMOS5L tile (ttihp27a), export for submission; the first build downloads its own tools" },
  { id: "ttihp-uart", area: "Tape-out", name: "Tiny Tapeout IHP UART Lab", type: "A tile that receives bytes on a serial line and sends each one back, plus one; the first build downloads its own tools" },
  { id: "ws-chip", area: "Whole chips", name: "wafer.space Chip Lab", type: "A counter as a whole GF180MCU chip: ring of pads, spark protection, seal ring; the first build downloads its own tools" },
  { id: "mcu-chip", area: "Whole chips", name: "RISC-V Microcontroller Chip", type: "The small RISC-V computer as a whole GF180MCU chip of its own, with 56 pads; the first build downloads its own tools" },
] as const satisfies readonly Example[];

export type ProjectTemplate = (typeof PROJECT_EXAMPLES)[number]["id"];

export const exampleOf = (id: ProjectTemplate): Example => PROJECT_EXAMPLES.find(example => example.id === id)!;
