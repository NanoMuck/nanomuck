// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import { ask, withdraw, type Question } from "../ide/ask";
import { click, mount, nameOf, press } from "../ui/testing";
import { AskDialog } from "./AskDialog";

afterEach(() => act(async () => withdraw()));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => [...document.querySelectorAll("button")].find(item => nameOf(item) === name)!;
const open = async (question: Partial<Question> = {}) => {
  let given!: Promise<string>;
  await act(async () => { given = ask({ title: "Magic is still open", message: "What is not saved there is lost.", yes: "Back to Magic", ...question }); });
  return { given };
};

it("shows the question with what it is about, and gives the pressed answer", async () => {
  await mount(<AskDialog />);
  expect(dialog()).toBeNull();
  const { given } = await open({ list: ["Project settings", "Masks"], other: "Stop Magic", danger: "other" });
  expect(nameOf(dialog()!)).toBe("Magic is still open");
  expect([...dialog()!.querySelectorAll("li")].map(item => item.textContent)).toEqual(["Project settings", "Masks"]);
  expect(button("Stop Magic").dataset.variant).toBe("danger");
  await click(button("Stop Magic"));
  expect(await given).toBe("other");
  expect(dialog()).toBeNull();
});

it("starts on the button that changes nothing when an answer loses something", async () => {
  await mount(<AskDialog />);
  const { given } = await open({ yes: "Discard changes", no: "Go back", danger: "yes" });
  expect(document.activeElement).toBe(button("Go back"));
  await press(document.activeElement!, "Enter");
  expect(await given).toBe("no");
});

it("is a new box for the next question, and Escape changes nothing", async () => {
  await mount(<AskDialog />);
  await open({ no: "Go back", danger: "yes" });
  const { given: second } = await open({ title: "Stop the build?", no: "Let it run", danger: "yes" });
  expect(nameOf(dialog()!)).toBe("Stop the build?");
  expect(document.activeElement).toBe(button("Let it run"));
  await press(dialog()!, "Escape");
  expect(await second).toBe("no");
});
