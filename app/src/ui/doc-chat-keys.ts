import { useEffectEvent, useLayoutEffect, useState } from "react";
import { isShellKey, shellSequenceWatcher } from "./keyboard-shortcuts.ts";

type PageKeys = {
  composer: () => HTMLTextAreaElement | null;
  onFind(): boolean;
  onNewChat(): void;
  onToggleChats(): void;
  onPaste(text: string, files: File[]): void;
};

const mac = () => /Mac|iPhone|iPad/.test(navigator.platform);
// Typing or pasting here belongs to that control, never to the composer.
const owned = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), a[href], button, summary';

export const shortcutLabel = (key: string, shift = false) =>
  mac() ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
export const shortcutKeys = (key: string, shift = false) =>
  `${mac() ? "Meta" : "Control"}+${shift ? "Shift+" : ""}${key}`;

function commandChord(event: KeyboardEvent, key: string, shift: boolean) {
  const command = mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return command && !event.altKey && event.shiftKey === shift && event.key.toLowerCase() === key;
}

function pageOwnsInput(target: EventTarget | null) {
  return !document.querySelector("dialog[open]") && !(target instanceof Element && target.closest(owned));
}

function startsTyping(event: KeyboardEvent) {
  return (
    [...event.key].length === 1 &&
    event.key !== " " &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.isComposing &&
    !isShellKey(event.key) &&
    pageOwnsInput(event.target)
  );
}

function pageChord(event: KeyboardEvent, keys: PageKeys) {
  if (commandChord(event, "f", false)) return keys.onFind();
  if (commandChord(event, "o", true)) keys.onNewChat();
  else if (commandChord(event, "s", true)) keys.onToggleChats();
  else return false;
  return true;
}

function focusEnd(box: HTMLTextAreaElement) {
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

/** Ask Doc's page keys, and typing or pasting outside a field lands in the composer. */
export function useDocPageKeys(enabled: boolean, keys: PageKeys) {
  const [endsShellSequence] = useState(shellSequenceWatcher);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || document.querySelector("dialog[open]")) return;
    if (pageChord(event, keys)) {
      event.preventDefault();
      return;
    }
    // This listener runs before the shell's, so the key after its 'g' is left to the shell's sequence.
    if (endsShellSequence(event)) return;
    const box = keys.composer();
    // Focus moves before the key's default action, so the typed character lands in the composer.
    if (box && !box.disabled && !box.readOnly && startsTyping(event)) focusEnd(box);
  });
  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const box = keys.composer();
    const data = event.clipboardData;
    if (event.defaultPrevented || !box || box.disabled || box.readOnly || !data || !pageOwnsInput(event.target)) return;
    event.preventDefault();
    keys.onPaste(data.getData("text/plain"), [...data.files]);
  });
  // Attached before paint, so the keys work as soon as the page shows ready.
  useLayoutEffect(() => {
    if (!enabled) return;
    const listeners = new AbortController();
    document.addEventListener("keydown", onKeyDown, { signal: listeners.signal });
    document.addEventListener("paste", onPaste, { signal: listeners.signal });
    return () => listeners.abort();
  }, [enabled]);
}
