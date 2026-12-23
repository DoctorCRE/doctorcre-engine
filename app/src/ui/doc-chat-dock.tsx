import type { DragEvent as ReactDragEvent, RefObject } from "react";
import type { z } from "zod";
import type { DocTemplateReview } from "../../../shared/doc.ts";
import { fileExtensions } from "./deal-document-upload.tsx";
import { QuestionPicture } from "./doc-chat-attachments.tsx";
import { DocComposerControls, type DocComposerHandle } from "./doc-chat-composer.tsx";
import {
  DocRecordPicker,
  FiledDocumentText,
  MacStatus,
  recordChoiceLabel,
  sourceIcon,
  WorkflowRecordBadge,
} from "./doc-chat-display.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { questionFileTypes, safeEmailQuoteHref, type TextDraft } from "./doc-chat-launch.ts";
import type { EmailRevisionSelection } from "./doc-chat-proposals.tsx";
import type { DraftField } from "./doc-chat-requests.ts";
import {
  type DocumentSkill,
  type displayedFiledText,
  type EmailQuoteAsk,
  type FiledDocument,
  type LinkedRecord,
  type RecordPicks,
  savedModelChoice,
  type Turn,
} from "./doc-chat-schemas.ts";
import { EditQuestion } from "./doc-chat-turn.tsx";
import { emailField, emailFieldLabels } from "./doc-email-card.tsx";
import { type DocChoice, type DocLink, type DocPicker, providerNames } from "./doc-link.ts";
import { DocModelPicker, SecondOpinionPicker } from "./doc-model-picker.tsx";
import {
  GuidanceReview,
  type QuickChoice,
  TemplatePrerequisites,
  type useDocQuickActions,
} from "./doc-quick-actions.tsx";
import { sourceExcerptText } from "./home/source-excerpt.ts";

const documentPrompts = {
  client_website: "Drop MLS reports or paste property links",
  compare_lois: "Ask Doc or drop LOIs",
  requirement_email: "Ask Doc or drop a document",
  presentation: "Ask Doc to edit this presentation",
  lead_outreach: "Ask Doc or drop a document",
};

export type DocumentUpload = { file: File; key: string };

export type FilingState =
  | { kind: "idle" | "filing" }
  | { kind: "notice"; message: string }
  | { kind: "retry"; attempt: DocumentUpload };

export type QuestionFile = { id: string; file: File };

type OfferedQuestion = { text: string; label: string };

type QuotedEmail = {
  context: EmailQuoteAsk;
  sender: string | null;
  subject: string | null;
  href: string | null;
};

type DockDocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type DockReadFiledText = (
  record: { kind: "deal" | "lead"; id: string },
  documentId: string,
  signal: AbortSignal,
  extractionId?: string,
) => Promise<z.infer<typeof displayedFiledText>>;

type DockLoadTemplateReview = (id: string, signal: AbortSignal) => Promise<DocTemplateReview | null>;

type OpinionModelsResult = {
  originalProvider: DocChoice["provider"] | undefined;
  providers: DocPicker["providers"];
};

