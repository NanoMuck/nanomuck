// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Answer } from "./Answer";
import { mount } from "./testing";

const shown = vi.fn();
beforeEach(() => { Element.prototype.scrollIntoView = shown; });
afterEach(() => { shown.mockClear(); delete (Element.prototype as Partial<Element>).scrollIntoView; });

const page = (text: string | null, still = false) => <><button>Save</button><input aria-label="Name" /><Answer tone="error" text={text} still={still}>{text} <button>Reload</button></Answer></>;
const box = () => document.querySelector<HTMLElement>("[role=alert]");

it("a new answer comes into view and takes the focus, also when the same one comes again", async () => {
  const { host, rerender } = await mount(page(null));
  expect(box()).toBeNull();
  host.querySelector("button")!.focus();
  await rerender(page("No room"));
  expect(box()!.textContent).toBe("No room Reload");
  expect(document.activeElement).toBe(box());
  expect(shown).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  host.querySelector("button")!.focus();
  await rerender(page("No room")); // drawn again, but nothing new was said
  expect(document.activeElement).toBe(host.querySelector("button"));
  await rerender(page(null));
  await rerender(page("No room"));
  expect(document.activeElement).toBe(box());
});

it("an answer that was there when the page opened stays quiet", async () => {
  await mount(page("Saved before"));
  expect(box()!.textContent).toContain("Saved before");
  expect(document.activeElement).toBe(document.body);
  expect(shown).not.toHaveBeenCalled();
});

it("takes nothing away from a person who is typing, and moves nothing for a message that no press asked for", async () => {
  const { host, rerender } = await mount(page(null));
  host.querySelector("input")!.focus();
  await rerender(page("Late answer"));
  expect(document.activeElement).toBe(host.querySelector("input"));
  host.querySelector("button")!.focus();
  await rerender(page("The text is broken", true));
  expect(document.activeElement).toBe(host.querySelector("button"));
  expect(shown).not.toHaveBeenCalled();
});

it("takes nothing away from a person who types into the code editor, whose field is no input", async () => {
  // Monaco types into a div of its own; a click into the text can come before the answer does.
  const editor = (text: string | null) => <><div className="monaco-editor"><div className="native-edit-context" role="textbox" tabIndex={0} /></div><div role="textbox" tabIndex={0} />{page(text)}</>;
  const { host, rerender } = await mount(editor(null));
  for (const field of host.querySelectorAll<HTMLElement>("[role=textbox]")) {
    field.focus();
    await rerender(editor("Late answer"));
    expect(document.activeElement).toBe(field);
    await rerender(editor(null));
  }
  expect(shown).not.toHaveBeenCalled();
});

it("says good news as a status", async () => {
  await mount(<Answer tone="done" text="Saved" />);
  expect(document.querySelector("[role=status]")!.textContent).toBe("Saved");
});
