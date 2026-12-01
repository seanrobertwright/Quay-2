//! Why a seat run failed, as the stream's notice says it: what the seat runner reports for a CLI
//! that exited with an error, with what it printed on its error stream, and the plain, bounded text
//! the room manager keeps of any failure.

/// The most characters a failed turn's notice keeps of why its run failed, the `…` that marks a
/// cut included.
pub const MAX_FAILURE_NOTICE_CHARS: usize = 600;

/// The most bytes of a run's error stream the seat runner keeps; the rest is read and dropped.
pub const MAX_ERROR_STREAM_BYTES: usize = 16 << 10;

/// Why a run of `program` that exited with `status` failed: `reply_error` says why its output gave
/// no reply, and `error_stream` is what it printed on its error stream, which follows when there is
/// any.
pub fn exit_failure(program: &str, status: &str, reply_error: &str, error_stream: &[u8]) -> String {
    let printed = plain_text(&String::from_utf8_lossy(error_stream));
    if printed.is_empty() {
        format!("{program} exited with {status}. {reply_error}")
    } else {
        format!("{program} exited with {status}. {reply_error} On its error stream: {printed}")
    }
}

/// The text a failed turn's notice keeps of `reason`: plain text on one line, at most
/// `MAX_FAILURE_NOTICE_CHARS` characters, ending in `…` when it was cut.
pub fn failure_notice(reason: &str) -> String {
    let text = plain_text(reason);
    if text.chars().count() <= MAX_FAILURE_NOTICE_CHARS {
        return text;
    }
    let mut cut: String = text.chars().take(MAX_FAILURE_NOTICE_CHARS - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// `text` without terminal escape sequences or control characters, its runs of white space each
/// one space, trimmed.
fn plain_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            skip_escape(&mut chars);
            continue;
        }
        if c.is_whitespace() || c.is_control() {
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
            continue;
        }
        out.push(c);
    }
    out.truncate(out.trim_end().len());
    out
}

/// Skips the rest of a terminal escape sequence whose ESC was just read: a CSI sequence up to its
/// final byte, an OSC string up to BEL or ST, or the one character of any other escape.
fn skip_escape(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    match chars.next() {
        Some('[') => {
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        }
        Some(']') => {
            while let Some(c) = chars.next() {
                if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                    break;
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::group_chat::adapters::Cli;

    #[test]
    fn a_run_that_exited_with_an_error_carries_its_error_stream_for_every_cli() {
        let stream = b"\x1b[31mError: Model \"no-such-model-xyz\" not found.\x1b[0m\r\n";
        for cli in Cli::ALL {
            let program = cli.adapter().display_name;
            let failure = exit_failure(program, "exit code: 1", &format!("{program} printed nothing."), stream);
            assert_eq!(
                failure,
                format!(
                    "{program} exited with exit code: 1. {program} printed nothing. On its error stream: \
                     Error: Model \"no-such-model-xyz\" not found."
                )
            );
        }
    }

    #[test]
    fn a_run_that_printed_nothing_on_its_error_stream_says_so_as_before() {
        for stream in [&b""[..], b"  \r\n", b"\x1b[0m"] {
            assert_eq!(
                exit_failure("pig", "exit code: 1", "PiG printed nothing.", stream),
                "pig exited with exit code: 1. PiG printed nothing."
            );
        }
    }

    #[test]
    fn a_notice_is_plain_text_on_one_line_and_cut_with_a_mark_at_the_stated_length() {
        let cases: [(&str, &str); 3] = [
            ("Claude returned an empty reply.", "Claude returned an empty reply."),
            ("a\r\n\tb\u{7}c  ", "a b c"),
            ("\u{1b}]0;title\u{7}bold \u{1b}[1mtext\u{1b}[22m", "bold text"),
        ];
        for (reason, kept) in cases {
            assert_eq!(failure_notice(reason), kept, "{reason:?}");
        }
        let exact = "x".repeat(MAX_FAILURE_NOTICE_CHARS);
        assert_eq!(failure_notice(&exact), exact);
        let long = "é".repeat(MAX_FAILURE_NOTICE_CHARS + 1);
        let cut = failure_notice(&long);
        assert_eq!(cut.chars().count(), MAX_FAILURE_NOTICE_CHARS);
        assert!(cut.ends_with('…'));
    }
}
