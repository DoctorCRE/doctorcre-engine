type Step = { id: string; change_id?: number | null | undefined };
type Draft = { read(): string; write(text: string): void };

export function mondayStepDraft(draft: Draft, step: Step | null) {
  const prefix = `${JSON.stringify([step?.id ?? null, step?.change_id ?? null])}\n`;
  return {
    read() {
      const text = draft.read();
      if (text.startsWith(prefix)) return text.slice(prefix.length);
      if (text) draft.write("");
      return null;
    },
    write(text: string) {
      draft.write(prefix + text);
    },
  };
}
