type TextDraft = {
  read(): string;
  write(text: string, options: { evictOnFailure: boolean }): void;
};

// Use the same session boundary as the page that mounted this editor.
const { privateSession }: { privateSession: () => { textDraft(...scope: string[]): TextDraft } | null } = await import(
  new URL("./ui-private-session.generated.js", import.meta.url).href
);

export function privateEditorDraft(...scope: string[]) {
  const draft = privateSession()?.textDraft(...scope);
  return {
    read: () => draft?.read() ?? "",
    write: (text: string) => draft?.write(text, { evictOnFailure: true }),
  };
}
