"use client";

import type { CheckedState } from "@ui-sdk/core/checkbox";
import { createPopoverController } from "@ui-sdk/core/popover";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@ui-sdk/react/field";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Separator } from "@ui-sdk/react/separator";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { type ReactNode, useState } from "react";
import { createBoundedRoot } from "./error-boundary.tsx";
import { type IconName, icon } from "./primitives/icons.ts";

export type DealOwnerOption = { readonly value: string; readonly label: string };
export type DealViewMode = "board" | "list" | "timeline" | "closed" | "lost";
export type DealListGroup = "phase" | "owner" | "market" | "client";
export type DealListColumn = "critical" | "step-date" | "market" | "activity";
export type DealFilter = "no-next-step" | "date" | "reply";
export type DealLane = "parked" | "closed";

export type DealsBoardControlsState = {
  readonly owners: readonly DealOwnerOption[];
  readonly owner: string;
  readonly view: DealViewMode;
  readonly timelineEnabled: boolean;
  readonly attention: boolean;
  readonly attentionCount: number;
  readonly filters: readonly DealFilter[];
  /** Lane counts and visibility, present only while the board itself shows. */
  readonly lanes: Readonly<Record<DealLane, { readonly count: number; readonly shown: boolean }>> | null;
  readonly listOptionsVisible: boolean;
  readonly groupBy: DealListGroup;
  readonly columns: readonly DealListColumn[];
};

export type DealsBoardControlsHandlers = {
  readonly onOwnerChange: (owner: string) => void;
  readonly onViewChange: (view: DealViewMode) => void;
  readonly onAttentionToggle: (on: boolean) => void;
  readonly onFilterChange: (filter: DealFilter, on: boolean) => void;
  readonly onClearFilters: () => void;
  readonly onLaneToggle: (lane: DealLane, shown: boolean) => void;
  readonly onGroupByChange: (groupBy: DealListGroup) => void;
  readonly onColumnChange: (column: DealListColumn, checked: boolean) => void;
};

export type DealsBoardControlsHandle = {
  readonly update: (state: DealsBoardControlsState) => void;
  readonly unmount: () => void;
};

const PRIMARY_VIEWS: readonly { readonly value: DealViewMode; readonly label: string }[] = [
  { value: "board", label: "Board" },
  { value: "list", label: "List" },
  { value: "timeline", label: "Timeline" },
];

export const FILTER_LABELS: Readonly<Record<DealFilter, string>> = {
  "no-next-step": "No next step",
  date: "Critical date soon",
  reply: "Reply due",
};

const FILTERS: readonly DealFilter[] = ["no-next-step", "date", "reply"];
const LANE_LABELS: Readonly<Record<DealLane, string>> = { parked: "Parked", closed: "Closed" };
const LANES: readonly DealLane[] = ["parked", "closed"];

const GROUP_OPTIONS: readonly { readonly value: DealListGroup; readonly label: string }[] = [
  { value: "phase", label: "Phase" },
  { value: "owner", label: "Owner" },
  { value: "market", label: "Market" },
  { value: "client", label: "Client" },
];

const COLUMN_OPTIONS: readonly { readonly value: DealListColumn; readonly label: string }[] = [
  { value: "critical", label: "Next critical date" },
  { value: "step-date", label: "Next step date" },
  { value: "market", label: "Market" },
  { value: "activity", label: "Last activity" },
];

const isDealViewMode = (value: string | undefined): value is DealViewMode =>
  value === "board" || value === "list" || value === "timeline" || value === "closed" || value === "lost";

const isDealListGroup = (value: string): value is DealListGroup =>
  value === "phase" || value === "owner" || value === "market" || value === "client";

function CheckField({
  label,
  checked,
  onChange,
  className = "",
}: {
  readonly label: ReactNode;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly className?: string;
}) {
  return (
    <Field className={`deals-checkbox-field ${className}`.trim()}>
      <Checkbox checked={checked} onCheckedChange={(next: CheckedState) => onChange(next === true)}>
        <CheckboxIndicator>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
          </svg>
        </CheckboxIndicator>
      </Checkbox>
      <FieldLabel>{label}</FieldLabel>
    </Field>
  );
}

function Icon({ name }: { readonly name: IconName }) {
  return <span className="deals-icon" ref={(node) => node?.replaceChildren(icon(name))} />;
}

