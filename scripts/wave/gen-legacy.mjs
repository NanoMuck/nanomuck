// gen-legacy.mjs - the LEGACY parseVcd of components/WaveformViewer.tsx at 165bd55, ported to plain JS (types stripped,
// otherwise verbatim), and the comparison that decides `legacyAgrees` of every manifest entry. The TypeScript twin used
// as the unit-test oracle is app/src/wave/__tests__/legacy/legacyVcd.ts; legacy.test.ts proves both give the same flags.
// Used only by gen-vcd.mjs.

export function legacyParseVcd(source) {
  const signals = new Map();
  const scopes = [];
  let timescale = "ticks";
  let time = 0;
  let endTime = 0;
  let definitions = true;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (definitions) {
      const scale = line.match(/^\$timescale\s+(.+?)\s+\$end$/);
      if (scale) timescale = scale[1].replace(/\s+/g, "");
      const scope = line.match(/^\$scope\s+\w+\s+(\S+)\s+\$end$/);
      if (scope) scopes.push(scope[1]);
      if (line.startsWith("$upscope")) scopes.pop();
      const variable = line.match(/^\$var\s+\w+\s+(\d+)\s+(\S+)\s+(.+?)\s+\$end$/);
      if (variable && !signals.has(variable[2])) {
        signals.set(variable[2], {
          width: Number(variable[1]), id: variable[2],
          name: [...scopes, variable[3]].join("."), transitions: [],
        });
      }
      if (line.startsWith("$enddefinitions")) definitions = false;
      continue;
    }
    if (line.startsWith("#")) {
      time = Number(line.slice(1));
      endTime = Math.max(endTime, time);
      continue;
    }
    const vector = line.match(/^[br]([^\s]+)\s+(\S+)$/i);
    const scalar = line.match(/^([01xz])(.+)$/i);
    const id = vector?.[2] ?? scalar?.[2];
    const value = vector?.[1] ?? scalar?.[1];
    const signal = id ? signals.get(id) : undefined;
    if (signal && value !== undefined) signal.transitions.push({ time, value });
  }
  return { timescale, endTime: Math.max(1, endTime), signals: [...signals.values()] };
}
function busLabel(value) {
  if (/^[01]+$/.test(value)) return `0x${Number.parseInt(value, 2).toString(16).toUpperCase()}`;
  return value.toUpperCase();
}

const pad = (bits, w) => { const f = bits[0] === 'x' ? 'x' : bits[0] === 'z' ? 'z' : '0'; return bits.length >= w ? bits.slice(bits.length - w) : f.repeat(w - bits.length) + bits; };

/**
 * Does the legacy parser reproduce the ground truth `expect` of a fixture?
 * Returns { agrees, differences, cosmetic }: `cosmetic` is only the range text in the name (`count [3:0]` for `count`),
 * which the compat layer strips; every other deviation is listed in `differences` (sorted) and means agrees = false.
 */
export function legacyAgreement(text, expect) {
  const reasons = new Set();
  let data = null;
  try { data = legacyParseVcd(text); } catch (e) { reasons.add('crash'); }
  if (data) {
    if (expect.timescale !== undefined && (expect.timescale ?? 'ticks') !== data.timescale) reasons.add(`timescale ${data.timescale} (want ${expect.timescale ?? 'none'})`);
    const byName = new Map(data.signals.map((s) => [s.name, s]));
    for (const e of expect.signals) {
      const p = e.s ? e.s + '.' + e.n : e.n;
      let a = byName.get(p);
      if (!a && e.r !== undefined) { a = byName.get(p + ' [' + e.r + ']'); if (a) reasons.add('name-includes-range-text'); }
      if (!a) { reasons.add('signal-missing(alias/regex)'); continue; }
      const want = expect.changes[p] || [];
      const isReal = e.t.includes('real');
      if (isReal) reasons.add('real-treated-as-bit-string');
      if (e.t === 'string' || e.t === 'event') { if (want.length && !a.transitions.length) reasons.add(`${e.t}-dropped`); continue; }
      const got = a.transitions.map((t) => [String(t.time), isReal ? t.value : (e.w > 1 ? pad(t.value.toLowerCase(), e.w) : t.value.toLowerCase())]);
      if (got.length !== want.length) reasons.add(got.length < want.length ? 'changes-missing' : 'changes-extra');
      else for (let i = 0; i < want.length; i++) {
        if (got[i][0] !== want[i][0]) { reasons.add(Number(want[i][0]) > 2 ** 53 ? 'time-precision>2^53' : 'wrong-time'); break; }
        if (got[i][1] !== want[i][1]) { if (isReal && Number(got[i][1]) === Number(want[i][1])) continue; reasons.add(/[uwlh-]/.test(want[i][1]) ? 'ext-states-dropped/changed' : 'wrong-value'); break; }
      }
      if (expect.hex && expect.hex[p]) { const first = a.transitions[0]; if (first && busLabel(first.value).toLowerCase().replace('0x', '') !== expect.hex[p][0]) reasons.add('wrong-hex(>53 bits)'); }
    }
    if (expect.endTime && expect.endTime.length < 16 && Number(expect.endTime) > 0 && data.endTime !== Number(expect.endTime)) reasons.add(`endTime ${data.endTime} (want ${expect.endTime})`);
  }
  const cosmetic = reasons.has('name-includes-range-text') ? ['range-in-name'] : [];
  reasons.delete('name-includes-range-text');
  const differences = [...reasons].sort();
  return { agrees: differences.length === 0, differences, cosmetic };
}
