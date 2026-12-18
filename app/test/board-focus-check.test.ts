import assert from "node:assert/strict";
import test from "node:test";

type Control = { board: Board; dataset: { open: string } | { move: string }; focus: () => void; closest: () => Card };
type Card = {
  board: Board;
  dataset: { id: string };
  open: Control;
  move: Control;
  focus: () => void;
  querySelector: (selector: string) => Control | null;
};
type Board = {
  cards: Map<string, Card>;
  contains: (node: unknown) => boolean;
  querySelectorAll: () => Card[];
  focus: () => void;
};

type BoardFocusModule = {
  preserveBoardFocus: (options: {
    board: ReturnType<typeof scene>["board"];
    document: ReturnType<typeof scene>["document"];
    paint: () => void;
    announce?: (message: string) => void;
  }) => void;
};
const boardFocusModule: unknown = await import(import.meta.resolve("../src/ui/js/board-focus.ts"));
// The legacy board-focus.mjs module has no types for these exports.
const { preserveBoardFocus } = boardFocusModule as BoardFocusModule;

function scene() {
  const document: { activeElement: object | null; body: { id: string } } = {
    activeElement: null,
    body: { id: "body" },
  };
  const board: Board = {
    cards: new Map<string, Card>(),
    contains(node: unknown) {
      return typeof node === "object" && node !== null && "board" in node && node.board === this;
    },
    querySelectorAll() {
      return [...this.cards.values()];
    },
    focus() {
      document.activeElement = this;
    },
  };
  function card(id: string): Card {
    const item: Card = {
      board,
      dataset: { id },
      open: {
        board,
        dataset: { open: id },
        focus() {
          document.activeElement = this;
        },
        closest: () => item,
      },
      move: {
        board,
        dataset: { move: id },
        focus() {
          document.activeElement = this;
        },
        closest: () => item,
      },
      focus() {
        document.activeElement = this;
      },
      querySelector(selector: string) {
        return selector === "[data-open]" ? this.open : selector === "[data-move]" ? this.move : null;
      },
    };
    board.cards.set(id, item);
    return item;
  }
  return { board, card, document };
}

test("a board refresh restores the focused Move control on the same canonical card", () => {
  const { board, card, document } = scene();
  const old = card("deal-1");
  old.move.focus();
  preserveBoardFocus({
    board,
    document,
    paint() {
      board.cards.clear();
      card("deal-1");
      document.activeElement = document.body;
    },
  });
  assert.equal(document.activeElement, required(board.cards.get("deal-1")).move);
});

test("a refresh never steals focus intentionally moved outside the board", () => {
  const { board, card, document } = scene();
  card("deal-1").open.focus();
  const dialog = { id: "completion-dialog" };
  preserveBoardFocus({
    board,
    document,
    paint() {
      board.cards.clear();
      card("deal-1");
      document.activeElement = dialog;
    },
  });
  assert.equal(document.activeElement, dialog);
});

test("a filtered-out card moves focus to the stable board and announces why", () => {
  const { board, card, document } = scene();
  card("deal-1").move.focus();
  const messages: string[] = [];
  preserveBoardFocus({
    board,
    document,
    announce: (message) => messages.push(message),
    paint() {
      board.cards.clear();
      document.activeElement = document.body;
    },
  });
  assert.equal(document.activeElement, board);
  assert.match(required(messages[0]), /no longer in this board view/i);
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
