use serde::{Deserialize, Serialize};

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const FALLBACK_PREFIX: &str = "MEERKAT_BACKEND_LOG_FALLBACK ";
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const STARTUP_PREFIX: &str = "MEERKAT_BACKEND_STARTUP_DIAGNOSTIC ";
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const MAX_DIAGNOSTIC_BYTES: usize = 768;
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
pub(crate) const STATUS_EVENT: &str = "meerkat://backend-log-status";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum LogState {
    Degraded,
    Recovered,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum LogReason {
    Open,
    Rotate,
    Append,
    QueueFull,
    ShutdownTimeout,
}

#[derive(Clone, Deserialize, Serialize)]
struct LogHealth {
    state: LogState,
    unwritten: u64,
    // Subset that may have reached the file in whole or in part.
    unconfirmed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<LogReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

/// Snapshot of the packaged Backend's file-log health and recent, already selected diagnostics.
#[derive(Clone, Serialize)]
pub(crate) struct BackendLogStatus {
    #[serde(flatten)]
    health: LogHealth,
    records: Vec<String>,
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
#[derive(Deserialize)]
pub(crate) struct BackendLogNotice {
    #[serde(flatten)]
    health: LogHealth,
    line: Option<String>,
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
impl BackendLogNotice {
    /// Recognizes explicit fallback frames only. Startup stderr keeps its separate handling.
    pub(crate) fn marked(line: &[u8]) -> bool {
        line.starts_with(FALLBACK_PREFIX.as_bytes())
    }

    /// Reads a bounded startup summary from a marked frame.
    pub(crate) fn startup_diagnostic(frame: &[u8]) -> Option<&str> {
        let payload = frame.strip_prefix(STARTUP_PREFIX.as_bytes())?;
        if payload.len() > MAX_DIAGNOSTIC_BYTES + 2 {
            return None;
        }
        let text = std::str::from_utf8(payload)
            .ok()?
            .trim_end_matches(['\r', '\n']);
        valid_diagnostic(text).then_some(text)
    }

    /// Updates the bounded snapshot when the sidecar supplies a valid fallback frame.
    pub(crate) fn apply(frame: &[u8], status: &mut Option<BackendLogStatus>) -> bool {
        const MAX_COUNT: u64 = (1 << 53) - 1;
        const MAX_RECORDS: usize = 4;
        let Some(payload) = frame.strip_prefix(FALLBACK_PREFIX.as_bytes()) else {
            return false;
        };
        if payload.len() > MAX_DIAGNOSTIC_BYTES * 2 + 256 {
            return false;
        }
        let Ok(notice) = serde_json::from_slice::<Self>(payload) else {
            return false;
        };
        if notice.health.unwritten > MAX_COUNT
            || notice.health.unconfirmed > notice.health.unwritten
            || notice.health.code.as_ref().is_some_and(|code| {
                code.is_empty()
                    || code.len() > 48
                    || !code.bytes().all(|byte| {
                        byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_'
                    })
            })
            || notice
                .line
                .as_deref()
                .is_some_and(|line| !valid_diagnostic(line))
        {
            return false;
        }
        let mut records = status.take().map_or_else(Vec::new, |value| value.records);
        if let Some(line) = notice.line {
            if records.len() == MAX_RECORDS {
                records.remove(0);
            }
            records.push(line);
        }
        *status = Some(BackendLogStatus {
            health: notice.health,
            records,
        });
        true
    }
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn valid_diagnostic(text: &str) -> bool {
    !text.is_empty() && text.len() <= MAX_DIAGNOSTIC_BYTES && !text.chars().any(char::is_control)
}
