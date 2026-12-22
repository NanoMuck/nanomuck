import { expect, it } from "vitest";
import { daemonEndpoints } from "./api/endpoints";

// Node built-ins have no types in this app's tsconfig, hence the ts-ignore; the test itself runs in Node.
// @ts-ignore
const { readFileSync } = await import("node:fs");
const config = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8") as string);
const directive = (name: string): string[] => (config.app.security.csp as string).split(";").map(part => part.trim().split(/\s+/)).find(part => part[0] === name)?.slice(1) ?? [];

// The page of the installed window, and the service the app then talks to (api/client.ts asks the same function).
const service = new URL(daemonEndpoints("http://tauri.localhost/").http).origin;

it("lets the desktop window load pictures from the service it uses (run images, project images)", () => {
  expect(directive("img-src")).toContain(service);
  expect(directive("connect-src")).toContain(service);
});

it("opens no other remote origin for pictures", () => {
  expect(directive("img-src").filter(source => source.includes("//"))).toEqual([service]);
});
