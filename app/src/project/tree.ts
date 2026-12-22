import type { ProjectFile } from "../types";

export interface TreeNode {
  name: string;
  path: string;
  kind: "file" | "directory";
  children: TreeNode[];
}

export function buildTree(files: ProjectFile[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const byPath = new Map<string, TreeNode>();
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sorted) {
    const name = file.path.split("/").at(-1) ?? file.path;
    const node: TreeNode = { name, path: file.path, kind: file.kind, children: [] };
    byPath.set(file.path, node);
    const parentPath = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
    const parent = byPath.get(parentPath);
    (parent?.children ?? roots).push(node);
  }
  const order = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
    nodes.forEach((node) => order(node.children));
  };
  order(roots);
  return roots;
}

export function languageForPath(path: string | null): string {
  const extension = path?.split(".").at(-1)?.toLowerCase();
  return (
    {
      sv: "systemverilog",
      svh: "systemverilog",
      v: "verilog",
      vh: "verilog",
      tcl: "tcl",
      sdc: "tcl",
      json: "json",
      nanomuck: "json",
      sbproj: "json",
      yaml: "yaml",
      yml: "yaml",
      md: "markdown",
      cir: "spice",
      sp: "spice",
      spice: "spice",
      py: "python",
      c: "c",
      h: "c",
      cpp: "cpp",
      cc: "cpp",
      cxx: "cpp",
      hpp: "cpp",
      sh: "shell",
    }[extension ?? ""] ?? "plaintext"
  );
}
