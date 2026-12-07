import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useOverlay } from "../overlay/useOverlay.ts";
import { formatDateTime } from "../../lib/dates.ts";
import { mergePage, type Conversation, type HistoryEntry, type HistoryPage } from "./history.ts";

export const HISTORY_BUTTON = "rounded border border-[#30363d] px-2 py-1 text-xs text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
interface Listing { conversations: Conversation[]; error: string | null; gaps: boolean; captureStart: number }
interface Target { folder: string; id?: string; terminal?: string }

/** All shortcuts open the same read-only dialog; no action here resumes or messages an agent. */
export function HistoryButton({ folder, id, terminal, label = "View conversation" }: Target & { label?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={HISTORY_BUTTON} disabled={!folder} onClick={() => setOpen(true)}>{label}</button>
    {open && createPortal(<ConversationHistory folder={folder} id={id} terminal={terminal} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

export function ConversationHistory({ folder, id, terminal, onClose }: Target & { onClose: () => void }) {
  const overlay = useOverlay({ isOpen: true, onClose });
  const [selected, setSelected] = useState(id ?? "");
  const navigation = useRef<HTMLButtonElement>(null);
  const previousSelection = useRef(selected);
  useLayoutEffect(() => {
    if (previousSelection.current !== selected) navigation.current?.focus();
    previousSelection.current = selected;
  }, [selected]);
  const [unavailable, setUnavailable] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!terminal) return;
    let alive = true;
    void invoke<{ id: string | null; notice: string }>("history_agent", { terminal }).then(result => {
      if (!alive) return;
      if (result.id) setSelected(result.id); else setUnavailable(result.notice);
    }).catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [terminal]);
  return <div {...overlay.backdropProps} className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-5">
    <div {...overlay.panelProps} role="dialog" aria-modal="true" aria-labelledby="conversation-history-title"
      className="flex h-[85vh] w-full max-w-4xl flex-col rounded-lg border border-[#30363d] bg-[#0d1117] p-4 text-[#c9d1d9] shadow-xl select-text">
      <header className="flex shrink-0 items-center gap-3 border-b border-[#30363d] pb-3">
        <h2 id="conversation-history-title" className="flex-1 font-semibold">Conversation history</h2>
        {selected && <button ref={navigation} className={HISTORY_BUTTON} onClick={() => { setSelected(""); setUnavailable(""); }}>All conversations</button>}
        <button ref={selected ? null : navigation} className={HISTORY_BUTTON} onClick={onClose}>Close</button>
      </header>
      <p className="my-2 truncate text-xs text-[#8b949e]" title={folder}>{folder} · Read only</p>
      {error && <p role="alert">{error}</p>}
      {unavailable && <p role="status" className="my-3 text-sm">{unavailable}</p>}
      {selected ? <Transcript key={selected} folder={folder} id={selected} /> : <HistoryList folder={folder} onSelect={setSelected} />}
    </div>
  </div>;
}

function HistoryList({ folder, onSelect }: { folder: string; onSelect: (id: string) => void }) {
  const [after, setAfter] = useState("");
  const [previous, setPrevious] = useState<string[]>([]);
  const [list, setList] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setList(null); setError("");
    void invoke<Listing>("history_list", { folder, after }).then(value => { if (alive) setList(value); }).catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [folder, after, retry]);
  return <>
    <p className="text-xs text-[#8b949e]">Group chat rooms · A2A exchanges · Agent/operator sessions</p>
    {!!list?.captureStart && <p className="mt-1 text-xs">New-history capture began {formatDateTime(list.captureStart)}. Earlier CLI transcripts are not imported.</p>}
    {list?.gaps && <p role="status" className="my-2 text-xs text-[#d29922]">Some older history expired or was removed by the storage limit. Fully removed conversations are no longer listed.</p>}
    {(error || list?.error) && <p role="alert" className="my-2 text-sm">{error || list?.error} <button className={HISTORY_BUTTON} onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
    {!list && !error && <p role="status">Loading history…</p>}
    {list?.conversations.length === 0 && <p className="my-5">No retained conversations on this page. Supported dialogue is recorded as it arrives, even while this dialog is closed.</p>}
    <ul className="my-3 min-h-0 flex-1 space-y-2 overflow-auto">
      {list?.conversations.map(c => <li key={c.id}>
        <button className={`${HISTORY_BUTTON} w-full text-left`} onClick={() => onSelect(c.id)}>
          <span className="block truncate font-semibold">{c.title}</span>
          <span className="text-[#8b949e]">{c.source === "room" ? "Group chat" : c.source === "a2a" ? "A2A" : "Agent/operator"} · {formatDateTime(c.startedAt)}</span>
        </button>
      </li>)}
    </ul>
    <div className="flex gap-2">
      <button className={HISTORY_BUTTON} disabled={!after} onClick={() => { setAfter(""); setPrevious([]); }}>First page</button>
      <button className={HISTORY_BUTTON} disabled={!previous.length} onClick={() => { setAfter(previous[previous.length - 1]); setPrevious(previous.slice(0, -1)); }}>Previous</button>
      <button className={HISTORY_BUTTON} disabled={!list || list.conversations.length < 40} onClick={() => {
        if (!list) return;
        setPrevious([...previous, after].slice(-100)); setAfter(list.conversations[list.conversations.length - 1].id);
      }}>Next</button>
    </div>
  </>;
}

function Transcript({ folder, id }: { folder: string; id: string }) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState(true);
  const [newMessages, setNewMessages] = useState(false);
  const [pagingNotice, setPagingNotice] = useState("");
  const [participant, setParticipant] = useState("");
  const [filter, setFilter] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const anchor = useRef<{ id: number; top: number } | null>(null);
  const generation = useRef(0);
  const loading = useRef(false);
  const signature = useRef("");
  const atEnd = useRef(true);

  useEffect(() => {
    const request = ++generation.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    following.current = true; atEnd.current = true; signature.current = "";
    setEntries([]); setNewMessages(false); setError("");
    const poll = async () => {
      if (loading.current) { timer = setTimeout(() => void poll(), 2000); return; }
      try {
        const page = await invoke<HistoryPage>("history_page", { folder, id, before: null, participant });
        if (disposed || generation.current !== request) return;
        const nextSignature = JSON.stringify(page.entries);
        setConversation(page.conversation); setError(page.error ?? "");
        if (nextSignature !== signature.current) {
          const focusedInTranscript = scroll.current?.contains(document.activeElement) && document.activeElement !== scroll.current;
          if (following.current && !focusedInTranscript) {
            atEnd.current = true; setEntries(page.entries); setOlder(page.entries.length === 40);
          } else { setNewMessages(true); }
          signature.current = nextSignature;
        }
      } catch (e) { if (!disposed) setError(String(e)); }
      if (!disposed) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); generation.current = request + 1; };
  }, [folder, id, participant]);

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const saved = anchor.current;
    if (saved) {
      const item = node.querySelector<HTMLElement>(`[data-entry="${saved.id}"]`);
      if (item) node.scrollTop += item.getBoundingClientRect().top - saved.top;
      anchor.current = null;
    } else if (following.current) { node.scrollTop = node.scrollHeight; }
  }, [entries]);

  const load = async (direction: "older" | "latest") => {
    if (loading.current || (direction === "older" && !entries.length)) return;
    if (direction === "older" && entries.length === 80) {
      const node = scroll.current;
      const rows = node ? [...node.querySelectorAll<HTMLElement>("[data-entry]")] : [];
      const visibleIndex = node ? rows.findIndex(el => el.getBoundingClientRect().bottom > node.getBoundingClientRect().top) : -1;
      if (visibleIndex >= 40) {
        setPagingNotice("Scroll upward before loading older entries to keep your reading position.");
        return;
      }
    }
    setPagingNotice("");
    loading.current = true; setBusy(true);
    const request = generation.current;
    try {
      const first = entries[0];
      const page = await invoke<HistoryPage>("history_page", { folder, id, before: direction === "older" ? [first.at, first.id] : null, participant });
      if (request !== generation.current) return;
      // The reader can scroll during IPC; never trim the row they moved to while waiting.
      if (direction === "older" && entries.length === 80) {
        const node = scroll.current;
        const rows = node ? [...node.querySelectorAll<HTMLElement>("[data-entry]")] : [];
        const visibleIndex = node ? rows.findIndex(el => el.getBoundingClientRect().bottom > node.getBoundingClientRect().top) : -1;
        if (visibleIndex >= 40) {
          setPagingNotice("Scroll upward before loading older entries to keep your reading position.");
          return;
        }
      }
      following.current = direction === "latest";
      atEnd.current = direction === "latest";
      if (direction === "older") {
        const node = scroll.current;
        const visible = node && [...node.querySelectorAll<HTMLElement>("[data-entry]")].find(el => el.getBoundingClientRect().bottom > node.getBoundingClientRect().top);
        if (visible) anchor.current = { id: Number(visible.dataset.entry), top: visible.getBoundingClientRect().top };
        setEntries(current => mergePage(current, page.entries, "older"));
      } else { setEntries(page.entries); setNewMessages(false); signature.current = JSON.stringify(page.entries); }
      setOlder(page.entries.length === 40); setError(page.error ?? ""); setConversation(page.conversation);
    } catch (e) { if (request === generation.current) setError(String(e)); }
    finally { loading.current = false; if (request === generation.current) setBusy(false); }
  };

  return <>
    <h3 className="font-semibold">{conversation?.title ?? "Loading conversation…"}</h3>
    <p className="my-2 text-xs text-[#d29922]">{conversation?.notice}</p>
    {conversation?.source === "a2a" && <form className="mb-2 flex gap-2" onSubmit={e => { e.preventDefault(); setParticipant(filter.trim()); }}>
      <label className="text-xs">Participant ID <input className="ml-2 rounded border border-[#30363d] bg-[#161b22] p-1" list="history-participants" value={filter} onChange={e => setFilter(e.target.value)} /></label>
      <datalist id="history-participants">{[...new Map(entries.flatMap(e => [[e.participant, e.speaker], [e.recipient, e.recipient]])).entries()].filter(([key]) => key).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</datalist>
      <button className={HISTORY_BUTTON}>Filter</button><button type="button" className={HISTORY_BUTTON} onClick={() => { setFilter(""); setParticipant(""); }}>All participants</button>
    </form>}
    {error && <p role="alert" className="my-2 text-sm">{error} <button className={HISTORY_BUTTON} onClick={() => void load("latest")}>Retry latest</button></p>}
    <div className="flex gap-2 pb-2">
      <button className={HISTORY_BUTTON} disabled={busy || !older || !entries.length} onClick={() => void load("older")}>Load older</button>
      <button className={HISTORY_BUTTON} disabled={busy} onClick={() => void load("latest")}>Latest entries</button>
      <span role="status" aria-live="polite" className="text-xs">{newMessages ? "New messages available" : ""}</span>
      {newMessages && <button className={HISTORY_BUTTON} onClick={() => void load("latest")}>New messages</button>}
    </div>
    {pagingNotice && <p role="status" className="pb-2 text-xs">{pagingNotice}</p>}
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the transcript scroll region must be keyboard reachable */}
    <div ref={scroll} role="region" aria-label="Conversation entries" tabIndex={0} className="min-h-0 flex-1 overflow-auto rounded border border-[#30363d] p-3 focus-visible:outline focus-visible:outline-[#58a6ff]"
      onScroll={() => {
        const node = scroll.current;
        if (!node || loading.current) return;
        following.current = atEnd.current && node.scrollHeight - node.scrollTop - node.clientHeight < 40;
        if (node.scrollTop < 40 && older) void load("older");
      }}>
      {!entries.length && conversation && !error && <p>No retained entries match this view.</p>}
      <ol className="space-y-3">{entries.map(e => <li key={e.id} data-entry={e.id} className={`max-w-[92%] rounded-lg border border-[#30363d] p-3 ${e.speaker === "Operator" ? "ml-auto bg-[#102b43]" : "bg-[#161b22]"}`}>
        <div className="flex flex-wrap justify-between gap-2 text-xs"><strong>{e.speaker}</strong><span>{formatDateTime(e.at)}</span></div>
        <p className="my-1 text-xs text-[#8b949e] break-words">{e.detail}{e.recipient && ` · Recipient: ${e.recipient}`}</p>
        <EntryContent folder={folder} conversation={id} entry={e} />
      </li>)}</ol>
    </div>
  </>;
}

function EntryContent({ folder, conversation, entry }: { folder: string; conversation: string; entry: HistoryEntry }) {
  const [part, setPart] = useState<{ offset: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { ++generation.current; }, []);
  const show = async (offset: number) => {
    const request = ++generation.current; setBusy(true);
    try {
      const text = await invoke<string>("history_chunk", { folder, id: conversation, entry: entry.id, offset });
      if (request === generation.current) { setPart({ offset, text }); setError(""); }
    } catch (e) { if (request === generation.current) setError(String(e)); }
    finally { if (request === generation.current) setBusy(false); }
  };
  const offset = part?.offset ?? 0;
  return <>
    <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{part?.text ?? entry.content}</p>
    {entry.chars > 2048 && <div className="mt-2 flex flex-wrap gap-2 text-xs">
      <span>Characters {offset + 1}–{Math.min(offset + 2048, entry.chars)} of {entry.chars}</span>
      <button className={HISTORY_BUTTON} disabled={busy || offset === 0} onClick={() => void show(Math.max(0, offset - 2048))}>Previous part</button>
      <button className={HISTORY_BUTTON} disabled={busy || offset + 2048 >= entry.chars} onClick={() => void show(offset + 2048)}>Next part</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
}
