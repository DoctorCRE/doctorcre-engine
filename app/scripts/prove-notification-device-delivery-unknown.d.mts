export type NotificationFeed = { notifications: { id: string; delivery?: { state: unknown }[] | null }[] };
export type NotificationModel = {
  notificationCards(
    payload: NotificationFeed,
  ): { id: string; read: boolean; quietSuppressed: boolean; delivery: { phrase: string }[] }[];
  validFeedPayload(payload: unknown): boolean;
  deliveryPhrases(delivery: unknown): { phrase: string }[];
  acknowledgeArgs(id: string): { args?: { notification_id: string } };
};
type Observation = { assertions: string[] };

export function observeDelivery(model: NotificationModel): Observation;
export function observeOnPage(
  page: { evaluate(observer: (url: string) => Promise<Observation>, argument: string): Promise<Observation> },
  assetUrl: string,
): Promise<Observation>;
