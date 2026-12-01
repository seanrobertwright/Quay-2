import { useEffect, useId, useRef, useState } from "react";
import { discardRoom } from "./groupChatApi.ts";
import type { GateView } from "./gateView.ts";

/**
 * A room's bare gate: the gate plan word for word and the facts Quay wrote, with one action,
 * Discard, which asks first. The gate's approved layout and its other actions come later.
 */
export function GroupChatGate({ roomId, view }: { roomId: string; view: GateView }) {
  const headingId = useId();
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest Discard, while the gate is still drawn, may set anything
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  const discard = async () => {
    const id = ++request.current;
    setDiscarding(true);
    setError(null);
    try {
      await discardRoom(roomId);
      if (id === request.current) setConfirming(false);
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) setDiscarding(false);
    }
  };

  return (
    <section aria-labelledby={headingId} className="mx-auto mb-4 w-full max-w-3xl rounded-md border border-[#30363d] bg-[#161b22] p-3">
      <h2 id={headingId} className="mb-2 text-sm font-semibold text-[#c9d1d9]">
        Gate plan
      </h2>
      <div className="flex flex-col gap-3 md:flex-row">
        <pre aria-label="Gate plan" className="min-w-0 flex-1 whitespace-pre-wrap break-words font-sans text-xs text-[#c9d1d9]">
          {view.plan}
        </pre>
        <div aria-label="Facts" role="group" className="w-full shrink-0 md:w-56">
          <p className="mb-1 text-[11px] text-[#8b949e]">Written by Quay</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {view.facts.map((fact) => (
              <div key={fact.key} className="contents">
                <dt className="text-[#8b949e]">{fact.label}</dt>
                <dd className="text-[#c9d1d9]">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      {view.canDiscard && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {!confirming ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
            >
              Discard
            </button>
          ) : (
            <div role="group" aria-label="Confirm discard" className="flex flex-wrap items-center gap-2">
              <span className="text-[#c9d1d9]">Discard this room? It ends as Discarded. The transcript and the plan are kept.</span>
              <button
                type="button"
                disabled={discarding}
                onClick={() => void discard()}
                className="rounded border border-[#f85149]/60 px-2 py-1 text-[#ff7b72] hover:bg-[#f85149]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50"
              >
                Discard room
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
              >
                Cancel
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-[#ff7b72]">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
