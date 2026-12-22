// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { UndoButtons } from "../components/UndoButtons";
import { click, mount, press } from "../ui/testing";
import { useTextHistory, useVisualUndo, visualUndo, type TextHistory } from "./textHistory";

let history: TextHistory, text = "", jumps = 0, outside: (text: string, id?: string) => void, menu: boolean[] = [];
function Drawing({ id, source, onChange, front }: { id: string; source: string; onChange: (text: string) => void; front: boolean }) {
  history = useTextHistory({ id, text: source, onChange, onJump: () => { jumps += 1; }, front });
  return <div className="editor" onKeyDown={history.onKeyDown}><UndoButtons history={history} /><input aria-label="field" /><textarea aria-label="text" /><b tabIndex={0}>drawing</b></div>;
}
function Host({ shown = true, front = true }: { shown?: boolean; front?: boolean }) {
  const [file, setFile] = useState({ id: "a", text: "0" });
  text = file.text;
  outside = (next, id = file.id) => setFile({ id, text: next });
  menu.push(useVisualUndo());
  return shown ? <Drawing id={file.id} source={file.text} front={front} onChange={(next) => setFile({ ...file, text: next })} /> : <p>gone</p>;
}
const change = (next: string, step?: string) => act(async () => history.change(next, step));
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;
const drawing = () => document.querySelector("b")!;
beforeEach(() => { jumps = 0; menu = []; });

describe("the history of a drawing", () => {
  it("goes back and forward with the keys, and says how far it can go", async () => {
    await mount(<Host />);
    expect([button("Undo").disabled, button("Redo").disabled]).toEqual([true, true]);
    await change("1"); await change("2");
    await press(drawing(), "z", { ctrlKey: true });
    expect(text).toBe("1");
    expect([button("Undo").disabled, button("Redo").disabled]).toEqual([false, false]);
    await press(drawing(), "Z", { ctrlKey: true, shiftKey: true });
    expect(text).toBe("2");
    await press(drawing(), "z", { ctrlKey: true }); await press(drawing(), "z", { ctrlKey: true });
    expect(await press(drawing(), "z", { ctrlKey: true })).toBe(true); // nothing is left, and the key goes nowhere else
    expect(text).toBe("0");
    await press(drawing(), "y", { ctrlKey: true });
    expect(text).toBe("1");
    await change("other");
    expect(button("Redo").disabled).toBe(true);
    expect(jumps).toBe(5); // never for an own change
  });

  it("takes the changes of one step back at once, and a step that ends where it began is none", async () => {
    await mount(<Host />);
    await change("1", "drag:3"); await change("2", "drag:3");
    await act(async () => history.endStep());
    await change("3", "drag:3"); // the same part again is another drag
    await act(async () => history.undo());
    expect(text).toBe("2");
    await act(async () => history.undo());
    expect(text).toBe("0");
    await change("1", "drag:3"); await change("0", "drag:3");
    expect(button("Undo").disabled).toBe(true);
  });

  it("holds two changes of one moment", async () => {
    await mount(<Host />);
    await act(async () => { history.change("1"); expect(history.latest()).toBe("1"); history.change("2"); });
    expect(text).toBe("2");
    await act(async () => history.undo());
    expect(text).toBe("1");
  });

  it("is empty after a text that came from somewhere else: that text is never lost to an older one", async () => {
    await mount(<Host />);
    await change("1");
    await act(async () => outside("from the disk"));
    expect(button("Undo").disabled).toBe(true);
    await press(drawing(), "z", { ctrlKey: true });
    expect(text).toBe("from the disk");
    expect(jumps).toBe(1);
    await change("2");
    await act(async () => outside("2", "b")); // another file with the same text
    expect(button("Undo").disabled).toBe(true);
    await press(drawing(), "z", { ctrlKey: true });
    expect(text).toBe("2");
  });

  it("leaves the keys of a field to the field", async () => {
    await mount(<Host />);
    await change("1");
    for (const name of ["input", "textarea"]) expect(await press(document.querySelector(name)!, "z", { ctrlKey: true })).toBe(false);
    for (const init of [{}, { ctrlKey: true, altKey: true }]) expect(await press(drawing(), "z", init)).toBe(false); // AltGr is Ctrl and Alt
    expect(text).toBe("1");
  });

  it("tells no other listener about a key that it took", async () => {
    await mount(<Host />);
    const heard: string[] = [], listen = (event: KeyboardEvent) => heard.push(event.key);
    window.addEventListener("keydown", listen);
    await change("1");
    for (const key of ["z", "y"]) await press(drawing(), key, { ctrlKey: true });
    await press(drawing(), "s", { ctrlKey: true });
    window.removeEventListener("keydown", listen);
    expect(heard).toEqual(["s"]);
  });

  it("the focus stays in the editor when a button turns grey", async () => {
    await mount(<Host />);
    await change("1");
    await click(button("Undo"));
    expect(document.activeElement).toBe(button("Redo"));
    await click(button("Redo"));
    expect(document.activeElement).toBe(button("Undo"));
  });

  it("also in a browser, which takes the focus from a button as soon as it is grey", async () => {
    const set = Element.prototype.setAttribute;
    HTMLButtonElement.prototype.setAttribute = function (name: string, value: string) { if (name === "disabled") this.blur(); set.call(this, name, value); };
    try {
      await mount(<Host />);
      await change("1");
      await click(button("Undo"));
      expect(button("Undo").disabled).toBe(true);
      expect(document.activeElement).toBe(button("Redo"));
      await press(document.activeElement!, "y", { ctrlKey: true });
      expect(text).toBe("1");
      expect(document.activeElement).toBe(button("Undo"));
      await press(document.activeElement!, "z", { ctrlKey: true });
      expect(text).toBe("0");
    } finally { delete (HTMLButtonElement.prototype as Partial<HTMLButtonElement>).setAttribute; }
  });
});

describe("Undo of the menu", () => {
  it("goes to the drawing that is on the screen, and to none when it is gone", async () => {
    const { rerender } = await mount(<Host />);
    expect(menu.at(-1)).toBe(true);
    await change("1"); await change("2");
    await act(async () => visualUndo()!.undo());
    expect(text).toBe("1");
    await act(async () => visualUndo()!.redo());
    expect(text).toBe("2");
    await rerender(<Host front={false} />); // its Source view: the text editor has its own Undo
    expect([visualUndo(), menu.at(-1)]).toEqual([null, false]);
    await rerender(<Host />);
    expect(menu.at(-1)).toBe(true);
    await rerender(<Host shown={false} />);
    expect([visualUndo(), menu.at(-1)]).toEqual([null, false]);
  });
});
