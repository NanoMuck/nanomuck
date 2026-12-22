// gen-vcd.mjs - seeded VCD generators and the fixture manifest of the waveform viewer v2 (docs/WAVEFORM_V2.md 7.1).
//
//   node scripts/wave/gen-vcd.mjs fixtures  [--out DIR]   40 synthetic VCD fixtures + manifest.json
//                                                         (default DIR: app/src/wave/__fixtures__/vcd)
//   node scripts/wave/gen-vcd.mjs synthetic [--out DIR]   counter_small.vcd, a generated, synthetic 12-signal counter
//                                                         (default DIR: app/e2e/fixtures/wave/real)
//   node scripts/wave/gen-vcd.mjs large <preset> --out FILE [--seed N]
//        presets: dense-1m, dense-10m (Verilator-like, 18.5 B per change), wide-1000x1k, tall-100x100k, header-200k
//        (a 200,000-declaration header for budget B20). Output belongs inside the agent's private profile folder only.
//
// Everything is deterministic: the same arguments write the same bytes (the seeded PRNG is mulberry32; no clock, no
// locale). app/src/wave/__tests__/fixtures.test.ts regenerates the fixtures and the manifest and compares bytes.
//
// manifest.json is the authority of the parser contract (5.9): expect.* is the ground truth written by the fixture
// author; `legacyAgrees` and `legacyDifferences` come from running the legacy parseVcd (gen-legacy.mjs); `defaultRows`
// are WRITTEN BY HAND below (DEFAULT_ROWS) from reading each file and are never produced by the SIG-13 rule.
//
// Expectation vocabulary: expect.signals in declaration order (s scope path, n name, t var type, w width, r range);
// expect.changes[path] = [[decimal time, canonical value]] in FILE order without coalescing; canonical values are
// scalar 0 1 x z (+ u w l h -), vectors full-width MSB first (left-extended per IEEE 1364 18.2), reals String(Number),
// strings raw, events '1'. Issue ids of expect.issues are mapped to the viewer's issue kinds by policy.issueKinds.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { legacyAgreement } from './gen-legacy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const FIXTURE_DIR = path.join(ROOT, 'app', 'src', 'wave', '__fixtures__', 'vcd');
export const REAL_DIR = path.join(ROOT, 'app', 'e2e', 'fixtures', 'wave', 'real');
export const REAL_PATH = 'app/e2e/fixtures/wave/real';

const ALPHA = []; for (let c = 33; c <= 126; c++) ALPHA.push(String.fromCharCode(c));
export const idOf = (i) => { let s = '', n = i; do { s += ALPHA[n % 94]; n = Math.floor(n / 94); } while (n > 0); return s; };
export const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The 40 synthetic fixtures (22 KB): [{ file, text (string or Buffer), title, severity, tags, notes, expect }]. */
export function buildSmallFixtures() {
const F = [];
const L = (...lines) => lines.join('\n') + '\n';
const S = (s, n, t, w, r) => ({ s, n, t, w, ...(r ? { r } : {}) });
const C = (str) => str.trim() === '' ? [] : str.trim().split(/\s+/).map((p) => { const i = p.indexOf(':'); return [p.slice(0, i), p.slice(i + 1)]; });
const pad = (bits, w) => { const f = bits[0] === 'x' ? 'x' : bits[0] === 'z' ? 'z' : '0'; return bits.length >= w ? bits.slice(bits.length - w) : f.repeat(w - bits.length) + bits; };
const add = (file, text, meta, expect) => F.push({ file, text, ...meta, expect });
const ALPHA = []; for (let c = 33; c <= 126; c++) ALPHA.push(String.fromCharCode(c));
const idOf = (i) => { let s = '', n = i; do { s += ALPHA[n % 94]; n = Math.floor(n / 94); } while (n > 0); return s; };

// ---- 01 Icarus-style: multi-line $date/$version/$timescale, $dumpvars block, trimmed vectors
const icarusLines = [
  '$date', '\tTue Nov 24 10:00:00 2026', '$end', '$version', '\tIcarus Verilog', '$end', '$timescale', '\t1ps', '$end',
  '$scope module top $end', '$var wire 1 ! clk $end', '$var reg 1 " rst $end', '$var wire 4 # count [3:0] $end', '$upscope $end', '$enddefinitions $end',
  '#0', '$dumpvars', '0!', '1"', 'b0 #', '$end', '#5', '1!', '#10', '0!', '0"', 'b1 #', '#15', '1!', '#20', '0!', 'b10 #'];
const basicExpect = {
  timescale: '1ps', endTime: '20',
  signals: [S('top', 'clk', 'wire', 1), S('top', 'rst', 'reg', 1), S('top', 'count', 'wire', 4, '3:0')],
  changes: { 'top.clk': C('0:0 5:1 10:0 15:1 20:0'), 'top.rst': C('0:1 10:0'), 'top.count': C('0:0000 10:0001 20:0010') },
};
add('01-icarus-style.vcd', L(...icarusLines), { title: 'Icarus-style header (multi-line keywords), $dumpvars, trimmed vector values', severity: 'dialect', tags: ['header', 'dumpvars', 'vector-extension'], notes: 'Icarus writes $date/$version/$timescale as keyword line + tab-indented text + $end line; vectors are trimmed (b1 for a 4-bit bus). Observed on this PC: no Icarus-produced VCD found (all real files are Verilator); this dialect is from knowledge of vvp.' }, basicExpect);
add('18-crlf-trailing-space.vcd', icarusLines.map((l, i) => l + (i % 5 === 0 ? ' \t' : '')).join('\r\n') + '\r\n\r\n', { title: 'CRLF line endings, trailing blanks, blank lines (same content as 01)', severity: 'real', tags: ['crlf', 'whitespace'], notes: 'A file edited or produced on Windows; a parser comparing a line to "$end" without trimming fails.' }, basicExpect);

// ---- 02 Verilator-style (as observed in examples/ and the RISC-V run)
const veri = L('$version Generated by VerilatedVcd $end', '$date Tue Nov 24 10:00:00 2026 $end', '$timescale 1ps $end',
  ' $scope module TOP $end', '  $scope module tb $end', '   $var wire 1 e clk $end', '   $var wire 8 # data [7:0] $end', '   $var wire 32 g seen [31:0] $end', '   $var real 64 c, CLK_NS $end',
  '   $scope module dut $end', '    $var wire 1 e clk $end', '    $var wire 8 # data [7:0] $end', "    $var wire 8 ' mem[0] [7:0] $end", '    $var wire 8 ( mem[1] [7:0] $end',
  '   $upscope $end', '  $upscope $end', ' $upscope $end', '$enddefinitions $end', '', '',
  '#0', '0e', 'b00000000 #', 'b00000000000000000000000000000000 g', 'r10 c,', "b00000001 '", 'b00000010 (', '#5000', '1e', 'b10100101 #', '#5100', 'b00000000000000000000000000000001 g', '#10000', '0e', 'r10.5 c,');
const z32 = '0'.repeat(32);
add('02-verilator-style.vcd', veri, { title: 'Verilator-style: indented scopes, aliases (same id in two scopes), ids # and c, , array-element names, real var, no $dumpvars, two blank lines after $enddefinitions', severity: 'real', tags: ['alias', 'idcode', 'real', 'array-name', 'no-dumpvars'], notes: 'Matches the headers of examples/tiny8-processor/tiny8_cpu.vcd and the 2.4 GB RISC-V chip.vcd: ids # $ and 2-char ids are real; clk/data are declared twice with one id (598 aliases of 1798 vars in chip.vcd).' }, {
  timescale: '1ps', endTime: '10000',
  signals: [S('TOP.tb', 'clk', 'wire', 1), S('TOP.tb', 'data', 'wire', 8, '7:0'), S('TOP.tb', 'seen', 'wire', 32, '31:0'), S('TOP.tb', 'CLK_NS', 'real', 64), S('TOP.tb.dut', 'clk', 'wire', 1), S('TOP.tb.dut', 'data', 'wire', 8, '7:0'), S('TOP.tb.dut', 'mem[0]', 'wire', 8, '7:0'), S('TOP.tb.dut', 'mem[1]', 'wire', 8, '7:0')],
  changes: { 'TOP.tb.clk': C('0:0 5000:1 10000:0'), 'TOP.tb.data': C('0:00000000 5000:10100101'), 'TOP.tb.seen': [['0', z32], ['5100', '0'.repeat(31) + '1']], 'TOP.tb.CLK_NS': C('0:10 10000:10.5'),
    'TOP.tb.dut.clk': C('0:0 5000:1 10000:0'), 'TOP.tb.dut.data': C('0:00000000 5000:10100101'), 'TOP.tb.dut.mem[0]': C('0:00000001'), 'TOP.tb.dut.mem[1]': C('0:00000010') },
});

// ---- timescale variants
const tsFx = (file, block, expectTs, note) => add(file, L(...block, '$scope module top $end', '$var wire 1 ! a $end', '$var wire 2 " b [1:0] $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', 'b00 "', '#7', '1!', 'b11 "'),
  { title: 'timescale variant: ' + (expectTs ?? 'missing'), severity: file.includes('missing') || file.includes('bad') ? 'rare' : 'dialect', tags: ['timescale'], notes: note },
  { timescale: expectTs, endTime: '7', signals: [S('top', 'a', 'wire', 1), S('top', 'b', 'wire', 2, '1:0')], changes: { 'top.a': C('0:0 7:1'), 'top.b': C('0:00 7:11') } });
tsFx('03-ts-1ns-inline.vcd', ['$timescale 1ns $end'], '1ns', 'One-line form (Verilator).');
tsFx('03-ts-spaced.vcd', ['$timescale 1 ns $end'], '1ns', 'Number and unit separated by a space (GHDL, many tools).');
tsFx('03-ts-10ps.vcd', ['$timescale 10ps $end'], '10ps', 'Multiplier 10.');
tsFx('03-ts-100fs-multiline.vcd', ['$timescale', '  100 fs', '$end'], '100fs', 'Icarus-like multi-line, multiplier 100.');
tsFx('03-ts-1s.vcd', ['$timescale 1s $end'], '1s', 'Seconds, no prefix.');
tsFx('03-ts-1us.vcd', ['$timescale 1us $end'], '1us', 'Micro prefix spelled us.');
tsFx('03-ts-missing.vcd', ['$comment no timescale at all $end'], null, 'No $timescale: show raw ticks, never invent a unit (GTKWave assumes 1 s? unspecified by the standard).');
tsFx('03-ts-odd-multiplier.vcd', ['$timescale 5ns $end'], '5ns', 'Not 1/10/100 (illegal by the standard) but seen from hand-written files: accept.');

// ---- 04 scopes and hierarchy
add('04-scopes-hier.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! clk $end', '$scope module dut $end', '$var wire 1 " clk $end', '$scope task do_it $end', '$var reg 1 # busy $end', '$upscope $end',
  '$scope function calc $end', '$var integer 32 $ result $end', '$upscope $end', '$scope begin blk $end', '$var reg 1 % tmp $end', '$upscope $end', '$scope fork f1 $end', '$var reg 1 & fk $end', '$upscope $end', '$upscope $end',
  '$scope module u0 $end', '$var wire 4 \' count [3:0] $end', '$upscope $end', '$scope module u1 $end', '$var wire 4 ( count [3:0] $end', '$upscope $end', '$scope interface ifc $end', '$var wire 1 ) valid $end', '$upscope $end',
  '$scope package pkg $end', '$var parameter 8 * K $end', '$upscope $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', '0"', '0#', 'b1 $', '0%', '0&', "b1 '", 'b10 (', '0)', 'b101 *', '#10', '1!', '1"', '1#', "b10 '", 'b11 (', '1)'),
  { title: 'Nested scopes of every 1364 kind plus 1800 kinds; same leaf name (clk, count) in different scopes', severity: 'real', tags: ['scope', 'name-collision'], notes: 'Distinct ids here, but a viewer that keys signals by leaf name (or only by id) collides top.clk/top.dut.clk and u0.count/u1.count.' }, {
    timescale: '1ns', endTime: '10',
    signals: [S('top', 'clk', 'wire', 1), S('top.dut', 'clk', 'wire', 1), S('top.dut.do_it', 'busy', 'reg', 1), S('top.dut.calc', 'result', 'integer', 32), S('top.dut.blk', 'tmp', 'reg', 1), S('top.dut.f1', 'fk', 'reg', 1), S('top.u0', 'count', 'wire', 4, '3:0'), S('top.u1', 'count', 'wire', 4, '3:0'), S('top.ifc', 'valid', 'wire', 1), S('top.pkg', 'K', 'parameter', 8)],
    changes: { 'top.clk': C('0:0 10:1'), 'top.dut.clk': C('0:0 10:1'), 'top.dut.do_it.busy': C('0:0 10:1'), 'top.dut.calc.result': [['0', pad('1', 32)]], 'top.dut.blk.tmp': C('0:0'), 'top.dut.f1.fk': C('0:0'), 'top.u0.count': C('0:0001 10:0010'), 'top.u1.count': C('0:0010 10:0011'), 'top.ifc.valid': C('0:0 10:1'), 'top.pkg.K': [['0', pad('101', 8)]] },
  });
