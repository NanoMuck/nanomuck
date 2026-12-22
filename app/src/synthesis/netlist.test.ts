import { describe, expect, it } from "vitest";
import { focusConnections, isRegister, parseMappedNetlist, schematicConnections } from "./netlist";

const mapped = `
module tiny8_cpu(clk, rst_n, output_data);
  input clk;
  input rst_n;
  output [1:0] output_data;
  wire \\pc[0] ;
  sky130_fd_sc_hd__inv_2 _064_ (
    .A(\\pc[0] ),
    .Y(_022_)
  );
  sky130_fd_sc_hd__dfrtp_2 _140_ (
    .CLK(clk), .D(_022_), .Q(output_data[0]), .RESET_B(rst_n)
  );
endmodule
`;

describe("mapped synthesis netlist", () => {
  it("uses actual standard cells, pins, escaped nets and bus ports", () => {
    const netlist = parseMappedNetlist(mapped);
    expect(netlist.module).toBe("tiny8_cpu");
    expect(netlist.outputs).toEqual(["output_data[0]", "output_data[1]"]);
    expect(netlist.cells.map((cell) => cell.type)).toEqual(["sky130_fd_sc_hd__inv_2", "sky130_fd_sc_hd__dfrtp_2"]);
    expect(netlist.cells[0].pins[0].net).toBe("pc[0]");
    const graph = schematicConnections(netlist);
    expect(graph.edges).toContainEqual({ from: "cell:_064_", to: "cell:_140_", net: "_022_" });
    expect(graph.edges).toContainEqual({ from: "cell:_140_", to: "output:output_data[0]", net: "output_data[0]" });
    expect(graph.edges.some((edge) => edge.net === "clk")).toBe(false);
    expect(schematicConnections(netlist, true).edges.some((edge) => edge.net === "clk")).toBe(true);
  });

  it("focuses a cell or net with its connected neighbors", () => {
    const graph = schematicConnections(parseMappedNetlist(mapped));
    expect(focusConnections(graph, "_022_").nodes.map((node) => node.id)).toEqual(["cell:_064_", "cell:_140_", "output:output_data[0]"]);
  });

  it("knows the registers of all libraries", () => {
    const registers = [
      "sky130_fd_sc_hd__dfrtp_2", "sky130_fd_sc_hd__dfxtp_1", "sky130_fd_sc_hd__sdfrtp_4", "sky130_fd_sc_hd__edfxtp_1", "sky130_fd_sc_hd__sedfxbp_1", "sky130_fd_sc_hd__dlxtp_1", "sky130_fd_sc_hd__dlrtp_1",
      "gf180mcu_fd_sc_mcu7t5v0__dffq_1", "gf180mcu_fd_sc_mcu7t5v0__dffrnq_1", "gf180mcu_fd_sc_mcu9t5v0__sdffrnq_1", "gf180mcu_fd_sc_mcu7t5v0__latq_1",
      "sg13g2_dfrbpq_1", "sg13g2_sdfbbp_1", "sg13g2_dlhq_1", "sg13g2_dllr_1", "sg13cmos5l_dfrbpq_1", "sg13cmos5l_dlhr_1",
      "DFFHQNx1_ASAP7_75t_R", "SDFHx1_ASAP7_75t_L", "DLLx1_ASAP7_75t_R", "DHLx1_ASAP7_75t_R",
    ];
    const others = [
      "sky130_fd_sc_hd__inv_2", "sky130_fd_sc_hd__dlygate4sd3_1", "sky130_fd_sc_hd__dlymetal6s2s_1", "sky130_fd_sc_hd__dlclkp_1", "sky130_fd_sc_hd__sdlclkp_1", "sky130_ef_sc_hd__decap_12",
      "gf180mcu_fd_sc_mcu7t5v0__dlyb_1", "gf180mcu_fd_sc_mcu7t5v0__icgtp_1", "gf180mcu_fd_sc_mcu7t5v0__dfill_4",
      "sg13g2_dlygate4sd3_1", "sg13g2_lgcp_1", "sg13g2_decap_8", "sg13cmos5l_buf_1", "INVx1_ASAP7_75t_R", "DECAPx1_ASAP7_75t_R",
    ];
    expect(registers.filter((type) => !isRegister(type))).toEqual([]);
    expect(others.filter(isRegister)).toEqual([]);
  });

  it("draws the flip-flop of an IHP netlist as a register and its delay cell as an ordinary cell", () => {
    const ihp = "module m(clk, q);\n  input clk;\n  output q;\n  sg13g2_dlygate4sd3_1 hold1 (.A(q), .X(d));\n  sg13g2_dfrbpq_1 _64_ (.CLK(clk), .D(d), .Q(q));\nendmodule\n";
    const kinds = Object.fromEntries(schematicConnections(parseMappedNetlist(ihp)).nodes.map((node) => [node.id, node.kind]));
    expect(kinds).toMatchObject({ "cell:hold1": "cell", "cell:_64_": "register" });
  });
});
