import { type RefObject, type UIEvent, useEffect, useRef, useState } from "react";
import { Icon, icons } from "./doc-chat-icons";

// The conversation runs bottom-up (column-reverse), so the latest turn sits at scrollTop 0.
const nearLatest = 64;

/** Shows Jump to latest while the partner reads back and an answer is arriving or has landed unseen. */
export function useFollowLatest(
  pane: RefObject<HTMLElement | null>,
  { arriving, latestAnswer }: { arriving: boolean; latestAnswer: string | undefined },
) {
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const seenAnswer = useRef(latestAnswer);
  const jumping = useRef(false);

  useEffect(() => {
    if (seenAnswer.current === latestAnswer) return;
    seenAnswer.current = latestAnswer;
    if (away) setUnseen(true);
  }, [latestAnswer, away]);

  function onScroll(event: UIEvent<HTMLElement>) {
    const atLatest = Math.abs(event.currentTarget.scrollTop) <= nearLatest;
    if (atLatest) {
      jumping.current = false;
      setUnseen(false);
    }
    if (!jumping.current) setAway(!atLatest);
  }

  function jump() {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumping.current = true;
    setAway(false);
    setUnseen(false);
    pane.current?.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  }

  return { showJump: away && (arriving || unseen), onScroll, jump };
}

export function JumpToLatest({ onJump }: { onJump(): void }) {
  return (
    <div className="doc-chat__jump">
      <button type="button" className="v2-btn v2-btn--secondary" onClick={onJump}>
        <Icon path={icons.latest} />
        Jump to latest
      </button>
    </div>
  );
}
