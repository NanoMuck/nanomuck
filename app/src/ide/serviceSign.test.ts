import { expect, it } from "vitest";
import type { Health } from "../types";
import { serviceSign } from "./serviceSign";

const health = (status: Health["status"]) => ({ status }) as Health;

it("is green only while the service answers", () => {
  expect(serviceSign("connected", health("ok"))).toEqual({ status: "passed", label: "Service running" });
  expect(serviceSign("connected", health("degraded")).status).toBe("needs-review");
  expect(serviceSign("connected", null).status).toBe("running");
  expect(serviceSign("connecting", null).status).toBe("running");
  // The last thing it said is still known while the window tries again: that is no longer an answer.
  expect(serviceSign("reconnecting", health("ok"))).toEqual({ status: "not-run", label: "No answer, trying again" });
  expect(serviceSign("offline", health("ok"))).toEqual({ status: "failed", label: "Service stopped" });
});
