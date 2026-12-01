// Delete record: removes a room's record, or a room that couldn't be read, once the operator
// confirms in place. The room manager does the deleting and refuses a live room.
import { useEffect, useRef, useState } from "react";

const BUTTON =
  "h-7 px-3 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-(--quay-accent)";

interface DeleteRoomRecordProps {
  /** What the record is, for a screen reader: "the record of …". */
  name: string;
  /** Deletes the record; a rejection's message is shown. */
  onDelete: () => Promise<void>;
}

export const DeleteRoomRecord = ({ name, onDelete }: DeleteRoomRecordProps) => {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A delete that answers after the control has gone changes nothing
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) confirm.current?.focus();
  }, [asking]);

  const remove = () => {
    setBusy(true);
    setError(null);
    onDelete().then(
      () => {
        if (!live.current) return;
        setBusy(false);
        setAsking(false);
      },
      (e: unknown) => {
        if (!live.current) return;
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {asking ? (
        <>
          <span className="text-xs text-[#c9d1d9]">Delete this record? Its transcript and plan are removed for good.</span>
          <button ref={confirm} type="button" disabled={busy} aria-label={`Delete ${name}`} onClick={remove} className={`${BUTTON} text-[#f85149]`}>
            Delete
          </button>
          <button type="button" disabled={busy} onClick={() => setAsking(false)} className={BUTTON}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" aria-label={`Delete record: ${name}`} onClick={() => setAsking(true)} className={BUTTON}>
          Delete record
        </button>
      )}
      {error && (
        <span role="alert" className="text-xs text-[#f85149]">
          {error}
        </span>
      )}
    </span>
  );
};
