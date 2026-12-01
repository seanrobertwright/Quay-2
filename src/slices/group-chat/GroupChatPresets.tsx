import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BUILTIN_PRESETS, presetDraftOf, saveBlocker, type GroupChatPreset } from "./presets.ts";
import { listPresets, removePreset, savePreset } from "./presetsApi.ts";
import type { SetupForm } from "./setupForm.ts";

// The New Group chat dialog's field and focus styles
const FIELD =
  "h-8 px-2 rounded-md border border-[#30363d] bg-[#0d1117] text-xs text-white placeholder-[#8b949e] focus:border-(--quay-accent) focus:outline-hidden";
const LABEL = "block text-xs font-medium text-[#c9d1d9]";
const BUTTON_FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--quay-accent)";
const HEADING = "px-1 text-[11px] font-semibold uppercase tracking-wide text-[#8b949e]";

const PresetButton = ({ preset, onApply }: { preset: GroupChatPreset; onApply: (preset: GroupChatPreset) => void }) => (
  <button
    type="button"
    onClick={() => onApply(preset)}
    className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-left hover:bg-[#21262d] ${BUTTON_FOCUS}`}
  >
    <b className="block truncate text-xs font-medium text-white">{preset.title}</b>
    <small className="block text-[11px] text-[#8b949e]">
      {preset.seats.length} seats{preset.description ? ` · ${preset.description}` : ""}
    </small>
  </button>
);

/**
 * The dialog's presets column: the built-in presets, then the operator's own, and Save this team
 * as a preset. Picking a preset hands it to `onApply`, which fills the form in from it. The
 * operator's presets come from the preset store each time the column mounts, and only the latest
 * answer of the store is drawn.
 */
export const GroupChatPresets = ({ form, onApply }: { form: SetupForm; onApply: (preset: GroupChatPreset) => void }) => {
  const idBase = useId();
  const ids = { save: `${idBase}-save`, name: `${idBase}-name`, description: `${idBase}-description`, blocker: `${idBase}-blocker` };
  const [own, setOwn] = useState<GroupChatPreset[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // Each request to the store takes a number; an answer is drawn only while its request is the latest and the column is mounted
  const latest = useRef(0);
  const ask = async (request: () => Promise<GroupChatPreset[]>): Promise<boolean> => {
    const mine = (latest.current += 1);
    setError(null);
    try {
      const presets = await request();
      if (latest.current !== mine) return false;
      setOwn(presets);
      return true;
    } catch (err) {
      if (latest.current === mine) setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };
  useEffect(() => {
    const mine = (latest.current += 1);
    listPresets().then(
      (presets) => {
        if (latest.current === mine) setOwn(presets);
      },
      (err: unknown) => {
        if (latest.current === mine) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      // Answers that arrive after the column has gone draw nothing
      latest.current += 1;
    };
  }, []);

  const apply = (preset: GroupChatPreset) => {
    onApply(preset);
    // Saving again after picking one of the operator's own presets replaces it, so its name and description are offered
    if (!preset.builtIn) {
      setName(preset.title);
      setDescription(preset.description);
    }
    setStatus(`Filled in from ${preset.title}.`);
  };

  const blocker = saveBlocker(form, name);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (blocker || busy) return;
    setBusy(true);
    const title = name.trim();
    const saved = await ask(() => savePreset(presetDraftOf(form, name, description)));
    setBusy(false);
    if (saved) {
      setSaveOpen(false);
      setStatus(`Saved ${title}.`);
    }
  };
  const remove = async (preset: GroupChatPreset) => {
    if (await ask(() => removePreset(preset.id))) setStatus(`Removed ${preset.title}.`);
  };

  return (
    <section aria-label="Presets" className="flex min-w-0 flex-col gap-1 border-r border-[#30363d] pr-3">
      <h3 className={HEADING}>Built-in presets</h3>
      <ul className="space-y-0.5">
        {BUILTIN_PRESETS.map((preset) => (
          <li key={preset.id} className="flex">
            <PresetButton preset={preset} onApply={apply} />
          </li>
        ))}
      </ul>
      <h3 className={`${HEADING} mt-2`}>Your presets</h3>
      {own.length === 0 ? (
        <p className="px-1 text-[11px] text-[#8b949e]">None yet.</p>
      ) : (
        <ul className="space-y-0.5">
          {own.map((preset) => (
            <li key={preset.id} className="flex items-start gap-1">
              <PresetButton preset={preset} onApply={apply} />
              <button
                type="button"
                aria-label={`Remove the preset ${preset.title}`}
                title={`Remove the preset ${preset.title}`}
                onClick={() => void remove(preset)}
                className={`mt-1 h-6 w-6 shrink-0 rounded-md text-sm text-[#8b949e] hover:bg-[#21262d] hover:text-white ${BUTTON_FOCUS}`}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto space-y-2 pt-3">
        <button
          type="button"
          aria-expanded={saveOpen}
          aria-controls={ids.save}
          onClick={() => setSaveOpen((open) => !open)}
          className={`h-8 w-full rounded-md border border-[#30363d] px-2 text-xs text-[#c9d1d9] hover:bg-[#21262d] ${BUTTON_FOCUS}`}
        >
          Save this team as a preset
        </button>
        <form id={ids.save} hidden={!saveOpen} onSubmit={save} className="space-y-2">
          <div className="space-y-1">
            <label htmlFor={ids.name} className={LABEL}>
              Preset name
            </label>
            <input
              id={ids.name}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className={`${FIELD} w-full`}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.description} className={LABEL}>
              Description
            </label>
            <input
              id={ids.description}
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={200}
              className={`${FIELD} w-full`}
            />
          </div>
          <button
            type="submit"
            disabled={busy || blocker !== null}
            aria-describedby={blocker ? ids.blocker : undefined}
            className={`h-8 w-full rounded-md border border-[#1f6feb] bg-[#1f6feb] px-2 text-xs font-medium text-white enabled:hover:bg-[#388bfd] disabled:opacity-50 ${BUTTON_FOCUS}`}
          >
            Save preset
          </button>
          {blocker && (
            <p id={ids.blocker} className="text-[11px] text-[#8b949e]">
              {blocker}
            </p>
          )}
        </form>
        {error && (
          <p role="alert" className="text-[11px] text-[#f85149] whitespace-pre-wrap">
            {error}
          </p>
        )}
        <p aria-live="polite" className="sr-only">
          {status}
        </p>
      </div>
    </section>
  );
};
