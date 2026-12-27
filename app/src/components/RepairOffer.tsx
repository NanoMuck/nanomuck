import { useEffect, useState } from "react";
import type { ProjectInfo, WaferSpaceStatus } from "../types";

/** The project settings with this one repair switched on. Every other setting stays. */
export function withRepair(descriptor: ProjectInfo["descriptor"], setting: string): ProjectInfo["descriptor"] {
  const asic = (descriptor.asic ?? {}) as NonNullable<ProjectInfo["descriptor"]["asic"]> & { overrides?: Record<string, unknown> };
  const next = { ...asic, overrides: { ...asic.overrides, [setting]: true } };
  return { ...descriptor, asic: next };
}

/** The offer before the first build. Nothing is switched on until the button is pressed; after a build its findings say what to do. */
export function RepairOfferNote({ status, busy, onUse }: { status: WaferSpaceStatus; busy: boolean; onUse: (setting: string) => void }) {
  const [asked, setAsked] = useState(false);
  const offer = status.repairOffer;
  useEffect(() => { if (!busy && offer) setAsked(false); }, [busy, offer]); // the panel could not save it: the offer is still there
  if (status.build && status.build.state !== "none") return null;
  if (!offer) return asked ? <p role="status">The repair for slow wires is on for this project. You find it under Key parameters in the ASIC flow.</p> : null;
  return <section className="tt-section"><strong>Slow wires</strong>
    <span>{offer.said}</span>
    <div className="ws-actions"><button disabled={busy} onClick={() => { setAsked(true); onUse(offer.setting); }}>Switch it on for this project</button></div>
  </section>;
}
