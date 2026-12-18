export type HomeCallFollowup =
  | {
      kind: "email_draft";
      candidateId: string;
      sessionId: string;
      dealId: string;
      dealName: string;
      contactName?: string;
      createdAt: string;
      subject: string;
      recipientRef: string;
      evidence: string;
      sourceCallStartedAt?: string;
      sourceCallLabelKey?: string;
    }
  | {
      kind: "assigned_action";
      candidateId: string;
      sessionId: string;
      dealId: string;
      dealName: string;
      contactName?: string;
      createdAt: string;
      owner: string;
      description: string;
      dueOn: string | null;
      evidence: string;
      sourceCallStartedAt?: string;
      sourceCallLabelKey?: string;
    };

export declare function readHomeCallFollowups(
  client: { getPostCallFollowups(options?: { signal?: AbortSignal }): Promise<unknown> },
  options?: { signal?: AbortSignal },
): Promise<HomeCallFollowup[]>;
