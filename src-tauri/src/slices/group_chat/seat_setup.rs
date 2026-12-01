//! The seats of a room as the New Group chat dialog sets them, parsed at the boundary: each
//! participant's perspective, CLI and flags, the Synthesizer's CLI and flags, and the seat names
//! made from them. A seat's flags join every run's argument list after its adapter's own, so the
//! parse takes only the flags `seat_flags` lists for the seat's CLI and refuses every other.

use super::adapters::{CliCommand, RunInput};
use super::room::{synthesizer_cli, synthesizer_seat, Cli, Seat, SetupInput, SYNTHESIZER_ID};

/// The longest perspective a seat takes, in characters.
pub const MAX_PERSPECTIVE_CHARS: usize = 80;
/// The longest flags text a seat takes, in characters.
pub const MAX_FLAGS_CHARS: usize = 500;

/// The longest value a seat's flag takes, in characters.
const MAX_FLAG_VALUE_CHARS: usize = 100;

/// One flag a seat may be given. Every one takes a value.
#[derive(Debug)]
pub struct SeatFlag {
    /// The flag's spellings, such as `-m` and `--model`.
    pub names: &'static [&'static str],
    value: FlagValue,
}

/// What may follow a seat's flag.
#[derive(Debug)]
enum FlagValue {
    /// The name of a model, a provider or a level: letters, digits and `. _ : / @ [ ] + -`, starting
    /// with a letter or digit, so it can never be read as another flag.
    Name,
    /// One `key=value` setting whose key is listed and whose value is a plain word.
    Setting(&'static [&'static str]),
}

const fn named(names: &'static [&'static str]) -> SeatFlag {
    SeatFlag { names, value: FlagValue::Name }
}

const CLAUDE_FLAGS: &[SeatFlag] = &[named(&["--model"]), named(&["--effort"]), named(&["--fallback-model"])];
const CODEX_FLAGS: &[SeatFlag] = &[
    named(&["-m", "--model"]),
    SeatFlag {
        names: &["-c", "--config"],
        value: FlagValue::Setting(&["model_reasoning_effort", "model_reasoning_summary", "model_verbosity"]),
    },
];
const PIG_FLAGS: &[SeatFlag] = &[named(&["--model"]), named(&["--provider"]), named(&["--thinking"])];
const OPENCODE_FLAGS: &[SeatFlag] = &[named(&["-m", "--model"]), named(&["--variant"])];
const ANTIGRAVITY_FLAGS: &[SeatFlag] = &[named(&["--model"]), named(&["--effort"])];

/// The only flags a seat on `cli` may be given: the ones that pick its model and how hard it
/// thinks. Every other flag is refused, whatever it does. A flag outside this list could change the
/// permission mode, the sandbox, the tool list, the settings, the folder the run works in or the
/// session Quay keeps, or have the CLI write a file itself, and each CLI gains flags with new
/// versions, so the list names what is allowed rather than what is refused.
pub fn seat_flags(cli: Cli) -> &'static [SeatFlag] {
    match cli {
        Cli::Claude => CLAUDE_FLAGS,
        Cli::Codex => CODEX_FLAGS,
        Cli::Pig => PIG_FLAGS,
        Cli::OpenCode => OPENCODE_FLAGS,
        Cli::Antigravity => ANTIGRAVITY_FLAGS,
    }
}

impl FlagValue {
    /// Whether `value` may follow the flag.
    fn takes(&self, value: &str) -> bool {
        match self {
            FlagValue::Name => is_name(value),
            FlagValue::Setting(keys) => value.split_once('=').is_some_and(|(key, word)| {
                keys.contains(&key) && !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            }),
        }
    }

    /// What the flag takes, for a refusal.
    fn wants(&self) -> String {
        match self {
            FlagValue::Name => "it takes a name made of letters, digits and . _ : / @ [ ] + -, starting with a letter or digit".to_string(),
            FlagValue::Setting(keys) => format!("it takes one of {} as key=value, with a plain word for the value", keys.join(", ")),
        }
    }
}

/// Whether `value` is a model, provider or level name.
fn is_name(value: &str) -> bool {
    value.chars().count() <= MAX_FLAG_VALUE_CHARS
        && value.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && value.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@[]+-".contains(c))
}

