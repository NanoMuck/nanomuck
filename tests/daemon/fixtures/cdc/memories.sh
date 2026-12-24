#!/usr/bin/env bash
# Regenerate memories.txt for tests/daemon/test_clock_memories.py (run inside the runtime): each
# design as the check of a build reads it ("build") and as the clock review reads it ("review").
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
elaborate() { # <name> <file> <option of read_verilog>
  local top=${2%.v}
  yosys -q -p "read_verilog -sv $3 $2; hierarchy -top $top; proc; flatten; opt_clean; write_json $work/$1.build.json"
  yosys -q -p "read_verilog -sv $3 $2; prep -top $top -flatten; write_json $work/$1.review.json"
}
for name in one_clock dual_ram fifo sync_styles cannot_read resets first_shown word_resets loose_bits; do
  elaborate $name $name.v ""
done
elaborate fifo_binary fifo.v -DBINARY
elaborate fifo_bare fifo.v -DBARE
elaborate fifo_shown fifo.v -DSHOWN
elaborate resets_right resets.v -DRIGHT
elaborate first_shown_worse first_shown.v -DWORSE
elaborate into_memory into_memory.v ""
elaborate handshake into_memory.v -DHANDSHAKE
elaborate own_moment into_memory.v -DOWN_MOMENT
elaborate made_clocks made_clocks.v ""
elaborate gate_apart made_clocks.v -DAPART
elaborate gate_not_known made_clocks.v -DNOT_KNOWN
elaborate one_enable one_enable.v ""
elaborate no_reset no_reset.v ""
elaborate no_reset_at_all no_reset.v -DBARE
python3 shorten.py "$work" > memories.txt
rm -r "$work"
