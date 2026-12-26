"use client";

import { Component, type ReactNode } from "react";
import { State } from "./shared";

type Props = {
  resetKey: string;
  children: ReactNode;
};

type BoundaryState = {
  failedKey: string | null;
};

export class ConsoleErrorBoundary extends Component<Props, BoundaryState> {
  state: BoundaryState = { failedKey: null };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failedKey: "__pending__" };
  }

  componentDidCatch() {
    this.setState({ failedKey: this.props.resetKey });
  }

  render() {
    if (this.state.failedKey !== null && (this.state.failedKey === "__pending__" || this.state.failedKey === this.props.resetKey)) {
      return (
        <State
          error="This view encountered an unexpected display error."
          retry={() => this.setState({ failedKey: null })}
        />
      );
    }
    return this.props.children;
  }
}
