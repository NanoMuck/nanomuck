// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { ProjectInfo, WaferSpaceStatus } from "../types";
import { click, mount } from "../ui/testing";
import { RepairOfferNote, withRepair } from "./RepairOffer";

const offer = { setting: "RUN_POST_GRT_DESIGN_REPAIR", said: "One small chip was built both ways." };
const status = (more: object = {}) => ({ repairOffer: offer, build: { state: "none" }, ...more }) as unknown as WaferSpaceStatus;
const button = () => [...document.querySelectorAll("button")].find(item => item.textContent === "Switch it on for this project");

it("offers the repair before the first build and switches nothing on by itself", async () => {
  const use = vi.fn();
  const { rerender } = await mount(<RepairOfferNote status={status()} busy={false} onUse={use} />);
  expect(document.body.textContent).toContain("One small chip was built both ways.");
  expect(use).not.toHaveBeenCalled();
  await click(button()!);
  expect(use).toHaveBeenCalledExactlyOnceWith("RUN_POST_GRT_DESIGN_REPAIR");
  await rerender(<RepairOfferNote status={status({ repairOffer: null })} busy={false} onUse={use} />); // saved: the service offers it no more
  expect(document.querySelector('[role="status"]')!.textContent).toBe("The repair for slow wires is on for this project. You find it under Key parameters in the ASIC flow.");
  expect(button()).toBeUndefined();
});

it("does not say that it is on when it could not be saved", async () => {
  const { rerender } = await mount(<RepairOfferNote status={status()} busy={false} onUse={() => undefined} />);
  await click(button()!);
  await rerender(<RepairOfferNote status={status()} busy onUse={() => undefined} />);
  await rerender(<RepairOfferNote status={status()} busy={false} onUse={() => undefined} />);
  expect(document.querySelector('[role="status"]')).toBeNull();
  expect(button()).toBeDefined();
  await rerender(<RepairOfferNote status={status({ repairOffer: null })} busy={false} onUse={() => undefined} />); // later switched off by hand in the project file
  expect(document.querySelector('[role="status"]')).toBeNull();
});

it("is not there after a build, without an offer, and waits while the panel saves", async () => {
  const { rerender } = await mount(<RepairOfferNote status={status({ build: { state: "accepted" } })} busy={false} onUse={() => undefined} />);
  expect(document.querySelector("section")).toBeNull();
  await rerender(<RepairOfferNote status={status({ repairOffer: null })} busy={false} onUse={() => undefined} />);
  expect(document.querySelector("section")).toBeNull();
  await rerender(<RepairOfferNote status={status({ build: undefined })} busy onUse={() => undefined} />);
  expect((button() as HTMLButtonElement).disabled).toBe(true);
});

it("adds the one setting and leaves every other one as it is", () => {
  const descriptor = { name: "Chip", asic: { pdk: "gf180mcuD", overrides: { DRT_OPT_ITERS: 32 } }, target: { slot: "1x1" } } as unknown as ProjectInfo["descriptor"];
  expect(withRepair(descriptor, offer.setting)).toEqual({ name: "Chip", asic: { pdk: "gf180mcuD", overrides: { DRT_OPT_ITERS: 32, RUN_POST_GRT_DESIGN_REPAIR: true } }, target: { slot: "1x1" } });
  expect(descriptor.asic).toEqual({ pdk: "gf180mcuD", overrides: { DRT_OPT_ITERS: 32 } });
  expect(withRepair({ asic: { pdk: "x" } } as never, offer.setting)).toEqual({ asic: { pdk: "x", overrides: { RUN_POST_GRT_DESIGN_REPAIR: true } } });
});
