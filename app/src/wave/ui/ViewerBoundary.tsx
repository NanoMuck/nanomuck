/**
 * A viewer that fails to draw must not take the app with it: React unmounts the whole root on an error nothing catches, and
 * the unsaved text of the editors goes with it. The boundary keeps the failure inside the document that has it and offers to
 * start that viewer again.
 */
import { Component, type ReactNode } from "react";
import { ACTION_LABELS, S } from "./strings";

interface Props {
  /** What the viewer shows: another file starts afresh. */
  subject: string;
  onShowRaw?: (() => void) | undefined;
  children: ReactNode;
}

interface State { subject: string; failed: string | null }

export class ViewerBoundary extends Component<Props, State> {
  override state: State = { subject: this.props.subject, failed: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: error instanceof Error ? error.message : String(error) };
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.subject === state.subject ? null : { subject: props.subject, failed: null };
  }

  override render(): ReactNode {
    const { failed } = this.state;
    if (failed === null) return this.props.children;
    const { onShowRaw } = this.props;
    return (
      <section className="wave-root wave-doc" aria-label={S.document}>
        <div className="wave-body">
          <div className="wave-state" data-state="crashed" role="alert">
            <div className="wave-state-body">
              <p className="wave-state-title">{S.crash.title}</p>
              <p className="wave-state-line">{S.crash.line}</p>
              <p className="wave-state-line wave-mono">{failed.slice(0, 300)}</p>
              <div className="wave-state-actions">
                <button type="button" className="wave-button" data-action="reload-viewer" onClick={() => this.setState({ failed: null })}>{S.crash.reload}</button>
                {onShowRaw ? <button type="button" className="wave-button" data-action="raw" onClick={onShowRaw}>{ACTION_LABELS.raw}</button> : null}
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }
}