add('30-scopes-unbalanced.vcd', L('$timescale 1ns $end', '$scope module a $end', '$scope module b $end', '$var wire 1 ! x $end', '$upscope $end', '$upscope $end', '$upscope $end', '$scope module c $end', '$var wire 1 " y $end', '$enddefinitions $end', '#0', '1!', '0"'),
  { title: 'Extra $upscope and a scope never closed', severity: 'malformed', tags: ['scope', 'robustness'], notes: 'Must not throw or pop below the root; unclosed scope is fine.' },
  { timescale: '1ns', endTime: '0', issues: ['unbalanced-scope'], signals: [S('a.b', 'x', 'wire', 1), S('c', 'y', 'wire', 1)], changes: { 'a.b.x': C('0:1'), 'c.y': C('0:0') } });

// ---- 05 var types
const t1364 = [['event', 1], ['integer', 32], ['parameter', 8], ['real', 64], ['realtime', 64], ['reg', 1], ['supply0', 1], ['supply1', 1], ['time', 64], ['tri', 1], ['triand', 1], ['trior', 1], ['trireg', 1], ['tri0', 1], ['tri1', 1], ['wand', 1], ['wire', 1], ['wor', 1]];
{ const hdr = [], b0 = [], b1 = [], sigs = [], ch = {};
  t1364.forEach(([t, w], i) => { const id = idOf(i); hdr.push(`$var ${t} ${w} ${id} v_${t} $end`); const p = 'top.v_' + t; sigs.push(S('top', 'v_' + t, t, w));
    if (t === 'event') { b0.push('1' + id); b1.push('1' + id); ch[p] = C('0:1 9:1'); }
    else if (t === 'real' || t === 'realtime') { b0.push('r1.5 ' + id); b1.push('r-2 ' + id); ch[p] = C('0:1.5 9:-2'); }
    else if (w === 1) { b0.push('0' + id); b1.push('1' + id); ch[p] = C('0:0 9:1'); }
    else { b0.push('b11 ' + id); b1.push('b101 ' + id); ch[p] = [['0', pad('11', w)], ['9', pad('101', w)]]; } });
  add('05-var-types-1364.vcd', L('$timescale 1ns $end', '$scope module top $end', ...hdr, '$upscope $end', '$enddefinitions $end', '#0', ...b0, '#9', ...b1), { title: 'Every IEEE 1364 $var type (event integer parameter real realtime reg supply0/1 time tri* wand wire wor)', severity: 'dialect', tags: ['var-type'], notes: 'Viewer must accept any type word, keep it for display, and pick the value decoder from type+size (real/realtime -> r values, event -> pulse).' }, { timescale: '1ns', endTime: '9', signals: sigs, changes: ch }); }
