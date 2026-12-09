import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

// Each picture's address lives exactly as long as its chip, so removing, sending or leaving the chat frees it.
function usePictureAddress(file: File) {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setAddress(next);
    return () => {
      URL.revokeObjectURL(next);
      setAddress(undefined);
    };
  }, [file]);
  return address;
}

function PicturePreview({ name, address, onClose }: { name: string; address: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const closeOnBackdrop = useEffectEvent((event: MouseEvent) => {
    if (event.target === event.currentTarget) dialog.current?.close();
  });
  useEffect(() => {
    const element = dialog.current;
    element?.addEventListener("click", closeOnBackdrop);
    element?.showModal();
    return () => element?.removeEventListener("click", closeOnBackdrop);
  }, []);
  return (
    <dialog ref={dialog} className="dialog doc-chat__picture" aria-labelledby={heading} onClose={onClose}>
      <header>
        <h2 id={heading}>{name}</h2>
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => dialog.current?.close()}>
          Close preview
        </button>
      </header>
      <img src={address} alt={name} />
    </dialog>
  );
}

/** A chosen photo or scan shows as a thumbnail that opens larger before the question is sent. */
export function QuestionPicture({ file }: { file: File }) {
  const address = usePictureAddress(file);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (!address) return null;
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="doc-chat__thumb"
        aria-label={`Preview ${file.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img src={address} alt="" />
      </button>
      {open && (
        <PicturePreview
          name={file.name}
          address={address}
          onClose={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </>
  );
}
