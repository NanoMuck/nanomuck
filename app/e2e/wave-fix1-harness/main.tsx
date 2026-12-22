// The page of e2e/wave-fix1.spec.ts: the digital document on a generated VCD, inside the app's own stylesheet.
// `?theme=light|contrast` picks the theme (dark without it).
import { createRoot } from "react-dom/client";
import { WaveDocument } from "../../src/wave/ui/WaveDocument";
import "../../src/styles.css";
import "../../src/wave/wave.css";

const theme = new URLSearchParams(window.location.search).get("theme");
if (theme && theme !== "dark") document.documentElement.dataset.theme = theme;

// A 100 MHz clock, a reset, twelve bits that change at their own rates and an 80-bit bus.
const names = ["clk", "rst_n", ...Array.from({ length: 12 }, (_, i) => `data${i}`)];
const id = (i: number) => String.fromCharCode(35 + i);
const lines = [
  "$timescale 1ns $end", "$scope module top $end",
  ...names.map((name, i) => `$var wire 1 ${id(i)} ${name} $end`), "$var wire 80 ! acc_flat [79:0] $end",
  "$upscope $end", "$enddefinitions $end",
];
for (let step = 0; step <= 400; step++) {
  lines.push(`#${step * 5}`, `${step & 1}${id(0)}`);
  if (step === 0 || step === 4) lines.push(`${step === 0 ? 0 : 1}${id(1)}`);
  for (let i = 2; i < names.length; i++) if (step % (i + 1) === 0) lines.push(`${(step / (i + 1)) & 1}${id(i)}`);
  if (step % 40 === 0) lines.push(`b${(0x02e76fd575fdad502188n + BigInt(step)).toString(2).padStart(80, "0")} !`);
}

createRoot(document.getElementById("root")!).render(
  <div style={{ display: "flex", flexDirection: "column", width: "100vw", height: "100vh" }}>
    <WaveDocument source={lines.join("\n")} env={{ engine: { inline: true } }} />
  </div>,
);