const t1800 = [['logic', 1], ['bit', 8], ['int', 32], ['shortint', 16], ['longint', 64], ['byte', 8], ['shortreal', 32], ['integer', 32]];
{ const hdr = [], b0 = [], sigs = [], ch = {};
  t1800.forEach(([t, w], i) => { const id = idOf(i); hdr.push(`$var ${t} ${w} ${id} s_${t} $end`); sigs.push(S('top', 's_' + t, t, w)); const p = 'top.s_' + t;
    if (t === 'shortreal') { b0.push('r0.25 ' + id); ch[p] = C('0:0.25'); } else if (w === 1) { b0.push('1' + id); ch[p] = C('0:1'); } else { b0.push('b1001 ' + id); ch[p] = [['0', pad('1001', w)]]; } });
  add('05-var-types-1800.vcd', L('$timescale 1ns $end', '$scope module top $end', ...hdr, '$upscope $end', '$enddefinitions $end', '#0', ...b0), { title: 'SystemVerilog-era $var types (logic bit int shortint longint byte shortreal)', severity: 'dialect', tags: ['var-type'], notes: 'Emitted by 1800-aware simulators; shortreal is real with size 32.' }, { timescale: '1ns', endTime: '0', signals: sigs, changes: ch }); }

// ---- 06 names
add('06-names-ranges.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 8 ! bus [7:0] $end', '$var wire 8 " rbus [0:7] $end', '$var wire 1 # mem[3] $end', '$var wire 1 $ q [5] $end', '$var reg 4 % \\esc!id[1] $end', '$var wire 1 & a.b $end', '$var wire 16 \' w16 [15:0] $end', '$upscope $end', '$enddefinitions $end',
  '#0', 'b10000001 !', 'b00000001 "', '1#', '0$', 'b1010 %', '1&', "b1111111100000000 '", '#5', 'b1 !', 'b1 "', '0#', '1$', 'b0101 %', '0&', "b1 '"),
  { title: 'Names with [msb:lsb] ranges (both orders), array-element names, bit-select, escaped identifier, dotted name', severity: 'real', tags: ['name', 'range', 'escaped'], notes: 'Verilator writes name and range as two tokens ("bus [7:0]"); array elements are one token ("mem[3]"). A viewer must not glue the range into the display name or the cross-probe name.' },
  { timescale: '1ns', endTime: '5', signals: [S('top', 'bus', 'wire', 8, '7:0'), S('top', 'rbus', 'wire', 8, '0:7'), S('top', 'mem[3]', 'wire', 1), S('top', 'q', 'wire', 1, '5'), S('top', '\\esc!id[1]', 'reg', 4), S('top', 'a.b', 'wire', 1), S('top', 'w16', 'wire', 16, '15:0')],
    changes: { 'top.bus': C('0:10000001 5:00000001'), 'top.rbus': C('0:00000001 5:00000001'), 'top.mem[3]': C('0:1 5:0'), 'top.q': C('0:0 5:1'), 'top.\\esc!id[1]': C('0:1010 5:0101'), 'top.a.b': C('0:1 5:0'), 'top.w16': C('0:1111111100000000 5:0000000000000001') } });

// ---- 07 id codes: all 94 single-char ids (incl. # $ 0 1 b r x z s) + 2-char ids
{ const hdr = [], b0 = [], body = [], sigs = [], ch = {};
  for (let i = 0; i < 300; i++) { const id = idOf(i), vec = i % 10 === 5, name = (vec ? 'v' : 's') + i; hdr.push(vec ? `$var wire 4 ${id} ${name} [3:0] $end` : `$var wire 1 ${id} ${name} $end`); sigs.push(S('t', name, 'wire', vec ? 4 : 1, vec ? '3:0' : undefined));
    b0.push(vec ? 'b0 ' + id : '0' + id); body.push('#' + (i + 1), vec ? 'b1010 ' + id : '1' + id); ch['t.' + name] = vec ? [['0', '0000'], [String(i + 1), '1010']] : [['0', '0'], [String(i + 1), '1']]; }
  add('07-idcodes.vcd', L('$timescale 1ns $end', '$scope module t $end', ...hdr, '$upscope $end', '$enddefinitions $end', '#0', ...b0, ...body), { title: '300 signals: every printable single-char id code (94) incl. # $ 0 1 b r x z s, then 206 two-char ids', severity: 'real', tags: ['idcode'], notes: 'Verilator really uses # and $ as ids and 2-char ids from 95+ signals (chip.vcd: ids up to 2 chars). A value line like "10" is value 1 + id 0; a vector "b1010 #" has id #.' }, { timescale: '1ns', endTime: '300', signals: sigs, changes: ch }); }

// ---- 08 dump commands
add('08-dump-commands.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! a $end', '$var wire 3 " b [2:0] $end', '$upscope $end', '$enddefinitions $end', '#0', '$dumpvars', '0!', 'bx "', '$end', '#10', '1!', 'b101 "', '#20', '$dumpoff', 'x!', 'bx "', '$end', '#30', '$dumpon', '1!', 'b101 "', '$end', '#35', '$dumpall', '1!', 'b101 "', '$end', '#40', '0!'),
  { title: '$dumpvars, $dumpoff (all x), $dumpon, $dumpall', severity: 'dialect', tags: ['dump-commands'], notes: 'Values inside $dump* ... $end are ordinary changes. Between $dumpoff and $dumpon the x values mean "not dumped", not "unknown": the viewer should hatch that region (expect.dumpRegions) rather than draw x. $dumpall repeats current values (no real change).' },
  { timescale: '1ns', endTime: '40', dumpRegions: [['20', '30']], signals: [S('top', 'a', 'wire', 1), S('top', 'b', 'wire', 3, '2:0')], changes: { 'top.a': C('0:0 10:1 20:x 30:1 35:1 40:0'), 'top.b': C('0:xxx 10:101 20:xxx 30:101 35:101') } });

// ---- 11 values: 4-state, extension, left fill
add('11-values-xz.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 8 ! bus [7:0] $end', '$var wire 1 " bit $end', '$var wire 1 # vbit $end', '$upscope $end', '$enddefinitions $end',
  '#0', 'bx !', 'x"', 'b1 #', '#1', 'bz !', 'z"', 'bx #', '#2', 'b1 !', '1"', '#3', 'b10x !', 'X"', '#4', 'bx01 !', 'Z"', '#5', 'bz1 !', '0"', '#6', 'BX1Z !', '#7', 'b11111111 !', '#8', 'b0 !'),
  { title: '4-state values: x z X Z, vector left-extension (0 / x / z fill), uppercase B, vector form on a 1-bit var', severity: 'real', tags: ['xz', 'vector-extension'], notes: 'IEEE 1364 18.2.1: a vector shorter than its size is left-filled with 0 if its left bit is 0/1, with x if x, with z if z. Icarus trims leading zeros (b1 for 8 bits); Verilator writes full width.' },
  { timescale: '1ns', endTime: '8', signals: [S('top', 'bus', 'wire', 8, '7:0'), S('top', 'bit', 'wire', 1), S('top', 'vbit', 'wire', 1)],
    changes: { 'top.bus': C('0:xxxxxxxx 1:zzzzzzzz 2:00000001 3:0000010x 4:xxxxxx01 5:zzzzzzz1 6:xxxxxx1z 7:11111111 8:00000000'), 'top.bit': C('0:x 1:z 2:1 3:x 4:z 5:0'), 'top.vbit': C('0:1 1:x') } });
add('32-ghdl-std-logic.vcd', L('$date Tue Nov 24 10:00:00 2026 $end', '$version GHDL v4.0 $end', '$timescale 1 fs $end', '$scope module top $end', '$var reg 1 ! s $end', '$var reg 8 " d [7:0] $end', '$upscope $end', '$enddefinitions $end', '#0', 'U!', 'bUUUUUUUU "', '#1000', 'X!', 'bXXXXXXXX "', '#2000', '0!', 'b01010101 "', '#3000', '1!', 'bZZZZZZZZ "', '#4000', 'Z!', 'bWWWWWWWW "', '#5000', 'W!', 'bLLHHLLHH "', '#6000', 'L!', 'b-------- "', '#7000', 'H!', '#8000', '-!'),
  { title: 'VHDL std_logic characters (U X 0 1 Z W L H -) written by GHDL', severity: 'dialect', tags: ['std_logic', 'extension'], notes: 'Not in IEEE 1364 (only 0 1 x z) but GTKWave and GHDL use them. Keep u w l h - as distinct states (lower-cased) instead of dropping the line; draw like x with a different hatch.' },
  { timescale: '1fs', endTime: '8000', extension: true, signals: [S('top', 's', 'reg', 1), S('top', 'd', 'reg', 8, '7:0')], changes: { 'top.s': C('0:u 1000:x 2000:0 3000:1 4000:z 5000:w 6000:l 7000:h 8000:-'), 'top.d': C('0:uuuuuuuu 1000:xxxxxxxx 2000:01010101 3000:zzzzzzzz 4000:wwwwwwww 5000:llhhllhh 6000:--------') } });

