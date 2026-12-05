//! `QUAY_WEBVIEW_DEBUG_PORT`: the switch that opens the main window's WebView2 debug port.

/// Environment variable that opens the main window's WebView2 debug port.
pub const WEBVIEW_DEBUG_PORT_VAR: &str = "QUAY_WEBVIEW_DEBUG_PORT";

/// Turns the raw `QUAY_WEBVIEW_DEBUG_PORT` value into the debug port to open.
/// Unset or empty gives `None`: no debug port. `0` asks WebView2 for a random free port, which it
/// writes to `DevToolsActivePort` in its user data folder. Any other value that is not a port
/// number from 1 to 65535, written in digits alone, is an error naming the variable.
pub fn parse_webview_debug_port(raw: Option<&str>) -> Result<Option<u16>, String> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) if !value.bytes().all(|b| b.is_ascii_digit()) => Err(invalid(value)),
        Some(value) => value.parse::<u16>().map(Some).map_err(|_| invalid(value)),
    }
}

/// The arguments wry gives WebView2 when a window sets none of its own. Setting
/// `additional_browser_args` replaces them, so the debug port is added to them, not put in
/// their place.
const WEBVIEW2_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// The main window's `additional_browser_args` for the parsed debug `port`: `None`, leaving
/// wry's defaults in force, when no port is asked for.
pub fn main_window_browser_args(port: Option<u16>) -> Option<String> {
    port.map(|port| format!("{WEBVIEW2_DEFAULT_ARGS} --remote-debugging-port={port}"))
}

fn invalid(value: &str) -> String {
    format!(
        "{} is set to {:?}, which is not 0 or a port number from 1 to 65535; \
         unset it or leave it empty to open no debug port",
        WEBVIEW_DEBUG_PORT_VAR, value
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unset_opens_no_port() {
        assert_eq!(parse_webview_debug_port(None), Ok(None));
    }

    #[test]
    fn empty_opens_no_port() {
        assert_eq!(parse_webview_debug_port(Some("")), Ok(None));
    }

    #[test]
    fn zero_asks_for_a_random_free_port() {
        assert_eq!(parse_webview_debug_port(Some("0")), Ok(Some(0)));
    }

    #[test]
    fn a_port_number_is_used() {
        assert_eq!(parse_webview_debug_port(Some("9222")), Ok(Some(9222)));
        assert_eq!(parse_webview_debug_port(Some("65535")), Ok(Some(65535)));
    }

    #[test]
    fn any_other_value_is_rejected_naming_the_variable() {
        for raw in ["abc", "-1", "65536", " 9222", "9222 ", "+9222", "9.5"] {
            let err = parse_webview_debug_port(Some(raw)).unwrap_err();
            assert!(err.contains("QUAY_WEBVIEW_DEBUG_PORT"), "{raw:?}: {err}");
            assert!(err.contains(&format!("{raw:?}")), "{raw:?}: {err}");
        }
    }

    #[test]
    fn the_error_reads_as_one_line_with_single_spaces() {
        let err = parse_webview_debug_port(Some("abc")).unwrap_err();
        assert!(!err.contains("  ") && !err.contains('\n'), "{err:?}");
    }

    #[test]
    fn the_port_is_added_to_webview2s_default_arguments() {
        assert_eq!(
            main_window_browser_args(Some(9222)).as_deref(),
            Some("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9222")
        );
    }

    #[test]
    fn no_port_leaves_the_arguments_as_they_are() {
        assert_eq!(main_window_browser_args(None), None);
    }
}
