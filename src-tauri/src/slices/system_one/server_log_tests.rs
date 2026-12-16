use super::*;
use crate::test_support::TempDir;
use std::fs;

fn read(dir: &Path, name: &str) -> String {
    fs::read_to_string(dir.join(name)).unwrap_or_default()
}

fn launch() -> Launch {
    Launch {
        program: r"C:\Tools\laya serve\laya-serve.exe".to_string(),
        args: vec!["--quiet".to_string()],
        port: 8765,
        set_env: vec![("LAYA_PORT".to_string(), "8765".to_string())],
        remove_env: vec![],
    }
}

/// 2026-12-16T12:00:00.000Z
const NOON: i64 = 1_797_422_400_000;

#[test]
fn a_start_writes_a_header_with_the_time_the_command_and_the_port() {
    let dir = TempDir::new("laya-log-header");
    let mut log = ServerLog::open(&dir);
    log.started(NOON, &launch());
    let text = read(&dir, LOG_FILE);
    assert_eq!(text.lines().count(), 1, "{text}");
    assert!(text.contains("2026-12-16T12:00:00.000Z"), "{text}");
    assert!(text.contains("port 8765"), "{text}");
    assert!(text.contains(r#""C:\Tools\laya serve\laya-serve.exe" --quiet"#), "{text}");
}

#[test]
fn a_stop_by_quay_writes_stopped_by_quay_with_the_time() {
    let dir = TempDir::new("laya-log-stop");
    let mut log = ServerLog::open(&dir);
    log.started(NOON, &launch());
    log.output("INFO:     Application startup complete.");
    log.stopped_by_quay(NOON + 1000);
    let text = read(&dir, LOG_FILE);
    let last = text.lines().last().unwrap();
    assert!(last.contains("stopped by Quay") && last.contains("2026-12-16T12:00:01.000Z"), "{text}");
    assert!(text.contains("INFO:     Application startup complete.\n"), "{text}");
}

#[test]
fn an_exit_of_its_own_names_the_exit_code() {
    let dir = TempDir::new("laya-log-exit");
    let mut log = ServerLog::open(&dir);
    log.exited(NOON, Some(3));
    let text = read(&dir, LOG_FILE);
    assert!(text.contains("exited with code 3") && !text.contains("stopped by Quay"), "{text}");
}

#[test]
fn quays_health_probe_access_lines_are_dropped_and_other_requests_stay() {
    let dir = TempDir::new("laya-log-probes");
    let mut log = ServerLog::open(&dir);
    let probe = r#"INFO:     127.0.0.1:52811 - "GET /health HTTP/1.1" 200 OK"#;
    let ask = r#"INFO:     127.0.0.1:52812 - "POST /v1/systemone HTTP/1.1" 200 OK"#;
    let openapi = r#"INFO:     127.0.0.1:52813 - "GET /openapi.json HTTP/1.1" 200 OK"#;
    let healthy = "INFO:     the /health route is ready";
    assert!(!log.output(probe), "a probe line is dropped");
    assert!(log.output(ask));
    assert!(log.output(openapi));
    assert!(log.output(healthy));
    let text = read(&dir, LOG_FILE);
    assert!(!text.contains("GET /health"), "{text}");
    for kept in [ask, openapi, healthy] {
        assert!(text.contains(kept), "{kept} missing from {text}");
    }
}

#[test]
fn the_log_rolls_over_at_5_mb_and_keeps_one_old_file() {
    let dir = TempDir::new("laya-log-rollover");
    let mut log = ServerLog::open(&dir);
    let line = "x".repeat(1023);
    // Three caps' worth: the log rolls over twice, and only one old file may stay.
    let lines = 3 * LOG_CAP_BYTES / 1024;
    for i in 0..lines {
        log.output(&line);
        if i == LOG_CAP_BYTES / 1024 + 10 {
            assert!(dir.join(OLD_LOG_FILE).exists(), "rolled over once past 5 MB");
        }
    }
    log.output("the newest line");
    assert_eq!(LOG_CAP_BYTES, 5 * 1024 * 1024);
    let current = fs::metadata(dir.join(LOG_FILE)).unwrap().len();
    let old = fs::metadata(dir.join(OLD_LOG_FILE)).unwrap().len();
    assert!(current <= LOG_CAP_BYTES && old <= LOG_CAP_BYTES, "{current} {old}");
    assert!(old > LOG_CAP_BYTES - 2048, "the old file was full: {old}");
    let mut names: Vec<String> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, vec![OLD_LOG_FILE.to_string(), LOG_FILE.to_string()]);
    assert!(read(&dir, LOG_FILE).ends_with("the newest line\n"));
}

#[test]
fn a_log_left_from_before_is_appended_to_and_counts_toward_the_cap() {
    let dir = TempDir::new("laya-log-reopen");
    fs::write(dir.join(LOG_FILE), "x".repeat(LOG_CAP_BYTES as usize - 10) + "\n").unwrap();
    let mut log = ServerLog::open(&dir);
    log.output("a line that does not fit");
    assert!(read(&dir, OLD_LOG_FILE).starts_with("xxxx"));
    assert_eq!(read(&dir, LOG_FILE), "a line that does not fit\n");
}

#[test]
fn last_lines_keeps_the_newest_20() {
    let mut tail = LastLines::default();
    for i in 1..=25 {
        tail.push(&format!("line {i}"));
    }
    let want: Vec<String> = (6..=25).map(|i| format!("line {i}")).collect();
    assert_eq!(tail.lines(), want);
    assert_eq!(LAST_ERRORS_KEPT, 20);
}