// ---- 12 reals, 13 strings, 14 events
add('12-reals.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var real 64 ! v $end', '$var real 1 " w $end', '$upscope $end', '$enddefinitions $end', '#0', 'r0 !', 'r3.14 "', '#1', 'r1.5 !', '#2', 'r-0.25 !', '#3', 'r1e-9 !', '#4', 'R2.5E+3 !', '#5', 'r.5 !', '#6', 'r-1.7976931348623157e+308 !', '#7', 'rnan !', '#8', 'rinf !', '#9', 'r-inf !'),
  { title: 'Real values: plain, exponent, uppercase R/E, leading dot, extremes, nan/inf; real declared with size 64 and with size 1', severity: 'real', tags: ['real'], notes: 'Verilator declares real 64 (observed: CLK_NS in chip.vcd); Icarus declares real 1. C printf can print nan/inf/-nan which JS Number() rejects.' },
  { timescale: '1ns', endTime: '9', signals: [S('top', 'v', 'real', 64), S('top', 'w', 'real', 1)], changes: { 'top.v': C('0:0 1:1.5 2:-0.25 3:1e-9 4:2500 5:0.5 6:-1.7976931348623157e+308 7:NaN 8:Infinity 9:-Infinity'), 'top.w': C('0:3.14') } });
add('13-strings.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var string 1 ! state $end', '$upscope $end', '$enddefinitions $end', '#0', 'sidle !', '#10', 'srunning !', '#20', 'sdone !'),
  { title: 'String variables (s<text> <id>)', severity: 'dialect', tags: ['string'], notes: 'Verilog-2005+ string extension (GTKWave, Surfer). Escaping of spaces is tool specific; none observed on this PC.' },
  { timescale: '1ns', endTime: '20', signals: [S('top', 'state', 'string', 1)], changes: { 'top.state': C('0:idle 10:running 20:done') } });
add('14-events.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var event 1 ! trig $end', '$var wire 1 " clk $end', '$upscope $end', '$enddefinitions $end', '#0', '0"', '#5', '1!', '#10', '1"', '#15', '1!', '1!', '#30', '1!'),
  { title: 'event variables: occurrences, twice in one timestep', severity: 'dialect', tags: ['event'], notes: 'An event has no level: draw ticks, never a held line. Two triggers in one timestep stay two records.' },
  { timescale: '1ns', endTime: '30', signals: [S('top', 'trig', 'event', 1), S('top', 'clk', 'wire', 1)], changes: { 'top.trig': C('5:1 15:1 15:1 30:1'), 'top.clk': C('0:0 10:1') } });

// ---- 15..17 times
add('15-time-large.vcd', L('$timescale 1fs $end', '$scope module top $end', '$var wire 1 ! a $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', '#9007199254740991', '1!', '#9007199254740992', '0!', '#9007199254740993', '1!', '#18446744073709551615', '0!'),
  { title: 'Timestamps beyond 2^53 (2^53-1, 2^53, 2^53+1, 2^64-1)', severity: 'rare', tags: ['time', 'bigint'], notes: 'Number() maps 2^53 and 2^53+1 to the same double, collapsing distinct steps. Parse exactly (BigInt on the rare >15-digit path), store a quantised Float64 offset, and flag precision loss.' },
  { timescale: '1fs', endTime: '18446744073709551615', exactTimes: true, issues: ['inexact-time'], signals: [S('top', 'a', 'wire', 1)], changes: { 'top.a': C('0:0 9007199254740991:1 9007199254740992:0 9007199254740993:1 18446744073709551615:0') } });
add('16-time-order.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! a $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', '#10', '1!', '#10', '0!', '#5', '1!', '#20', '0!'),
  { title: 'Duplicate and backwards timestamps', severity: 'malformed', tags: ['time', 'order'], notes: 'Duplicate #10 is a continuation (legal). #5 after #10 is invalid (concatenated runs, buggy writers): clamp to 10, count an issue, never break the sorted-time invariant that binary search needs.' },
  { timescale: '1ns', endTime: '20', issues: ['time-backwards'], signals: [S('top', 'a', 'wire', 1)], changes: { 'top.a': C('0:0 10:1 10:0 10:1 20:0') } });
add('34-empty-timestamps.vcd', L('$timescale 1ps $end', '$scope module top $end', '$var wire 1 ! a $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', '#5', '#10', '#15', '1!', '#20', '#25'),
  { title: 'Timestamps with no value change (Verilator writes one per eval)', severity: 'real', tags: ['time', 'empty-timestamp'], notes: 'Real: 3,659,065 of 3,674,662 timestamps in the 50 MB chip.vcd are empty. Do not allocate a time step for them; keep the last one as the end time (what compact_vcd does in Python).' },
  { timescale: '1ps', endTime: '25', timesteps: ['0', '15'], signals: [S('top', 'a', 'wire', 1)], changes: { 'top.a': C('0:0 15:1') } });

// ---- 17 truncated
const trHdr = ['$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! a $end', '$var wire 4 " b [3:0] $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', 'b0 "', '#10', '1!', 'b1 "', '#20', '0!'];
add('17-truncated-vector.vcd', trHdr.join('\n') + '\n#30\nb10', { title: 'File cut inside a vector change (value without id, no final newline)', severity: 'malformed', tags: ['truncated'], notes: 'Killed simulation / disk full. Drop the incomplete record, keep everything before it, show a "file ends abruptly" notice.' },
  { timescale: '1ns', endTime: '30', issues: ['truncated'], signals: [S('top', 'a', 'wire', 1), S('top', 'b', 'wire', 4, '3:0')], changes: { 'top.a': C('0:0 10:1 20:0'), 'top.b': C('0:0000 10:0001') } });
add('17-truncated-scalar.vcd', trHdr.join('\n') + '\n#30\n1', { title: 'File cut after a scalar value (id missing)', severity: 'malformed', tags: ['truncated'], notes: 'Same policy as the vector case.' },
  { timescale: '1ns', endTime: '30', issues: ['truncated'], signals: [S('top', 'a', 'wire', 1), S('top', 'b', 'wire', 4, '3:0')], changes: { 'top.a': C('0:0 10:1 20:0'), 'top.b': C('0:0000 10:0001') } });
add('17-truncated-header.vcd', '$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! a $end\n$var wire 4 " b [3:0', { title: 'File cut inside the header (no $enddefinitions)', severity: 'malformed', tags: ['truncated', 'header'], notes: 'Show the signals declared so far? (no data exists); at minimum an explicit "incomplete header" message instead of an empty plot.' },
  { timescale: '1ns', endTime: '0', issues: ['no-enddefinitions', 'truncated'], signals: [S('top', 'a', 'wire', 1)], changes: { 'top.a': [] } });

// ---- 19 aliases, 20 no changes, 21 glitches
add('19-aliases.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! clk $end', '$var wire 4 # d [3:0] $end', '$scope module dut $end', '$var wire 1 ! clk_i $end', '$var wire 4 # d_in [3:0] $end', '$scope module sub $end', '$var wire 1 ! clk $end', '$upscope $end', '$upscope $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', 'b0 #', '#5', '1!', 'b1111 #', '#10', '0!'),
  { title: 'One id code shared by three declarations in different scopes', severity: 'real', tags: ['alias'], notes: 'Real: 598 of 1798 $var lines in the RISC-V chip.vcd are aliases; the current viewer keys by id and silently drops all but the first declaration. Store one data column, many signal entries.' },
  { timescale: '1ns', endTime: '10', signals: [S('top', 'clk', 'wire', 1), S('top', 'd', 'wire', 4, '3:0'), S('top.dut', 'clk_i', 'wire', 1), S('top.dut', 'd_in', 'wire', 4, '3:0'), S('top.dut.sub', 'clk', 'wire', 1)],
    changes: { 'top.clk': C('0:0 5:1 10:0'), 'top.d': C('0:0000 5:1111'), 'top.dut.clk_i': C('0:0 5:1 10:0'), 'top.dut.d_in': C('0:0000 5:1111'), 'top.dut.sub.clk': C('0:0 5:1 10:0') } });