type DocChatDockProps = {
  ready: boolean;
  id: string | null;
  composerId: string | null;
  busy: boolean;
  hasPendingAsk: boolean;
  composerReadOnly: boolean;
  newEmptyChat: boolean;
  panel: boolean;
  launch: { send?: boolean | undefined } | undefined;
  offeredQuestion: OfferedQuestion | null;
  onClearOfferedQuestion: () => void;
  writeQuestion: (text: string, caret?: number) => void;
  draggingFile: boolean;
  onDraggingFileChange: (dragging: boolean) => void;
  canAttach: boolean;
  chooseAttachments: (files: File[]) => void;
  sendQuestion: (focusComposer?: boolean) => void;
  emailQuote: QuotedEmail | undefined;
  emailQuoteMessage: string | undefined;
  onRemoveEmailQuote: () => void;
  initialTourAsk: { id: string } | undefined;
  liveMode: boolean;
  linked: LinkedRecord | undefined;
  linkedLabel: string | undefined;
  choice: QuickChoice | undefined;
  onQuickActionChange: (choice: QuickChoice | undefined) => void;
  hasWorkflowContext: boolean;
  templateDealId: string | undefined;
  loadTemplateReview: DockLoadTemplateReview;
  pickedRecords: RecordPicks;
  onPickedRecordsChange: (records: RecordPicks) => void;
  onClearRejectedComparison: () => void;
  questionFiles: readonly QuestionFile[];
  onQuestionFilesChange: (updater: (files: QuestionFile[]) => QuestionFile[]) => void;
  questionFileMessage: string | undefined;
  onClearQuestionFileMessage: () => void;
  documents: readonly FiledDocument[];
  onDocumentsChange: (updater: (files: FiledDocument[]) => FiledDocument[]) => void;
  filingRecord: DocumentSkill | undefined;
  filing: FilingState;
  onFilingChange: (next: FilingState) => void;
  onFileDocument: (attempt: DocumentUpload) => void;
  openDocument: FiledDocument | undefined;
  onOpenDocumentChange: (file: FiledDocument | undefined) => void;
  readFiledText: DockReadFiledText;
  emailRevision: EmailRevisionSelection | undefined;
  onEmailRevisionChange: (next: EmailRevisionSelection | undefined) => void;
  hasPlaybookTask: boolean;
  latest: Turn | undefined;
  playbookPicker: RefObject<HTMLSelectElement | null>;
  quickActions: ReturnType<typeof useDocQuickActions>;
  quickActionsReady: boolean;
  composer: RefObject<DocComposerHandle | null>;
  questionBox: RefObject<HTMLTextAreaElement | null>;
  documentInput: RefObject<HTMLInputElement | null>;
  modelPickerButton: RefObject<HTMLButtonElement | null>;
  privateDraft: RefObject<((field: DraftField, id: string | null) => TextDraft) | null>;
  baseCanSend: boolean;
  allowBlankQuote: boolean;
  activeTurn: Turn | undefined;
  questions: readonly string[];
  onStopTurn: (turn: Turn) => void;
  onHasQuestionChange: (hasQuestion: boolean) => void;
  canPick: boolean;
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
  macStatus: DocLink | null | undefined;
  needsModel: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChoiceSaved: (choice: DocPicker["choice"]) => void;
  edit: Turn | null;
  onEditChange: (turn: Turn | null) => void;
  opinionSource: Turn | null;
  onOpinionSourceChange: (turn: Turn | null) => void;
  opinionModels: (turn: Turn) => OpinionModelsResult;
  requestOpinion: (sourceId: string, choice: DocChoice) => Promise<string | undefined>;
  docFetch: DockDocFetch;
};

function composerPlaceholder(
  filingRecord: DocumentSkill | undefined,
  newEmptyChat: boolean,
  panel: boolean,
  quickActionsReady: boolean,
) {
  if (filingRecord) return documentPrompts[filingRecord.skill];
  if (newEmptyChat) return panel ? "Ask Doc a question" : "Ask about a deal, a lead, a client or your mail";
  return quickActionsReady ? "Ask Doc · type / for quick actions" : "Ask Doc";
}

function chosenModelLabel(modelPicker: DocPicker | undefined) {
  const firstChoice = modelPicker?.choice.first;
  const firstReport = modelPicker?.providers.find(({ provider }) => provider === firstChoice?.provider);
  const chosenModel = firstReport?.models.find(({ id }) => id === firstChoice?.model);
  return chosenModel?.label ?? (firstChoice && firstReport ? providerNames[firstChoice.provider] : "Choose model");
}

function recordPickLabel(quickRecordKind: string | undefined, firstPick: RecordPicks[number] | undefined) {
  if (quickRecordKind) return `Choose a ${quickRecordKind}`;
  return firstPick ? "Add a second record" : "Point Doc at a record";
}

