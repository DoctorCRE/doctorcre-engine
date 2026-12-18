import { showToast } from "../js/toast.ts";

export function toast(message: string, undo?: () => void): void {
  showToast(message, { onUndo: undo ?? null });
}
