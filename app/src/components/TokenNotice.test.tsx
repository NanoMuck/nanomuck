// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteTokenAccepted, noteTokenRefusal } from "../api/token";
import { TokenNotice } from "./TokenNotice";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TOKEN = "0123456789abcdef".repeat(4);
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<TokenNotice />));
});
afterEach(() => {
  act(() => noteTokenAccepted());
  act(() => root.unmount());
  host.remove();
});

describe("the access token notice", () => {
  it("is not there while nothing was refused, which is every window of a build without the token", () => {
    expect(host.querySelector(".tn-notice")).toBeNull();
    expect(host.textContent).toBe("");
  });

  it("tells a window without a token to open the app, as an alert", () => {
    act(() => noteTokenRefusal({}));
    const notice = host.querySelector<HTMLElement>(".tn-notice")!;
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.querySelector("strong")?.textContent).toBe("This window has no access token");
    expect(notice.textContent).toContain("requires an access token and this window was not given one");
    expect(notice.textContent).toContain("Close NanoMuck, restart the computer and open it again");
    expect(notice.textContent).toContain("without NANOMUCK_TOKEN");
  });

  it("tells a window whose token was refused to restart the app, and never shows a token", () => {
    act(() => noteTokenRefusal({ __SB_TOKEN__: TOKEN }));
    const notice = host.querySelector<HTMLElement>(".tn-notice")!;
    expect(notice.querySelector("strong")?.textContent).toBe("The service refused this window's access token");
    expect(notice.textContent).toContain("close NanoMuck completely and open it again");
    expect(host.innerHTML).not.toContain(TOKEN);
  });

  it("goes away once the service accepts the window", () => {
    act(() => noteTokenRefusal({}));
    expect(host.querySelector(".tn-notice")).not.toBeNull();
    act(() => noteTokenAccepted());
    expect(host.querySelector(".tn-notice")).toBeNull();
  });
});
