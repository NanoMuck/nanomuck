import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { forgetFile, rememberedProject, rememberProject } from "../ide/lastProject";
import { unsavedText, type UnsavedText } from "../ide/unsavedCopy";
import { Button } from "../ui";
import { useCopy } from "./CopyCommand";
import "./app-error.css";

// A name can hold spaces and apostrophes, so everything up to the next separator goes.
const HOME = /((?:[a-z]:|\/mnt\/[a-z])?(?:[\\/]|%2f|%5c)+(?:users|home|documents and settings)(?:[\\/]|%2f|%5c)+)(?:(?!%2f|%5c)[^\\/\r\n"<>|:*?])*/gi;

/** The details a person may paste into a message: what failed and where in the program, without the name of their home folder. */
export function errorDetails(error: unknown, where: string): string {
  const what = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error);
  const message = error instanceof Error && !what.includes(error.message) ? `${error.name}: ${error.message}\n` : "";
  return `NanoMuck ${__APP_VERSION__} (${__APP_REVISION__})\n${message}${what}\n${where.trim()}`.replace(HOME, "$1<name>").trim();
}

interface Fault { failed: { error: unknown; unsaved: UnsavedText | null } | null; where: string }

/**
 * What the window shows when drawing it failed: without this, React takes everything down and leaves an empty window. It stands
 * alone (no state, service or context of the app), shows the unsaved text it can still reach, and does nothing by itself.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode; reload?: () => void }, Fault> {
  state: Fault = { failed: null, where: "" };
  static getDerivedStateFromError(error: unknown) { return { failed: { error, unsaved: unsavedText() } }; }
  componentDidCatch(_error: unknown, info: ErrorInfo) { this.setState({ where: info.componentStack ?? "" }); }
  render() {
    const { failed, where } = this.state;
    if (!failed) return this.props.children;
    return <Stopped unsaved={failed.unsaved} details={errorDetails(failed.error, where)} reload={this.props.reload ?? (() => window.location.reload())} />;
  }
}

function Stopped({ unsaved, details, reload }: { unsaved: UnsavedText | null; details: string; reload: () => void }) {
  const text = useCopy();
  const report = useCopy();
  const failed = text.state === "failed" || report.state === "failed";
  const [remembered] = useState(rememberedProject); // a reload opens it again, and with it whatever in it cannot be drawn
  return <main className="app-error">
    <div role="alert">
      <h1>Something in this window stopped working.</h1>
      <p>Files you saved are not affected, and runs go on in the background service.</p>
    </div>
    {unsaved && <section>
      <p id="app-error-unsaved">Your unsaved changes to <code>{unsaved.path}</code> are below. Copy them before you reload.</p>
      <textarea readOnly value={unsaved.text} aria-labelledby="app-error-unsaved" spellCheck={false} />
      <Button variant="primary" onClick={() => void text.copy(unsaved.text)}>{text.state === "copied" ? "Copied" : "Copy"}</Button>
    </section>}
    {remembered && <p>If this comes back after a reload, open NanoMuck without the project. The project stays as it is.</p>}
    <div className="app-error-actions">
      <Button variant={unsaved ? "secondary" : "primary"} onClick={reload}>Reload the window</Button>
      {remembered && <Button onClick={() => { rememberProject(null); forgetFile(remembered); reload(); }}>Open without this project</Button>}
      <Button onClick={() => void report.copy(details)}>{report.state === "copied" ? "Copied" : "Copy the error details"}</Button>
    </div>
    {failed && <p role="status">The clipboard is not available here: select the text and copy it with Ctrl+C.</p>}
    {report.state === "failed" && <pre tabIndex={0}>{details}</pre>}
  </main>;
}