function fileDragHandlers(
  canAttach: boolean,
  onDraggingFileChange: (dragging: boolean) => void,
  chooseAttachments: (files: File[]) => void,
) {
  return {
    onDragOver(event: ReactDragEvent<HTMLFormElement>) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (canAttach) onDraggingFileChange(true);
    },
    onDragLeave(event: ReactDragEvent<HTMLFormElement>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
        onDraggingFileChange(false);
    },
    onDrop(event: ReactDragEvent<HTMLFormElement>) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      onDraggingFileChange(false);
      chooseAttachments(Array.from(event.dataTransfer.files));
    },
  };
}

function DockIntro({
  newEmptyChat,
  panel,
  launch,
  offeredQuestion,
  writeQuestion,
  onClearOfferedQuestion,
}: Pick<
  DocChatDockProps,
  "newEmptyChat" | "panel" | "launch" | "offeredQuestion" | "writeQuestion" | "onClearOfferedQuestion"
>) {
  return (
    <>
      {newEmptyChat && !panel && <p className="doc-chat__empty">What do you need?</p>}
      {(newEmptyChat || launch?.send === false) && offeredQuestion && (
        <button
          type="button"
          className="v2-btn v2-btn--quiet"
          onClick={() => {
            writeQuestion(offeredQuestion.text);
            onClearOfferedQuestion();
          }}
        >
          {offeredQuestion.label}
        </button>
      )}
    </>
  );
}

function QuotedEmailPreview({
  emailQuote,
  disabled,
  onRemove,
}: {
  emailQuote: QuotedEmail;
  disabled: boolean;
  onRemove: () => void;
}) {
  const emailQuoteHref = safeEmailQuoteHref(emailQuote.href);
  const label = emailQuote.subject || (emailQuote.sender ? `From ${emailQuote.sender}` : "Quoted email");
  return (
    <section className="doc-chat__quote" aria-label="Quoted email">
      <div className="doc-chat__record-chips">
        {emailQuoteHref ? (
          <a className="doc-chat__record-chip" href={emailQuoteHref}>
            <Icon path={icons.mail} />
            <span>{label}</span>
          </a>
        ) : (
          <span className="doc-chat__record-chip">
            <Icon path={icons.mail} />
            <span>{label}</span>
          </span>
        )}
        <button
          type="button"
          className="doc-chat__icon"
          aria-label="Remove quoted email"
          disabled={disabled}
          onClick={onRemove}
        >
          <Icon path={icons.remove} />
        </button>
      </div>
      <blockquote>{sourceExcerptText(emailQuote.context.quote)}</blockquote>
    </section>
  );
}

function PickedRecordChips({
  pickedRecords,
  disabled,
  onChange,
  onClearRejectedComparison,
  onFocusComposer,
}: {
  pickedRecords: RecordPicks;
  disabled: boolean;
  onChange: (records: RecordPicks) => void;
  onClearRejectedComparison: () => void;
  onFocusComposer: () => void;
}) {
  if (!pickedRecords.length) return null;
  return (
    <div className="doc-chat__record-chips">
      {pickedRecords.map((record) => {
        const label = recordChoiceLabel(record, pickedRecords);
        return (
          <button
            key={record.ref.id}
            className="doc-chat__record-chip"
            type="button"
            aria-label={`Remove ${label}`}
            disabled={disabled}
            onClick={() => {
              const remaining = pickedRecords.find((pick) => pick !== record);
              onChange(remaining ? [remaining] : []);
              if (!remaining) onClearRejectedComparison();
              onFocusComposer();
            }}
          >
            <Icon path={sourceIcon[record.ref.kind]} />
            <span>{label}</span>
            <Icon path={icons.remove} />
          </button>
        );
      })}
    </div>
  );
}

