# Digital learning path

Create projects from the Digital Basic / Intermediate / Advanced groups in File > Examples.
Every project is a local editable copy: experimenting does not modify the bundled template.

| Level | Example | Type | Learning endpoint |
|---|---|---|---|
| Basic | Counter | Sequential logic | Simulation through block GDS |
| Basic | Full-adder verification | Combinational gates | Exhaustive eight-input simulation, formal and equivalence |
| Basic | Registered mux | Selection/datapath | Simulation through block GDS |
| Intermediate | PWM | Timer/control | Duty-cycle waveform and physical digital block |
| Intermediate | ALU | Arithmetic/datapath | Add/subtract/AND/XOR checks and physical block |
| Intermediate | Traffic FSM | State machine | State sequencing and physical block |
| Advanced | Tiny8 | Processor | Program execution, gate ALU, physical CPU block |
| Advanced | FIFO | Storage/flow control | Wraparound/full/empty checks and physical block |
| Advanced | UART transmitter | Serial protocol | Start/data/stop framing and physical block |

The full-adder is intentionally a clockless combinational proof lab, not a Classic single-clock ASIC template. Start with Counter or Registered mux for the full physical workflow.

## The common IDE workflow

Specification and interface contract → RTL → self-checking simulation → lint and verification → reviewed constraints → native synthesis → floorplan → placement → clock tree → routing → DRC/LVS/timing inspection → final ODB/GDS.

Use the detailed README inside each project. Open native OpenROAD or KLayout in an IDE tab for physical inspection; waveforms show logic over time, not placement.

## Making an actual chip

These are educational cores. A complete chip also needs a selected fabrication target, a compatible top-level wrapper and pad interface, power/ground integration, ESD and clock/reset assumptions, target checks and submission acceptance. The IDE never treats generated GDS or a successful simulation as certification for fabrication. The ASIC configurations are runnable inputs, not pre-generated passing physical evidence for every example.
