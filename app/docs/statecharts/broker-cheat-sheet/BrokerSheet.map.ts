export const regions = ["sync", "access", "history"];
const labels: Record<string, string> = {
  TypeNotes: "type notes",
  PauseOrSaveNow: "pause or save now",
  SaveConfirmed: "save confirmed",
  NewerRevisionFound: "newer revision found",
  ReviewCurrentAndKeepDraft: "review current and keep draft",
  ResponseLost: "response lost",
  CheckOutcome: "check outcome",
  Regenerate: "regenerate",
  CurrentFactsReceived: "current facts received",
  FactsUnavailableResumesAutosave: "facts unavailable resumes autosave",
  ReadRevisions: "read revisions",
  SessionRevoked: "session revoked",
  RevisionsReceived: "revisions received",
  RevisionsUnavailable: "revisions unavailable",
};

export const readerActions: string[] = [];
export const state = (value: Record<string, string>) => regions.map((region) => value[region]).join(" | ");
export const step = (action: string) => labels[action] ?? action;
