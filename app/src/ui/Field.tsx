import { CircleAlert } from "lucide-react";
import { createContext, useContext, useId, type ComponentPropsWithRef, type ReactNode } from "react";
import { Popover } from "./Popover";
import { cx, joinIds } from "./util";
import "./ui.css";

/** What a control inside a Field needs to be labelled, described and flagged. */
export type FieldControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
  disabled?: boolean;
};

const FieldContext = createContext<FieldControlProps | null>(null);

/** The label, description and error wiring of the surrounding Field (nothing outside a Field). */
export const useFieldControl = (): Partial<FieldControlProps> => useContext(FieldContext) ?? {};

export type FieldProps = {
  label: string;
  /** The (i) explanation, at most 40 words (see Popover). */
  info?: ReactNode;
  /** Shows the documentation page about the field, from the (i) (see Popover). */
  onDocs?: () => void;
  /** Text inside the control after the value: "ns", "MHz", "%". It is part of the control's description. */
  unit?: ReactNode;
  /** One sentence: what is wrong and what to do. It sets the danger state and is announced politely. */
  error?: string;
  required?: boolean;
  disabled?: boolean;
  /** Spans every column of a FieldGroup. */
  wide?: boolean;
  className?: string;
  /** An Input or Select, or a function that receives the wiring for a custom control. */
  children: ReactNode | ((control: FieldControlProps) => ReactNode);
};

/**
 * A labelled control: the label is above, with an optional (i) popover; the control is one 28 px box with the unit
 * inside; an error shows a danger border, an icon and one sentence that the control references (aria-describedby).
 */
export function Field({ label, info, onDocs, unit, error, required, disabled, wide, className, children }: FieldProps) {
  const base = useId();
  const id = `${base}-control`;
  const unitId = `${base}-unit`;
  const errorId = `${base}-error`;
  const control: FieldControlProps = {
    id,
    "aria-describedby": joinIds(unit != null && unitId, error && errorId),
    "aria-invalid": error ? true : undefined,
    "aria-required": required ? true : undefined,
    disabled: disabled || undefined,
  };
  return <FieldContext.Provider value={control}>
    <div className={cx("ui-field", className)} data-invalid={error ? "" : undefined} data-disabled={disabled ? "" : undefined} data-wide={wide ? "" : undefined}>
      <div className="ui-field-head">
        <label className="ui-field-label" htmlFor={id}>{label}{required && <span className="ui-field-required" aria-hidden="true"> *</span>}</label>
        {info != null && <Popover label={`About ${label}`} onDocs={onDocs}>{info}</Popover>}
      </div>
      <div className="ui-field-control">
        {typeof children === "function" ? children(control) : children}
        {unit != null && <span id={unitId} className="ui-field-unit">{unit}</span>}
      </div>
      <div className="ui-field-msg" aria-live="polite">
        {error && <p id={errorId} className="ui-field-error"><CircleAlert size={14} aria-hidden="true" /><span>{error}</span></p>}
      </div>
    </div>
  </FieldContext.Provider>;
}

/** The line in which a form says the problem of its fields itself (`note={false}`): under a table, or above the button that it blocks. */
export function ProblemLine({ text }: { text: string | null }) {
  return <p className="ui-problem" aria-live="polite">{text && <span className="ui-field-error"><CircleAlert size={14} aria-hidden="true" /><span>{text}</span></span>}</p>;
}

/** A text input for a Field. */
export function Input(props: ComponentPropsWithRef<"input">) {
  const control = useFieldControl();
  return <input {...control} {...props} aria-describedby={joinIds(control["aria-describedby"], props["aria-describedby"])} className={cx("ui-input", props.className)} />;
}

/** A native select for a Field. */
export function Select(props: ComponentPropsWithRef<"select">) {
  const control = useFieldControl();
  return <select {...control} {...props} aria-describedby={joinIds(control["aria-describedby"], props["aria-describedby"])} className={cx("ui-input", props.className)} />;
}

/** Fields in two columns that stack into one when the container is narrower than 480 px, so nothing truncates. */
export function FieldGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("ui-form", className)}><div className="ui-form-grid">{children}</div></div>;
}