function QuestionFileChips({
  questionFiles,
  questionFileMessage,
  disabled,
  onChange,
  onClearMessage,
}: {
  questionFiles: readonly QuestionFile[];
  questionFileMessage: string | undefined;
  disabled: boolean;
  onChange: (updater: (files: QuestionFile[]) => QuestionFile[]) => void;
  onClearMessage: () => void;
}) {
  return (
    <>
      {questionFiles.length > 0 && (
        <div className="doc-chat__record-chips">
          {questionFiles.map(({ id: fileId, file }) => (
            <div className="doc-chat__document-chip" key={fileId}>
              {file.type.startsWith("image/") && <QuestionPicture file={file} />}
              <span className="doc-chat__file-name" title={file.name}>
                {file.name}
              </span>
              <button
                className="doc-chat__icon"
                type="button"
                aria-label={`Remove ${file.name}`}
                disabled={disabled}
                onClick={() => {
                  onChange((files) => files.filter((selected) => selected.id !== fileId));
                  onClearMessage();
                }}
              >
                <Icon path={icons.remove} />
              </button>
            </div>
          ))}
        </div>
      )}
      {questionFileMessage && <p role="alert">{questionFileMessage}</p>}
    </>
  );
}

function FiledDocumentChips({
  documents,
  filing,
  disabled,
  onOpen,
  onChange,
  onFilingChange,
  onFocusComposer,
}: {
  documents: readonly FiledDocument[];
  filing: FilingState;
  disabled: boolean;
  onOpen: (file: FiledDocument) => void;
  onChange: (updater: (files: FiledDocument[]) => FiledDocument[]) => void;
  onFilingChange: (next: FilingState) => void;
  onFocusComposer: () => void;
}) {
  if (!documents.length) return null;
  return (
    <div className="doc-chat__record-chips">
      {documents.map((file) => (
        <div className="doc-chat__document-chip" key={file.document_id}>
          <button
            className="doc-chat__record-chip"
            type="button"
            aria-label={`Open text for ${file.name}`}
            onClick={() => onOpen(file)}
          >
            <span>{file.name}</span>
          </button>
          <button
            className="doc-chat__icon"
            type="button"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => {
              onChange((files) => files.filter((item) => item !== file));
              if (filing.kind === "notice") onFilingChange({ kind: "idle" });
              onFocusComposer();
            }}
          >
            <Icon path={icons.remove} />
          </button>
        </div>
      ))}
    </div>
  );
}

function EmailRevisionFieldset({
  emailRevision,
  disabled,
  onChange,
}: {
  emailRevision: EmailRevisionSelection | undefined;
  disabled: boolean;
  onChange: (next: EmailRevisionSelection | undefined) => void;
}) {
  if (!emailRevision) return null;
  return (
    <fieldset className="doc-chat__email-revision" disabled={disabled}>
      <legend>Which parts should Doc revise?</legend>
      {emailRevision.stale ? (
        <p role="alert">The email draft changed. Choose Ask Doc to revise on the latest card.</p>
      ) : (
        emailField.options.map((field) => (
          <label key={field}>
            <input
              type="checkbox"
              checked={emailRevision.context.email_revision.fields.includes(field)}
              onChange={(event) => {
                const { context } = emailRevision;
                const revision = context.email_revision;
                const fields = event.currentTarget.checked
                  ? [...revision.fields, field]
                  : revision.fields.filter((item) => item !== field);
                onChange({
                  context: { ...context, email_revision: { ...revision, fields } },
                  stale: false,
                });
              }}
            />
            {field === "recipients" ? "Recipients" : emailFieldLabels[field]}
          </label>
        ))
      )}
      <button type="button" className="v2-btn v2-btn--secondary" onClick={() => onChange(undefined)}>
        Cancel revision
      </button>
    </fieldset>
  );
}

function PlaybookSelect({
  hasPlaybookTask,
  latest,
  playbookPicker,
  disabled,
  composer,
  writeQuestion,
}: {
  hasPlaybookTask: boolean;
  latest: Turn | undefined;
  playbookPicker: RefObject<HTMLSelectElement | null>;
  disabled: boolean;
  composer: RefObject<DocComposerHandle | null>;
  writeQuestion: (text: string, caret?: number) => void;
}) {
  if (!hasPlaybookTask || !latest) return null;
  return (
    <label className="doc-chat__record-chips">
      Playbook
      <select
        key={latest.id}
        ref={playbookPicker}
        disabled={disabled}
        onChange={(event) => {
          if (event.currentTarget.value && !(composer.current?.read() ?? "").trim())
            writeQuestion("Use the selected playbook.");
        }}
      >
        <option value="">Choose a playbook</option>
        {latest.playbook_choices?.map(({ item_id, version, title }) => (
          <option key={item_id} value={`${item_id}:${version}`}>
            {title} (v{version})
          </option>
        ))}
      </select>
    </label>
  );
}

