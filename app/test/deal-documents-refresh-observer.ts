export type ListDocuments = (
  args: { deal_id: string; limit: number; cursor?: string },
  options: { signal: AbortSignal },
) => Promise<unknown>;
export type MountDealDocuments = (
  element: Element,
  options: { dealId: string; client: { listDealDocuments: ListDocuments } },
) => { dispose(): void; refresh(): Promise<void> };

type Recordings = typeof import("./fixtures/deal-documents-refresh-retention/recordings.json");
type Pending = Pick<PromiseWithResolvers<unknown>, "resolve" | "reject"> & { signal: AbortSignal };
export async function observeRefreshRetention({
  assetUrl,
  recordings,
  failure = "network",
  replacement = "nonempty",
}: {
  assetUrl: string;
  recordings: Recordings;
  failure?: string;
  replacement?: string;
}) {
  const { mountDealDocuments }: { mountDealDocuments: MountDealDocuments } = await import(assetUrl);
  const target = document.createElement("main");
  document.body.replaceChildren(target);
  const pending: Pending[] = [],
    requests: Parameters<ListDocuments>[0][] = [];
  // Each simulated delivery consumes one request issued by the preceding UI action.
  const take = () => pending.shift() as Pending;
  const panel = mountDealDocuments(target, {
    dealId: "11111111-1111-4111-8111-111111111111",
    client: {
      listDealDocuments(args, { signal }) {
        requests.push(args);
        return new Promise((resolve, reject) => pending.push({ resolve, reject, signal }));
      },
    },
  });
  const response = (name: keyof Recordings) => structuredClone(recordings[name].response);
  const names = (name: keyof Recordings) =>
    response(name)
      .documents.map((row) => row.display_name)
      .join();
  const oldNames = [names("initial"), names("second")].join();
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rows = () =>
    [...target.querySelectorAll("[data-document-id]")].map((node) => node.querySelector("h3")?.textContent);
  const click = (name: string) => {
    const button = [...target.querySelectorAll("button")].find((node) => node.textContent === name);
    if (!button) throw Error(`Missing ${name}`);
    button.click();
  };
  const check = (condition: boolean, message: string) => {
    if (!condition) throw Error(message);
  };
  const deliver = (name: keyof Recordings) => {
    const { request: expectedRequest } = recordings[name];
    check(
      JSON.stringify(requests.at(-1)) === JSON.stringify(expectedRequest),
      `recorded ${name} request matches production call`,
    );
    take().resolve(response(name));
  };
  try {
    deliver("initial");
    await settle();
    check(rows().join() === names("initial"), "initial metadata validated");
    target.querySelector("summary")?.click();
    check(target.querySelector("details")?.open === true, "identity disclosure");
    click("Load more documents");
    deliver("second");
    await settle();
    click("Refresh documents");
    await settle();
    check(rows().join() === oldNames, "pending refresh retains last successful read");
    check(target.textContent.includes("Last successful read"), "pending stale notice");
    if (failure === "malformed") take().resolve({ ...response("empty"), schema_version: "wrong" });
    else
      take().reject(Object.assign(Error("Synthetic outage"), failure === "network" ? {} : { status: Number(failure) }));
    await settle();
    if (["401", "403"].includes(failure)) {
      check(rows().length === 0 && target.textContent.includes("Session expired"), "authorization clears metadata");
      return { authorizationCleared: true };
    }
    check(
      rows().join() === oldNames && target.textContent.includes("Last successful read"),
      "failed refresh retains stale metadata",
    );
    click("Retry documents");
    await settle();
    check(requests.at(-1)?.cursor === undefined && requests.length > 0, "refresh retry starts at null");
    check(rows().length === 100, "retry retains display");
    if (replacement === "dispose" || replacement === "invalidate") {
      const held = take();
      let nextPanel: ReturnType<MountDealDocuments> | undefined;
      if (replacement === "dispose") {
        panel.dispose();
        nextPanel = mountDealDocuments(target, {
          dealId: "22222222-2222-4222-8222-222222222222",
          client: {
            async listDealDocuments() {
              return response("empty");
            },
          },
        });
      } else window.dispatchEvent(new Event("doctorcre-session-invalidated"));
      check(held.signal.aborted, "pending refresh aborted");
      held.resolve(response("late"));
      await settle();
      check(rows().length === 0, "late result cannot restore metadata");
      nextPanel?.dispose();
    } else {
      deliver(replacement === "empty" ? "empty" : "replacement");
      await settle();
      check(
        rows().join() === (replacement === "empty" ? "" : names("replacement")),
        "replacement is atomic, permits repeated old ID and cursor",
      );
      check(!target.textContent.includes("Last successful read"), "successful refresh removes stale notice");
      if (replacement === "empty")
        check(target.textContent.includes("No documents filed"), "empty success clears listing");
      else {
        click("Load more documents");
        take().reject(Error("Synthetic page outage"));
        await settle();
        click("Retry documents");
        check(
          requests.at(-1)?.cursor === recordings.replacement.response.next_cursor,
          "failed load more retries same cursor",
        );
        check(rows().join() === names("replacement"), "failed load more retains rows");
        deliver("next");
        await settle();
        check(rows().join() === [names("replacement"), names("next")].join(), "load more appends new scan only");
      }
    }
    return { retained: true, retryCursor: null, replacement, requestCount: requests.length };
  } finally {
    panel.dispose();
  }
}
