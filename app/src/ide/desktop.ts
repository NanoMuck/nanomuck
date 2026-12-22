import webHosts from "./webHosts.json";

/**
 * What the desktop window can do that a browser tab cannot, and the other way round. A link that asks for a new window goes to the
 * browser of the person when its page is on the list (webHosts.json); every other one is dropped. So a link to a file of a run may
 * not rely on it: the window shows the thing itself, or says where it is in words that can be copied.
 */
export function inDesktopApp(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** The full path of a project's file, written with the separator of the project folder ("C:\chips\x\rtl\top.v"). */
export function projectFilePath(root: string, relative: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${relative.split("/").join(separator)}`;
}

/**
 * Closes the desktop window for good: the caller has asked everything there is to ask. `work` says what becomes of a build that runs: the
 * service finishes it and then ends, or it stops it and ends. A window that closes in any other way counts as "finish", so no build is lost by accident.
 */
export async function closeDesktopWindow(work: "finish" | "stop"): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("close_window", { work });
}

/** The pages on the web that this program links to. The desktop program knows the same list (src-tauri/src/outside.rs) and opens no other one: a project from somebody else must not send people to any page with one click. */
export function opensInBrowser(url: string): boolean {
  try { const { protocol, host, username } = new URL(url); return protocol === "https:" && !username && webHosts.includes(host); } catch { return false; }
}

/** Marks a file of a project in the Explorer, or opens its folder there. The service checks that the place is in the project. */
export async function showInFolder(root: string, path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("show_in_folder", { root, path });
}

/** Opens a page of the list in the browser of the person. */
export async function openWeb(url: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_web", { address: url });
}
