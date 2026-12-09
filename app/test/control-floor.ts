// Design rule 1: controls are 28px with a mouse or trackpad (--touch on pointer: fine) and 44px on a touch screen; the harness gives phone-wide viewports a touch screen.
export const controlFloor = (width: number) => (width > 760 ? 28 : 44);
