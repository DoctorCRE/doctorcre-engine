import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type QuestionRecall, recallQuestion } from "./doc-chat-composer.ts";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { questionCountFrom, questionLimit, type TextDraft, validQuestion } from "./doc-chat-launch.ts";
import type { DraftField } from "./doc-chat-requests.ts";
import type { Turn } from "./doc-chat-schemas.ts";
import type { useDocQuickActions } from "./doc-quick-actions.tsx";
import { isTextEntry, submitOnEnter } from "./keyboard-input.ts";

export type DocComposerHandle = {
  read(): string;
  write(text: string, caret?: number): void;
  show(text: string, caret?: boolean | number): void;
  append(text: string, separator?: string): void;
  clear(): void;
  resetRecall(): void;
};

export type DocComposerControlsProps = {
  handleRef: RefObject<DocComposerHandle | null>;
  questionBox: RefObject<HTMLTextAreaElement | null>;
  privateDraft: RefObject<((field: DraftField, id: string | null) => TextDraft) | null>;
  draftKey: string | null;
  launch: boolean;
  placeholder: string;
  disabled: boolean;
  readOnly: boolean;
  baseCanSend: boolean;
  allowBlankQuote: boolean;
  activeTurn: Turn | undefined;
  stopDisabled: boolean;
  questions: readonly string[];
  quickActionsInput: ReturnType<typeof useDocQuickActions>["input"];
  onQuickActionUpdate: (box: HTMLTextAreaElement) => void;
  onQuickActionKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
  onStop: (turn: Turn) => void;
  onSend: (focusComposer: boolean) => void;
  onHasQuestionChange: (hasQuestion: boolean) => void;
  leadingTools: ReactNode;
  modelButton: ReactNode;
  children: ReactNode;
};

export function DocComposerControls({
  handleRef,
  questionBox,
  privateDraft,
  draftKey,
  launch,
  placeholder,
  disabled,
  readOnly,
  baseCanSend,
  allowBlankQuote,
  activeTurn,
  stopDisabled,
  questions,
  quickActionsInput,
  onQuickActionUpdate,
  onQuickActionKeyDown,
  onStop,
  onSend,
  onHasQuestionChange,
  leadingTools,
  modelButton,
  children,
}: DocComposerControlsProps) {
  const [question, setQuestion] = useState("");
  const questionRef = useRef("");
  const restoreCaret = useRef<boolean | number>(false);
  const recall = useRef<QuestionRecall>(null);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const hasQuestionRef = useRef(false);
  const onHasQuestionChangeRef = useRef(onHasQuestionChange);
  onHasQuestionChangeRef.current = onHasQuestionChange;

  const syncQuestion = useCallback((next: string) => {
    questionRef.current = next;
    setQuestion(next);
    const nextHas = next.length > 0;
    if (nextHas !== hasQuestionRef.current) {
      hasQuestionRef.current = nextHas;
      onHasQuestionChangeRef.current(nextHas);
    }
  }, []);

  const showQuestion = useCallback(
    (text: string, caret: boolean | number = true) => {
      restoreCaret.current = caret;
      syncQuestion(text);
    },
    [syncQuestion],
  );

  const writeQuestion = useCallback(
    (text: string, caret?: number) => {
      recall.current = null;
      privateDraft.current?.("doc-question", draftKeyRef.current).write(text);
      showQuestion(text, caret);
    },
    [privateDraft, showQuestion],
  );

  useImperativeHandle(
    handleRef,
    () => ({
      read: () => questionRef.current,
      write: writeQuestion,
      show: showQuestion,
      append(text: string, separator = "") {
        const current = questionRef.current;
        writeQuestion(current ? `${current}${separator}${text}` : text);
      },
      clear() {
        recall.current = null;
        restoreCaret.current = false;
        syncQuestion("");
      },
      resetRecall() {
        recall.current = null;
      },
    }),
    [showQuestion, syncQuestion, writeQuestion],
  );

  useLayoutEffect(() => {
    const box = questionBox.current;
    if (!box) return;
    box.style.height = "auto";
    if (question) box.style.height = `${box.scrollHeight}px`;
    const caret = restoreCaret.current;
    if (caret === false) return;
    restoreCaret.current = false;
    if (launch && document.activeElement !== document.body && !box.closest("dialog")?.contains(document.activeElement))
      return;
    box.focus();
    const position = caret === true ? box.value.length : caret;
    box.setSelectionRange(position, position);
  }, [question, launch, questionBox]);

  const questionLength = [...question].length;
  const showCount = questionLength >= questionCountFrom;
  const hasBlankQuoteAsk = allowBlankQuote && question.trim().length === 0 && !question.includes("\0");
  const canSend = baseCanSend && (validQuestion(question, questionLength) || hasBlankQuoteAsk);
  const stopTurn = question === "" ? activeTurn : undefined;

  return (
    <>
      <label className="sr-only" htmlFor="docQuestion">
        Question for Doc
      </label>
      <textarea
        ref={questionBox}
        id="docQuestion"
        {...quickActionsInput}
        aria-describedby={showCount ? "docQuestionLength" : undefined}
        rows={1}
        placeholder={placeholder}
        data-slash-search
        aria-keyshortcuts="/"
        value={question}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => {
          const value = event.currentTarget.value;
          recall.current = null;
          privateDraft.current?.("doc-question", draftKeyRef.current).write(value);
          syncQuestion(value);
          onQuickActionUpdate(event.currentTarget);
        }}
        onKeyDown={(event) => {
          const plain =
            !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
          if (plain && onQuickActionKeyDown(event)) return;
          const step = plain && recallQuestion(event.key, event.currentTarget, questions, recall.current);
          if (step) {
            event.preventDefault();
            recall.current = step.recall;
            // Stepping through past questions leaves the saved draft alone until the partner edits or sends.
            showQuestion(step.text);
            return;
          }
          if (
            event.key === "Enter" &&
            event.metaKey &&
            !event.shiftKey &&
            !event.altKey &&
            !event.ctrlKey &&
            !isTextEntry(event.nativeEvent)
          ) {
            event.preventDefault();
            if (!event.repeat) onSend(true);
            return;
          }
          submitOnEnter(event.nativeEvent, () => event.currentTarget.form?.requestSubmit());
        }}
      />
      {children}
      <div className="doc-chat__tools">
        {leadingTools}
        {showCount && (
          <small id="docQuestionLength" data-over={questionLength > questionLimit || undefined}>
            {questionLength.toLocaleString("en-US")} / {questionLimit.toLocaleString("en-US")}
          </small>
        )}
        {modelButton}
        {stopTurn ? (
          <button
            className="v2-btn v2-btn--secondary v2-btn--icon doc-chat__send"
            type="button"
            disabled={stopDisabled}
            aria-label="Stop"
            title="Stop"
            onClick={() => onStop(stopTurn)}
          >
            <Icon path={icons.stop} />
          </button>
        ) : (
          <button
            className={`v2-btn v2-btn--icon ${canSend && question.trim() ? "v2-btn--primary" : "v2-btn--secondary"} doc-chat__send`}
            type="submit"
            disabled={!canSend}
            title="Send"
          >
            <Icon path={icons.send} />
            <span className="sr-only">Send</span>
          </button>
        )}
      </div>
    </>
  );
}
