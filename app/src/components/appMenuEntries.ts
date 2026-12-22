import type { AppMenuNode } from "../ide/commands";
import type { MenuEntry } from "../ui/Menu";

/** Turns the registry's menu tree into the kit's entries: every row runs its command, a row that cannot run is disabled and says why. */
export function menuEntries(nodes: readonly AppMenuNode[], run: (command: string) => void): MenuEntry[] {
  return nodes.map((node): MenuEntry => {
    switch (node.kind) {
      case "submenu": return { kind: "submenu", id: node.id, label: node.label, entries: menuEntries(node.items, run) };
      case "heading": case "separator": return node;
      case "item": {
        const disabled = node.reason !== true;
        const common = { id: node.id, label: node.label, onSelect: () => run(node.command), disabled, ...(node.shortcut ? { shortcut: node.shortcut } : {}), ...(node.reason !== true ? { reason: node.reason } : {}) };
        return node.checked === undefined ? common : { kind: "check", checked: node.checked, ...common };
      }
    }
  });
}
