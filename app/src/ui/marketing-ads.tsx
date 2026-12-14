import { type FormEvent, Fragment, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { BUSINESS_TIME_ZONE } from "../../js/business-date.js";
import { fetchRead } from "../../js/live-client.js";
import { centralInstant } from "./central-time.ts";
import type { Api, Read, Saved } from "./marketing.tsx";
import {
  type Ad,
  type AdFilter,
  type AdRecommendation,
  type AdVersion,
  type Attention,
  adBadge,
  adFilters,
  approvalLines,
  capMeter,
  centsFromDollars,
  clickRate,
  costPer,
  countText,
  dollars,
  matchesAdFilter,
  metaDailyBudget,
  monthName,
  type PaidAds,
  type PaidScorecard,
  paidAdsAttention,
  paidScorecardSchema,
  reasonWords,
  recentMonths,
  savedAdId,
  spendGap,
  spendText,
  stageEstimateNote,
  stageReadingFacts,
  summarizePaidDashboard,
} from "./marketing-ads-model.ts";
import { BadgeView } from "./marketing-review.tsx";

export const adsPath = "/api/engine/marketing/ads";
const stopWords = "Stopping is final. Meta stops delivering, and a new ad is needed to run again.";
const monthYear = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const monthDate = (month: string) => new Date(`${month}-01T00:00:00Z`);
const centralInput = new Intl.DateTimeFormat("sv-SE", {
  timeZone: BUSINESS_TIME_ZONE,
  dateStyle: "short",
  timeStyle: "short",
});
const localTime = (value: string) => centralInput.format(new Date(value)).replace(" ", "T");
const chosenTime = (value: string, saved: string | undefined) =>
  saved && localTime(saved) === value ? saved : centralInstant(value);

const callsToAction = [
  ["LEARN_MORE", "Learn more"],
  ["CONTACT_US", "Contact us"],
  ["SIGN_UP", "Sign up"],
] as const;
const externalUrlChoice = "external-url";
const placeKinds = ["city", "region", "zip"] as const;
type Place = AdVersion["audience"]["places"][number];
type Interest = AdVersion["audience"]["interests"][number];
type VersionInput = Omit<AdVersion, "meta_daily_budget_cents">;
/** A save closes the open form and inspects the saved ad, unless `close` is false for an action taken outside that form. */
type Submission = (path: string, body: object, message: string, close?: boolean) => Promise<Saved | undefined>;
type PlaceRow = {
  row: string;
  kind: Place["kind"];
  key: string;
  name: string;
  radius: string;
};
const placeRow = (place?: Place): PlaceRow => ({
  row: crypto.randomUUID(),
  kind: place?.kind ?? "city",
  key: place?.key ?? "",
  name: place?.name ?? "",
  radius: String(place?.kind === "city" ? place.radius_miles : 15),
});
const interestRow = (interest?: Interest) => ({
  row: crypto.randomUUID(),
  id: interest?.id ?? "",
  name: interest?.name ?? "",
});

function AdDestinationFields({ offers = [] }: { offers: PaidAds["inquiry_offers"] }) {
  const [choice, setChoice] = useState("");
  return (
    <>
      {offers.length > 0 && (
        <label>
          Destination
          <select name="offer" required value={choice} onChange={(event) => setChoice(event.currentTarget.value)}>
            <option value="">Choose a destination</option>
            {offers.map(({ slug, label }) => (
              <option key={slug} value={slug}>
                {label}
              </option>
            ))}
            <option value={externalUrlChoice}>External URL</option>
          </select>
        </label>
      )}
      {(!offers.length || choice === externalUrlChoice) && (
        <label>
          Destination URL <input name="destination" type="url" required pattern={"https://\\S+"} />
        </label>
      )}
    </>
  );
}

function AdForm({
  ad,
  posts,
  offers,
  busy,
  submit,
  cancel,
}: {
  ad?: Ad;
  posts: PaidAds["promotable_posts"];
  offers?: PaidAds["inquiry_offers"];
  busy: boolean;
  submit: Submission;
  cancel: () => void;
}) {
  const version = ad?.version;
  const label = ad ? "Edit ad" : "New ad";
  const [postId, setPostId] = useState(ad?.post.id ?? "");
  const [housing, setHousing] = useState(!version || version.special_ad_category === "housing");
  const [daily, setDaily] = useState(version ? dollars(version.daily_cap_cents) : "");
  const [places, setPlaces] = useState(() => version?.audience.places.map(placeRow) ?? [placeRow()]);
  const [interests, setInterests] = useState(() => version?.audience.interests.map(interestRow) ?? []);
  const [error, setError] = useState("");
  const post = posts.find(({ id }) => id === postId);
  const dailyCents = centsFromDollars(daily);

  function changeHousing(checked: boolean) {
    setHousing(checked);
    if (checked) {
      setPlaces((current) =>
        current
          .filter(({ kind }) => kind !== "zip")
          .map((place) => ({
            ...place,
            radius: place.radius && Number(place.radius) < 15 ? "15" : place.radius,
          })),
      );
      setInterests([]);
    }
  }

  function changePlace(row: string, change: Partial<Pick<PlaceRow, "kind" | "radius">>) {
    setPlaces((current) => current.map((place) => (place.row === row ? { ...place, ...change } : place)));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    const lifetimeCents = centsFromDollars(field("lifetime"));
    if (dailyCents === null || lifetimeCents === null) {
      setError("Enter each cap as whole dollars or dollars with two decimal places.");
      return;
    }
    const placements = (["facebook", "instagram"] as const).filter((platform) => fields.has(platform));
    if (!placements.length || !places.length) {
      setError("Choose at least one placement and add at least one place.");
      return;
    }
    let starts_at: string;
    let ends_at: string;
    try {
      starts_at = chosenTime(field("starts_at"), version?.starts_at);
      ends_at = chosenTime(field("ends_at"), version?.ends_at);
    } catch {
      setError("Choose valid Central times outside the daylight-saving clock change.");
      return;
    }
    const input: VersionInput = {
      headline: field("headline"),
      call_to_action: callsToAction.find(([value]) => value === field("call_to_action"))?.[0] ?? "LEARN_MORE",
      special_ad_category: housing ? "housing" : "none",
      audience: {
        age_min: housing ? 18 : Number(field("age_min")),
        age_max: housing ? 65 : Number(field("age_max")),
        places: places.map(({ row, kind, radius }) => ({
          ...{ key: field(`${row}-key`), name: field(`${row}-name`) },
          ...(kind === "city" ? { kind, radius_miles: Number(radius) } : { kind }),
        })),
        interests: interests.map(({ row }) => ({ id: field(`${row}-id`), name: field(`${row}-name`) })),
      },
      placements,
      starts_at,
      ends_at,
      daily_cap_cents: dailyCents,
      lifetime_cap_cents: lifetimeCents,
    };
    setError("");
    if (ad) void submit(`${adsPath}/${encodeURIComponent(ad.id)}/versions`, { version: input }, "Ad version saved.");
    else
      void submit(
        adsPath,
        {
          post_id: postId,
          name: field("name"),
          ...(fields.has("destination") ? { destination: field("destination") } : { offer: field("offer") }),
          version: input,
        },
        "Ad draft saved.",
      );
  }

  return (
    <form className="marketing-ad-box marketing-ad-form" aria-label={label} onSubmit={save}>
      <h3>{label}</h3>
      <fieldset disabled={busy}>
        {!ad && (
          <div className="marketing-ad-fields">
            <label>
              Published Facebook post
              <select required value={postId} onChange={(event) => setPostId(event.currentTarget.value)}>
                <option value="">Choose a post</option>
                {posts.map(({ id, handle, text }) => (
                  <option key={id} value={id}>
                    {handle} · {text.slice(0, 100)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Ad name <input name="name" required maxLength={80} />
            </label>
            <AdDestinationFields offers={offers} />
          </div>
        )}
        {!ad && post && <p className="marketing-muted">{post.text}</p>}
        <div className="marketing-ad-fields">
          <label>
            Headline <input name="headline" required maxLength={40} defaultValue={version?.headline} />
          </label>
          <label>
            Call to action
            <select name="call_to_action" defaultValue={version?.call_to_action}>
              {callsToAction.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label>
            Start (Central){" "}
            <input
              name="starts_at"
              type="datetime-local"
              required
              defaultValue={version && localTime(version.starts_at)}
            />
          </label>
          <label>
            End (Central){" "}
            <input name="ends_at" type="datetime-local" required defaultValue={version && localTime(version.ends_at)} />
          </label>
          <label>
            Daily cap ($){" "}
            <input
              name="daily"
              required
              inputMode="decimal"
              value={daily}
              onChange={(event) => setDaily(event.currentTarget.value)}
            />
          </label>
          <label>
            Total cap ($){" "}
            <input
              name="lifetime"
              required
              inputMode="decimal"
              defaultValue={version && dollars(version.lifetime_cap_cents)}
            />
          </label>
        </div>
        {dailyCents !== null && <p>Meta daily budget {dollars(metaDailyBudget(dailyCents))}</p>}
        <fieldset className="marketing-actions">
          <legend>Placements</legend>
          <label className="marketing-ad-check">
            <input
              type="checkbox"
              name="facebook"
              defaultChecked={!version || version.placements.includes("facebook")}
            />{" "}
            Facebook
          </label>
          <label className="marketing-ad-check">
            <input
              type="checkbox"
              name="instagram"
              key={post?.format}
              disabled={post?.format === "text"}
              defaultChecked={version?.placements.includes("instagram")}
            />{" "}
            Instagram
          </label>
        </fieldset>
        <fieldset>
          <legend>Audience</legend>
          <label className="marketing-ad-check">
            <input type="checkbox" checked={housing} onChange={(event) => changeHousing(event.currentTarget.checked)} />
            Housing special ad category
          </label>
          <div className="marketing-ad-fields" key={String(housing)}>
            <label>
              Minimum age{" "}
              <input
                type="number"
                name="age_min"
                required
                min={18}
                max={65}
                disabled={housing}
                defaultValue={housing ? 18 : (version?.audience.age_min ?? 18)}
              />
            </label>
            <label>
              Maximum age{" "}
              <input
                type="number"
                name="age_max"
                required
                min={18}
                max={65}
                disabled={housing}
                defaultValue={housing ? 65 : (version?.audience.age_max ?? 65)}
              />
            </label>
          </div>
          {places.map(({ row, kind, key, name, radius }, index) => (
            <fieldset key={row} className="marketing-ad-fields">
              <legend>Place {index + 1}</legend>
              <label>
                Place type
                <select
                  value={kind}
                  onChange={(event) => {
                    const next = placeKinds.find((value) => value === event.currentTarget.value);
                    if (next) changePlace(row, { kind: next });
                  }}
                >
                  <option value="city">City</option>
                  <option value="region">Region</option>
                  <option value="zip" disabled={housing}>
                    ZIP
                  </option>
                </select>
              </label>
              <label>
                Place name <input name={`${row}-name`} required defaultValue={name} />
              </label>
              <label>
                Meta place key{" "}
                <input name={`${row}-key`} required pattern={"[A-Za-z0-9:_\\-]{1,40}"} defaultValue={key} />
              </label>
              {kind === "city" && (
                <label>
                  Radius (miles){" "}
                  <input
                    type="number"
                    required
                    min={housing ? 15 : 10}
                    max={50}
                    value={radius}
                    onChange={(event) => changePlace(row, { radius: event.currentTarget.value })}
                  />
                </label>
              )}
              <button
                className="v2-btn v2-btn--quiet"
                type="button"
                onClick={() => setPlaces(places.filter((place) => place.row !== row))}
              >
                Remove place {index + 1}
              </button>
            </fieldset>
          ))}
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={places.length >= 25}
            onClick={() => setPlaces([...places, placeRow()])}
          >
            Add place
          </button>
        </fieldset>
        <fieldset disabled={housing}>
          <legend>Interests</legend>
          {interests.map(({ row, id, name }, index) => (
            <fieldset key={row} className="marketing-ad-fields">
              <legend>Interest {index + 1}</legend>
              <label>
                Interest name <input name={`${row}-name`} required defaultValue={name} />
              </label>
              <label>
                Meta interest ID{" "}
                <input name={`${row}-id`} required inputMode="numeric" pattern="[0-9]{6,20}" defaultValue={id} />
              </label>
              <button
                className="v2-btn v2-btn--quiet"
                type="button"
                onClick={() => setInterests(interests.filter((interest) => interest.row !== row))}
              >
                Remove interest {index + 1}
              </button>
            </fieldset>
          ))}
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={housing || interests.length >= 10}
            onClick={() => setInterests([...interests, interestRow()])}
          >
            Add interest
          </button>
        </fieldset>
        {error && (
          <p className="marketing-feedback" role="alert">
            {error}
          </p>
        )}
        <div className="marketing-actions">
          <button className="v2-btn v2-btn--primary" type="submit">
            {ad ? "Save new version" : "Save draft"}
          </button>
          <button className="v2-btn v2-btn--quiet" type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

type Interaction =
  | { kind: "new" }
  | { kind: "stop-all" }
  | { kind: "edit" | "stop"; adId: string }
  | { kind: "approve"; adId: string; version: number; lines: string[] };

function Confirm({
  children,
  action,
  destructive,
  busy,
  confirm,
  cancel,
}: {
  children: ReactNode;
  action: string;
  destructive?: boolean;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}) {
  return (
    <fieldset className="marketing-confirm" aria-label={action}>
      {children}
      <div className="marketing-actions">
        <button
          className={`v2-btn ${destructive ? "v2-btn--secondary" : "v2-btn--primary"}`}
          type="button"
          disabled={busy}
          onClick={confirm}
        >
          {action}
        </button>
        <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </fieldset>
  );
}

function ApprovalLines({ lines }: { lines: string[] }) {
  return (
    <ul className="marketing-ad-lines">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function Meter({
  title,
  spent,
  cap,
  partial = false,
}: {
  title: string;
  spent: number;
  cap: number;
  partial?: boolean;
}) {
  const { label, percent } = capMeter({ spent_cents: spent, cap_cents: cap, partial });
  return (
    <div className="marketing-ad-meter">
      <span>{title}</span>
      <span>{label}</span>
      <meter min={0} max={100} value={percent} aria-label={title} aria-valuetext={label} />
    </div>
  );
}

const stopStatuses: ReadonlySet<Ad["status"]> = new Set(["approved", "launching", "live", "paused"]);
const saveErrors = new Map([
  ["ad_rules", "Check the audience, schedule, placements and budget caps."],
  ["invalid_ad", "Check the ad details and budget caps. The daily minimum is $10.00 and the total minimum is $100.00."],
  ["stale_version", "A newer version was saved. Review it before approving."],
  ["ad_not_draft", "This ad is no longer a draft."],
  ["no_monthly_ceiling", "A month in this schedule has no ceiling. The ad could not be approved."],
  ["over_monthly_ceiling", "This ad would exceed a monthly ceiling."],
  ["meta_ads_unavailable", "The ads connection needs attention."],
  ["meta_unconfirmed", "Meta did not confirm the resume."],
  ["not_sent", "The result could not be confirmed. Try again."],
]);
const actionText = (value: AdVersion["call_to_action"]) => callsToAction.find(([code]) => code === value)?.[1];

async function readResults(month: string) {
  const path = `${adsPath}/scorecard?month=${month}`;
  const response = await fetchRead(path, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  const parsed = paidScorecardSchema.safeParse(await response.json(), { jitless: true });
  if (!parsed.success) throw new Error(`${path} shape`);
  return parsed.data;
}

/** The chosen month's Meta results. A reload keeps the last answer on screen, and only the newest read may settle. */
function useMonthResults(month: string | null): [Read<PaidScorecard>, () => void] {
  const [state, setState] = useState<{ month: string; read: Read<PaidScorecard> } | null>(null);
  const latest = useRef(0);
  const load = useCallback(() => {
    if (!month) return;
    const request = ++latest.current;
    setState((current) =>
      current?.month === month && current.read.state === "ready" ? current : { month, read: { state: "loading" } },
    );
    const settle = (read: Read<PaidScorecard>) => {
      if (request === latest.current) setState({ month, read });
    };
    readResults(month).then(
      (data) => settle({ state: "ready", data }),
      () => settle({ state: "failed" }),
    );
  }, [month]);
  useEffect(load, [load]);
  return [state?.month === month ? state.read : { state: "loading" }, load];
}

function AdPreview({ ad, text }: { ad: Ad; text: string | undefined }) {
  return (
    <figure className="marketing-ad-preview" aria-label="Ad preview">
      <figcaption>
        <span className="marketing-row-title">{ad.post.handle}</span>
        <span className="marketing-muted">Sponsored</span>
      </figcaption>
      {text && <p>{text}</p>}
      <div className="marketing-ad-preview-link">
        <span className="marketing-row-title">{ad.version.headline}</span>
        <span className="v2-tag">{actionText(ad.version.call_to_action)}</span>
      </div>
    </figure>
  );
}

function AdInspector({
  ad,
  results,
  text,
  interaction,
  canApprove,
  busy,
  posts,
  now,
  submit,
  setInteraction,
}: {
  ad: Ad;
  results: PaidScorecard["ads"][number] | undefined;
  text: string | undefined;
  interaction: Interaction | null;
  canApprove: boolean;
  busy: boolean;
  posts: PaidAds["promotable_posts"];
  now: Date;
  submit: Submission;
  setInteraction: (next: Interaction | null) => void;
}) {
  const path = `${adsPath}/${encodeURIComponent(ad.id)}`;
  const selected = interaction && "adId" in interaction && interaction.adId === ad.id ? interaction : null;
  const lines = approvalLines({ version: ad.version, now });
  const gap = spendGap(ad.spend.measure);
  const cancel = () => setInteraction(null);
  const control = (action: "pause" | "resume" | "stop", message: string, close = true) =>
    void submit(`${path}/control`, { action }, message, close);
  return (
    <article className="marketing-ad-inspector" id={`ad-${ad.id}`} aria-label={ad.name}>
      <div className="marketing-account-head">
        <h3>{ad.name}</h3>
        <BadgeView badge={adBadge(ad)} />
      </div>
      {ad.reason && <p>{reasonWords(ad.reason)}</p>}
      <div className="marketing-ad-inspect-grid">
        <AdPreview ad={ad} text={text} />
        <div className="marketing-ad-inspect-facts">
          <dl className="marketing-facts">
            <dt>Tracked link</dt>
            <dd>
              <a href={ad.tracked_link}>{ad.tracked_link}</a>
            </dd>
            <dt>Version</dt>
            <dd>{ad.latest_version}</dd>
            {stageReadingFacts(results ?? null, gap !== null || results?.spend_complete === false).map(
              ({ label, value }) => (
                <Fragment key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </Fragment>
              ),
            )}
          </dl>
          <p className="marketing-muted">{stageEstimateNote}</p>
          {results?.diagnosis && <p>{results.diagnosis.action}</p>}
          {gap ? (
            <p>{gap.long}</p>
          ) : (
            <div className="marketing-ad-fields">
              <Meter title="Today" spent={ad.spend.today_cents} cap={ad.version.daily_cap_cents} />
              <Meter title="Total" spent={ad.spend.total_cents} cap={ad.version.lifetime_cap_cents} />
            </div>
          )}
        </div>
      </div>
      <h4>Audience, schedule and caps</h4>
      <ApprovalLines lines={lines} />
      {!selected && (
        <div className="marketing-actions">
          {ad.status === "draft" && (
            <>
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy}
                onClick={() => setInteraction({ kind: "edit", adId: ad.id })}
              >
                Edit
              </button>
              {canApprove && (
                <button
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setInteraction({ kind: "approve", adId: ad.id, version: ad.latest_version, lines })}
                >
                  Approve this version
                </button>
              )}
              <button
                className="v2-btn v2-btn--quiet"
                type="button"
                disabled={busy}
                onClick={() => void submit(`${path}/discard`, {}, "Ad draft discarded.")}
              >
                Discard
              </button>
            </>
          )}
          {ad.status === "live" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => control("pause", "Pause requested.", false)}
            >
              Pause
            </button>
          )}
          {ad.status === "paused" && canApprove && !ad.pending_control && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => control("resume", "Ad resumed.", false)}
            >
              Resume
            </button>
          )}
          {stopStatuses.has(ad.status) && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => setInteraction({ kind: "stop", adId: ad.id })}
            >
              Stop
            </button>
          )}
        </div>
      )}
      {selected?.kind === "edit" && <AdForm ad={ad} posts={posts} busy={busy} submit={submit} cancel={cancel} />}
      {selected?.kind === "approve" && (
        <Confirm
          action={`Approve version ${selected.version}`}
          busy={busy}
          cancel={cancel}
          confirm={() =>
            void submit(`${path}/approval`, { version: selected.version }, `Version ${selected.version} approved.`)
          }
        >
          <p>Approve version {selected.version}?</p>
          <ApprovalLines lines={selected.lines} />
        </Confirm>
      )}
      {selected?.kind === "stop" && (
        <Confirm
          action="Stop this ad"
          destructive
          busy={busy}
          cancel={cancel}
          confirm={() => control("stop", "Stop requested.")}
        >
          <p>{stopWords}</p>
        </Confirm>
      )}
    </article>
  );
}

function AttentionList({ blocked }: { blocked: Attention[] }) {
  if (!blocked.length) return null;
  return (
    <section aria-label="Needs attention">
      <h3>Needs attention</h3>
      <ul className="marketing-ad-lines">
        {blocked.map(({ key, subject, words }) => (
          <li key={key}>
            <span className="marketing-row-title">{subject}</span> <span>{words}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Recommendations({
  recommendations,
  busy,
  pause,
}: {
  recommendations: AdRecommendation[];
  busy: boolean;
  pause: (ad: Ad) => void;
}) {
  if (!recommendations.length) return null;
  return (
    <section aria-label="Drafted for partner review">
      <h3>Drafted for partner review</h3>
      <ul className="marketing-ad-lines">
        {recommendations.map(({ key, action, ad, words }) => (
          <li key={key} className="marketing-actions">
            <span>{words}</span>
            {action === "pause" && (
              <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={() => pause(ad)}>
                Pause {ad.name}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="marketing-muted">Nothing changes until a partner acts.</p>
    </section>
  );
}

function MonthCeiling({
  month,
  current,
  partial,
  results,
}: {
  month: string;
  current: PaidAds["month"];
  partial: boolean;
  results: Read<PaidScorecard>;
}) {
  const label = monthName.format(monthDate(month));
  if (month === current.month)
    return current.ceiling_cents === null ? (
      <p>No ceiling set for {label}. Ads cannot be approved.</p>
    ) : (
      <div className="marketing-ad-ceiling">
        <Meter title="Spent" spent={current.spent_cents} cap={current.ceiling_cents} partial={partial} />
        <Meter title="Committed" spent={current.committed_cents} cap={current.ceiling_cents} />
      </div>
    );
  if (results.state !== "ready") return null;
  const { ceiling_cents, paid } = results.data;
  return ceiling_cents === null ? (
    <p>No ceiling was set for {label}.</p>
  ) : (
    <div className="marketing-ad-ceiling">
      <Meter title="Spent" spent={paid.spend_cents} cap={ceiling_cents} partial={!paid.spend_complete} />
    </div>
  );
}

export function PaidAdsTab({
  read,
  api,
  reload,
}: {
  read: Read<PaidAds>;
  api: Pick<Api, "save">;
  reload: () => Promise<unknown>;
}) {
  const [interaction, setInteraction] = useState<Interaction | null>(null);
  const [inspected, setInspected] = useState<string | null>(null);
  const [filter, setFilter] = useState<AdFilter>("all");
  const [chosenMonth, setChosenMonth] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const monthId = useId();
  const currentMonth = read.state === "ready" ? read.data.month.month : null;
  const month = chosenMonth ?? currentMonth;
  const [results, reloadResults] = useMonthResults(month);
  const cancel = () => setInteraction(null);

  if (read.state === "failed")
    return (
      <p className="marketing-state" role="status">
        Paid ads are unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reload()}>
          Try again
        </button>
      </p>
    );

  if (read.state === "loading" || !month)
    return (
      <p className="marketing-state" role="status">
        Reading paid ads…
      </p>
    );
  const { can_approve, ads } = read.data;
  const posts = read.data.promotable_posts.filter(({ format }) => format === "text" || format === "photo");
  const submit: Submission = async (path, body, message, close = true) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await api.save(path, body);
      setNotice(result.ok ? message : (saveErrors.get(result.error) ?? "The change could not be saved. Try again."));
      if (result.ok && close) setInspected((current) => savedAdId(result.data) ?? current);
      if (
        result.ok ||
        result.error === "stale_version" ||
        result.error === "ad_not_draft" ||
        result.error === "meta_unconfirmed"
      ) {
        if (close) cancel();
        reloadResults();
        await reload();
      }
      return result;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const now = new Date();
  const ready = results.state === "ready" ? results.data : null;
  const current = month === read.data.month.month;
  const { blocked, recommendations, partialSpend } = paidAdsAttention(read.data, now);
  // The inspected ad stays listed under any filter, so an action never hides the ad it changed.
  const shown = ads.filter((ad) => ad.id === inspected || matchesAdFilter(ad, filter, can_approve));
  const inspect = (id: string) => {
    setInteraction((current) => (current && "adId" in current ? null : current));
    setInspected((current) => (current === id ? null : id));
  };

  const metrics = summarizePaidDashboard(ready?.paid ?? null, current && partialSpend);
  const metricGroups = [
    { label: "Delivery totals", metrics: metrics.slice(0, 3) },
    { label: "Response and leads", metrics: metrics.slice(3, 6) },
    { label: "Inquiry results", metrics: metrics.slice(6) },
  ];

  return (
    <div className="marketing-ads marketing-scroll">
      <section className="marketing-ad-summary" aria-label="Monthly ad spending">
        <h2>{monthYear.format(monthDate(month))} ad spending</h2>
        <MonthCeiling month={month} current={read.data.month} partial={partialSpend} results={results} />
        <AttentionList blocked={blocked} />
        <Recommendations
          recommendations={recommendations}
          busy={busy}
          pause={(ad) =>
            void submit(
              `${adsPath}/${encodeURIComponent(ad.id)}/control`,
              { action: "pause" },
              "Pause requested.",
              false,
            )
          }
        />
        <div className="marketing-ad-results">
          {metricGroups.map(({ label, metrics }) => (
            <dl className="marketing-ad-kpis" key={label} aria-label={label}>
              {metrics.map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
        <p className="marketing-muted">{stageEstimateNote}</p>
        {results.state === "failed" && (
          <p role="status">
            Results for this month are unavailable.{" "}
            <button className="v2-btn v2-btn--secondary" type="button" onClick={reloadResults}>
              Try again
            </button>
          </p>
        )}
      </section>
      <div className="marketing-ad-toolbar">
        <fieldset className="v2-segmented marketing-ad-filter" aria-label="Ad status">
          {adFilters.map(({ value, label }) => (
            <button
              key={value}
              className="v2-segment"
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <span className="marketing-ad-month">
          <label htmlFor={monthId}>Month</label>
          <select id={monthId} value={month} onChange={(event) => setChosenMonth(event.currentTarget.value)}>
            {recentMonths(read.data.month.month).map((value) => (
              <option key={value} value={value}>
                {monthYear.format(monthDate(value))}
              </option>
            ))}
          </select>
        </span>
        <div className="marketing-actions">
          {interaction?.kind !== "stop-all" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => setInteraction({ kind: "stop-all" })}
            >
              Stop every ad
            </button>
          )}
          {interaction?.kind !== "new" && (
            <button
              className="v2-btn v2-btn--primary"
              type="button"
              disabled={busy || !posts.length}
              onClick={() => setInteraction({ kind: "new" })}
            >
              New ad
            </button>
          )}
        </div>
      </div>
      {notice && (
        <p className="marketing-feedback" role="status">
          {notice}
        </p>
      )}
      {!posts.length && <p className="marketing-muted">No published Facebook posts are available to promote.</p>}
      {interaction?.kind === "stop-all" && (
        <Confirm
          action="Stop every ad"
          destructive
          busy={busy}
          cancel={cancel}
          confirm={() => void submit(`${adsPath}/stop-all`, {}, "Stop requested for every ad.")}
        >
          <p>Stop every approved, building, running and paused ad now? Stopping is final.</p>
        </Confirm>
      )}
      {interaction?.kind === "new" && (
        <AdForm posts={posts} offers={read.data.inquiry_offers} busy={busy} submit={submit} cancel={cancel} />
      )}
      {!ads.length ? (
        <p>No paid ads yet.</p>
      ) : !shown.length ? (
        <p className="marketing-muted">No ads match this filter.</p>
      ) : (
        <table className="marketing-ad-table" aria-label="Ads">
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Campaign / ad</th>
              <th scope="col">Budget</th>
              <th scope="col">Spend</th>
              <th scope="col">Impressions</th>
              <th scope="col">Clicks · CTR</th>
              <th scope="col">Leads · CPL</th>
              <th scope="col">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((ad) => {
              const open = ad.id === inspected;
              const result = ready?.ads.find(({ ad_id }) => ad_id === ad.id);
              const gap = current ? spendGap(ad.spend.measure) : null;
              const partial = gap !== null || result?.spend_complete === false;
              return (
                <Fragment key={ad.id}>
                  <tr onClick={() => inspect(ad.id)}>
                    <td>
                      <BadgeView badge={adBadge(ad)} />
                    </td>
                    <td>
                      <span className="marketing-row-title">{ad.name}</span>
                      <span className="marketing-muted">
                        {ad.version.headline} · {ad.post.handle}
                      </span>
                      {ad.version.special_ad_category === "housing" && <span className="v2-tag">Housing</span>}
                    </td>
                    <td data-label="Budget">
                      {dollars(ad.version.daily_cap_cents)}/day
                      <span className="marketing-muted">{dollars(ad.version.lifetime_cap_cents)} total</span>
                    </td>
                    <td data-label="Spend">
                      {gap ? gap.short : result ? spendText(result.spend_cents, partial) : "—"}
                    </td>
                    <td data-label="Impressions">{result ? countText(result.impressions) : "—"}</td>
                    <td data-label="Clicks · CTR">
                      {result ? countText(result.link_clicks) : "—"}
                      <span className="marketing-muted">
                        {result ? clickRate(result.link_clicks, result.impressions) : "—"}
                      </span>
                    </td>
                    <td data-label="Leads · CPL">
                      {result ? countText(result.leads) : "—"}
                      <span className="marketing-muted">
                        {result ? costPer(result.spend_cents, result.leads, partial) : "—"}
                      </span>
                    </td>
                    <td>
                      <button
                        className={`v2-btn v2-btn--quiet${open ? " is-selected" : ""}`}
                        type="button"
                        aria-expanded={open}
                        aria-controls={open ? `ad-${ad.id}` : undefined}
                        aria-label={`${open ? "Close" : "Inspect"} ${ad.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          inspect(ad.id);
                        }}
                      >
                        {open ? "Close" : "Inspect"}
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr className="marketing-ad-detail">
                      <td colSpan={8}>
                        <AdInspector
                          ad={ad}
                          results={result}
                          text={read.data.promotable_posts.find(({ id }) => id === ad.post.id)?.text}
                          interaction={interaction}
                          canApprove={can_approve}
                          busy={busy}
                          posts={posts}
                          now={now}
                          submit={submit}
                          setInteraction={setInteraction}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
