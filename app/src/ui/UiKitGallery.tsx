// Test-only: renders every state of every primitive in one page, for the tests and for later screenshots.
// It is not exported by the barrel (index.ts) and nothing in the app imports it.
import { Play, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, IconButton, type ButtonVariant } from "./Button";
import { CHIP_STATUSES, Chip } from "./Chip";
import { Field, FieldGroup, Input, Select } from "./Field";
import { Menu, type MenuEntry } from "./Menu";
import { Modal, type ModalSize } from "./Modal";
import { NumberInput, useNumberProblems } from "./NumberInput";
import { Popover } from "./Popover";
import { ToastProvider, useToast } from "./Toast";
import "./UiKitGallery.css";

export type GalleryInitial = {
  /** Start with this dialog open: a width, or "dirty" for the 480 px dialog with unsaved changes. */
  modal?: ModalSize | "dirty";
  /** Start with the popover open. */
  popover?: boolean;
  /** Show one toast of every kind when the gallery mounts. */
  toasts?: boolean;
};

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger"];
const EXPLANATION = "The clock period is the time between two rising edges. Shorter periods raise the clock rate and make timing harder to meet.";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="ui-gallery-row"><span className="ui-gallery-label">{label}</span>{children}</div>;
}

function Gallery({ initial }: { initial: GalleryInitial }) {
  const toast = useToast();
  const [modal, setModal] = useState<ModalSize | "dirty" | null>(initial.modal ?? null);
  const [name, setName] = useState("counter");
  const [size, setSize] = useState<number | null>(14);
  const numbers = useNumberProblems();
  useEffect(() => {
    if (!initial.toasts) return;
    toast.show({ kind: "info", title: "Checking the project" });
    toast.show({ kind: "success", title: "Run saved", message: "asic-audit-pass-001" });
    toast.show({ kind: "warning", title: "Constraints are generic" });
    toast.show({ kind: "error", title: "Timing failed", message: "Setup slack -2.788 ns at a 1.000 ns clock.", action: { label: "Show output", onSelect: () => {} } });
  }, []); // once, on mount
  const menu: MenuEntry[] = [
    { kind: "heading", id: "h", label: "Panels" },
    { id: "expand", label: "Expand", shortcut: "Ctrl+M", onSelect: () => {} },
    { id: "pop", label: "Pop out", disabled: true, onSelect: () => {} },
    { kind: "separator", id: "s" },
    { kind: "check", id: "explorer", label: "Explorer", checked: true, onSelect: () => {} },
    { kind: "check", id: "console", label: "Console", checked: false, onSelect: () => {} },
  ];
  return <div className="ui-gallery">
    <h1>UI kit</h1>

    <section aria-labelledby="g-buttons">
      <h2 id="g-buttons">Buttons</h2>
      {([28, 36] as const).map(size => <div key={size}>
        <Row label={`Default ${size}`}>{VARIANTS.map(variant => <Button key={variant} variant={variant} size={size}>{variant === "primary" ? "Run" : variant === "danger" ? "Delete" : variant === "ghost" ? "Open" : "Cancel"}</Button>)}</Row>
        <Row label={`Disabled ${size}`}>{VARIANTS.map(variant => <Button key={variant} variant={variant} size={size} disabled disabledReason="Open a project first">{`${variant[0]!.toUpperCase()}${variant.slice(1)} off`}</Button>)}</Row>
        <Row label={`Busy ${size}`}><Button variant="primary" size={size} busy>Saving</Button><Button size={size} busy>Checking</Button></Row>
        <Row label={`With icon ${size}`}><Button variant="primary" size={size} icon={<Play size={16} aria-hidden="true" />}>Run</Button><Button size={size} icon={<Plus size={16} aria-hidden="true" />}>Add file</Button></Row>
        <Row label={`Icon only ${size}`}>
          <IconButton size={size} label="Add file" icon={<Plus size={16} aria-hidden="true" />} />
          <IconButton size={size} variant="secondary" label="Save file" icon={<Save size={16} aria-hidden="true" />} />
          <IconButton size={size} variant="danger" label="Delete file" icon={<Trash2 size={16} aria-hidden="true" />} />
          <IconButton size={size} label="Run simulation" icon={<Play size={16} aria-hidden="true" />} disabled disabledReason="Nothing to run yet" />
        </Row>
      </div>)}
    </section>

    <section aria-labelledby="g-chips">
      <h2 id="g-chips">Status chips</h2>
      <Row label="Pill">{CHIP_STATUSES.map(status => <Chip key={status} status={status} />)}</Row>
      <Row label="Compact mark">{CHIP_STATUSES.map(status => <Chip key={status} status={status} compact />)}</Row>
      <Row label="Counts"><Chip status="failed" label="1 failed" /><Chip status="needs-review" label="1 needs review" /><Chip status="passed" label="8 passed" /><Chip status="not-run" label="3 not run" /></Row>
    </section>

    <section aria-labelledby="g-fields">
      <h2 id="g-fields">Fields</h2>
      <div className="ui-gallery-narrow">
        <FieldGroup>
          <Field label="Design name"><Input value={name} onChange={event => setName(event.target.value)} /></Field>
          <Field label="Clock period" unit="ns" info={EXPLANATION} onDocs={() => undefined}><Input defaultValue="10" inputMode="decimal" /></Field>
          <Field label="Core utilisation" unit="%" required><Input defaultValue="40" inputMode="numeric" /></Field>
          <Field label="Clock port" error="The top module has no port called clk."><Input defaultValue="clk" /></Field>
          <Field label="Process node" disabled><Select defaultValue="sky130" disabled><option value="sky130">SKY130</option></Select></Field>
          <Field label="Flow" wide><Select defaultValue="classic"><option value="classic">Classic</option><option value="fast">Fast</option></Select></Field>
        </FieldGroup>
      </div>
      <Row label="Number, 8 to 32">
        <label className="ui-gallery-number">Font size <NumberInput label="Font size" whole min={8} max={32} value={size} onValue={setSize} {...numbers.guard} /></label>
        {numbers.reason ? <Button disabled disabledReason={numbers.reason}>Save size</Button> : <Button>Save size</Button>}
      </Row>
      <Row label="Number, refused"><label className="ui-gallery-number">Tab size <NumberInput label="Tab size" whole min={1} max={8} value={99} onValue={() => undefined} /></label></Row>
    </section>

    <section aria-labelledby="g-popover">
      <h2 id="g-popover">Popover, menu and tooltip</h2>
      <Row label="Popover"><Popover label="About clock period" onDocs={() => undefined} defaultOpen={initial.popover}>{EXPLANATION}</Popover></Row>
      <Row label="Menu"><Menu label="Panel menu" trigger="Panels" entries={menu} /></Row>
    </section>

    <section aria-labelledby="g-modal">
      <h2 id="g-modal">Dialog</h2>
      <Row label="Widths">
        <Button onClick={() => setModal(480)}>Open 480 dialog</Button>
        <Button onClick={() => setModal(640)}>Open 640 dialog</Button>
        <Button onClick={() => setModal(880)}>Open 880 dialog</Button>
        <Button onClick={() => setModal("dirty")}>Open unsaved dialog</Button>
      </Row>
    </section>

    <section aria-labelledby="g-toast">
      <h2 id="g-toast">Toasts</h2>
      <Row label="Show">
        <Button onClick={() => toast.show({ kind: "info", title: "Checking the project" })}>Show info</Button>
        <Button onClick={() => toast.show({ kind: "success", title: "Run saved" })}>Show success</Button>
        <Button onClick={() => toast.show({ kind: "warning", title: "Constraints are generic" })}>Show warning</Button>
        <Button onClick={() => toast.show({ kind: "error", title: "Timing failed", message: "Setup slack -2.788 ns." })}>Show error</Button>
      </Row>
    </section>

    <Modal open={modal !== null} title={modal === "dirty" ? "Project settings" : `Dialog ${modal}`} size={modal === "dirty" || modal === null ? 480 : modal}
      onClose={() => setModal(null)} dirty={modal === "dirty"} secondary="Cancel" primary={{ label: "Save changes", onSelect: () => setModal(null) }}>
      <Field label="Design name" info="The name of the top module and of the output files."><Input defaultValue="counter" /></Field>
    </Modal>
  </div>;
}

/** Every state of every primitive, inside a ToastProvider. */
export function UiKitGallery({ initial = {} }: { initial?: GalleryInitial }) {
  return <ToastProvider><Gallery initial={initial} /></ToastProvider>;
}