add('20-no-changes.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! const_hi $end', '$var wire 1 " never_dumped $end', '$var wire 1 # tog $end', '$upscope $end', '$enddefinitions $end', '#0', '$dumpvars', '1!', '0#', '$end', '#10', '1#'),
  { title: 'A signal that never changes and one that is never dumped', severity: 'real', tags: ['empty-signal'], notes: 'never_dumped has no value at all: show "no data" (not x, not 0). const_hi has exactly one record.' },
  { timescale: '1ns', endTime: '10', signals: [S('top', 'const_hi', 'wire', 1), S('top', 'never_dumped', 'wire', 1), S('top', 'tog', 'wire', 1)], changes: { 'top.const_hi': C('0:1'), 'top.never_dumped': [], 'top.tog': C('0:0 10:1') } });
add('21-glitches.vcd', L('$timescale 1ps $end', '$scope module top $end', '$var wire 1 ! g $end', '$var wire 4 " b [3:0] $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', 'b0 "', '#10', '1!', '0!', '1!', 'b1 "', 'b10 "', 'b11 "', '#20', '1!', '0!'),
  { title: 'Several changes of one signal inside one timestep (delta-cycle glitches, zero-width pulse)', severity: 'real', tags: ['glitch', 'delta'], notes: 'Keep every record in file order (cheap) so the viewer can mark "glitch at t" and the cursor readout can show the final value; draw the last value of the step.' },
  { timescale: '1ps', endTime: '20', signals: [S('top', 'g', 'wire', 1), S('top', 'b', 'wire', 4, '3:0')], changes: { 'top.g': C('0:0 10:1 10:0 10:1 20:1 20:0'), 'top.b': C('0:0000 10:0001 10:0010 10:0011') } });

// ---- 22 comments, 23 free form
add('22-comments-noise.vcd', L('$comment first header comment $end', '$date', '  Tue Nov #24 2026', '$end', '$comment', 'b1010 !', '#999', '1!', '$end', '$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! a $end', '$upscope $end', '$enddefinitions $end', '#0', '0!', '$comment', 'b1010 !', '#999', '1!', '$end', '#10', '1!', '$comment inline note $end', '#20', '0!'),
  { title: '$comment blocks (header and body) whose text looks like value changes and timestamps', severity: 'rare', tags: ['comment'], notes: 'A line-oriented parser that does not track $comment..$end applies "b1010 !", jumps to #999 and corrupts the rest of the trace.' },
  { timescale: '1ns', endTime: '20', signals: [S('top', 'a', 'wire', 1)], changes: { 'top.a': C('0:0 10:1 20:0') } });
add('23-free-form-tokens.vcd', '$timescale 1ns $end $scope module top $end\n$var wire 1 ! clk $end $var wire 4 " d [3:0] $end\n$upscope\n$end\n$enddefinitions\n$end\n#0 $dumpvars 0! b0\n" $end\n#5 1! b101 "\n#10 0!\n',
  { title: 'Free-form tokenisation: several records per line, keyword split over lines, vector value and id on separate lines', severity: 'rare', tags: ['tokens'], notes: 'IEEE 1364 defines the file as whitespace-separated tokens; real writers emit one record per line, but hand-written or post-processed files use this. Tokenise, do not split on lines.' },
  { timescale: '1ns', endTime: '10', signals: [S('top', 'clk', 'wire', 1), S('top', 'd', 'wire', 4, '3:0')], changes: { 'top.clk': C('0:0 5:1 10:0'), 'top.d': C('0:0000 5:0101') } });

// ---- 24 wide vectors
{ const b = (n, ch) => ch.repeat(n); const v33 = b(33, '1'), v64 = b(64, '1'), v65 = '1' + b(64, '0'), v128 = '10'.repeat(64), v256 = '1' + b(255, '0'), v1024 = '1' + '0110'.repeat(255) + '011'; const hex = (bits) => BigInt('0b' + bits).toString(16);
  add('24-wide-vectors.vcd', L('$timescale 1ps $end', '$scope module top $end', '$var wire 33 a w33 [32:0] $end', '$var wire 64 b w64 [63:0] $end', '$var wire 65 c w65 [64:0] $end', '$var wire 128 d w128 [127:0] $end', '$var wire 256 e w256 [255:0] $end', '$var wire 1024 f w1024 [1023:0] $end', '$upscope $end', '$enddefinitions $end',
    '#0', 'b' + v33 + ' a', 'b' + v64 + ' b', 'b' + v65 + ' c', 'b' + v128 + ' d', 'b' + v256 + ' e', 'b' + v1024 + ' f', '#1', 'b1 a', 'b1 b', 'b1 c', 'b1 d', 'b1 e', 'b1 f'),
    { title: 'Vectors of 33, 64, 65, 128, 256 and 1024 bits', severity: 'real', tags: ['wide'], notes: 'Real: 512-bit pht in chip.vcd, 288-bit buses in mv_accel.vcd. parseInt(bits,2) is exact only to 53 bits, so the current busLabel prints wrong hex above that. expect.hex holds the exact hex strings.' },
    { timescale: '1ps', endTime: '1', signals: [S('top', 'w33', 'wire', 33, '32:0'), S('top', 'w64', 'wire', 64, '63:0'), S('top', 'w65', 'wire', 65, '64:0'), S('top', 'w128', 'wire', 128, '127:0'), S('top', 'w256', 'wire', 256, '255:0'), S('top', 'w1024', 'wire', 1024, '1023:0')],
      changes: { 'top.w33': [['0', v33], ['1', pad('1', 33)]], 'top.w64': [['0', v64], ['1', pad('1', 64)]], 'top.w65': [['0', v65], ['1', pad('1', 65)]], 'top.w128': [['0', v128], ['1', pad('1', 128)]], 'top.w256': [['0', v256], ['1', pad('1', 256)]], 'top.w1024': [['0', v1024], ['1', pad('1', 1024)]] },
      hex: { 'top.w33': [hex(v33)], 'top.w64': [hex(v64)], 'top.w65': [hex(v65)], 'top.w128': [hex(v128)], 'top.w256': [hex(v256)], 'top.w1024': [hex(v1024)] } }); }

// ---- 25..29 robustness
add('25-malformed-records.vcd', L('$timescale 1ns $end', '$scope module top $end', '$var wire 4 ! b [3:0] $end', '$var wire 1 " c $end', '$upscope $end', '$enddefinitions $end', '#0', 'b0 !', '0"', '1?', 'foo', '#10', 'b11111 !', '$upscope $end', '#', '#20', '1"'),
  { title: 'Undeclared id, unknown token, over-long vector, stray $upscope, empty timestamp token', severity: 'malformed', tags: ['robustness'], notes: 'Nothing here may throw; every record that can be understood is kept, each defect is counted (expect.issues).' },
  { timescale: '1ns', endTime: '20', issues: ['unknown-id', 'unknown-token', 'vector-too-long', 'bad-time'], signals: [S('top', 'b', 'wire', 4, '3:0'), S('top', 'c', 'wire', 1)], changes: { 'top.b': C('0:0000 10:1111'), 'top.c': C('0:0 20:1') } });
