import { useState } from "react";

export function DigitalOrientation({ onStart }: { onStart: () => void }) {
  const [prediction, setPrediction] = useState("");
  const [checked, setChecked] = useState(false);
  return <article className="learn-main" aria-label="Digital design orientation">
    <h2>Start here: digital design</h2>
    <p>No prior HDL experience is required. Begin with bits and gates, then learn how circuits compute and remember information.</p>
    <h3>What you will do</h3>
    <ol>
      <li><b>Predict:</b> decide what a circuit should output before changing it.</li>
      <li><b>Build:</b> connect components in the HDL editor.</li>
      <li><b>Check:</b> inspect the truth table and trace a failing row.</li>
      <li><b>Explain:</b> describe why your wiring works before moving on.</li>
    </ol>
    <h3>Bits, pins and a specification</h3>
    <p>A bit is 0 or 1. Input pins carry values into a circuit; output pins carry the result. A truth table specifies the expected output for each input combination.</p>
    <p>A NAND gate outputs 0 only when both inputs are 1. Otherwise it outputs 1. Start by testing this rule in the explorer, not by copying a completed design.</p>
    <fieldset>
      <legend>Practice prediction: a = 1, b = 1. What should NAND output?</legend>
      {["0", "1"].map(value => <label key={value} style={{ marginRight: 20 }}>
        <input type="radio" name="orientation-prediction" value={value} checked={prediction === value}
          onChange={() => { setPrediction(value); setChecked(false); }} /> {value}
      </label>)}
      <div className="learn-actions"><button disabled={!prediction} onClick={() => setChecked(true)}>Check prediction</button></div>
      {checked && <p role="status">{prediction === "0" ? "Correct. Both inputs are 1, so NAND outputs 0." : "Try again: NAND outputs 0 when both inputs are 1. Check the rule, then test it in the explorer."}</p>}
    </fieldset>
    <p className="learn-small">This is ungraded practice, not a completed course assessment.</p>
    <h3>Where your work lives</h3>
    <p>Your lab drafts save in this browser profile when storage is available. Use <b>Export my work</b> for a portable backup and <b>Import work</b> to restore it. Clearing application data can remove local work. Official third-party tools use separate storage.</p>
    <h3>What runs here today</h3>
    <p>The local explorer and six scalar gate exercises work without WSL or EDA downloads. Use the course map for prerequisites and project checkpoints. Buses, clocked memory and the complete computer/software stack are not implemented in this local engine.</p>
    <p>The optional SystemVerilog and ASIC workflow is separate: learning HDL is not automatically synthesizable RTL or a manufacturable chip.</p>
    <div className="learn-actions"><button onClick={onStart}>Start NAND explorer</button></div>
  </article>;
}
