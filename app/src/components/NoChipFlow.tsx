import { Button, EmptyState } from "../ui";

/** What the stage Build shows for a project that has no chip build: a stage that stays empty says nothing about the way there. */
export function NoChipFlow({ verilog, onSetUp }: { /** The project has Verilog files. */ verilog: boolean; onSetUp: () => void }) {
  return <section aria-label="No chip build">{verilog
    ? <EmptyState title="This project has no chip build yet" line="A chip build makes a layout (GDS) from your Verilog. It needs a process and a clock." action={<Button variant="primary" onClick={onSetUp}>Set up build</Button>} />
    : <EmptyState title="This project has no chip build" line="A chip build makes a layout (GDS) from Verilog, and this project has none. A drawing or a circuit does not need a build." />}
  </section>;
}
