import { describe, expect, it } from "vitest";
import { connectionFailure, daemonEndpoints } from "./endpoints";
describe("daemon endpoint identity", () => {
  it.each(["http://127.0.0.1:1420/", "tauri://localhost/", "http://tauri.localhost/", undefined])("uses desktop daemon for %s", page => {
    expect(daemonEndpoints(page)).toEqual({ http: "http://127.0.0.1:8765", events: "ws://127.0.0.1:8765/ws/v1/events" });
  });
  it("uses the daemon serving the browser, including Linux and IPv6 loopback", () => {
    expect(daemonEndpoints("http://localhost:8799/").events).toBe("ws://localhost:8799/ws/v1/events");
    expect(daemonEndpoints("http://[::1]:8765/").http).toBe("http://[::1]:8765");
  });
  it("derives secure events from the actual configured HTTP address and proxy prefix", () => {
    expect(daemonEndpoints(undefined, "https://eda.example/bench/"))
      .toEqual({ http: "https://eda.example/bench", events: "wss://eda.example/bench/ws/v1/events" });
  });
  it("honors an explicit events endpoint", () => {
    expect(daemonEndpoints(undefined, "http://localhost:8001", "ws://localhost:8002/ws/v1/events").events)
      .toBe("ws://localhost:8002/ws/v1/events");
  });
  it("rejects accidental credentials and invalid schemes", () => {
    expect(() => daemonEndpoints(undefined, "https://user:secret@example.com")).toThrow(/without credentials/);
    expect(() => daemonEndpoints(undefined, "file:///tmp")).toThrow(/HTTP/);
    expect(() => daemonEndpoints(undefined, undefined, "https://localhost")).toThrow(/WS/);
  });
  it("does not advise blindly resubmitting writes after ambiguous network failures", () => {
    expect(connectionFailure("http://localhost:8765", true)).toContain("look before you repeat it");
    expect(connectionFailure("http://localhost:8765", false)).toBe("NanoMuck's service does not answer. Try again in a moment.");
    expect(connectionFailure("http://localhost:8765", true)).not.toContain("localhost");
  });
});
