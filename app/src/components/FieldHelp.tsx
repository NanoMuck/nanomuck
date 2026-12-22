import type { ReactNode } from "react";
import { FIELD_HELP } from "../ide/fieldHelp";
import { Popover } from "../ui";
import "./field-help.css";

const sentences: Record<string, readonly [string, string] | undefined> = FIELD_HELP;

/** The (i) alone, for a table heading or a row that has no label of its own. Nothing is shown for a field without a sentence. */
export function HelpMark({ id, name, text }: { id?: string; name?: string; text?: string }) {
  const [caption, sentence] = [name ?? (id && sentences[id]?.[0]), text ?? (id && sentences[id]?.[1])];
  return caption && sentence ? <Popover label={`About ${caption}`} className="field-help-mark" nameAsText>{sentence}</Popover> : null;
}

/**
 * A field and its (i). The (i) stands beside the label and not in it: inside, it would become part of the name of the field.
 * By default it sits at the right end of the caption line. `row` puts it after a label of one line (a tick box), `fill` after a
 * label that takes the whole line.
 */
export function Help({ id, name, text, row, fill, className, children }: {
  id?: string; name?: string; text?: string; row?: boolean; fill?: boolean; className?: string; children: ReactNode;
}) {
  return <div className={`field-help${className ? ` ${className}` : ""}`} data-place={fill ? "fill" : row ? "row" : undefined}>{children}<HelpMark id={id} name={name} text={text} /></div>;
}