add('26-empty.vcd', '', { title: 'Zero-byte file', severity: 'rare', tags: ['empty'], notes: 'Show "empty file", not a blank plot or a crash.' }, { timescale: null, endTime: '0', issues: ['no-enddefinitions'], signals: [], changes: {} });
add('27-header-only.vcd', '$enddefinitions $end\n', { title: 'Header terminator only (21 bytes)', severity: 'real', tags: ['empty'], notes: 'Real: 24 copies of this exact file exist under C:/sbw (a failed or stubbed simulation). Valid VCD with zero signals: say "no signals were traced".' }, { timescale: null, endTime: '0', signals: [], changes: {} });
add('28-not-a-vcd.vcd', 'hello\nthis is a log file\nwith no definitions\n', { title: 'Text that is not a VCD', severity: 'rare', tags: ['robustness'], notes: 'Report "not a VCD (no $enddefinitions)".' }, { timescale: null, endTime: '0', issues: ['no-enddefinitions'], signals: [], changes: {} });
add('29-bom-utf8.vcd', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(L('$comment h\u00e9llo $end', '$timescale 1ns $end', '$scope module top $end', '$var wire 1 ! temp\u00e9rature $end', '$upscope $end', '$enddefinitions $end', '#0', '1!', '#5', '0!'), 'utf8')]),
  { title: 'UTF-8 byte order mark and non-ASCII signal name', severity: 'rare', tags: ['encoding'], notes: 'Decode names as UTF-8 (TextDecoder), skip a BOM; latin1 decoding gives mojibake.' },
  { timescale: '1ns', endTime: '5', signals: [S('top', 'temp\u00e9rature', 'wire', 1)], changes: { 'top.temp\u00e9rature': C('0:1 5:0') } });

  return F;
}

