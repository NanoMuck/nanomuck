# Tiny Tapeout IHP UART Lab: a chip that answers

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

A UART is the simplest way for a computer and a chip to talk: one wire in each direction. This tile
listens on its serial line and sends every byte back, plus one. Send `A`, get `B`. So you can see at
once that the chip is alive, and that it is the chip that answers and not the wire.

| Pin | Meaning |
| --- | --- |
| `ui_in[3]` | `rx`: bytes from the computer |
| `uo_out[4]` | `tx`: the answers |
| `uo_out[0]` | 1 while an answer is on the line |
| `uo_out[1]` | 1 if the last byte was damaged. Such a byte is not answered |

## One byte on the line

```text
quiet  start  bit0 bit1 bit2 bit3 bit4 bit5 bit6 bit7  (parity)  stop  quiet
  1      0      the lowest bit comes first               maybe     1     1
```

There is no wire for a clock. Both sides agree on the length of a bit before they start. Here one bit
lasts 16 clocks. With a clock of 1.8432 MHz that is 115200 bits per second, a speed that every computer
knows.

The **parity bit** is a simple check: the sender adds one bit so that the number of ones is even (or
odd). If one bit is damaged on the way, the receiver notices.

## The files

| File | What it is |
| --- | --- |
| [src/tt_um_wafersmith_uart.v](src/tt_um_wafersmith_uart.v) | The tile: receiver, plus one, transmitter |
| [src/uart_rx.v](src/uart_rx.v) | The receiver, with the two registers that make `rx` safe to use |
| [src/uart_tx.v](src/uart_tx.v) | The transmitter |
| [src/uart_config.vh](src/uart_config.vh) | The two settings: clocks per bit, and parity |
| [tb/tt_uart_tb.sv](tb/tt_uart_tb.sv) | The testbench: a computer that reads the line bit by bit |
| [test/test.py](test/test.py) | The same conversation in Python, for Tiny Tapeout's own test |
| [constraints/tt_um_wafersmith_uart.sdc](constraints/tt_um_wafersmith_uart.sdc) | The timing rules for the build |

**The first build downloads about 1.7 GB** (6.5 GB on disk): this process needs a LibreLane of its
own. The tools that are already installed stay as they are.

## Limits

- One byte can wait for the transmitter. If the computer sends without any pause and its clock is
  faster than the chip's, a byte is lost after some time.
- The two sides may differ by a few percent in speed, not more.
- NanoMuck makes the tile and checks it. It does not book a place, pay or submit: that happens on
  Tiny Tapeout's website, and their own review decides.
