import { useQuery } from "@tanstack/react-query";
import { dealContext } from "./deal-tiles";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

async function readDeals(signal: AbortSignal) {
  const [{ createClient }, ...rules] = await Promise.all(
    ["./client.js", "./deal-review-model.js", "./pipeline-model.js"].map(sibling),
  );
  const client = await createClient("live", { docContext: false });
  const board: unknown = await client.getBoard({ workspace: "team", signal });
  return dealContext(board, Object.assign({}, ...rules));
}

export function useHomeDealContext(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ["home-deals"],
    queryFn: ({ signal }) => readDeals(signal),
  });
}
