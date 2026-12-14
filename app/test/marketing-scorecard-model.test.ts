import assert from "node:assert/strict";
import test from "node:test";
import { attributionSourceLabel, channelBlocks } from "../src/ui/marketing-scorecard-model.ts";

const mine = "account-mine";
const theirs = "account-theirs";
const ranked = (
  platform: string,
  count: number,
  account = (index: number): string | undefined => (index % 2 ? theirs : mine),
) =>
  Array.from({ length: count }, (_, index) => ({
    post_id: `${platform}-${index + 1}`,
    social_account_id: account(index),
    rate: 0.1 - index / 100,
  }));
const channel = (platform: string, posts: ReturnType<typeof ranked>) => ({
  platform,
  median_rate: 0.05,
  mature_posts: posts.length,
  impressions: posts.length * 1000,
  posts,
});
const postIds = (blocks: { posts: { post_id: string }[] }[]) =>
  blocks.map(({ posts }) => posts.map(({ post_id }) => post_id));

test("each channel keeps its own posts, busiest channel first, and never borrows another channel's", () => {
  const blocks = channelBlocks([channel("x", ranked("x", 2)), channel("linkedin", ranked("linkedin", 3))], null);
  assert.deepEqual(
    blocks.map(({ platform }) => platform),
    ["linkedin", "x"],
  );
  assert.deepEqual(postIds(blocks), [
    ["linkedin-1", "linkedin-2", "linkedin-3"],
    ["x-1", "x-2"],
  ]);
  for (const block of blocks) assert.ok(block.posts.every(({ post_id }) => post_id.startsWith(`${block.platform}-`)));
});

test("a channel shows its best three and its weakest post, and four or fewer posts once each", () => {
  const blocks = channelBlocks(
    [channel("linkedin", ranked("linkedin", 7)), channel("facebook", ranked("facebook", 4))],
    null,
  );
  assert.deepEqual(postIds(blocks), [
    ["linkedin-1", "linkedin-2", "linkedin-3", "linkedin-7"],
    ["facebook-1", "facebook-2", "facebook-3", "facebook-4"],
  ]);
});

test("Mine keeps the partner's posts and the team-wide counts, and marks a channel with none of them", () => {
  const blocks = channelBlocks(
    [
      channel("linkedin", ranked("linkedin", 9)),
      channel(
        "instagram",
        ranked("instagram", 2, () => theirs),
      ),
    ],
    new Set([mine]),
  );
  assert.deepEqual(postIds(blocks), [["linkedin-1", "linkedin-3", "linkedin-5", "linkedin-9"], []]);
  assert.deepEqual(
    blocks.map(({ mature_posts, impressions, noneMine }) => ({ mature_posts, impressions, noneMine })),
    [
      { mature_posts: 9, impressions: 9000, noneMine: false },
      { mature_posts: 2, impressions: 2000, noneMine: true },
    ],
  );
});

test("a post served without an account never counts as the partner's", () => {
  const posts = ranked("linkedin", 1, () => undefined);
  const [filtered] = channelBlocks([channel("linkedin", posts)], new Set([mine]));
  assert.deepEqual(filtered?.posts, []);
  assert.equal(filtered?.noneMine, true);
  assert.equal(channelBlocks([channel("linkedin", posts)], null)[0]?.noneMine, false);
});

test("unknown and disputed origins stay visible beside the observed channel", () => {
  assert.equal(
    attributionSourceLabel({ origin: "unknown", channel: "facebook", ad_name: null, campaign_id: null }),
    "Facebook · Unknown origin",
  );
  assert.equal(
    attributionSourceLabel({ origin: "disputed", channel: null, ad_name: null, campaign_id: null }),
    "Disputed origin",
  );
});
