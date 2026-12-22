# Tiny Tapeout IHP UART Lab: guided lab

**You learn:** how two machines with different clocks talk to each other, why an input from outside
needs two registers, and how to test a chip only through its pins.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For the simulation you need Verilator. The build uses the process `ihp-sg13cmos5l` with a LibreLane
  of its own. **The first build downloads about 1.7 GB** (6.5 GB on disk) and can take well over ten
  minutes. Later builds use what is there.
- The sample Tiny Tapeout IHP Tile Lab explains the tile, its pins and the export in more detail.

## File map

- [src/tt_um_wafersmith_uart.v](src/tt_um_wafersmith_uart.v): the tile.
- [src/uart_rx.v](src/uart_rx.v): the receiver.
- [src/uart_tx.v](src/uart_tx.v): the transmitter.
- [src/uart_config.vh](src/uart_config.vh): the settings. The sources and both tests read them.
- [tb/tt_uart_tb.sv](tb/tt_uart_tb.sv): the testbench. It plays the computer.
- [test/test.py](test/test.py): the same conversation in Python.
- [constraints/tt_um_wafersmith_uart.sdc](constraints/tt_um_wafersmith_uart.sdc): the timing rules,
  with a reason for every line.
- [README.md](README.md): the pins, and one byte on the line.

## Step-by-step workflow

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS: 16 bytes echoed plus one`.
2. **Read a byte from the waveform.** Add `rx` and `tx`. Take the second byte the computer sends: after
   the start bit you see 1, 0, 0, 0, 1, 0, 0, 0, lowest bit first. That is `11` in hexadecimal. The
   answer on `tx` is `12`.
3. **Find the two registers.** Add `rx`, `sync` and `line` from inside the receiver. `line` changes
   at the second clock edge after `rx` changes.
4. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry.
5. **Break it, then repair it.** In `src/tt_um_wafersmith_uart.v` change `received + 8'd1` to
   `received + 8'd2`, save and simulate. The run must fail with
   `sent 00, got 02 back, expected 01`. Undo the change, save, and simulate again. It must pass.
6. **Switch parity on.** In `src/uart_config.vh` change `2'd0` to `2'd2` (even parity), save and
   simulate. It must pass again, and in the waveform every byte is one bit longer. The testbench
   follows because it reads the same file. You may keep this setting or go back; simulate again after
   the last change.
7. **Build the tile.** Open **Tiny Tapeout target (build, check, export)…**. Fill in **Author**, press
   **Save details**, then **Build tile**. At the end you see **Build accepted**, and every check must
   say `passed`, the official precheck with its 10 checks included.
8. **Export and test the folder.** In the same window press **Export repository**, then
   **Run repository checks**. `test`, `gl_test` and `docs` must say `passed`. `gl_test` talks to the
   gates of your finished tile through the same two pins.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1 | the PASS line | 16 bytes came back right, a damaged one was refused, and the next good one worked |
| 5 | red, then green | the testbench knows nothing about the inside, only about the answer |
| 6 | green, longer frames | one setting changes receiver, transmitter and test together |
| 8 | three times `passed` | the folder works without NanoMuck |

**Why two registers on `rx`?** The computer has its own clock, so `rx` can change at the very moment
when the chip looks at it. A register that is hit at that moment can hang between 0 and 1 for a short
time. If several parts of the chip looked at it then, some could see a 0 and others a 1. So `rx` goes
through two registers in a row. The first one may hang for a moment, the second one takes the value a
whole clock later, and only that value is used. This does not make a mistake impossible, but very rare.

No tool reports it here if the registers are missing. A pin has no clock of its own in the timing file,
so the check of clock crossings in the build does not count `rx`. You have to know it.

**What this teaches about NanoMuck:** include files and settings belong to the project. They are part
of what a run remembers, and the export puts them into the folder for Tiny Tapeout.

## Parameters and safe experiments

- **A computer with a bad clock.** In the testbench the computer is 2 % slower than the chip. Change
  `CHIP_BIT / 50` to `CHIP_BIT / 20` (5 % slower): it must still pass. With `CHIP_BIT / 8` it must fail,
  because the receiver looks at the wrong bit towards the end of a byte. Put `50` back and simulate
  again: it must pass.
- **Another speed.** Change `8'd16` in `src/uart_config.vh` to `8'd8`. Both tests follow. With the same
  clock the line is twice as fast.
- **Another answer.** Let the chip send back capital letters for small ones. Change both tests too, and
  end with a run that passes.

## Troubleshooting

- **`the chip sent only ... answers`:** the testbench waited and nothing came. Look at `line` and
  `busy` in the receiver: does a frame begin?
- **A setting in the project wins over the file:** if you gave `UART_PARITY` or `UART_CLOCKS_PER_BIT` a
  value in the project settings, the Python test does not know it. Change the numbers in
  `src/uart_config.vh` instead.
- **Export repository cannot be pressed:** the window says why. Either the author is missing, or there
  is no accepted build of the present files.
- **Warnings about the process files** stand in LibreLane's own log of every IHP build. They are about
  IHP's kit and not about your design.

## Completion checklist and limits

- [ ] The simulation passes, and you saw it fail once.
- [ ] You can read a byte from the waveform.
- [ ] You can say why `rx` needs two registers, and that no check here would notice if they
      were missing.
- [ ] The tile is accepted, and the three repository checks passed.

This is a learning example, **not tapeout-ready certification**. An exported folder is not a booked
place. The checks that count are the ones Tiny Tapeout runs after you submit.