function DocumentUploadControls({
  documentInput,
  filingRecord,
  filing,
  canAttach,
  chooseAttachments,
  onFileDocument,
}: Pick<
  DocChatDockProps,
  "documentInput" | "filingRecord" | "filing" | "canAttach" | "chooseAttachments" | "onFileDocument"
>) {
  return (
    <>
      <input
        ref={documentInput}
        type="file"
        hidden
        aria-label={filingRecord ? "Choose document" : "Choose question files"}
        accept={(filingRecord ? fileExtensions : questionFileTypes).join(",")}
        multiple={!filingRecord}
        disabled={!canAttach}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          chooseAttachments(files);
        }}
      />
      {filingRecord && (
        <div className="doc-chat__upload">
          <p role="status">
            {filing.kind === "filing" && "Filing document…"}
            {filing.kind === "notice" && filing.message}
            {filing.kind === "retry" && "Could not confirm the document. Try again."}
          </p>
          {filing.kind === "retry" && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={!canAttach}
              onClick={() => onFileDocument(filing.attempt)}
            >
              Retry document upload
            </button>
          )}
        </div>
      )}
    </>
  );
}

function DocDockContext({
  ready,
  id,
  emailQuote,
  emailQuoteMessage,
  disableAttachments,
  onRemoveEmailQuote,
  initialTourAsk,
  liveMode,
  linked,
  linkedLabel,
  choice,
  quickAction,
  quickRecordKind,
  selectionOffered,
  onQuickActionChange,
  hasWorkflowContext,
  hasPendingAsk,
  templateDealId,
  loadTemplateReview,
  onFocusComposer,
}: Pick<
  DocChatDockProps,
  | "ready"
  | "id"
  | "emailQuote"
  | "emailQuoteMessage"
  | "onRemoveEmailQuote"
  | "initialTourAsk"
  | "liveMode"
  | "linked"
  | "linkedLabel"
  | "choice"
  | "onQuickActionChange"
  | "hasWorkflowContext"
  | "hasPendingAsk"
  | "templateDealId"
  | "loadTemplateReview"
> & {
  disableAttachments: boolean;
  quickAction: Extract<QuickChoice, { launch: unknown }> | undefined;
  quickRecordKind: string | undefined;
  selectionOffered: boolean;
  onFocusComposer: () => void;
}) {
  return (
    <>
      {ready && !id && emailQuote && (
        <QuotedEmailPreview
          emailQuote={emailQuote}
          disabled={disableAttachments}
          onRemove={() => {
            onRemoveEmailQuote();
            onFocusComposer();
          }}
        />
      )}
      {emailQuoteMessage && <p role="alert">{emailQuoteMessage}</p>}
      {ready && !id && initialTourAsk && (
        <div className="doc-chat__record-chips">
          <a className="doc-chat__record-chip" href={`/deals?deal=${initialTourAsk.id}${liveMode ? "&mode=live" : ""}`}>
            Open this deal
          </a>
        </div>
      )}
      {linked && <WorkflowRecordBadge record={linked} label={linkedLabel} />}
      {choice && "review" in choice && selectionOffered && (
        <GuidanceReview choice={choice} onClose={() => onQuickActionChange(undefined)} />
      )}
      {templateDealId && (
        <TemplatePrerequisites key={templateDealId} dealId={templateDealId} load={loadTemplateReview} />
      )}
      {quickAction && (
        <div className="doc-chat__record-chips">
          <button
            className="doc-chat__record-chip"
            type="button"
            aria-label={`Remove ${quickAction.label}`}
            disabled={hasPendingAsk}
            onClick={() => {
              onQuickActionChange(undefined);
              onFocusComposer();
            }}
          >
            <span>{quickAction.label}</span>
            <Icon path={icons.remove} />
          </button>
          {!hasWorkflowContext && <span className="doc-chat__note">Choose a {quickRecordKind} with @.</span>}
        </div>
      )}
    </>
  );
}

