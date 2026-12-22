import { LoaderCircle } from "lucide-react";
import { useEffect, useId, type ComponentPropsWithRef, type MouseEvent, type ReactNode } from "react";
import { Tooltip } from "./Tooltip";
import { cx, joinIds, warnDev, wordCount } from "./util";
import "./ui.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
/** Control height in px: 28 is the default (--h-ctl), 36 the large one (--h-ctl-lg). */
export type ButtonSize = 28 | 36;

/**
 * A disabled button always says why: `disabled` and `disabledReason` come together or not at all. The reason is the
 * tooltip and the accessible description; the button stays focusable (aria-disabled) so a keyboard or screen-reader
 * user can find out why it does nothing.
 */
export type DisabledState = { disabled?: false; disabledReason?: undefined } | { disabled: true; disabledReason: string };

type Native = Omit<ComponentPropsWithRef<"button">, "disabled" | "children" | "aria-label">;
type Shared = Native & DisabledState & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Work in progress: shows a spinner, sets aria-busy and ignores clicks. */
  busy?: boolean;
};

/** A text button. The label is verb first and three words at most (a development warning says when it is longer). */
export type ButtonProps = Shared & { children: ReactNode; icon?: ReactNode };
/** An icon-only button: the label is required because it is the accessible name and the tooltip. */
export type IconButtonProps = Shared & { label: string; icon: ReactNode };

type BaseProps = Native & {
  variant: ButtonVariant; size: ButtonSize; busy?: boolean; disabled?: boolean; disabledReason?: string;
  iconOnly?: boolean; label?: string; icon?: ReactNode; children?: ReactNode;
};

function ButtonBase({ variant, size, busy, disabled, disabledReason, iconOnly, label, icon, children, className, type, onClick, "aria-describedby": describedByProp, ...rest }: BaseProps) {
  const reasonId = useId();
  const inactive = Boolean(disabled || busy);
  const reason = disabled ? disabledReason : undefined;
  useEffect(() => {
    if (iconOnly && !label?.trim()) warnDev("An icon-only button needs a label: it is the accessible name.");
    if (!iconOnly && typeof children === "string" && wordCount(children) > 3) warnDev(`The button label "${children}" has more than three words: start with the verb and cut the rest.`);
  }, [iconOnly, label, children]);
  return <>
    <Tooltip text={reason ?? (iconOnly ? label : undefined)}>
      <button {...rest} type={type ?? "button"} className={cx("ui-btn", iconOnly && "ui-btn--icon", className)} data-variant={variant} data-size={size}
        aria-label={iconOnly ? label : undefined} aria-disabled={inactive || undefined} aria-busy={busy || undefined}
        aria-describedby={joinIds(reason && reasonId, describedByProp)}
        onClick={(event: MouseEvent<HTMLButtonElement>) => { if (inactive) { event.preventDefault(); return; } onClick?.(event); }}>
        {busy ? <LoaderCircle className="ui-spin" size={16} aria-hidden="true" /> : icon}
        {!iconOnly && <span className="ui-btn-label">{children}</span>}
      </button>
    </Tooltip>
    {reason ? <span id={reasonId} className="ui-sr-only">{reason}</span> : null}
  </>;
}

export function Button({ variant = "secondary", size = 28, ...props }: ButtonProps) {
  return <ButtonBase variant={variant} size={size} {...props} />;
}

export function IconButton({ variant = "ghost", size = 28, label, icon, ...props }: IconButtonProps) {
  return <ButtonBase variant={variant} size={size} iconOnly label={label} icon={icon} {...props} />;
}