/// The participant seats and the Synthesizer `input` sets: each participant named after its
/// perspective, or after its CLI when it has none, and made unique within the room; the Synthesizer
/// on its own CLI and flags, or on the team CLI, the first participant's, with no flags. `clis` are
/// the participants' CLIs as `parse_setup` returns them, which also checks the seat count.
pub fn seats_from_setup(input: &SetupInput, clis: &[Cli]) -> Result<(Vec<Seat>, Seat), String> {
    let mut seats = Vec::with_capacity(clis.len());
    for (i, (seat, &cli)) in input.participants.iter().zip(clis).enumerate() {
        let who = format!("Seat {}", i + 1);
        let mut built = Seat::new(format!("seat-{}", i + 1), String::new(), cli);
        built.perspective = parse_perspective(seat.perspective.as_deref(), &who)?;
        built.flags = parse_flags(cli, seat.flags.as_deref(), &who)?;
        seats.push(built);
    }
    let bases: Vec<String> = seats
        .iter()
        .map(|s| s.perspective.clone().unwrap_or_else(|| s.cli.adapter().display_name.to_string()))
        .collect();
    for (seat, name) in seats.iter_mut().zip(unique_names(&bases)) {
        seat.name = name;
    }
    let mut synthesizer = synthesizer_seat(synthesizer_cli(input, clis)?);
    if let Some(own) = &input.synthesizer {
        synthesizer.flags = parse_flags(synthesizer.cli, own.flags.as_deref(), "The Synthesizer")?;
    }
    Ok((seats, synthesizer))
}

/// The command for one run of a seat on `cli`: its adapter's command, then the seat's `flags`.
pub fn seat_command(cli: Cli, input: &RunInput, flags: &[String]) -> CliCommand {
    let mut command = (cli.adapter().command)(input);
    command.args.extend(flags.iter().cloned());
    command
}

/// `bases` made unique within the room, ignoring letter case: names two or more seats share are
/// numbered in seat order, and a name still taken, by another seat or by the Synthesizer, gets the
/// next free number.
fn unique_names(bases: &[String]) -> Vec<String> {
    let key = |name: &str| name.to_lowercase();
    let mut taken: Vec<String> = vec![key(SYNTHESIZER_ID)];
    let mut names = Vec::with_capacity(bases.len());
    for (i, base) in bases.iter().enumerate() {
        let shared = key(base) == key(SYNTHESIZER_ID) || bases.iter().filter(|other| key(other) == key(base)).count() > 1;
        let number = bases[..=i].iter().filter(|other| key(other) == key(base)).count();
        let numbered = if shared { format!("{base} {number}") } else { base.clone() };
        let mut name = numbered.clone();
        let mut next = 2;
        while taken.contains(&key(&name)) {
            name = format!("{numbered} {next}");
            next += 1;
        }
        taken.push(key(&name));
        names.push(name);
    }
    names
}

/// A seat's perspective: none when blank, or one trimmed line of at most `MAX_PERSPECTIVE_CHARS`.
pub(super) fn parse_perspective(text: Option<&str>, who: &str) -> Result<Option<String>, String> {
    let text = text.unwrap_or("").trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().any(char::is_control) {
        return Err(format!("{who}'s perspective is one line, such as Security or Testing."));
    }
    let chars = text.chars().count();
    if chars > MAX_PERSPECTIVE_CHARS {
        return Err(format!("{who}'s perspective is {chars} characters long; a perspective takes at most {MAX_PERSPECTIVE_CHARS}."));
    }
    Ok(Some(text.to_string()))
}

/// A seat's flags on `cli`, split as a terminal's custom flags are, at whitespace, and kept as typed.
/// Each must be one `seat_flags` lists for `cli`, with its value after it or, for a long flag,
/// attached with `=`. Anything else is refused, with the flag named.
pub(super) fn parse_flags(cli: Cli, text: Option<&str>, who: &str) -> Result<Vec<String>, String> {
    let text = text.unwrap_or("");
    let chars = text.chars().count();
    if chars > MAX_FLAGS_CHARS {
        return Err(format!("{who}'s flags are {chars} characters long; a seat takes at most {MAX_FLAGS_CHARS}."));
    }
    if text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        return Err(format!("{who}'s flags hold a character that can't be typed."));
    }
    let allowed = seat_flags(cli);
    let mut flags = Vec::new();
    let mut tokens = text.split_whitespace();
    while let Some(token) = tokens.next() {
        let (flag, attached) = match token.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value)),
            _ => (token, None),
        };
        let Some(known) = allowed.iter().find(|allowed| allowed.names.contains(&flag)) else {
            let takes: Vec<&str> = allowed.iter().flat_map(|allowed| allowed.names.iter().copied()).collect();
            return Err(format!(
                "{who}'s flag \"{}\" is refused: a seat on {} takes only {}. Quay sets everything else on a seat's run itself, so the seat stays read-only.",
                shown(token, 60),
                cli.adapter().display_name,
                takes.join(", ")
            ));
        };
        let value = match attached {
            Some(value) => value,
            None => tokens.next().ok_or_else(|| format!("{who}'s flag \"{flag}\" needs a value after it."))?,
        };
        if !known.value.takes(value) {
            return Err(format!("{who}'s flag \"{flag}\" can't take \"{}\": {}.", shown(value, 60), known.value.wants()));
        }
        flags.push(token.to_string());
        if attached.is_none() {
            flags.push(value.to_string());
        }
    }
    Ok(flags)
}

/// At most `max` characters of `text`, for a message.
fn shown(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
#[path = "seat_setup_tests.rs"]
mod tests;