function DocDockOverlays({
  ready,
  id,
  filingRecord,
  openDocument,
  onOpenDocumentChange,
  readFiledText,
  edit,
  onEditChange,
  opinionSource,
  onOpinionSourceChange,
  opinionModels,
  requestOpinion,
  needsModel,
  macStatus,
  modelPickerOpen,
  modelPickerButton,
  onModelPickerOpenChange,
  onModelChoiceSaved,
  pickerOpen,
  onPickerOpenChange,
  firstPick,
  hasQuickAction,
  pickForAction,
  onPickedRecordsChange,
  questionBox,
  docFetch,
}: Pick<
  DocChatDockProps,
  | "ready"
  | "id"
  | "filingRecord"
  | "openDocument"
  | "onOpenDocumentChange"
  | "readFiledText"
  | "edit"
  | "onEditChange"
  | "opinionSource"
  | "onOpinionSourceChange"
  | "opinionModels"
  | "requestOpinion"
  | "needsModel"
  | "macStatus"
  | "modelPickerOpen"
  | "modelPickerButton"
  | "onModelPickerOpenChange"
  | "onModelChoiceSaved"
  | "pickerOpen"
  | "onPickerOpenChange"
  | "onPickedRecordsChange"
  | "questionBox"
  | "docFetch"
> & {
  firstPick: RecordPicks[number] | undefined;
  hasQuickAction: boolean;
  pickForAction: "deal" | "lead" | undefined;
}) {
  const modelPicker = macStatus?.picker;
  return (
    <>
      {ready && filingRecord && openDocument && (
        <FiledDocumentText
          record={filingRecord}
          file={openDocument}
          readFiledText={readFiledText}
          onClose={() => onOpenDocumentChange(undefined)}
        />
      )}
      {ready && id && edit && (
        <EditQuestion chatId={id} turn={edit} docFetch={docFetch} onClose={() => onEditChange(null)} />
      )}
      {ready && opinionSource && (
        <SecondOpinionPicker
          {...opinionModels(opinionSource)}
          onClose={() => onOpinionSourceChange(null)}
          onAsk={(choice) => requestOpinion(opinionSource.id, choice)}
        />
      )}
      {ready && needsModel && <p className="doc-chat__mac">Choose Codex before asking Doc.</p>}
      {ready && macStatus && !needsModel && <MacStatus status={macStatus} />}
      {ready && modelPickerOpen && modelPicker && (
        <DocModelPicker
          picker={modelPicker}
          onClose={() => {
            onModelPickerOpenChange(false);
            modelPickerButton.current?.focus();
          }}
          onSave={async (choices, key) => {
            const { choice } = await docFetch("/link/choice", savedModelChoice, {
              body: { idempotency_key: key, ...choices },
            });
            onModelChoiceSaved(choice);
          }}
        />
      )}
      {pickerOpen && (
        <DocRecordPicker
          firstPick={hasQuickAction ? undefined : firstPick}
          recordKind={pickForAction}
          docFetch={docFetch}
          onClose={() => onPickerOpenChange(false)}
          onPick={(record) => {
            onPickedRecordsChange(firstPick && !hasQuickAction ? [firstPick, record] : [record]);
            questionBox.current?.focus();
          }}
        />
      )}
    </>
  );
}

function ComposerLeadingTools({
  canPick,
  canAttach,
  attachLabel,
  pickLabel,
  documentInput,
  onOpenPicker,
}: {
  canPick: boolean;
  canAttach: boolean;
  attachLabel: string;
  pickLabel: string;
  documentInput: RefObject<HTMLInputElement | null>;
  onOpenPicker: () => void;
}) {
  return (
    <>
      <button
        className={canPick ? "doc-chat__icon" : "doc-chat__icon doc-chat__pick"}
        type="button"
        aria-label={attachLabel}
        title={attachLabel}
        disabled={!canAttach}
        onClick={() => documentInput.current?.click()}
      >
        <Icon path={icons.paperclip} />
      </button>
      {canPick && (
        <button
          className="doc-chat__icon doc-chat__pick"
          type="button"
          aria-label={pickLabel}
          title={pickLabel}
          aria-haspopup="dialog"
          onClick={onOpenPicker}
        >
          <Icon path={icons.at} />
        </button>
      )}
    </>
  );
}

