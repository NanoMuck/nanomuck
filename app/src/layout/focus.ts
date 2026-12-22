/**
 * Focus for a panel whose content may not be there yet. The dock mounts that content as a React portal, so on a loaded machine
 * it can arrive several frames after the panel was opened; until then the focus sits on `body` and the panel's keys (Esc restores
 * an Expanded viewer) do not reach the workspace.
 */

/** How many frames a late panel content is waited for: about a second at 60 frames a second, longer when frames are slow. */
export const FOCUS_FRAMES = 60;

/**
 * An open modal dialog holds the focus and the element is outside it. A panel is never focused out from under a dialog: a late frame
 * would take the keys from the command palette typed ahead of the last command, and its Enter would no longer run anything.
 */
const underDialog = (element: Element): boolean => {
  const dialog = document.activeElement?.closest('[aria-modal="true"]');
  return Boolean(dialog && !dialog.contains(element));
};

/**
 * Returns the requester. A request focuses what `find` returns now and on the next frame, unless something in it has the focus: the
 * command palette runs its command a frame after it has closed, and a person may be in the text by then. After that it goes on, frame
 * by frame, only while the content has not taken the focus and nothing else has taken it either. A newer request ends the older one.
 * Nothing is focused while an open dialog holds the focus.
 */
export function createFocusRequester(nextFrame: (callback: () => void) => void = callback => { window.requestAnimationFrame(callback); }) {
  let latest = 0;
  return (find: () => HTMLElement | SVGElement | undefined): void => {
    const request = ++latest;
    const from = document.activeElement;
    const attempt = (frame: number) => {
      if (request !== latest) return;
      const now = document.activeElement;
      if (frame > 1 && now !== from && now !== document.body && now !== null) return;
      const element = find();
      if (element && !element.contains(now) && !underDialog(element)) element.focus({ preventScroll: true });
      if (frame > 0 && element?.contains(document.activeElement)) return;
      if (frame < FOCUS_FRAMES) nextFrame(() => attempt(frame + 1));
    };
    attempt(0);
  };
}
