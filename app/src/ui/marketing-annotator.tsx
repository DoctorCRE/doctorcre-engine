import { type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import type { VisualAnnotation, VisualRevision } from "./marketing.tsx";

type Point = Pick<Extract<VisualAnnotation, { kind: "pin" }>, "x" | "y">;
type Tool = VisualAnnotation["kind"];
type Gesture = { kind: "box"; start: Point } | { kind: "path"; points: Point[] };
type SurfaceEvents = {
  onPointerDown: (event: PointerEvent<SVGSVGElement>) => void;
  onPointerMove: (event: PointerEvent<SVGSVGElement>) => void;
  onPointerUp: (event: PointerEvent<SVGSVGElement>) => void;
  onPointerCancel: () => void;
};

const scale = 1000;
const maxMarks = 30;
const maxCommentLength = 1000;
const maxPathPoints = 200;
const tools: { kind: Tool; label: string }[] = [
  { kind: "pin", label: "Pin" },
  { kind: "box", label: "Box" },
  { kind: "path", label: "Draw" },
];

function annotationOrigin(mark: VisualAnnotation) {
  return mark.kind === "path" ? mark.points[0] : mark;
}

function AnnotationImage({
  src,
  alt,
  marks,
  pending,
  surface,
}: {
  src: string;
  alt: string;
  marks: VisualAnnotation[];
  pending?: VisualAnnotation | null;
  surface?: SurfaceEvents;
}) {
  return (
    <span className="marketing-annotation-image">
      <img src={src} alt={alt} draggable={false} />
      {(surface || marks.length > 0) && (
        <svg
          className={surface ? "marketing-mark-layer is-drawing" : "marketing-mark-layer"}
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          role={surface && "img"}
          aria-label={surface && "Annotation surface"}
          aria-hidden={!surface || undefined}
          {...surface}
        >
          {(pending ? [...marks, pending] : marks).map((mark) => {
            if (mark.kind === "pin") return null;
            const shape =
              mark.kind === "box" ? (
                <rect x={mark.x * scale} y={mark.y * scale} width={mark.width * scale} height={mark.height * scale} />
              ) : (
                <polyline points={mark.points.map(({ x, y }) => `${x * scale},${y * scale}`).join(" ")} />
              );
            return <g key={mark.id}>{shape}</g>;
          })}
        </svg>
      )}
      {marks.map((mark, index) => {
        const point = annotationOrigin(mark);
        return (
          point && (
            <span
              key={mark.id}
              className="marketing-mark-number"
              style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
              aria-hidden="true"
            >
              {index + 1}
            </span>
          )
        );
      })}
    </span>
  );
}

export function VisualComparison({
  original,
  replacement,
  revision,
  alt,
  onAnnotate,
}: {
  original: string;
  replacement: string;
  revision: VisualRevision;
  alt: string;
  onAnnotate: (() => void) | undefined;
}) {
  const [comparing, setComparing] = useState(false);
  const [before, setBefore] = useState(false);
  const [showPins, setShowPins] = useState(false);
  const showBefore = comparing && before;
  const image = (
    <AnnotationImage
      src={showBefore ? original : replacement}
      alt={comparing ? `${alt}, ${before ? "before" : "after"}` : alt}
      marks={showBefore && showPins ? revision.annotations : []}
    />
  );
  return (
    <>
      {onAnnotate && !showBefore ? (
        <button className="marketing-image-button" type="button" aria-label="Annotate this image" onClick={onAnnotate}>
          {image}
        </button>
      ) : (
        image
      )}
      <div className="marketing-actions marketing-compare">
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          aria-pressed={comparing}
          onClick={() => setComparing(!comparing)}
        >
          Compare v1 / v2
        </button>
        {comparing && (
          <>
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-pressed={before}
              onClick={() => setBefore(true)}
            >
              Before (v1)
            </button>
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-pressed={!before}
              onClick={() => setBefore(false)}
            >
              After (v2)
            </button>
            {before && (
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                aria-pressed={showPins}
                onClick={() => setShowPins(!showPins)}
              >
                Show v1 pins
              </button>
            )}
          </>
        )}
      </div>
      {showBefore && showPins && revision.annotations.length > 0 && (
        <ol className="marketing-compare-notes" aria-label="Original annotations">
          {revision.annotations.map((mark, index) => (
            <li key={mark.id}>
              <b>{index + 1}</b> {mark.comment}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

type SpeechResult = {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
};
type Recognition = {
  lang: string;
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

function useDictation(append: (id: string, text: string) => void) {
  const speechWindow: SpeechWindow = window;
  const SpeechRecognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
  const current = useRef<Recognition | null>(null);
  const [listening, setListening] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const stop = useCallback(() => {
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
  }, []);
  useEffect(() => stop, [stop]);

  const dictate = (id: string) => {
    if (!SpeechRecognition) return;
    stop();
    setListening(null);
    setMessage("");
    if (id === listening) return;
    try {
      const recognition = new SpeechRecognition();
      current.current = recognition;
      recognition.lang = "en-US";
      recognition.onresult = ({ results }) => {
        if (current.current === recognition) {
          const transcript = Array.from(results, (result) => result[0]?.transcript ?? "")
            .join(" ")
            .trim();
          if (transcript) append(id, transcript);
        }
      };
      recognition.onerror = () => {
        if (current.current === recognition) setMessage("Voice dictation is unavailable. You can type your comment.");
      };
      recognition.onend = () => {
        if (current.current !== recognition) return;
        current.current = null;
        setListening(null);
      };
      recognition.start();
      setListening(id);
    } catch {
      current.current = null;
      setMessage("Voice dictation is unavailable. You can type your comment.");
    }
  };
  return { supported: Boolean(SpeechRecognition), dictate, listening, message };
}

const unit = (value: number) => Math.max(0, Math.min(1, value));
function imagePoint(event: PointerEvent<SVGSVGElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: unit((event.clientX - rect.left) / rect.width), y: unit((event.clientY - rect.top) / rect.height) };
}

function stroke(gesture: Gesture, point: Point, id: string): VisualAnnotation {
  if (gesture.kind === "path") return { id, kind: "path", points: [...gesture.points, point], comment: "" };
  return {
    id,
    kind: "box",
    x: Math.min(gesture.start.x, point.x),
    y: Math.min(gesture.start.y, point.y),
    width: Math.abs(gesture.start.x - point.x),
    height: Math.abs(gesture.start.y - point.y),
    comment: "",
  };
}

function samplePath(points: Point[]) {
  if (points.length <= maxPathPoints) return points;
  const step = (points.length - 1) / (maxPathPoints - 1);
  const indices = new Set(Array.from({ length: maxPathPoints }, (_, index) => Math.round(index * step)));
  return points.filter((_, index) => indices.has(index));
}

export function Annotator({
  src,
  revision,
  busy,
  feedback,
  onClose,
  onSubmit,
  onDismiss,
}: {
  src: string;
  revision: VisualRevision | undefined;
  busy: boolean;
  feedback: string;
  onClose: () => void;
  onSubmit: (note: string | null, marks: VisualAnnotation[]) => void;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tool, setTool] = useState<Tool>("pin");
  const [marks, setMarks] = useState(revision?.annotations ?? []);
  const [note, setNote] = useState(revision?.note ?? "");
  const [pending, setPending] = useState<VisualAnnotation | null>(null);
  const missingComment = marks.some(({ comment }) => !comment.trim());
  const canSubmit = !busy && !missingComment && (marks.length > 0 || Boolean(note.trim()));
  const gesture = useRef<{ pointer: number; shape: Gesture | { kind: "pin" } } | null>(null);
  const dictation = useDictation((id, transcript) =>
    setMarks((marks) =>
      marks.map((mark) =>
        mark.id === id
          ? { ...mark, comment: `${mark.comment.trim()} ${transcript}`.trim().slice(0, maxCommentLength) }
          : mark,
      ),
    ),
  );

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const clear = () => {
    gesture.current = null;
    setPending(null);
  };
  const surface: SurfaceEvents = {
    onPointerDown: (event) => {
      if (busy || marks.length >= maxMarks || event.button !== 0 || gesture.current) return;
      const point = imagePoint(event);
      const shape =
        tool === "box"
          ? { kind: tool, start: point }
          : tool === "path"
            ? { kind: tool, points: [point] }
            : { kind: tool };
      gesture.current = { pointer: event.pointerId, shape };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event) => {
      const active = gesture.current;
      if (active?.pointer !== event.pointerId || active.shape.kind === "pin") return;
      const point = imagePoint(event);
      setPending(stroke(active.shape, point, "pending"));
      if (active.shape.kind === "path") {
        const last = active.shape.points.at(-1);
        if (last && Math.hypot(last.x - point.x, last.y - point.y) >= 0.004) active.shape.points.push(point);
      }
    },
    onPointerUp: (event) => {
      const active = gesture.current;
      if (active?.pointer !== event.pointerId) return;
      clear();
      const point = imagePoint(event);
      const id = crypto.randomUUID();
      const mark: VisualAnnotation =
        active.shape.kind === "pin" ? { kind: "pin", id, ...point, comment: "" } : stroke(active.shape, point, id);
      if (mark.kind === "box" && (!mark.width || !mark.height)) return;
      if (mark.kind === "path" && mark.points.every(({ x, y }) => x === point.x && y === point.y)) return;
      const savedMark = mark.kind === "path" ? { ...mark, points: samplePath(mark.points) } : mark;
      setMarks((marks) => [...marks, savedMark]);
    },
    onPointerCancel: clear,
  };

  return (
    <dialog
      className="marketing-annotator"
      ref={dialog}
      aria-labelledby="marketing-annotator-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="marketing-annotator-head">
        <h2 id="marketing-annotator-title">Annotate image</h2>
        <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={onClose}>
          Close
        </button>
      </header>
      <form
        className="marketing-annotation-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          onSubmit(
            note.trim() || null,
            marks.map((mark) => ({ ...mark, comment: mark.comment.trim() })),
          );
        }}
      >
        <div className="marketing-annotation-canvas">
          <fieldset className="marketing-actions" aria-label="Annotation tools" disabled={busy}>
            {tools.map(({ kind, label }) => (
              <button
                key={kind}
                className="v2-btn v2-btn--secondary"
                type="button"
                aria-pressed={tool === kind}
                onClick={() => setTool(kind)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <AnnotationImage src={src} alt="Image to revise" marks={marks} surface={surface} pending={pending} />
        </div>
        <div className="marketing-annotation-fields">
          <ol className="marketing-annotation-comments" aria-label="Annotations">
            {marks.map((mark, index) => (
              <li key={mark.id}>
                <label>
                  {index + 1}. {tools.find(({ kind }) => kind === mark.kind)?.label} comment
                  <textarea
                    rows={2}
                    required
                    maxLength={maxCommentLength}
                    value={mark.comment}
                    disabled={busy}
                    onChange={(event) => {
                      const comment = event.currentTarget.value;
                      setMarks((marks) => marks.map((item) => (item.id === mark.id ? { ...item, comment } : item)));
                    }}
                  />
                </label>
                <div className="marketing-actions">
                  {dictation.supported && (
                    <button
                      className="v2-btn v2-btn--secondary"
                      type="button"
                      disabled={busy}
                      aria-label={
                        dictation.listening === mark.id
                          ? `Stop dictation for mark ${index + 1}`
                          : `Dictate comment for mark ${index + 1}`
                      }
                      onClick={() => dictation.dictate(mark.id)}
                    >
                      <svg
                        className="v2-icon"
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        aria-hidden="true"
                      >
                        <rect x="6" y="1.5" width="4" height="8" rx="2" />
                        <path d="M4 7v1a4 4 0 0 0 8 0V7M8 12v2.5m-2.5 0h5" />
                      </svg>
                      {dictation.listening === mark.id ? "Stop" : "Dictate"}
                    </button>
                  )}
                  <button
                    className="v2-btn v2-btn--quiet"
                    type="button"
                    disabled={busy}
                    aria-label={`Delete mark ${index + 1}`}
                    onClick={() => setMarks((marks) => marks.filter(({ id }) => id !== mark.id))}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {marks.length >= maxMarks && <p role="status">Delete a mark to add another.</p>}
          {dictation.message && <p role="status">{dictation.message}</p>}
          <label>
            Revision note
            <textarea rows={3} value={note} disabled={busy} onChange={(event) => setNote(event.currentTarget.value)} />
          </label>
          {feedback && <p role="status">{feedback}</p>}
          {missingComment && <p id="marketing-mark-comment-required">Add a comment for each mark.</p>}
          <div className="marketing-actions">
            <button
              className="v2-btn v2-btn--primary"
              type="submit"
              disabled={!canSubmit}
              aria-describedby={missingComment ? "marketing-mark-comment-required" : undefined}
            >
              Submit visual revision
            </button>
            {revision && (
              <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={onDismiss}>
                Dismiss revision
              </button>
            )}
          </div>
        </div>
      </form>
    </dialog>
  );
}
