//! The claude-mods #86 identity check: a listener is `laya-serve` when its `GET /openapi.json`
//! has the title `laya-serve` and lists the `/v1/systemone` path.

use serde_json::Value;

/// Whether `openapi`, the body of `GET /openapi.json`, is `laya-serve`'s.
pub fn is_laya_serve(openapi: &[u8]) -> bool {
    let Ok(doc) = serde_json::from_slice::<Value>(openapi) else {
        return false;
    };
    let titled = doc.pointer("/info/title").and_then(Value::as_str) == Some("laya-serve");
    let lists_systemone = doc.get("paths").and_then(Value::as_object).is_some_and(|paths| paths.contains_key("/v1/systemone"));
    titled && lists_systemone
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn laya_serve_s_openapi_passes() {
        let body = br#"{"openapi":"3.1.0","info":{"title":"laya-serve","version":"0.6.0"},"paths":{"/health":{},"/v1/systemone":{"post":{}}}}"#;
        assert!(is_laya_serve(body));
    }

    #[test]
    fn another_title_fails() {
        let body = br#"{"info":{"title":"FastAPI"},"paths":{"/v1/systemone":{}}}"#;
        assert!(!is_laya_serve(body));
    }

    #[test]
    fn a_laya_serve_title_without_the_systemone_path_fails() {
        let body = br#"{"info":{"title":"laya-serve"},"paths":{"/health":{}}}"#;
        assert!(!is_laya_serve(body));
    }

    #[test]
    fn a_body_that_is_not_json_fails() {
        assert!(!is_laya_serve(b"<html>not found</html>"));
        assert!(!is_laya_serve(b""));
    }
}