// ---------------------------------------------------------------------------------------------------------------------
// Hand-written default rows (SIG-13, spec 3.1). Each list was written by reading the file (the scope, then the signal
// list with its change counts) and is NEVER produced by the rule, so the rule's implementation (W1a) is checked against
// an independent answer. Counting convention: a change counts when it happens after the initial dump (the records of
// the first timestamp). Scope S = the shallowest scope that directly contains a clock-named signal. Rows = clock rows
// (at least two changes), then reset rows (at least one), then the other direct signals of S with at least two changes
// in declaration order; aliases of shown rows skipped; at most 24; with no qualifying signal the clock fills the view.
// Row keys are `path + range text` (SignalMeta.key). `directSignals` is the number of signals declared directly in S.
export const DEFAULT_ROWS = {
  '04-scopes-hier.vcd': {
    scope: 'top', directSignals: 1, rows: ['top.clk'],
    note: 'clk changes once after the initial dump. The signals of top.dut, u0, u1, ifc and pkg are not direct signals of top.',
  },
  '19-aliases.vcd': {
    scope: 'top', directSignals: 2, rows: ['top.clk', 'top.d [3:0]'],
    note: 'd changes once after the initial dump, so it stands after the clock. top.dut.clk_i and top.dut.sub.clk are aliases of clk in deeper scopes (one id code).',
  },
  'counter.vcd': {
    scope: 'TOP.counter_tb', directSignals: 4,
    rows: ['TOP.counter_tb.clk', 'TOP.counter_tb.rst_n', 'TOP.counter_tb.enable', 'TOP.counter_tb.count [7:0]'],
    note: 'Clock, reset, then enable and count (both change more than twice). WIDTH (dut scope) and expected (unnamedblk1) stay in the tree.',
  },
  'tiny8_cpu.vcd': {
    scope: 'TOP.tiny8_cpu_tb', directSignals: 6,
    rows: ['TOP.tiny8_cpu_tb.clk', 'TOP.tiny8_cpu_tb.rst_n', 'TOP.tiny8_cpu_tb.output_data [7:0]', 'TOP.tiny8_cpu_tb.output_valid', 'TOP.tiny8_cpu_tb.seen [31:0]', 'TOP.tiny8_cpu_tb.halted'],
    note: 'halted changes once after the initial dump, so it stands last (6 of 6 shown). The 80 other declarations live in dut, alu and the adder scopes.',
  },
  'qmac.vcd': {
    scope: 'TOP.qmac_tb', directSignals: 128,
    rows: ['TOP.qmac_tb.clk', 'TOP.qmac_tb.rst_n', 'TOP.qmac_tb.valid', 'TOP.qmac_tb.first', 'TOP.qmac_tb.last', 'TOP.qmac_tb.feature [7:0]', 'TOP.qmac_tb.weight [7:0]', 'TOP.qmac_tb.result [23:0]', 'TOP.qmac_tb.quantized [7:0]', 'TOP.qmac_tb.result_valid', 'TOP.qmac_tb.sat_count [15:0]', 'TOP.qmac_tb.cycles [31:0]', 'TOP.qmac_tb.offset [31:0]'],
    note: '13 of 128 direct signals shown (115 constant or idle hidden): the parameters, have_first and the first_* mismatch records change at most once.',
  },
  'mv_accel.vcd': {
    scope: 'TOP.mv_accel_tb', directSignals: 145,
    rows: ['TOP.mv_accel_tb.clk', 'TOP.mv_accel_tb.rst_n', 'TOP.mv_accel_tb.in_we', 'TOP.mv_accel_tb.in_addr [5:0]', 'TOP.mv_accel_tb.in_data [7:0]', 'TOP.mv_accel_tb.start', 'TOP.mv_accel_tb.busy', 'TOP.mv_accel_tb.done', 'TOP.mv_accel_tb.acc_flat [79:0]', 'TOP.mv_accel_tb.out_flat [31:0]', 'TOP.mv_accel_tb.cycles [31:0]', 'TOP.mv_accel_tb.latency [31:0]', 'TOP.mv_accel_tb.class_idx [1:0]', 'TOP.mv_accel_tb.measured_latency [31:0]', 'TOP.mv_accel_tb.images_seen [31:0]'],
    note: 'Slice of the real trace (up to #2375000): class_idx, measured_latency and images_seen change once in the slice, so they stand last; 15 of 145 direct signals shown (130 never change).',
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Reference tokenizer for the real files: an independent, deliberately small reading of the VCD (tokens, not lines).
// Gives the recorded counts the parser is held to; the real files are Verilator output (scalars, b-vectors, r-reals).
export function refStats(text) {
  const tok = text.split(/\s+/).filter(Boolean);
  const widths = []; const ids = new Set();
  let i = 0, defs = true, time = 0, endTime = 0, records = 0, timescale = null, producer = null;
  const skipToEnd = () => { while (i < tok.length && tok[i] !== '$end') i++; i++; };
  while (i < tok.length) {
    const t = tok[i];
    if (defs) {
      if (t === '$timescale') { const parts = []; i++; while (i < tok.length && tok[i] !== '$end') parts.push(tok[i++]); i++; timescale = parts.join(''); continue; }
      if (t === '$version') { const parts = []; i++; while (i < tok.length && tok[i] !== '$end') parts.push(tok[i++]); i++; producer = parts.join(' '); continue; }
      if (t === '$var') { widths.push(Number(tok[i + 2])); ids.add(tok[i + 3]); skipToEnd(); continue; }
      if (t === '$enddefinitions') { defs = false; skipToEnd(); continue; }
      if (t[0] === '$') { skipToEnd(); continue; }
      i++; continue;
    }
    if (t === '$comment') { skipToEnd(); continue; }
    if (t[0] === '$') { i++; continue; }
    if (t[0] === '#') { time = Number(t.slice(1)); if (time > endTime) endTime = time; i++; continue; }
    records++; i += /^[bBrR]/.test(t) ? 2 : 1;
  }
  return { declared: widths.length, ids: ids.size, widest: Math.max(0, ...widths), changeRecords: records, endTime: String(endTime), timescale, producer };
}

/** Why the legacy parser is wrong on a real file (no per-change ground truth exists, so only structural reasons). */
function legacyRealAgreement(stats) {
  const differences = [];
  if (stats.declared > stats.ids) differences.push('alias-dropped');
  if (stats.widest > 53) differences.push('wrong-hex(>53 bits)');
  return { agrees: differences.length === 0, differences };
}

const REAL_FILES = [
  { file: 'counter.vcd', origin: 'Verilator run of a repository example (the counter testbench)', use: 'S-BEG: clk, rst_n, enable, count [7:0] and the dut scope' },
  { file: 'tiny8_cpu.vcd', origin: 'examples/tiny8-processor/tiny8_cpu.vcd (tracked in the repository)', use: '91 declared, 70 ids: the aliases the legacy viewer drops' },
  { file: 'qmac.vcd', origin: 'Verilator run of a repository example (the quantised multiply-accumulate testbench)', use: '128 direct signals in the testbench scope, 24-bit and 25-bit buses' },
  {
    file: 'mv_accel.vcd', origin: 'Verilator run of a repository example (the matrix-vector accelerator testbench), TRIMMED',
    use: '145 direct signals in the testbench scope; 80-bit bus (wrong hex in the legacy viewer)',
    slice: {
      fullBytes: 2726476, fullSha256: 'e5dc9373958dfd1ebb399fa5d978f636336608b3ffb6135353eff04f8a36762f', cutBeforeTime: '2375000',
      recipe: 'the header of the full trace (9,971 bytes) and its value changes up to, not including, the first line "#2375000"; no other edit',
    },
  },
];

export const SYNTHETIC_NAMES = ['counter_small.vcd'];

/** Everything the manifest knows about the real and generated VCD files, read from REAL_DIR. */
function realEntries(dir) {
  const real = REAL_FILES.map((meta) => {
    const bytes = fs.readFileSync(path.join(dir, meta.file));
    const stats = refStats(bytes.toString('utf8'));
    const agreement = legacyRealAgreement(stats);
    const hand = DEFAULT_ROWS[meta.file];
    return {
      file: meta.file, path: `${REAL_PATH}/${meta.file}`, synthetic: false, origin: meta.origin, use: meta.use,
      ...(meta.slice ? { slice: meta.slice } : {}),
      bytes: bytes.length, sha256: sha256(bytes), producer: stats.producer, timescale: stats.timescale,
      declared: stats.declared, ids: stats.ids, changeRecords: stats.changeRecords, endTime: stats.endTime,
      legacyAgrees: agreement.agrees, ...(agreement.differences.length ? { legacyDifferences: agreement.differences } : {}),
      defaultRows: hand.rows, defaultRowsScope: hand.scope, defaultRowsDirect: hand.directSignals, defaultRowsNote: hand.note, handWritten: true,
    };
  });
  const synthetic = SYNTHETIC_NAMES.map((file) => {
    const bytes = Buffer.from(buildCounterSmall(), 'utf8');
    const stats = refStats(bytes.toString('utf8'));
    const agreement = legacyRealAgreement(stats);
    return {
      file, path: `${REAL_PATH}/${file}`, synthetic: true, origin: 'generated by scripts/wave/gen-vcd.mjs synthetic (labelled synthetic, not a recording)',
      use: 'B1: a small file (about 11 KB, 12 declared signals) in the Verilator dialect',
      bytes: bytes.length, sha256: sha256(bytes), producer: stats.producer, timescale: stats.timescale,
      declared: stats.declared, ids: stats.ids, changeRecords: stats.changeRecords, endTime: stats.endTime,
      legacyAgrees: agreement.agrees, ...(agreement.differences.length ? { legacyDifferences: agreement.differences } : {}),
    };
  });
  return { real, synthetic };
}

export function buildManifest(realDir = REAL_DIR) {
  const toText = (f) => (Buffer.isBuffer(f.text) ? f.text.toString('utf8').replace(/^﻿/, '') : f.text);
  const fixtures = buildSmallFixtures().map((f) => {
    const agreement = legacyAgreement(toText(f), f.expect);
    const hand = DEFAULT_ROWS[f.file];
    return {
      file: f.file, title: f.title, severity: f.severity, tags: f.tags, notes: f.notes,
      legacyAgrees: agreement.agrees,
      ...(agreement.differences.length ? { legacyDifferences: agreement.differences } : {}),
      ...(agreement.cosmetic.length ? { legacyCosmetic: agreement.cosmetic } : {}),
      ...(hand ? { defaultRows: hand.rows, defaultRowsScope: hand.scope, defaultRowsDirect: hand.directSignals, defaultRowsNote: hand.note, handWritten: true } : {}),
      expect: f.expect,
    };
  });
  const { real, synthetic } = realEntries(realDir);
  return {
    version: 1,
    generated: '2026-11-25',
    policy: {
      timeBackwards: 'clamp to previous time + issue', unsupportedValueChars: 'lower-cased and kept (u w l h -)', glitches: 'kept in file order',
      emptyTimestamps: 'no time step allocated; endTime = last timestamp seen',
      issueKinds: {
        'unbalanced-scope': 'skipped-line', 'time-backwards': 'time-order', 'inexact-time': 'inexact-time', truncated: 'truncated',
        'unknown-id': 'skipped-line', 'unknown-token': 'skipped-line', 'vector-too-long': 'skipped-line', 'bad-time': 'skipped-line',
        'no-enddefinitions': 'typed error not-a-vcd, shown as state E2 (26-empty, 27-header-only) or R1 (28-not-a-vcd, 17-truncated-header)',
      },
      legacyAgrees: 'true when the legacy parseVcd (verbatim copy in app/src/wave/__tests__/legacy) reproduces the expectation; the only difference tolerated is the cosmetic range in the name (`count [3:0]` for `count`, listed in legacyCosmetic); otherwise legacyDifferences says why',
      defaultRows: 'WRITTEN BY HAND from the file (see DEFAULT_ROWS in scripts/wave/gen-vcd.mjs); never produced by the SIG-13 rule',
    },
    handWrittenDefaultRows: Object.keys(DEFAULT_ROWS).sort(),
    fixtures, real, synthetic,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// counter_small.vcd: generated, synthetic. 12 declarations (aliases among them), Verilator dialect, about 11 KB.
export function buildCounterSmall() {
  const rnd = mulberry32(7);
  const bin = (v, w) => v.toString(2).padStart(w, '0');
  const out = ['$version Generated by VerilatedVcd $end', '$date Wed Nov 25 00:00:00 2026 $end', '$timescale 1ps $end',
    ' $scope module TOP $end', '  $scope module counter_tb $end',
    '   $var wire 1 # clk $end', '   $var wire 1 $ rst_n $end', '   $var wire 1 % enable $end', '   $var wire 8 & count [7:0] $end',
    "   $var wire 1 ' overflow $end", '   $var wire 1 ( load $end', '   $var wire 8 ) data_in [7:0] $end', '   $var wire 8 * q [7:0] $end',
    '   $var wire 1 , done $end', '   $scope module dut $end', '    $var wire 32 + WIDTH [31:0] $end', '    $var wire 1 # clk $end',
    '    $var wire 8 & count [7:0] $end', '   $upscope $end', '  $upscope $end', ' $upscope $end', '$enddefinitions $end', '', ''];
  let count = 0, q = 0, data = 0, overflow = 0, load = 0, rst = 0;
  out.push('#0', '0#', '0$', '0%', 'b00000000 &', "0'", '0(', 'b00000000 )', 'b00000000 *', '0,', 'b00000000000000000000000000001000 +');
  let t = 0;
  for (let cycle = 0; cycle < 222; cycle++) {
    t += 5000; out.push('#' + t, '1#');
    if (cycle === 2) { rst = 1; out.push('1$'); }
    if (cycle === 4) out.push('1%');
    if (rst && cycle >= 5) {
      q = count; count = (count + 1) & 255;
      const wrapped = count === 0 ? 1 : 0;
      out.push('b' + bin(count, 8) + ' &', 'b' + bin(q, 8) + ' *');
      if (wrapped !== overflow) { overflow = wrapped; out.push(overflow + "'"); }
    }
    if (cycle % 8 === 3) { data = (rnd() * 256) | 0; out.push('b' + bin(data, 8) + ' )'); load ^= 1; out.push(load + '('); }
    t += 5000; out.push('#' + t, '0#');
  }
  out.push('#' + (t + 5000), '1,');
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------------------------------
// Large generators (output only inside the agent's private profile folder).

/** Verilator-like dense file: widths 1 to 512, aliases, no $dumpvars, optional empty timestamps (about 18.5 B per change). */
export function generateDense(out, { changes = 1e6, scale = 1, emptyRatio = 0, seed = 1 } = {}) {
  const rnd = mulberry32(seed), specs = [];
  const add = (count, width, p) => { for (let i = 0; i < count * scale; i++) specs.push({ width, p, name: `${width === 1 ? 's' : 'v'}${width}_${specs.length}` }); };
  add(1, 1, 1); add(40, 1, 0.05); add(16, 8, 0.15); add(8, 16, 0.15); add(16, 32, 0.1); add(4, 64, 0.05); add(2, 128, 0.03); add(1, 512, 0.01);
  specs.forEach((s, i) => { s.id = idOf(i); s.state = 0; if (s.width > 1) { s.pool = []; for (let k = 0; k < 64; k++) { let b = ''; for (let j = 0; j < s.width; j++) b += rnd() < 0.5 ? '0' : '1'; s.pool.push('b' + b + ' ' + s.id); } } });
  const fd = fs.openSync(out, 'w'); let bytes = 0; let buf = [];
  const flush = () => { if (buf.length) { const s = buf.join('\n') + '\n'; bytes += fs.writeSync(fd, s); buf = []; } };
  buf.push('$version Generated by VerilatedVcd $end', '$date Tue Nov 24 10:00:00 2026 $end', '$timescale 1ps $end', ' $scope module TOP $end', '  $scope module tb $end');
  specs.forEach((s, i) => { if (i % 3 === 0) buf.push(`   $var wire ${s.width} ${s.id} ${s.name}${s.width > 1 ? ` [${s.width - 1}:0]` : ''} $end`); });
  buf.push('   $scope module dut $end');
  specs.forEach((s) => buf.push(`    $var wire ${s.width} ${s.id} ${s.name}${s.width > 1 ? ` [${s.width - 1}:0]` : ''} $end`));
  buf.push('   $upscope $end', '  $upscope $end', ' $upscope $end', '$enddefinitions $end', '', '', '#0');
  let n = 0, t = 0, steps = 1;
  const emit = (s) => {
    if (s.width === 1) { s.state ^= 1; buf.push(s.state + s.id); } else { const r = rnd(); buf.push(r < 0.0004 ? 'bx ' + s.id : r < 0.0006 ? 'bz ' + s.id : s.pool[(rnd() * 64) | 0]); } n++;
  };
  for (const s of specs) { if (s.width === 1) { buf.push('0' + s.id); n++; } else { buf.push(s.pool[0]); n++; } }
  while (n < changes) {
    t += 5000; steps++; buf.push('#' + t);
    if (emptyRatio && rnd() < emptyRatio) continue;
    for (const s of specs) if (s.p >= 1 || rnd() < s.p) emit(s);
    if (buf.length > 200000) flush();
  }
  flush(); fs.closeSync(fd);
  return { file: out, bytes, changes: n, timesteps: steps, signals: specs.length, declared: specs.length + Math.ceil(specs.length / 3), bytesPerChange: +(bytes / n).toFixed(2) };
}

/** `signals` signals (half scalar, a quarter 8-bit, a quarter 32-bit) that all change at each of `steps` timesteps. */
export function generateGrid(out, { signals = 1000, steps = 1000, seed = 1 } = {}) {
  const rnd = mulberry32(seed);
  const fd = fs.openSync(out, 'w'); let buf = [], bytes = 0;
  const flush = () => { if (buf.length) { bytes += fs.writeSync(fd, buf.join('\n') + '\n'); buf = []; } };
  const specs = []; for (let i = 0; i < signals; i++) specs.push({ id: idOf(i), width: i % 4 === 0 ? 8 : i % 4 === 1 ? 32 : 1, state: 0 });
  buf.push('$version Generated by VerilatedVcd $end', '$timescale 1ps $end', ' $scope module TOP $end', '  $scope module tb $end');
  specs.forEach((s, i) => buf.push(`   $var wire ${s.width} ${s.id} s${i}${s.width > 1 ? ` [${s.width - 1}:0]` : ''} $end`));
  buf.push('  $upscope $end', ' $upscope $end', '$enddefinitions $end', '', '#0');
  for (const s of specs) buf.push(s.width === 1 ? '0' + s.id : 'b' + '0'.repeat(s.width) + ' ' + s.id);
  let changes = specs.length;
  for (let step = 1; step <= steps; step++) {
    buf.push('#' + step * 5000);
    for (const s of specs) {
      if (s.width === 1) { s.state ^= 1; buf.push(s.state + s.id); }
      else { let b = ''; for (let k = 0; k < s.width; k++) b += rnd() < 0.5 ? '0' : '1'; buf.push('b' + b + ' ' + s.id); }
      changes++;
    }
    if (buf.length > 100000) flush();
  }
  flush(); fs.closeSync(fd);
  return { file: out, bytes, changes, signals };
}

/** A header of `signals` declarations in scopes of `perScope` (budget B20: 200,000 signals), a few values, then a few changes. */
export function generateHeader(out, { signals = 200000, perScope = 100 } = {}) {
  const fd = fs.openSync(out, 'w'); let buf = [], bytes = 0;
  const flush = () => { if (buf.length) { bytes += fs.writeSync(fd, buf.join('\n') + '\n'); buf = []; } };
  buf.push('$version Generated by VerilatedVcd $end', '$timescale 1ps $end', ' $scope module TOP $end');
  for (let i = 0; i < signals; i++) {
    if (i % perScope === 0) buf.push(`  $scope module m${i / perScope} $end`);
    buf.push(`   $var wire ${i % 5 === 0 ? 8 : 1} ${idOf(i)} sig_${i}${i % 5 === 0 ? ' [7:0]' : ''} $end`);
    if (i % perScope === perScope - 1 || i === signals - 1) buf.push('  $upscope $end');
    if (buf.length > 100000) flush();
  }
  buf.push(' $upscope $end', '$enddefinitions $end', '', '#0');
  for (let i = 0; i < 100; i++) buf.push(i % 5 === 0 ? 'b00000000 ' + idOf(i) : '0' + idOf(i));
  buf.push('#5000'); for (let i = 0; i < 100; i++) buf.push(i % 5 === 0 ? 'b10101010 ' + idOf(i) : '1' + idOf(i));
  buf.push('#10000');
  flush(); fs.closeSync(fd);
  return { file: out, bytes, signals };
}

export const LARGE_PRESETS = {
  'dense-1m': (out, seed) => generateDense(out, { changes: 1e6, seed }),
  'dense-10m': (out, seed) => generateDense(out, { changes: 1e7, seed }),
  'wide-1000x1k': (out, seed) => generateGrid(out, { signals: 1000, steps: 1000, seed }),
  'tall-100x100k': (out, seed) => generateGrid(out, { signals: 100, steps: 100000, seed }),
  'header-200k': (out) => generateHeader(out, { signals: 200000 }),
};

// ---------------------------------------------------------------------------------------------------------------------
// Command line

function writeAll(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of files) fs.writeFileSync(path.join(dir, name), bytes);
}

export function fixtureFiles() {
  const files = buildSmallFixtures().map((f) => [f.file, Buffer.isBuffer(f.text) ? f.text : Buffer.from(f.text, 'utf8')]);
  files.push(['manifest.json', Buffer.from(JSON.stringify(buildManifest(), null, 1) + '\n', 'utf8')]);
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : undefined; };
  const cmd = args[0];
  if (cmd === 'fixtures') {
    const dir = path.resolve(opt('--out') ?? FIXTURE_DIR); const files = fixtureFiles(); writeAll(dir, files);
    console.log(`${files.length - 1} fixtures + manifest.json -> ${dir}`);
  } else if (cmd === 'synthetic') {
    const dir = path.resolve(opt('--out') ?? REAL_DIR); writeAll(dir, [['counter_small.vcd', Buffer.from(buildCounterSmall(), 'utf8')]]);
    console.log(`counter_small.vcd -> ${dir}`);
  } else if (cmd === 'large' && LARGE_PRESETS[args[1]] && opt('--out')) {
    console.log(JSON.stringify(LARGE_PRESETS[args[1]](path.resolve(opt('--out')), Number(opt('--seed') ?? 1))));
  } else {
    console.error('usage: gen-vcd.mjs fixtures|synthetic [--out DIR] | large <' + Object.keys(LARGE_PRESETS).join('|') + '> --out FILE [--seed N]');
    process.exit(2);
  }
}
