//! The seats of a room as the New Group chat dialog sets them, parsed at the boundary: each
//! participant's perspective, CLI and flags, the Synthesizer's CLI and flags, and the seat names
//! made from them. A seat's flags join every run's argument list after its adapter's own, so the
//! parse refuses any flag that could turn the seat's read-only launch off.

use super::adapters::{CliCommand, RunInput};
use super::room::{synthesizer_cli, synthesizer_seat, Cli, Seat, SetupInput, SYNTHESIZER_ID};
use super::spend::SeatSpend;

/// The longest perspective a seat takes, in characters.
pub const MAX_PERSPECTIVE_CHARS: usize = 80;
/// The longest flags text a seat takes, in characters.
pub const MAX_FLAGS_CHARS: usize = 500;

/// Flags no seat may be given on any CLI: they change the permission mode, the sandbox, the tool
/// list, the agent, the settings, or the session Quay keeps for the seat. A long flag is refused
/// alone or with `=value`; a short one also with its value attached, as `-sworkspace-write`.
const REFUSED_FLAGS: &[&str] = &[
    // The permission mode
    "--permission-mode",
    "--allow-dangerously-skip-permissions",
    "--approval-mode",
    "--ask-for-approval",
    "-a",
    "--full-auto",
    "--yolo",
    "--mode",
    // The sandbox, and the folders it lets a run write
    "--sandbox",
    "-s",
    "--sandbox-mode",
    "--no-sandbox",
    "--add-dir",
    // The tool list
    "--tools",
    "--no-tools",
    "--allowedTools",
    "--allowed-tools",
    "--disallowedTools",
    "--disallowed-tools",
    "--mcp-config",
    "--strict-mcp-config",
    "--no-mcp",
    "--extension",
    "-e",
    "--enable",
    "--disable",
    // The agent
    "--agent",
    "--agents",
    // The settings
    "--settings",
    "--setting-sources",
    "--config",
    "-c",
    "--profile",
    "-p",
    "--ignore-user-config",
    // The session Quay keeps for the seat
    "--resume",
    "-r",
    "--continue",
    "--session-id",
    "--conversation",
    "--fork-session",
];

/// The participant seats and the Synthesizer `input` sets: each participant named after its
/// perspective, or after its CLI when it has none, and made unique within the room; the Synthesizer
/// on its own CLI and flags, or on the team CLI, the first participant's, with no flags. Call it
/// after `parse_setup` succeeds, which checks the seat count and each CLI.
pub fn seats_from_setup(input: &SetupInput) -> Result<(Vec<Seat>, Seat), String> {
    let mut seats = Vec::with_capacity(input.participants.len());
    for (i, seat) in input.participants.iter().enumerate() {
        let who = format!("Seat {}", i + 1);
        let cli = Cli::from_id(&seat.cli).ok_or_else(|| format!("\"{}\" can't run a seat yet.", shown(&seat.cli, 40)))?;
        let perspective = parse_perspective(seat.perspective.as_deref(), &who)?;
        let flags = parse_flags(cli, seat.flags.as_deref(), &who)?;
        seats.push(Seat {
            id: format!("seat-{}", i + 1),
            name: String::new(),
            cli,
            session_id: None,
            spend: SeatSpend::for_cli(cli),
            sit_outs_in_a_row: 0,
            benched: false,
            perspective,
            flags,
        });
    }
    let bases: Vec<String> = seats
        .iter()
        .map(|s| s.perspective.clone().unwrap_or_else(|| s.cli.adapter().display_name.to_string()))
        .collect();
    for (seat, name) in seats.iter_mut().zip(unique_names(&bases)) {
        seat.name = name;
    }
    let clis: Vec<Cli> = seats.iter().map(|s| s.cli).collect();
    let mut synthesizer = synthesizer_seat(synthesizer_cli(input, &clis)?);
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
fn parse_perspective(text: Option<&str>, who: &str) -> Result<Option<String>, String> {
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

/// A seat's flags on `cli`, split as a terminal's custom flags are, at whitespace. Refused, with the
/// flag named: any flag the seat's adapter sets itself, any starting `--dangerously`, and any in
/// `REFUSED_FLAGS`.
fn parse_flags(cli: Cli, text: Option<&str>, who: &str) -> Result<Vec<String>, String> {
    let text = text.unwrap_or("");
    let chars = text.chars().count();
    if chars > MAX_FLAGS_CHARS {
        return Err(format!("{who}'s flags are {chars} characters long; a seat takes at most {MAX_FLAGS_CHARS}."));
    }
    if text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        return Err(format!("{who}'s flags hold a character that can't be typed."));
    }
    let own = adapter_flags(cli);
    let mut flags = Vec::new();
    for flag in text.split_whitespace() {
        if flag.starts_with("--dangerously") || REFUSED_FLAGS.iter().any(|refused| names(flag, refused)) {
            return Err(format!(
                "{who}'s flag \"{}\" is refused: Quay sets a seat's permission mode, sandbox, tools, agent, settings and session itself, so the seat stays read-only.",
                shown(flag, 60)
            ));
        }
        if own.iter().any(|set| names(flag, set)) {
            return Err(format!(
                "{who}'s flag \"{}\" is refused: Quay sets it on every {} run.",
                shown(flag, 60),
                cli.adapter().display_name
            ));
        }
        flags.push(flag.to_string());
    }
    Ok(flags)
}

/// Whether `token` gives the flag `flag`: alone, with `=value`, or for a short flag with its value
/// attached.
fn names(token: &str, flag: &str) -> bool {
    let short = flag.len() == 2 && !flag.starts_with("--");
    token == flag
        || token.strip_prefix(flag).is_some_and(|rest| rest.starts_with('='))
        || (short && token.starts_with(flag))
}

/// The flags `cli`'s adapter puts on a first run and on a resumed one.
fn adapter_flags(cli: Cli) -> Vec<String> {
    let launch_dir = std::path::Path::new("room");
    let first = RunInput { prompt: "prompt", resume: None, launch_dir };
    let resumed = RunInput { prompt: "prompt", resume: Some("session"), launch_dir };
    let adapter = cli.adapter();
    [(adapter.command)(&first), (adapter.command)(&resumed)]
        .into_iter()
        .flat_map(|command| command.args)
        .filter(|arg| arg.len() > 1 && arg.starts_with('-'))
        .collect()
}

/// At most `max` characters of `text`, for a message.
fn shown(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
#[path = "seat_setup_tests.rs"]
mod tests;
