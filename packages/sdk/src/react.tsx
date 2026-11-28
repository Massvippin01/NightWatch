"use client";

import React from "react";
import { extractErrorLocation } from "./redact.js";
import type { ParachuteEvent, ParachuteMode } from "./types.js";

export interface ReleaseBoundaryProps {
  flag: string;
  mode?: ParachuteMode;
  identity?: string;
  traits?: Record<string, string | number | boolean>;
  current: React.ReactNode;
  next: React.ReactNode;
  onEvent?: (event: ParachuteEvent) => void;
}

interface ReleaseBoundaryState {
  hasError: boolean;
}

/**
 * Error-boundary wrapper rendering `current` seamlessly when `next` throws during React render.
 * SPEC Bug Table Row 6: UI crash (React) -> Error boundary renders the old component (Yes, protected).
 */
export class ReleaseErrorBoundary extends React.Component<ReleaseBoundaryProps, ReleaseBoundaryState> {
  constructor(props: ReleaseBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ReleaseBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    try {
      this.props.onEvent?.({
        flag: this.props.flag,
        kind: "ui_crash_recovered",
        mode: this.props.mode ?? "live",
        identity: this.props.identity ?? "anonymous",
        traits: this.props.traits ?? {},
        reason: error?.message || "React render error in next component",
        errorMessage: error?.message || "React render error",
        location: extractErrorLocation(error),
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Never throw from error handler (G2)
    }
  }

  render(): React.ReactNode {
    const mode = this.props.mode ?? "live";
    if (mode === "off" || mode === "shadow" || this.state.hasError) {
      return this.props.current;
    }
    return this.props.next;
  }
}

export function Release(props: ReleaseBoundaryProps): React.ReactElement {
  return React.createElement(ReleaseErrorBoundary, props);
}
