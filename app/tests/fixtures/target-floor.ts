// The v2 spec's target-size probe: 24px with a mouse (WCAG 2.5.8) and a 44px touch hit area; the harness gives phone-wide viewports a touch screen.
export const targetFloor = (width: number) => (width > 760 ? 24 : 44);
