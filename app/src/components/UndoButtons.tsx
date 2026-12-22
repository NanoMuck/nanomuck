import { Redo2, Undo2 } from "lucide-react";
import { useRef, type ReactNode } from "react";
import type { TextHistory } from "../ide/textHistory";
import { useGreyFocus } from "../ui/greyFocus";

/** Undo and Redo of an editor. `word` draws the word as the other buttons of the row do; without `sign` there is only the word. */
export function UndoButtons({ history, sign = true, word = text => text, blocked = false }: { history: TextHistory; sign?: boolean; word?: (text: string) => ReactNode; blocked?: boolean }) {
  const back = useRef<HTMLButtonElement>(null), forward = useRef<HTMLButtonElement>(null);
  useGreyFocus(button => button === back.current ? forward.current : button === forward.current ? back.current : null);
  return <>
    <button type="button" ref={back} title="Undo (Ctrl+Z)" disabled={blocked || !history.canUndo} onClick={history.undo}>{sign && <Undo2 />}{word("Undo")}</button>
    <button type="button" ref={forward} title="Redo (Ctrl+Y)" disabled={blocked || !history.canRedo} onClick={history.redo}>{sign && <Redo2 />}{word("Redo")}</button>
  </>;
}