function ModelTriggerButton({
  ready,
  modelPicker,
  modelPickerButton,
  onOpen,
}: {
  ready: boolean;
  modelPicker: DocPicker | undefined;
  modelPickerButton: RefObject<HTMLButtonElement | null>;
  onOpen: () => void;
}) {
  if (!ready || !modelPicker) return null;
  const modelLabel = chosenModelLabel(modelPicker);
  return (
    <button
      className="v2-btn v2-btn--quiet doc-chat__model-trigger"
      ref={modelPickerButton}
      type="button"
      aria-label={`Choose Doc model: ${modelLabel}`}
      title="Choose Doc model"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <span>{modelLabel}</span>
      <Icon path={icons.next} />
    </button>
  );
}

export function DocChatDock(props: DocChatDockProps) {
  const {
    ready,
    id,
    composerId,
    busy,
    hasPendingAsk,
    composerReadOnly,
    newEmptyChat,
    panel,
    launch,
    draggingFile,
    onDraggingFileChange,
    canAttach,
    chooseAttachments,
    sendQuestion,
    choice,
    pickedRecords,
    filingRecord,
    quickActions,
    quickActionsReady,
    composer,
    questionBox,
    documentInput,
    modelPickerButton,
    privateDraft,
    baseCanSend,
    allowBlankQuote,
    activeTurn,
    questions,
    onStopTurn,
    onHasQuestionChange,
    canPick,
    onPickerOpenChange,
    macStatus,
    onModelPickerOpenChange,
  } = props;
  const quickAction = choice && "launch" in choice ? choice : undefined;
  const quickRecordKind = quickAction?.launch.kind;
  const pickForAction = quickRecordKind === "deal" || quickRecordKind === "lead" ? quickRecordKind : undefined;
  const [firstPick] = pickedRecords;
  const disableAttachments = busy || hasPendingAsk;
  const focusComposer = () => questionBox.current?.focus();

  return (
    <div className="doc-chat__dock">
      <DockIntro
        newEmptyChat={newEmptyChat}
        panel={panel}
        launch={launch}
        offeredQuestion={props.offeredQuestion}
        writeQuestion={props.writeQuestion}
        onClearOfferedQuestion={props.onClearOfferedQuestion}
      />
      <form
        className="v2-field doc-chat__composer"
        data-dragging-file={draggingFile || undefined}
        {...fileDragHandlers(canAttach, onDraggingFileChange, chooseAttachments)}
        onSubmit={(event) => {
          event.preventDefault();
          sendQuestion(panel);
        }}
      >
        <DocDockContext
          ready={ready}
          id={id}
          emailQuote={props.emailQuote}
          emailQuoteMessage={props.emailQuoteMessage}
          disableAttachments={disableAttachments}
          onRemoveEmailQuote={props.onRemoveEmailQuote}
          initialTourAsk={props.initialTourAsk}
          liveMode={props.liveMode}
          linked={props.linked}
          linkedLabel={props.linkedLabel}
          choice={choice}
          quickAction={quickAction}
          quickRecordKind={quickRecordKind}
          selectionOffered={quickActions.selectionOffered}
          onQuickActionChange={props.onQuickActionChange}
          hasWorkflowContext={props.hasWorkflowContext}
          hasPendingAsk={hasPendingAsk}
          templateDealId={props.templateDealId}
          loadTemplateReview={props.loadTemplateReview}
          onFocusComposer={focusComposer}
        />
        <PickedRecordChips
          pickedRecords={pickedRecords}
          disabled={hasPendingAsk}
          onChange={props.onPickedRecordsChange}
          onClearRejectedComparison={props.onClearRejectedComparison}
          onFocusComposer={focusComposer}
        />
        <QuestionFileChips
          questionFiles={props.questionFiles}
          questionFileMessage={props.questionFileMessage}
          disabled={disableAttachments}
          onChange={props.onQuestionFilesChange}
          onClearMessage={props.onClearQuestionFileMessage}
        />
        <FiledDocumentChips
          documents={props.documents}
          filing={props.filing}
          disabled={disableAttachments}
          onOpen={props.onOpenDocumentChange}
          onChange={props.onDocumentsChange}
          onFilingChange={props.onFilingChange}
          onFocusComposer={focusComposer}
        />
        <EmailRevisionFieldset
          emailRevision={props.emailRevision}
          disabled={disableAttachments}
          onChange={props.onEmailRevisionChange}
        />
        <PlaybookSelect
          hasPlaybookTask={props.hasPlaybookTask}
          latest={props.latest}
          playbookPicker={props.playbookPicker}
          disabled={hasPendingAsk}
          composer={composer}
          writeQuestion={props.writeQuestion}
        />
        {quickActions.menu}
        <DocComposerControls
          handleRef={composer}
          questionBox={questionBox}
          privateDraft={privateDraft}
          draftKey={id ?? composerId}
          launch={Boolean(launch)}
          placeholder={composerPlaceholder(filingRecord, newEmptyChat, panel, quickActionsReady)}
          disabled={(!ready && !composerReadOnly) || hasPendingAsk}
          readOnly={composerReadOnly}
          baseCanSend={baseCanSend}
          allowBlankQuote={allowBlankQuote}
          activeTurn={activeTurn}
          stopDisabled={disableAttachments}
          questions={questions}
          quickActionsInput={quickActions.input}
          onQuickActionUpdate={quickActions.update}
          onQuickActionKeyDown={quickActions.keyDown}
          onStop={onStopTurn}
          onSend={sendQuestion}
          onHasQuestionChange={onHasQuestionChange}
          leadingTools={
            <ComposerLeadingTools
              canPick={canPick}
              canAttach={canAttach}
              attachLabel={filingRecord ? "File a document" : "Attach files"}
              pickLabel={recordPickLabel(quickRecordKind, firstPick)}
              documentInput={documentInput}
              onOpenPicker={() => onPickerOpenChange(true)}
            />
          }
          modelButton={
            <ModelTriggerButton
              ready={ready}
              modelPicker={macStatus?.picker}
              modelPickerButton={modelPickerButton}
              onOpen={() => onModelPickerOpenChange(true)}
            />
          }
        >
          <DocumentUploadControls
            documentInput={documentInput}
            filingRecord={filingRecord}
            filing={props.filing}
            canAttach={canAttach}
            chooseAttachments={chooseAttachments}
            onFileDocument={props.onFileDocument}
          />
        </DocComposerControls>
      </form>
      <DocDockOverlays
        ready={ready}
        id={id}
        filingRecord={filingRecord}
        openDocument={props.openDocument}
        onOpenDocumentChange={props.onOpenDocumentChange}
        readFiledText={props.readFiledText}
        edit={props.edit}
        onEditChange={props.onEditChange}
        opinionSource={props.opinionSource}
        onOpinionSourceChange={props.onOpinionSourceChange}
        opinionModels={props.opinionModels}
        requestOpinion={props.requestOpinion}
        needsModel={props.needsModel}
        macStatus={macStatus}
        modelPickerOpen={props.modelPickerOpen}
        modelPickerButton={modelPickerButton}
        onModelPickerOpenChange={onModelPickerOpenChange}
        onModelChoiceSaved={props.onModelChoiceSaved}
        pickerOpen={props.pickerOpen}
        onPickerOpenChange={onPickerOpenChange}
        firstPick={firstPick}
        hasQuickAction={Boolean(quickAction)}
        pickForAction={pickForAction}
        onPickedRecordsChange={props.onPickedRecordsChange}
        questionBox={questionBox}
        docFetch={props.docFetch}
      />
    </div>
  );
}
