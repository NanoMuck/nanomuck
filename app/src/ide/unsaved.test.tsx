// @vitest-environment jsdom
import { expect, it } from "vitest";
import { mount } from "../ui/testing";
import { unsavedWork, useUnsaved, useUnsavedWork } from "./unsaved";

function Holder({ what, dirty, panel }: { what: string | string[]; dirty: boolean; panel?: string }) { useUnsaved(what, dirty, panel); return null; }
const Shown = () => <output>{useUnsavedWork().join(", ")}</output>;

it("lists what holds unsaved work, only while it does and is on the page", async () => {
  const page = (dirty: boolean, open = true) => <><Shown />{open && <Holder what="Project settings" dirty={dirty} />}</>;
  const { host, rerender } = await mount(page(false));
  expect(unsavedWork()).toEqual([]);
  await rerender(page(true));
  expect(unsavedWork()).toEqual(["Project settings"]);
  expect(host.textContent).toBe("Project settings");
  await rerender(page(true, false));
  expect(unsavedWork()).toEqual([]);
  expect(host.textContent).toBe("");
});

it("names a thing once, takes several from one holder and tells the panels apart", async () => {
  const { rerender } = await mount(<><Holder what="Masks" dirty panel="lab" /><Holder what={["Masks", "Process steps"]} dirty panel="lab" /><Holder what="Tool choices" dirty /></>);
  expect(unsavedWork()).toEqual(["Masks", "Process steps", "Tool choices"]);
  expect(unsavedWork("lab")).toEqual(["Masks", "Process steps"]);
  await rerender(<Holder what="Masks" dirty={false} panel="lab" />);
  expect(unsavedWork("lab")).toEqual([]);
});
