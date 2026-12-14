import type { MarketingAttributionSource } from "../../../shared/marketing-attribution.ts";
import { platformLabels } from "./marketing-ads-model.ts";

const originLabels = {
  tracked: "Tracked source",
  self_reported: "Self-reported source",
  recorded: "Recorded source",
  referral: "Referral",
  unknown: "Unknown origin",
  disputed: "Disputed origin",
} satisfies Record<MarketingAttributionSource["origin"], string>;

export function attributionSourceLabel({
  origin,
  channel,
  ad_name,
  campaign_id,
}: Pick<MarketingAttributionSource, "origin" | "channel" | "ad_name" | "campaign_id">) {
  const platform = channel === "meta_ads" ? "Meta ads" : channel && (platformLabels[channel] ?? channel);
  return [platform, ad_name, campaign_id && `Campaign ${campaign_id}`, originLabels[origin]]
    .filter(Boolean)
    .join(" · ");
}

type RankedPost = { social_account_id?: string | undefined };
type ChannelRanking<P extends RankedPost> = { mature_posts: number; posts: P[] };

/** The best three and the weakest post of one channel, already ordered by the Engine. */
function topAndBottom<P>(posts: P[]) {
  return posts.length <= 4 ? posts : [...posts.slice(0, 3), ...posts.slice(-1)];
}

/**
 * One block per channel, busiest first. A partner filter narrows each channel's posts but keeps its
 * team-wide counts and median; posts are never compared across channels.
 */
export function channelBlocks<P extends RankedPost, C extends ChannelRanking<P>>(
  rankings: C[],
  accountIds: ReadonlySet<string> | null,
): (C & { noneMine: boolean })[] {
  return [...rankings]
    .sort((a, b) => b.mature_posts - a.mature_posts)
    .map((channel) => {
      const posts = accountIds
        ? channel.posts.filter(({ social_account_id }) => social_account_id && accountIds.has(social_account_id))
        : channel.posts;
      return { ...channel, posts: topAndBottom(posts), noneMine: accountIds !== null && posts.length === 0 };
    });
}
