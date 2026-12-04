import { Component, type ReactNode } from "react";
import { Button } from "@null/ui";

export class ErrorBoundary extends Component<{ children: ReactNode; area?: string }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page-error" role="alert">
        <h2>{this.props.area ?? "This section"} stopped working</h2>
        <p>{this.state.error.message}</p>
        <p className="muted">Your data is safe. Reload the section; if it keeps happening, check the Activity log.</p>
        <Button variant="primary" onClick={() => this.setState({ error: null })}>
          Reload section
        </Button>
      </div>
    );
  }
}
