import { showToast } from "../../../js/toast.js";

export function toast(message: string, undo?: () => void): void {
  showToast(message, { onUndo: undo ?? null });
}
