import React from "react";

import * as styles from "./Loader.module.scss";
import QueryRetryContext from "./QueryRetryContext";

interface Props {
  children: React.ReactNode;
  // When any of these change, a currently-displayed error is cleared and the
  // children remount (so e.g. typing a new search term recovers instead of
  // staying stuck on the previous failure). react-error-boundary's pattern.
  resetKeys?: ReadonlyArray<unknown>;
  // Shown instead of the message and its retry button. Pass null around a
  // nicety the page should carry on without.
  fallback?: React.ReactNode;
}

interface State {
  error: Error | null;
  retryKey: number;
}

// Counts every failure the page has seen, across all boundaries: a boundary
// that mounts after one starts from a key no failed query was asked under.
let failureCount = 0;

function resetKeysChanged(
  a: ReadonlyArray<unknown> = [],
  b: ReadonlyArray<unknown> = [],
): boolean {
  return a.length !== b.length || a.some((value, i) => value !== b[i]);
}

// Catches errors thrown while rendering lazy-loaded Relay queries (a rejected
// `useLazyLoadQuery` re-throws after Suspense resolves) and renders an inline
// message instead of letting the throw unmount all of `<App>`.
class QueryErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, retryKey: failureCount };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch() {
    failureCount++;
  }

  componentDidUpdate(prevProps: Props) {
    if (
      this.state.error !== null &&
      resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.reset();
    }
  }

  private reset = () => this.setState({ error: null, retryKey: failureCount });

  render() {
    if (this.state.error !== null) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      return (
        <div className={styles.queryError}>
          <p>
            Couldn&apos;t load that. The karaoke service may be unreachable.
          </p>
          <button className={styles.retryButton} onClick={this.reset}>
            Try again
          </button>
        </div>
      );
    }
    return (
      <QueryRetryContext.Provider value={this.state.retryKey}>
        {this.props.children}
      </QueryRetryContext.Provider>
    );
  }
}

export default QueryErrorBoundary;
