export type CallModeController = {
  checkEligibility(): Promise<boolean>;
  handleClick(target: EventTarget | null): Promise<boolean> | boolean;
  stop(): void;
  refreshPostCall(): void;
  dispose?(): void;
  open(options?: {
    session?: string | undefined;
    signal?: AbortSignal | undefined;
    [key: string]: unknown;
  }): Promise<boolean>;
};

export declare function createCallMode(options: {
  root: Document;
  client: () => unknown;
  postCallClient: unknown;
  agendaDeals: () => { id: string; name?: string | undefined }[];
  scope: () => { workspace_kind: string };
  dealName: (id: string) => string | undefined;
  toast: (message: string) => void;
  onConfirmed: () => void;
}): CallModeController;
