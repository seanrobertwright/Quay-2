import { Fragment, useId } from "react";
import { ThinkingOrb } from "../thinking-orbs/ThinkingOrb.tsx";
import { tallyText, type DraftView, type PhaseCard, type ReplyDetail, type SeatTile, type StreamItem, type Tally } from "./phaseCards.ts";

/**
 * What the operator opened and folded in a Group chat tab, by key: a card's, a tile's, a card's
 * prompt or its draft's other sections. A key not in it shows as the room's own default.
 */
export type Toggled = ReadonlyMap<string, boolean>;

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]";
const TOGGLE = `rounded text-[11px] text-[#58a6ff] hover:underline ${FOCUS}`;

/** A tile's state, in words and colour both. */
const STATE_STYLES: Record<SeatTile["state"], string> = {
  answered: "text-[#8b949e]",
  unreadable: "text-[#d29922]",
  working: "text-[#58a6ff]",
  queued: "text-[#8b949e]",
  held: "text-[#d29922]",
  retrying: "text-[#d29922]",
  satOut: "text-[#ff7b72]",
  benched: "text-[#ff7b72]",
  stopped: "text-[#8b949e]",
};
const VERDICT_STYLES = { Agree: "text-[#3fb950]", Object: "text-[#ff7b72]" } as const;

interface StreamProps {
  items: StreamItem[];
  toggled: Toggled;
  onToggle: (key: string, open: boolean) => void;
  /** The id prefix the cards' ids are made from, so the tab can find the running card. */
  idBase: string;
}

/** What a part of a card shows: opened or folded by the operator, or else its default. */
interface Toggles {
  isOpen(key: string, fallback: boolean): boolean;
  set(key: string, open: boolean): void;
}

/** The key each foldable part of a card is remembered by in `Toggled`. */
const toggleKey = {
  card: (cardKey: string) => cardKey,
  prompt: (cardKey: string) => `prompt:${cardKey}`,
  tile: (cardKey: string, seatId: string) => `tile:${cardKey}:${seatId}`,
  sections: (cardKey: string) => `sections:${cardKey}`,
};

/** The id of the card `key` in a tab whose ids start with `idBase`. */
export const cardId = (idBase: string, key: string) => `${idBase}${key}`;

/**
 * A Group chat room's stream: one card per phase, with the notices and the operator's interjections
 * between them. Every reply is drawn as plain text, never as markup, because a reply is untrusted.
 */
export function GroupChatStream({ items, toggled, onToggle, idBase }: StreamProps) {
  const toggles: Toggles = { isOpen: (key, fallback) => toggled.get(key) ?? fallback, set: onToggle };
  return (
    <ol aria-label="Group chat stream" className="mx-auto w-full max-w-3xl space-y-3">
      {items.map((item) =>
        item.kind === "notice" ? (
          <li key={item.key} data-notice="" className="rounded border border-[#d29922]/40 bg-[#d29922]/10 px-3 py-1.5 text-xs text-[#d29922]">
            {item.text}
          </li>
        ) : item.kind === "interjection" ? (
          <li key={item.key} data-interjection="" className="rounded-md border border-[#d29922]/40 bg-[#0d1117] p-3">
            <p className="mb-1 text-xs text-[#8b949e]">
              <span className="font-semibold text-[#c9d1d9]">You</span> · {item.heading}
            </p>
            <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">{item.text}</p>
          </li>
        ) : (
          <li key={item.key}>
            <Card card={item} toggles={toggles} id={cardId(idBase, item.key)} />
          </li>
        ),
      )}
    </ol>
  );
}

function Card({ card, toggles, id }: { card: PhaseCard; toggles: Toggles; id: string }) {
  const bodyId = useId();
  const key = toggleKey.card(card.key);
  const open = toggles.isOpen(key, card.open);
  return (
    <section id={id} data-card="" aria-labelledby={`${bodyId}-title`} className="rounded-md border border-[#30363d] bg-[#161b22]">
      <h3 className="text-xs">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => toggles.set(key, !open)}
          className={`flex w-full flex-wrap items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-[#21262d] ${FOCUS}`}
        >
          <span aria-hidden="true" className="text-[#8b949e]">
            {open ? "▾" : "▸"}
          </span>
          <span id={`${bodyId}-title`} data-card-title="" className="font-semibold text-[#c9d1d9]">
            {card.title}
          </span>
          {card.statusText && <span className={card.statusText === "Paused" ? "text-[#d29922]" : "text-[#58a6ff]"}>{card.statusText}</span>}
          {card.tally && <TallyBar tally={card.tally} />}
          {card.result && <span className={card.result === "Consensus" ? "text-[#3fb950]" : "text-[#d29922]"}>{card.result}</span>}
          {/* A Review's header already shows its tally and result, which are its folded summary */}
          {!open && !card.tally && <span className="min-w-0 flex-1 truncate text-[#8b949e]">{card.summary}</span>}
        </button>
      </h3>
      <div id={bodyId} hidden={!open} className="space-y-2 px-3 pb-3">
        {open && <CardBody card={card} toggles={toggles} />}
      </div>
    </section>
  );
}

