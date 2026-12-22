# FIFO Lab: a queue you can prove

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

FIFO means first in, first out: the byte that went in first comes out first. Chips use such queues
wherever one part is faster than the next one.

| Signal | Meaning |
| --- | --- |
| `wr`, `din` | Please store this byte. Ignored when the queue is full, unless a byte leaves in the same cycle |
| `rd` | Please give me the oldest byte. Ignored when the queue is empty |
| `dout` | The byte of the last accepted read. It changes at the clock edge after `rd` |
| `level` | How many bytes wait, 0 to 4 |
| `full`, `empty` | 4 bytes wait; no byte waits |

When `wr` and `rd` come together on an empty queue, only the write counts. The new byte can be read
one cycle later.

## Three parts

| Module | Job |
| --- | --- |
| [src/fifo_next.sv](src/fifo_next.sv) | Decides what is accepted and how many bytes wait next. Only gates, no memory |
| [src/fifo_ctrl.sv](src/fifo_ctrl.sv) | Remembers where to write, where to read and how many bytes wait |
| [src/digital_fifo.sv](src/digital_fifo.sv) | The top: the four bytes and the output register |

The small parts are there for a reason. The first one can be compared with a table for every input,
the second one can be proven for all time. The bytes themselves are checked by the testbench.

The four bytes are four named registers. An array of words would be shorter to write, but the tools
would turn it into the same registers and print a message about it.

## What the checks say, and what they do not say

- **Formal checks** prove four rules about the control block: never more than four bytes, never full
  and empty together, the number of bytes is always writes minus reads, and the two places fit that
  number. This holds for every order of requests after the first reset.
- **Reference equivalence** proves that the decision in `fifo_next` is the table in
  [reference/fifo_level.sv](reference/fifo_level.sv).
- Neither of them looks at the data. That the right byte comes out is what the testbench checks, for
  the cases it plays.

The chip build makes one block on the SKY130 process, 150 by 150 micrometres. It is not a whole chip.
