import { afterEach, expect, it, vi } from "vitest";
import { answer, ask, openQuestion, withdraw } from "./ask";

afterEach(() => withdraw());
const question = { title: "Unsaved changes", message: "counter.v has unsaved changes.", yes: "Save" };

it("gives the chosen answer to the one who asked, and the box is empty again", async () => {
  const given = ask(question);
  expect(openQuestion()).toMatchObject(question);
  answer("other");
  expect(openQuestion()).toBeNull();
  expect(await given).toBe("other");
});

it("answers the open question with no when a newer one comes or its reason is gone", async () => {
  const first = ask(question);
  const second = ask({ ...question, title: "Stop the build?" });
  expect(await first).toBe("no");
  expect(openQuestion()?.title).toBe("Stop the build?");
  withdraw();
  expect(await second).toBe("no");
});

it("tells the one who asked before the box is empty: auto save starts again the moment no question is open", () => {
  const answered = vi.fn(() => expect(openQuestion()).not.toBeNull());
  void ask(question, answered);
  answer("other");
  expect(answered).toHaveBeenCalledExactlyOnceWith("other");
});

it("an answer to nothing does nothing", () => { answer("yes"); expect(openQuestion()).toBeNull(); });