/** A Review's tally: a bar of agree, object and sat out, said in text beside it. */
function TallyBar({ tally }: { tally: Tally }) {
  const total = tally.agree + tally.object + tally.satOut;
  const share = (n: number) => `${total === 0 ? 0 : (n / total) * 100}%`;
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className="flex h-1.5 w-20 overflow-hidden rounded bg-[#30363d]">
        <span className="bg-[#3fb950]" style={{ width: share(tally.agree) }} />
        <span className="bg-[#ff7b72]" style={{ width: share(tally.object) }} />
        <span className="bg-[#8b949e]" style={{ width: share(tally.satOut) }} />
      </span>
      <span className="text-[#8b949e]">{tallyText(tally)}</span>
    </span>
  );
}

function CardBody({ card, toggles }: { card: PhaseCard; toggles: Toggles }) {
  return (
    <>
      {card.problem !== null && <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">{card.problem}</p>}
      {(card.prompt !== null || card.seatPrompts.length > 0) && <Prompt cardKey={card.key} text={card.prompt} seatPrompts={card.seatPrompts} toggles={toggles} />}
      {card.synthesizer && card.synthesizer.state !== "answered" && <SeatStateLine tile={card.synthesizer} />}
      {card.draft && <Draft cardKey={card.key} draft={card.draft} toggles={toggles} />}
      {card.tiles.length > 0 && (
        // Dense packing lets the next tile fill the row beside an opened one, whose reply takes the next row
        <ul aria-label={`${card.title} seats`} className="grid grid-flow-row-dense grid-cols-1 gap-2 sm:grid-cols-2">
          {card.tiles.map((tile) => (
            <Tile key={tile.key} cardKey={card.key} tile={tile} toggles={toggles} />
          ))}
        </ul>
      )}
    </>
  );
}

function Prompt({ cardKey, text, seatPrompts, toggles }: { cardKey: string; text: string | null; seatPrompts: PhaseCard["seatPrompts"]; toggles: Toggles }) {
  const id = useId();
  const key = toggleKey.prompt(cardKey);
  const open = toggles.isOpen(key, false);
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => toggles.set(key, !open)} className={TOGGLE}>
        {open ? "Hide Quay's prompt" : "Show Quay's prompt"}
      </button>
      <div id={id} hidden={!open} className="mt-1 space-y-2">
        {open && (
          <>
            {text !== null && <p className="whitespace-pre-wrap break-words rounded border border-[#30363d] bg-[#0d1117] p-2 text-xs text-[#c9d1d9]">{text}</p>}
            {seatPrompts.map((prompt) => (
              <div key={prompt.key} className="rounded border border-[#30363d] bg-[#0d1117] p-2 text-xs">
                <p className="mb-1 text-[11px] text-[#8b949e]">{prompt.caption}</p>
                <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{prompt.text}</p>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** A seat that hasn't answered: its state in words, with a thinking orb while it works. */
function SeatStateLine({ tile }: { tile: SeatTile }) {
  return (
    <p className={`flex items-center gap-1.5 text-xs ${STATE_STYLES[tile.state]}`}>
      <SeatDot colour={tile.colour} />
      <span className="font-semibold text-[#c9d1d9]">{tile.name}</span>
      {tile.state === "working" && <ThinkingOrb design="weaving" size="small" />}
      <span>{tile.stateText}</span>
    </p>
  );
}

const SeatDot = ({ colour }: { colour: string }) => <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colour }} />;

function Tile({ cardKey, tile, toggles }: { cardKey: string; tile: SeatTile; toggles: Toggles }) {
  const id = useId();
  const key = toggleKey.tile(cardKey, tile.seatId);
  const open = tile.reply !== null && toggles.isOpen(key, false);
  const head = (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <SeatDot colour={tile.colour} />
        <span className="font-semibold text-[#c9d1d9]">{tile.name}</span>
        <span className="text-[#8b949e]">{tile.cli}</span>
        {tile.state === "working" && <ThinkingOrb design="weaving" size="small" />}
        <span className={tile.verdict ? `font-semibold ${VERDICT_STYLES[tile.verdict]}` : STATE_STYLES[tile.state]}>{tile.stateText}</span>
      </span>
      {tile.to && <span className="mt-0.5 block text-[#8b949e]">{tile.to}</span>}
      {tile.preview && (
        <span data-preview="" className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[#c9d1d9]">
          {tile.preview}
        </span>
      )}
    </>
  );
  const box = "block w-full rounded border border-[#30363d] bg-[#0d1117] p-2 text-left text-xs";
  return (
    <Fragment>
      <li>
        {tile.reply ? (
          <button type="button" data-tile="" aria-expanded={open} aria-controls={id} onClick={() => toggles.set(key, !open)} className={`${box} hover:bg-[#21262d] ${FOCUS}`}>
            {head}
          </button>
        ) : (
          <div data-tile="" className={`${box} border-dashed`}>
            {head}
          </div>
        )}
      </li>
      {tile.reply && (
        <li id={id} hidden={!open} className="col-span-full">
          {open && <Reply name={tile.name} reply={tile.reply} />}
        </li>
      )}
    </Fragment>
  );
}

/** A seat's whole reply at the card's full width, marking where Quay cut the copy it shared. */
function Reply({ name, reply }: { name: string; reply: ReplyDetail }) {
  return (
    <div className="rounded border border-[#30363d] bg-[#0d1117] p-2 text-xs">
      <p className="mb-1 text-[11px] text-[#8b949e]">
        {name}'s reply · {reply.time} · {reply.tokens} · {reply.cost}
      </p>
      <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{reply.shared}</p>
      {reply.pastCut !== null && (
        <>
          <p className="my-1 border-t border-dashed border-[#d29922] pt-1 text-[11px] text-[#d29922]">Quay cut the copy it shared with the other agents here. The rest went to no one.</p>
          <p className="whitespace-pre-wrap break-words text-[#8b949e]">{reply.pastCut}</p>
        </>
      )}
      {reply.verdictLine && <p className="mt-1 font-semibold text-[#c9d1d9]">{reply.verdictLine}</p>}
      {reply.note && <p className="mt-1 text-[11px] text-[#d29922]">{reply.note}</p>}
    </div>
  );
}

function Draft({ cardKey, draft, toggles }: { cardKey: string; draft: DraftView; toggles: Toggles }) {
  const id = useId();
  const key = toggleKey.sections(cardKey);
  const all = toggles.isOpen(key, false);
  const shown = draft.sections.filter((section) => all || section.lead);
  const changed = (section: DraftView["sections"][number]) => section.runs.some((run) => run.changed);
  // The caption speaks of a highlight only while one is in view; changes folded away are named on the control that unfolds them
  const highlightInView = draft.changedSince !== null && shown.some(changed);
  const changesFolded = draft.changedSince !== null && !all && draft.sections.some((section) => !section.lead && changed(section));
  return (
    <div className="space-y-2">
      {highlightInView && <p className="text-[11px] text-[#8b949e]">Highlighted: changed since round {draft.changedSince}.</p>}
      <div id={id} className="space-y-2">
        {shown.map((section) => (
            <div key={section.key}>
              <h4 className="mb-0.5 text-[11px] font-semibold text-[#c9d1d9]">{section.heading}</h4>
              <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">
                {section.runs.map((run) =>
                  run.changed ? (
                    <mark key={run.key} className="rounded-sm bg-[#3fb950]/20 text-[#c9d1d9]">
                      <span className="sr-only">Changed since round {draft.changedSince}: </span>
                      {run.text}
                      {"\n"}
                    </mark>
                  ) : (
                    <span key={run.key}>
                      {run.text}
                      {"\n"}
                    </span>
                  ),
                )}
              </p>
            </div>
          ))}
      </div>
      <button type="button" aria-expanded={all} aria-controls={id} onClick={() => toggles.set(key, !all)} className={TOGGLE}>
        {all ? "Show the lead sections only" : changesFolded ? `Show all six sections, with changes since round ${draft.changedSince}` : "Show all six sections"}
      </button>
      <div className="rounded border border-[#30363d] p-2">
        <h4 className="mb-1 text-[11px] text-[#8b949e]">Open disagreements</h4>
        <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">{draft.disagreements || "None listed."}</p>
      </div>
      {draft.debateOutcome && (
        <div className="rounded border border-[#30363d] p-2">
          <h4 className="mb-1 text-[11px] text-[#8b949e]">Debate outcome</h4>
          <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">{draft.debateOutcome.text}</p>
          {draft.debateOutcome.noReply && <p className="mt-1 text-xs text-[#8b949e]">{draft.debateOutcome.noReply}</p>}
        </div>
      )}
    </div>
  );
}
