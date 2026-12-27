import { type FocusEvent, type FormEvent, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import {
  type House,
  isVoiceText,
  type Voice,
  type VoiceEdit,
  voiceAudiences,
  voicePurposes,
  voiceQueryLimit,
  voiceSampleLimit,
} from "../../../shared/doc-voice-wire.ts";
import type { DocLinkRequest } from "./doc-link.ts";
import { privateSession } from "./js/private-session.ts";

const path = "/api/engine/doc/voice";
const secondary = "v2-btn v2-btn--secondary";
const primary = "v2-btn v2-btn--primary";
const audienceLabels = { client: "Client", vendor: "Vendor", lead: "Lead", internal: "Internal", other: "Other" };
const purposeLabels = { first: "First email", reply: "Reply", follow_up: "Follow-up", correction: "Correction" };
const id = z.guid();
const profileText = z.string().refine((text) => isVoiceText(text, voiceSampleLimit));
const personalExample = z.object({
  audience: z.enum(voiceAudiences),
  purpose: z.enum(voicePurposes),
  sample: profileText,
});
const voice = z.object({
  curator: z.boolean(),
  personal: z.array(personalExample.extend({ id, activity_id: id })),
  house: z.array(
    z.discriminatedUnion("kind", [
      personalExample.extend({ id, kind: z.literal("example") }),
      z.object({ id, kind: z.literal("profile"), sample: profileText }),
    ]),
  ),
}) satisfies z.ZodType<Voice>;
const voiceCandidates = z.object({
  items: z.array(
    z.object({
      activity_id: id,
      subject: z.string(),
      happened_at: z.iso.datetime(),
    }),
  ),
});
const voicePreview = z.object({ authored: z.string().nullable() });
const voiceReceipt = z.object({ id });
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" });
const preservedText = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;
const textareaRow = { display: "grid", gridTemplateColumns: "minmax(0, 1fr)" } as const;
const textareaLayout = {
  display: "block",
  inlineSize: "100%",
  minInlineSize: 0,
  scrollMarginBlock: "var(--space-2)",
} as const;
type Candidate = z.infer<typeof voiceCandidates>["items"][number];
type Source = Candidate & z.infer<typeof voicePreview>;
type VoiceRequest = (
  ...args: [...Parameters<DocLinkRequest>, options: { recheckForbidden: boolean }]
) => ReturnType<DocLinkRequest>;
type Access = { request: VoiceRequest; signal: AbortSignal };
type Save = (edit: VoiceEdit, success: string) => Promise<boolean>;

function revealTextarea({ currentTarget }: FocusEvent<HTMLTextAreaElement>) {
  currentTarget.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
}

async function readJson<T>(access: Access, url: string, schema: z.ZodType<T>, body?: object): Promise<T> {
  const response = await access.request(
    url,
    {
      cache: "no-store",
      signal: access.signal,
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    },
    { recheckForbidden: true },
  );
  if (!response.ok) throw new Error("Writing voice request failed");
  return schema.parse(await response.json(), { jitless: true });
}

function Options({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: Record<string, string>;
  value: string;
  onChange: (value: string) => void;
}) {
  const field = useId();
  return (
    <div className="setting-row">
      <label className="setting-name" htmlFor={field}>
        {label}
      </label>
      <select id={field} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="" disabled>
          Choose {label.toLowerCase()}
        </option>
        {Object.entries(choices).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
}

function SampleEditor({
  kind,
  busy,
  save,
  activityId,
  profileExists,
}: {
  kind: "personal" | "house";
  busy: boolean;
  save: Save;
  activityId?: string;
  profileExists?: boolean;
}) {
  const [item, setItem] = useState("");
  const [audience, setAudience] = useState("");
  const [purpose, setPurpose] = useState("");
  const [sample, setSample] = useState("");
  const [attested, setAttested] = useState(false);
  const [review, setReview] = useState<Extract<VoiceEdit, { action: "select" | "approve" }> | null>(null);
  const privateExample = kind === "personal";
  const destination = privateExample ? "Only me" : "House";
  const hasEdits = Boolean(item || audience || purpose || sample.trim() || attested);
  const example = personalExample.safeParse({ audience, purpose, sample });
  function reviewed() {
    if (privateExample)
      return activityId && attested && example.success
        ? ({ action: "select", activity_id: activityId, sent_by_me: true, ...example.data } as const)
        : null;
    if (item === "example" && example.success)
      return { action: "approve", reviewed: { kind: "example", ...example.data } } as const;
    if (item === "profile" && !profileExists && profileText.safeParse(sample).success)
      return { action: "approve", reviewed: { kind: "profile", sample } } as const;
    return null;
  }
  async function approve() {
    if (!review) return;
    const message = review.action === "select" ? "Personal example saved." : `House ${review.reviewed.kind} approved.`;
    if (await save(review, message)) {
      setReview(null);
      setSample("");
      setItem("");
      setPurpose("");
      setAudience("");
      setAttested(false);
    }
  }
  if (review) {
    const text = review.action === "select" ? review.sample : review.reviewed.sample;
    return (
      <section className="setting-row doc-preference-suggestion" aria-label={`Preview · ${destination}`}>
        <div className="setting-text">
          <h4>Preview · {destination}</h4>
          <p style={preservedText}>{text}</p>
        </div>
        <div className="pref-act">
          <button type="button" className={primary} disabled={busy} onClick={() => void approve()}>
            {review.action === "select" ? "Save to Only me" : `Approve House ${review.reviewed.kind}`}
          </button>
          <button type="button" className={secondary} disabled={busy} onClick={() => setReview(null)}>
            Edit reviewed text
          </button>
        </div>
      </section>
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReview(reviewed());
  }
  return (
    <form onSubmit={submit}>
      <fieldset className="standing-job-fields" disabled={busy} aria-label={`${destination} example editor`}>
        {!privateExample && (
          <Options
            label="House item"
            value={item}
            choices={
              profileExists ? { example: "Email example" } : { example: "Email example", profile: "Email profile" }
            }
            onChange={(value) => {
              setItem(value);
              setSample("");
            }}
          />
        )}
        {(privateExample || item === "example") && (
          <>
            <Options label="Audience" value={audience} choices={audienceLabels} onChange={setAudience} />
            <Options label="Purpose" value={purpose} choices={purposeLabels} onChange={setPurpose} />
          </>
        )}
        <label className="setting-row" style={textareaRow}>
          <span className="setting-text">
            <span className="setting-name">{privateExample ? "Reviewed personal sample" : "Reviewed House text"}</span>
            <span className="setting-hint">
              {(privateExample || item === "example") &&
                "Write a new, de-identified example on an unrelated topic. Keep the rhythm and the ask in your own words. "}
              {item === "profile" && "Describe the email style in your own words. "}
              Up to {voiceSampleLimit.toLocaleString("en-US")} characters.
            </span>
          </span>
          <textarea
            style={textareaLayout}
            value={sample}
            onFocus={revealTextarea}
            onChange={(event) => setSample(event.currentTarget.value)}
            rows={4}
            disabled={!privateExample && item === ""}
          />
        </label>
        {privateExample && (
          <label className="setting-row" style={{ flexWrap: "nowrap" }}>
            <span className="setting-name">I sent and wrote this email myself and verified it in Sent.</span>
            <input type="checkbox" checked={attested} onChange={(event) => setAttested(event.currentTarget.checked)} />
          </label>
        )}
        <div className="pref-act">
          <button className={hasEdits ? primary : secondary} type="submit" disabled={!reviewed()}>
            {privateExample ? "Preview personal example" : "Preview House text"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function SavedExamples({
  items,
  scope,
  canWithdraw,
  busy,
  save,
}: {
  items: (House & { id: string })[];
  scope: "personal" | "house";
  canWithdraw: boolean;
  busy: boolean;
  save: Save;
}) {
  return items.map((item) => (
    <div className="setting-row" key={item.id}>
      <div className="setting-text">
        <div className="setting-name">
          {item.kind === "profile"
            ? "Email profile"
            : `${audienceLabels[item.audience]} · ${purposeLabels[item.purpose]}`}
        </div>
        <div style={preservedText}>{item.sample}</div>
      </div>
      {canWithdraw && (
        <button
          className={secondary}
          type="button"
          disabled={busy}
          onClick={() => void save({ action: "withdraw", id: item.id, scope }, "Example withdrawn.")}
        >
          {scope === "personal" ? "Withdraw personal example" : `Withdraw House ${item.kind}`}
        </button>
      )}
    </div>
  ));
}

function PrivateReview({
  access,
  items,
  busy,
  save,
}: {
  access: Access;
  items: Voice["personal"];
  busy: boolean;
  save: Save;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const selectedIds = new Set(items.map(({ activity_id }) => activity_id));
  const search = query.trim();
  const canSearch = isVoiceText(search, voiceQueryLimit);

  async function lookup(candidate?: Candidate) {
    setSource(null);
    setReading(true);
    setNotice("");
    try {
      if (candidate) {
        const input = { activity_id: candidate.activity_id };
        const preview = await readJson(access, `${path}/preview`, voicePreview, input);
        if (!access.signal.aborted) setSource({ ...candidate, ...preview });
      } else if (canSearch) {
        setResults(null);
        const { items } = await readJson(access, `${path}/candidates`, voiceCandidates, { query: search });
        if (!access.signal.aborted) setResults(items);
      }
    } catch {
      if (!access.signal.aborted)
        setNotice(candidate ? "Source preview is unavailable." : "Sent email search is unavailable.");
    } finally {
      if (!access.signal.aborted) setReading(false);
    }
  }

  return (
    <>
      <form
        className="setting-row"
        onSubmit={(event) => {
          event.preventDefault();
          void lookup();
        }}
      >
        <label className="setting-text">
          <span className="setting-name">Search your sent email</span>
          <input
            type="search"
            value={query}
            maxLength={voiceQueryLimit}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <button className={secondary} type="submit" disabled={reading || busy || !canSearch}>
          Search
        </button>
      </form>
      {results?.map((candidate) => (
        <div className="setting-row" key={candidate.activity_id}>
          <button
            className={secondary}
            type="button"
            disabled={reading || busy || selectedIds.has(candidate.activity_id)}
            style={{ whiteSpace: "normal", overflowWrap: "anywhere", maxInlineSize: "100%" }}
            onClick={() => void lookup(candidate)}
          >
            {candidate.subject || "No subject"} · {date.format(new Date(candidate.happened_at))}
            {selectedIds.has(candidate.activity_id) && " · Saved"}
          </button>
        </div>
      ))}
      {results?.length === 0 && <p>No matching sent email.</p>}
      <p role="status">{reading ? "Reading sent email…" : notice}</p>
      {source && (
        <section className="setting-row" aria-label="Private source review">
          <div className="setting-text">
            <h4>Private source review</h4>
            <p style={preservedText}>{source.authored ?? "Verify the wording in Sent before choosing this email."}</p>
          </div>
          <button type="button" className={secondary} disabled={busy} onClick={() => setSource(null)}>
            Close source
          </button>
          <div style={{ flexBasis: "100%", minInlineSize: 0 }}>
            <p className="setting-hint">
              Skip generated, bulk, automatic, forwarded or uncertain email. Remove names, dates, amounts, links,
              signatures, quotes and identifying details from the sample.
            </p>
            <SampleEditor
              key={source.activity_id}
              kind="personal"
              busy={busy}
              activityId={source.activity_id}
              save={async (edit, message) => {
                const saved = await save(edit, message);
                if (saved) setSource(null);
                return saved;
              }}
            />
          </div>
        </section>
      )}
      <SavedExamples
        items={items.map((item) => ({ ...item, kind: "example" }))}
        scope="personal"
        canWithdraw
        busy={busy}
        save={save}
      />
      {items.length === 0 && <p>No personal examples.</p>}
    </>
  );
}

const knowledgePath = "/api/engine/knowledge";
const guidanceTopic = "doc_behavior";
const revisionKey = z.object({ item_id: z.uuid(), version: z.int().positive() });
const guidanceRows = z.object({
  revisions: z.array(
    revisionKey.extend({
      title: z.string(),
      notes: z.string().nullable(),
      current: z.boolean(),
      private: z.boolean(),
      status: z.string(),
      scopes: z.array(z.unknown()),
      topics: z.array(z.object({ topic: z.string() })),
      sources: z.array(
        z.object({
          locator: z.string().nullish(),
          observed_on: z.string().nullish(),
          activity_id: z.uuid().nullish(),
          document_id: z.uuid().nullish(),
          deal_id: z.uuid().nullish(),
        }),
      ),
    }),
  ),
});
type Guidance = z.infer<typeof guidanceRows>["revisions"][number];
type RevisionKey = z.infer<typeof revisionKey>;
const reviewLink = ({ item_id, version }: RevisionKey) => `/knowledge?item=${item_id}&version=${version}`;
const displayGuidanceTitle = (title: string) => title.replace(/^House writing rule \d+:\s*/i, "");

function GuidanceSettings({ access }: { access: Access }) {
  const [rows, setRows] = useState<Guidance[] | "unavailable" | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [locator, setLocator] = useState("");
  const [draft, setDraft] = useState<{ key: RevisionKey; withdrawal: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<{ intent: string; key: string } | null>(null);

  useEffect(() => {
    const url = `${knowledgePath}?kind=procedure&topic=${guidanceTopic}`;
    void readJson(access, url, guidanceRows).then(
      ({ revisions }) => {
        if (!access.signal.aborted) setRows(revisions.filter((row) => !row.private && row.scopes.length === 0));
      },
      () => {
        if (!access.signal.aborted) setRows("unavailable");
      },
    );
  }, [access]);

  async function prepare(row?: Guidance) {
    if (saving) return;
    const target = row ? `${knowledgePath}/${row.item_id}/revisions` : `${knowledgePath}/drafts`;
    const body = row
      ? {
          version: row.version,
          revision: { title: row.title, notes: row.notes },
          sources: row.sources,
          scopes: [],
          topics: row.topics.map(({ topic }) => topic),
        }
      : {
          kind: "procedure",
          revision: { title: title.trim(), notes: notes.trim() },
          sources: [{ locator: locator.trim() }],
          scopes: [],
          topics: [guidanceTopic],
        };
    const intent = JSON.stringify({ target, body });
    const key = pending?.intent === intent ? pending.key : crypto.randomUUID();
    setPending({ intent, key });
    setNotice("");
    setSaving(true);
    try {
      const result = await readJson(access, target, revisionKey, { ...body, idempotency_key: key });
      if (access.signal.aborted) return;
      setDraft({ key: result, withdrawal: Boolean(row) });
      setPending(null);
      if (!row) {
        setTitle("");
        setNotes("");
        setLocator("");
      }
    } catch {
      if (!access.signal.aborted) setNotice("Couldn’t prepare the draft. Refresh if the revision has changed.");
    } finally {
      if (!access.signal.aborted) setSaving(false);
    }
  }
  const fields = [title, notes, locator].map((field) => field.trim());
  const known = Array.isArray(rows) ? rows : [];
  const newest = new Map<string, Guidance>();
  for (const row of known) {
    if ((newest.get(row.item_id)?.version ?? 0) < row.version) newest.set(row.item_id, row);
  }
  return (
    <section aria-labelledby="doc-conversational-voice">
      <h3 id="doc-conversational-voice">Conversational voice</h3>
      <p className="setting-hint">Tell Doc how to write for both of you.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void prepare();
        }}
      >
        <fieldset className="standing-job-fields" disabled={saving} aria-label="Conversational guidance draft">
          <label className="setting-row">
            <span className="setting-name">Guidance title</span>
            <input required value={title} onChange={(event) => setTitle(event.currentTarget.value)} />
          </label>
          <label className="setting-row" style={textareaRow}>
            <span className="setting-name">Guidance</span>
            <textarea
              style={textareaLayout}
              required
              value={notes}
              rows={3}
              onFocus={revealTextarea}
              onChange={(event) => setNotes(event.currentTarget.value)}
            />
          </label>
          <label className="setting-row">
            <span className="setting-name">Shared source</span>
            <input required value={locator} onChange={(event) => setLocator(event.currentTarget.value)} />
          </label>
          <div className="pref-act">
            <button
              type="submit"
              className={fields.some(Boolean) ? primary : secondary}
              disabled={!fields.every(Boolean)}
            >
              Save guidance draft
            </button>
          </div>
        </fieldset>
      </form>
      <p role="status">{saving ? "Preparing draft…" : notice}</p>
      {draft && (
        <p>
          <a href={reviewLink(draft.key)}>{draft.withdrawal ? "Review withdrawal draft" : "Review guidance draft"}</a>
        </p>
      )}
      {rows === "unavailable" && <p>Conversational guidance is unavailable.</p>}
      {known
        .filter((row) => row.current)
        .map((row) => {
          const latest = newest.get(row.item_id);
          const canPrepare = latest?.version === row.version && draft?.key.item_id !== row.item_id;
          return (
            <div className="setting-row" key={row.item_id}>
              <a href={reviewLink(row)}>{displayGuidanceTitle(row.title)}</a>
              {canPrepare ? (
                <button type="button" className={secondary} disabled={saving} onClick={() => void prepare(row)}>
                  Remove rule
                </button>
              ) : (
                latest && latest !== row && <a href={reviewLink(latest)}>Review latest revision</a>
              )}
            </div>
          );
        })}
      {[...newest.values()]
        .filter(
          (row) =>
            ["draft", "proposed"].includes(row.status) &&
            !known.some((prior) => prior.item_id === row.item_id && prior.current),
        )
        .map((row) => (
          <p key={row.item_id}>
            <a href={reviewLink(row)}>{displayGuidanceTitle(row.title)}</a>
          </p>
        ))}
    </section>
  );
}

function WritingVoice({ access, readOnly }: { access: Access; readOnly: boolean }) {
  const [view, setView] = useState<Voice | "unavailable" | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ scope: "personal" | "house"; text: string } | null>(null);
  const pending = useRef<{ intent: string; key: string } | null>(null);
  const writing = useRef(false);

  useEffect(() => {
    // The Engine refuses Writing voice to a read-only session, so asking would only fail.
    if (readOnly) return;
    void readJson(access, path, voice).then(
      (value) => {
        if (!access.signal.aborted) setView(value);
      },
      () => {
        if (!access.signal.aborted) setView("unavailable");
      },
    );
  }, [access, readOnly]);

  async function save(edit: VoiceEdit, success: string) {
    if (writing.current || access.signal.aborted) return false;
    writing.current = true;
    setSaving(true);
    setNotice(null);
    const scope = edit.action === "withdraw" ? edit.scope : edit.action === "select" ? "personal" : "house";
    const intent = JSON.stringify(edit);
    const key = pending.current?.intent === intent ? pending.current.key : crypto.randomUUID();
    pending.current = { intent, key };
    try {
      await readJson(access, path, voiceReceipt, { ...edit, idempotency_key: key });
      const next = await readJson(access, path, voice);
      if (access.signal.aborted) return false;
      setView(next);
      setNotice({ scope, text: success });
      pending.current = null;
      return true;
    } catch {
      if (!access.signal.aborted)
        setNotice({ scope, text: "Couldn’t confirm the change. Try again or reload Settings." });
      return false;
    } finally {
      writing.current = false;
      if (!access.signal.aborted) setSaving(false);
    }
  }

  return (
    <section className="card doc-preference-settings" aria-labelledby="doc-writing-voice">
      <h2 id="doc-writing-voice">Writing voice</h2>
      {readOnly && <p>Writing voice isn’t shown in a read-only session.</p>}
      {!readOnly && view === null && <p role="status">Loading writing voice…</p>}
      {view === "unavailable" && <p role="status">Writing voice is unavailable.</p>}
      {view && view !== "unavailable" && (
        <>
          <section aria-labelledby="doc-voice-only-me">
            <h3 id="doc-voice-only-me">Only me</h3>
            <p className="setting-hint">
              For your email drafts. Check which model will process a draft before using a personal example. Your Mac
              can call a remote model.
            </p>
            <PrivateReview access={access} items={view.personal} busy={saving} save={save} />
            <p role="status">{notice?.scope === "personal" ? notice.text : ""}</p>
          </section>
          <section aria-labelledby="doc-voice-house">
            <h3 id="doc-voice-house">House</h3>
            {view.house.length === 0 && <p>No House examples or profile.</p>}
            <SavedExamples items={view.house} scope="house" canWithdraw={view.curator} busy={saving} save={save} />
            {view.curator && (
              <SampleEditor
                kind="house"
                busy={saving}
                save={save}
                profileExists={view.house.some((item) => item.kind === "profile")}
              />
            )}
            <p role="status">{notice?.scope === "house" ? notice.text : ""}</p>
          </section>
        </>
      )}
      <GuidanceSettings access={access} />
    </section>
  );
}

export function DocVoiceSettings({ request }: { request: DocLinkRequest }) {
  const [access, setAccess] = useState<Access | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setAccess({ request, signal: controller.signal });
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setAccess(null);
      },
      { signal: controller.signal, once: true },
    );
    return () => controller.abort();
  }, [request]);
  return access && <WritingVoice access={access} readOnly={privateSession()?.readOnly === true} />;
}