function DealsBoardControls({
  state,
  handlers,
  portalContainer,
}: {
  readonly state: DealsBoardControlsState;
  readonly handlers: DealsBoardControlsHandlers;
  readonly portalContainer: HTMLElement;
}) {
  const [displayPopover] = useState(() => createPopoverController());
  const [filterPopover] = useState(() => createPopoverController());
  const views = PRIMARY_VIEWS.filter((item) => state.timelineEnabled || item.value !== "timeline");
  return (
    <>
      <ToggleGroup
        id="dealView"
        className="v2-segmented"
        aria-label="Deal view"
        deselectable={false}
        value={views.some((item) => item.value === state.view) ? [state.view] : []}
        onValueChange={([next]) => {
          if (isDealViewMode(next) && next !== state.view) handlers.onViewChange(next);
        }}
      >
        {views.map((item) => (
          <Toggle key={item.value} value={item.value} className="v2-segment" data-view={item.value}>
            {item.label}
          </Toggle>
        ))}
      </ToggleGroup>

      <ToggleGroup
        id="boardChips"
        className="v2-segmented"
        aria-label="Deal owner"
        deselectable={false}
        value={[state.owner]}
        onValueChange={([next]) => {
          if (next && next !== state.owner) handlers.onOwnerChange(next);
        }}
      >
        {state.owners.map((entry) => (
          <Toggle key={entry.value} value={entry.value} className="v2-segment" data-filter={entry.value}>
            {entry.label}
          </Toggle>
        ))}
      </ToggleGroup>

      <Toggle
        id="attentionToggle"
        className="v2-btn v2-btn--quiet"
        aria-label={`Needs attention, ${state.attentionCount}`}
        pressed={state.attention}
        onPressedChange={handlers.onAttentionToggle}
      >
        <Icon name="alert" />
        Needs attention <span className="v2-count">{state.attentionCount}</span>
      </Toggle>

      <Popover controller={filterPopover}>
        <PopoverTrigger
          id="dealFilterOpen"
          className="v2-btn v2-btn--quiet"
          data-shortcut-filter=""
          aria-keyshortcuts="F"
        >
          <Icon name="filter" />
          Filter
        </PopoverTrigger>
        <PopoverContent
          id="dealFilters"
          className="v2-popover"
          container={portalContainer}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={12}
        >
          <PopoverTitle className="sr-only">Filter deals</PopoverTitle>
          {FILTERS.map((filter) => (
            <CheckField
              key={filter}
              label={FILTER_LABELS[filter]}
              checked={state.filters.includes(filter)}
              onChange={(on) => handlers.onFilterChange(filter, on)}
            />
          ))}
          {/* A phone has no room for the toggle in the toolbar, so it lives here. */}
          <CheckField
            className="deals-attention-field"
            label={`Needs attention · ${state.attentionCount}`}
            checked={state.attention}
            onChange={handlers.onAttentionToggle}
          />
        </PopoverContent>
      </Popover>

      {state.filters.length > 0 && (
        <fieldset className="deals-chips" aria-label="Applied filters">
          {state.filters.map((filter) => (
            <span key={filter} className="v2-chip">
              {FILTER_LABELS[filter]}
              <button
                type="button"
                aria-label={`Remove ${FILTER_LABELS[filter]}`}
                onClick={() => handlers.onFilterChange(filter, false)}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          <span className="v2-count deals-chip-count">
            {state.filters.length} {state.filters.length === 1 ? "filter" : "filters"}
          </span>
          <button type="button" className="v2-btn v2-btn--ghost" onClick={handlers.onClearFilters}>
            Clear
          </button>
        </fieldset>
      )}

      <Popover controller={displayPopover}>
        <PopoverTrigger
          id="dealDisplayOpen"
          className="v2-btn v2-btn--quiet v2-btn--icon"
          aria-label="Display options"
          title="Display options"
        >
          <Icon name="more" />
        </PopoverTrigger>
        <PopoverContent
          id="dealDisplay"
          className="v2-popover"
          container={portalContainer}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
        >
          <PopoverTitle className="sr-only">Display options</PopoverTitle>
          {state.lanes && (
            <FieldSet>
              <FieldLegend>Show on board</FieldLegend>
              {LANES.map((lane) => (
                <CheckField
                  key={lane}
                  label={
                    <>
                      <span>{LANE_LABELS[lane]}</span>
                      <span className="v2-count"> · {state.lanes?.[lane].count ?? 0}</span>
                    </>
                  }
                  checked={Boolean(state.lanes?.[lane].shown)}
                  onChange={(shown) => handlers.onLaneToggle(lane, shown)}
                />
              ))}
            </FieldSet>
          )}
          {state.listOptionsVisible && (
            <>
              <Field>
                <FieldLabel htmlFor="dealListGroup">Group by</FieldLabel>
                <select
                  id="dealListGroup"
                  className="v2-field"
                  value={state.groupBy}
                  onChange={(event) => {
                    if (isDealListGroup(event.currentTarget.value)) handlers.onGroupByChange(event.currentTarget.value);
                  }}
                >
                  {GROUP_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
              <FieldSet>
                <FieldLegend>Columns</FieldLegend>
                {COLUMN_OPTIONS.map((column) => (
                  <CheckField
                    key={column.value}
                    label={column.label}
                    checked={state.columns.includes(column.value)}
                    onChange={(checked) => handlers.onColumnChange(column.value, checked)}
                  />
                ))}
              </FieldSet>
            </>
          )}
          <Separator />
          <span data-slot="field-legend">Past deals</span>
          {(["closed", "lost"] as const).map((view) => (
            <button
              key={view}
              type="button"
              className="v2-menu-item"
              data-view={view}
              aria-pressed={state.view === view}
              onClick={() => {
                displayPopover.close();
                handlers.onViewChange(state.view === view ? "board" : view);
              }}
            >
              <span>{view === "closed" ? "Closed deals" : "Lost deals"}</span>
              <span className="deals-menu-chevron" aria-hidden="true">
                <Icon name="right" />
              </span>
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </>
  );
}

export function mountDealsBoardControls(
  host: HTMLElement,
  initialState: DealsBoardControlsState,
  handlers: DealsBoardControlsHandlers,
): DealsBoardControlsHandle {
  const root = createBoundedRoot(host, "deals-board-controls");
  const portalContainer = host.ownerDocument.body;
  const render = (state: DealsBoardControlsState) => {
    root.render(<DealsBoardControls state={state} handlers={handlers} portalContainer={portalContainer} />);
  };
  render(initialState);
  return {
    update: render,
    unmount: () => root.unmount(),
  };
}
