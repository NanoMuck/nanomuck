import type { Monaco } from "@monaco-editor/react";
import { registerHdlNavigation } from "./hdlIndex";

let registered = false;

export function registerHdlLanguages(monaco: Monaco) {
  registerHdlNavigation(monaco);
  if (registered) return;
  registered = true;
  for (const id of ["verilog", "systemverilog"]) {
    monaco.languages.register({ id, extensions: id === "verilog" ? [".v", ".vh"] : [".sv", ".svh"] });
    monaco.languages.setMonarchTokensProvider(id, {
      keywords: [
        "always", "always_comb", "always_ff", "assign", "begin", "case", "else", "end", "endcase",
        "endmodule", "function", "generate", "if", "input", "interface", "logic", "module", "output",
        "parameter", "reg", "wire", "posedge", "negedge", "typedef", "struct",
      ],
      tokenizer: {
        root: [
          [/\/\/.*$/, "comment"],
          [/\/\*/, "comment", "@comment"],
          [/[a-zA-Z_$][\w$]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
          [/\d+'[bdhoBDHO][0-9a-fA-F_xXzZ]+/, "number"],
          [/\d+/, "number"],
          [/"([^"\\]|\\.)*$/, "string.invalid"],
          [/"/, "string", "@string"],
        ],
        comment: [[/[^/*]+/, "comment"], [/\*\//, "comment", "@pop"], [/[/*]/, "comment"]],
        string: [[/[^\\"]+/, "string"], [/\\./, "string.escape"], [/"/, "string", "@pop"]],
      },
    });
  }
  monaco.languages.register({ id: "spice", extensions: [".cir", ".sp", ".spi", ".spice"] });
  monaco.languages.setMonarchTokensProvider("spice", {
    ignoreCase: true,
    tokenizer: {
      root: [
        [/^\s*\*.*/, "comment"],
        [/\$.*$/, "comment"],
        [/^\s*\.(?:ac|control|dc|end|endc|include|model|op|param|plot|print|save|tran)\b/, "keyword"],
        [/\b(?:pulse|sin|pwl|exp)\b/, "type"],
        [/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+|meg|[tgkmunpf])?\b/, "number"],
        [/\{[^}]+\}/, "variable"],
      ],
    },
  });
}
