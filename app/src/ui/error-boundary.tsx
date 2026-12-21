import { Component, isValidElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { reportBoundaryFailure } from "./failure-report.ts";

type PartnerErrorBoundaryProps = {
  area: string;
  children?: ReactNode;
  onReload?: (() => void) | undefined;
};

type PartnerErrorBoundaryState = {
  failed: boolean;
};

export class PartnerErrorBoundary extends Component<PartnerErrorBoundaryProps, PartnerErrorBoundaryState> {
  override state: PartnerErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): PartnerErrorBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    const route = typeof location === "object" && typeof location.pathname === "string" ? location.pathname : undefined;
    reportBoundaryFailure(this.props.area, error, route);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="state-block" data-state="refused" role="alert">
        <p>Something went wrong loading this section.</p>
        <div>
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => (this.props.onReload ? this.props.onReload() : window.location.reload())}
          >
            Reload
          </button>
        </div>
      </section>
    );
  }
}

export function createBoundedRoot(container: Parameters<typeof createRoot>[0], area: string): Root {
  const root = createRoot(container);
  return {
    render(children: ReactNode) {
      const key = isValidElement(children) && children.key !== null ? children.key : undefined;
      root.render(
        <PartnerErrorBoundary key={key} area={area}>
          {children}
        </PartnerErrorBoundary>,
      );
    },
    unmount() {
      root.unmount();
    },
  };
}
