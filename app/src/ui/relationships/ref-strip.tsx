import { type StripMark, type StripMonth, stripMarks } from "../../../../shared/relationships-ref-wire.ts";

const MARKS: Readonly<Record<StripMark, string>> = {
  referral: "Referral",
  contact: "Contact",
  offer: "Offer",
  outcome: "Outcome",
};
const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", year: "numeric" });

/** One column a month and one row for each kind of event, then the same months in words. */
export function Strip({ months }: { months: StripMonth[] }) {
  const ends = [months[0], months.at(-1)].flatMap((end) => end ?? []);
  return (
    <>
      <div className="rmap-strip">
        <ul aria-hidden="true">
          {stripMarks.map((mark) => (
            <li key={mark}>{MARKS[mark]}</li>
          ))}
        </ul>
        <ol aria-label="Each month, oldest first">
          {months.map(({ month, marks, summary }) => (
            <li key={month} data-month={month}>
              <span role="img" aria-label={summary} title={summary}>
                {marks.map((mark) => (
                  <i key={mark} data-mark={mark} />
                ))}
              </span>
            </li>
          ))}
        </ol>
        <p aria-hidden="true">
          {ends.map(({ month }) => (
            <span key={month}>{monthName.format(new Date(month))}</span>
          ))}
        </p>
      </div>
      <details className="rmap-months">
        <summary>Read month by month</summary>
        <ol>
          {months.map(({ month, summary }) => (
            <li key={month}>{summary}</li>
          ))}
        </ol>
      </details>
    </>
  );
}
