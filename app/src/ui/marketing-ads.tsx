import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { BUSINESS_TIME_ZONE } from "../../js/business-date.js";
import { centralInstant } from "./central-time.ts";
import type { Api, Read } from "./marketing.tsx";
import {
  type Ad,
  type AdVersion,
  adBadge,
  approvalLines,
  capMeter,
  centsFromDollars,
  dollars,
  metaDailyBudget,
  type PaidAds,
  reasonWords,
} from "./marketing-ads-model.ts";
import { BadgeView } from "./marketing-review.tsx";

export const adsPath = "/api/engine/marketing/ads";
const stopWords = "Stopping is final. Meta stops delivering, and a new ad is needed to run again.";
const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" });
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
const placeKinds = ["city", "region", "zip"] as const;
type Place = AdVersion["audience"]["places"][number];
type Interest = AdVersion["audience"]["interests"][number];
type VersionInput = Omit<AdVersion, "meta_daily_budget_cents">;
type Submission = (path: string, body: object, message: string) => Promise<void>;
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

function AdForm({
  ad,
  posts,
  busy,
  submit,
  cancel,
}: {
  ad?: Ad;
  posts: PaidAds["promotable_posts"];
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
          destination: field("destination"),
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
            <label>
              Destination URL <input name="destination" type="url" required pattern={"https://\\S+"} />
            </label>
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

function Meter({ title, spent, cap }: { title: string; spent: number; cap: number }) {
  const { label, percent } = capMeter({ spent_cents: spent, cap_cents: cap });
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
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const cancel = () => setInteraction(null);

  if (read.state === "loading")
    return (
      <p className="marketing-state" role="status">
        Reading paid ads…
      </p>
    );
  if (read.state === "failed")
    return (
      <p className="marketing-state" role="status">
        Paid ads are unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reload()}>
          Try again
        </button>
      </p>
    );

  const { month, ads_connection, can_approve, ads } = read.data;
  const monthLabel = monthName.format(new Date(`${month.month}-01T00:00:00Z`));
  const posts = read.data.promotable_posts.filter(({ format }) => format === "text" || format === "photo");
  const submit: Submission = async (path, body, message) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await api.save(path, body);
      setNotice(result.ok ? message : (saveErrors.get(result.error) ?? "The change could not be saved. Try again."));
      if (
        result.ok ||
        result.error === "stale_version" ||
        result.error === "ad_not_draft" ||
        result.error === "meta_unconfirmed"
      ) {
        cancel();
        await reload();
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const now = new Date();

  return (
    <div className="marketing-ads marketing-scroll">
      <section className="marketing-ad-box" aria-label="Monthly ad spending">
        <h2>{monthLabel} ad spending</h2>
        {month.ceiling_cents === null ? (
          <p>No ceiling set for {monthLabel}. Ads cannot be approved.</p>
        ) : (
          <div className="marketing-ad-fields">
            <Meter title="Spent" spent={month.spent_cents} cap={month.ceiling_cents} />
            <Meter title="Committed" spent={month.committed_cents} cap={month.ceiling_cents} />
          </div>
        )}
        {ads_connection === "missing" && (
          <p className="marketing-notice">The ads connection is not set up yet. Approved ads wait until it is.</p>
        )}
        {notice && (
          <p className="marketing-feedback" role="status">
            {notice}
          </p>
        )}
        <div className="marketing-actions">
          {interaction?.kind !== "new" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy || !posts.length}
              onClick={() => setInteraction({ kind: "new" })}
            >
              New ad
            </button>
          )}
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
        </div>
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
      </section>
      {interaction?.kind === "new" && <AdForm posts={posts} busy={busy} submit={submit} cancel={cancel} />}
      {ads.length ? (
        <div className="marketing-ad-cards">
          {ads.map((ad) => {
            const path = `${adsPath}/${encodeURIComponent(ad.id)}`;
            const selected = interaction && "adId" in interaction && interaction.adId === ad.id ? interaction : null;
            const lines = approvalLines({ version: ad.version, now });
            const control = (action: "pause" | "resume" | "stop", message: string) =>
              void submit(`${path}/control`, { action }, message);
            return (
              <article className="marketing-ad-box" key={ad.id} aria-label={ad.name}>
                <div className="marketing-account-head">
                  <h3>{ad.name}</h3>
                  <BadgeView badge={adBadge(ad)} />
                </div>
                <dl className="marketing-facts">
                  <dt>Page</dt>
                  <dd>{ad.post.handle}</dd>
                  <dt>Tracked link</dt>
                  <dd>
                    <a href={ad.tracked_link}>{ad.tracked_link}</a>
                  </dd>
                  <dt>Headline</dt>
                  <dd>{ad.version.headline}</dd>
                  <dt>Call to action</dt>
                  <dd>{callsToAction.find(([value]) => value === ad.version.call_to_action)?.[1]}</dd>
                  <dt>Version</dt>
                  <dd>{ad.latest_version}</dd>
                </dl>
                {ad.reason && <p>{reasonWords(ad.reason)}</p>}
                <ApprovalLines lines={lines} />
                <div className="marketing-ad-fields">
                  <Meter title="Today" spent={ad.spend.today_cents} cap={ad.version.daily_cap_cents} />
                  <Meter title="Total" spent={ad.spend.total_cents} cap={ad.version.lifetime_cap_cents} />
                </div>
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
                        {can_approve && (
                          <button
                            className="v2-btn v2-btn--secondary"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              setInteraction({ kind: "approve", adId: ad.id, version: ad.latest_version, lines })
                            }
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
                        onClick={() => control("pause", "Pause requested.")}
                      >
                        Pause
                      </button>
                    )}
                    {ad.status === "paused" && can_approve && !ad.pending_control && (
                      <button
                        className="v2-btn v2-btn--secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => control("resume", "Ad resumed.")}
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
                {selected?.kind === "edit" && (
                  <AdForm ad={ad} posts={posts} busy={busy} submit={submit} cancel={cancel} />
                )}
                {selected?.kind === "approve" && (
                  <Confirm
                    action={`Approve version ${selected.version}`}
                    busy={busy}
                    cancel={cancel}
                    confirm={() =>
                      void submit(
                        `${path}/approval`,
                        { version: selected.version },
                        `Version ${selected.version} approved.`,
                      )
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
          })}
        </div>
      ) : (
        <p>No paid ads yet.</p>
      )}
    </div>
  );
}
