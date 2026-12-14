export type HomeView = "desk" | "memo";

type Device = { localStorage: Pick<Storage, "getItem" | "setItem"> };
const key = "doctorcre.home.view";

export function readHomeView(device: Device = window): HomeView {
  try {
    return device.localStorage.getItem(key) === "memo" ? "memo" : "desk";
  } catch {
    return "desk";
  }
}

export function saveHomeView(view: HomeView, device: Device = window): void {
  try {
    device.localStorage.setItem(key, view);
  } catch {
    // When storage is unavailable, the current visit keeps the choice in React state.
  }
}
