import { describe, expect, it } from "vitest";
import { PROJECT_NAME_RULE, moduleNameFrom, projectNameProblem } from "./projectName";

describe("projectNameProblem", () => {
  it.each(["counter", "My chip 2", "a", "7seg", "counter_v1.2-b"])("accepts %s", name => {
    expect(projectNameProblem(name)).toBeNull();
  });
  it.each(["Zähler", "_counter", " counter", "a/b", "a\\b", "..", "naïve", "a:b"])("explains the rule for %s", name => {
    expect(projectNameProblem(name)).toBe(PROJECT_NAME_RULE);
  });
  it("asks for a name, and names the other two limits", () => {
    expect(projectNameProblem("")).toBe("Enter a project name.");
    expect(projectNameProblem("a".repeat(128))).toBeNull();
    expect(projectNameProblem("a".repeat(129))).toBe("Use at most 128 characters.");
    expect(projectNameProblem("counter.")).toBe("Do not end the name with a space or a dot.");
    expect(projectNameProblem("AUX")).toBe("Windows keeps the name AUX for itself. Choose another name.");
    expect(projectNameProblem("counter ")).toBe("Do not end the name with a space or a dot.");
  });
});

describe("moduleNameFrom", () => {
  it.each([["Traffic Light", "traffic_light"], ["counter_v1.2-b", "counter_v1_2_b"], ["PWM", "pwm"], ["8 bit  adder.", "my_8_bit_adder"], ["Table", "my_table"], ["aux", "my_aux"], ["", "my_design"], ["--", "my_design"]])("calls the module of %s %s", (project, module) => {
    expect(moduleNameFrom(project)).toBe(module);
  });
});
