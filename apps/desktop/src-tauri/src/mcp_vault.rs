//! Private, authenticated desktop-to-Backend bridge for the operating system's credential storage.

use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};

use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};

#[cfg(windows)]
#[path = "mcp_vault_windows.rs"]
mod platform;

const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const MAX_RECORD_BYTES: usize = 128 * 1024;
// Native calls must stay serialized across replacement Backend generations as well.
static STORAGE: Mutex<()> = Mutex::new(());

/// Keeps a credential bridge alive exactly as long as the Backend sidecar generation.
pub(crate) struct McpVaultBridge {
    address: SocketAddr,
    stopped: Arc<AtomicBool>,
}

impl McpVaultBridge {
    /// Starts the packaged Backend's bridge and returns its private loopback bootstrap values.
    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    pub(crate) fn start() -> io::Result<(Self, u16, String)> {
        let capability = random_tag()?;
        let bridge = Self::bind(0, &capability, false)?;
        let port = bridge.address.port();
        Ok((bridge, port, capability))
    }

    /// Joins the opt-in development launcher; manually started external Backends have no bridge.
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    pub(crate) fn start_development() -> Option<Self> {
        let port = std::env::var("MEERKAT_MCP_VAULT_PORT")
            .ok()?
            .parse::<u16>()
            .ok()?;
        let capability = std::env::var("MEERKAT_MCP_VAULT_CAPABILITY").ok()?;
        if port == 0 || decode_tag(&capability).is_none() {
            return None;
        }
        Self::bind(port, &capability, true).ok()
    }

    fn bind(port: u16, capability: &str, development: bool) -> io::Result<Self> {
        if !cfg!(any(target_os = "macos", windows)) {
            return Err(io::Error::from(io::ErrorKind::Unsupported));
        }
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))?;
        let address = listener.local_addr()?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, capability.as_bytes());
        let stopped = Arc::new(AtomicBool::new(false));
        let worker_stopped = Arc::clone(&stopped);
        thread::Builder::new()
            .name("mcp-vault".to_owned())
            .spawn(move || {
                // One worker serializes operations even when a Backend request lost its response.
                for connection in listener.incoming() {
                    if worker_stopped.load(Ordering::Acquire) {
                        break;
                    }
                    match connection {
                        Ok(mut connection) => {
                            let _ = handle(&mut connection, &key, development, &worker_stopped);
                        }
                        Err(_) => break,
                    }
                }
            })?;
        Ok(Self { address, stopped })
    }
}

impl Drop for McpVaultBridge {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        // Wake a blocking accept without sending an authenticated request.
        let _ = TcpStream::connect_timeout(&self.address, Duration::from_millis(100));
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Handshake {
    nonce: String,
    proof: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Read,
    Write,
    Remove,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    action: Action,
    server_id: String,
    #[cfg(windows)]
    directory: String,
    record: Option<String>,
}

#[derive(Serialize)]
struct Response {
    ok: bool,
    record: Option<String>,
}

fn handle(
    stream: &mut TcpStream,
    key: &hmac::Key,
    development: bool,
    stopped: &AtomicBool,
) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    // Both peers prove knowledge of the bootstrap capability for this connection only.
    let challenge = random_tag()?;
    writeln!(stream, "{challenge}")?;
    let mut reader = BufReader::new(stream);
    let handshake: Handshake = read_frame(&mut reader, 256)?;
    let invalid = || io::Error::from(io::ErrorKind::PermissionDenied);
    let proof = decode_tag(&handshake.proof).ok_or_else(invalid)?;
    if decode_tag(&handshake.nonce).is_none() {
        return Err(invalid());
    }
    let context = format!("{challenge}:{}", handshake.nonce);
    hmac::verify(key, format!("request:{context}").as_bytes(), &proof).map_err(|_| invalid())?;
    let tag = hmac::sign(key, format!("reply:{context}").as_bytes());
    writeln!(reader.get_mut(), "{}", encode_tag(tag.as_ref()))?;

    let request: Request = read_frame(&mut reader, MAX_MESSAGE_BYTES)?;
    if request.server_id.len() != 16 || !request.server_id.bytes().all(is_lower_hex) {
        return Err(invalid());
    }
    #[cfg(windows)]
    let location = platform::location(&request.directory, &request.server_id, development)
        .map_err(|_| invalid())?;
    #[cfg(not(windows))]
    let location = &request.server_id;
    let result = {
        let _guard = STORAGE.lock().map_err(|_| invalid())?;
        if stopped.load(Ordering::Acquire) {
            return Err(invalid());
        }
        match (request.action, request.record) {
            (Action::Read, None) => platform::read(location.as_ref(), development),
            (Action::Write, Some(record))
                if !record.is_empty() && record.len() <= MAX_RECORD_BYTES =>
            {
                platform::write(location.as_ref(), development, record.as_bytes()).map(|()| None)
            }
            (Action::Remove, None) => {
                platform::remove(location.as_ref(), development).map(|()| None)
            }
            _ => Err(()),
        }
    };
    let response = match result {
        Ok(record) => Response { ok: true, record },
        Err(()) => Response {
            ok: false,
            record: None,
        },
    };
    let body = serde_json::to_vec(&response)?;
    if body.len() > MAX_MESSAGE_BYTES {
        return Err(invalid());
    }
    reader.get_mut().write_all(&body)
}

fn read_frame<T: serde::de::DeserializeOwned>(
    reader: &mut impl BufRead,
    max: usize,
) -> io::Result<T> {
    let mut line = Vec::new();
    reader.take((max + 1) as u64).read_until(b'\n', &mut line)?;
    if line.len() > max || line.last() != Some(&b'\n') {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    serde_json::from_slice(&line).map_err(io::Error::from)
}

fn random_tag() -> io::Result<String> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("No system randomness"))?;
    Ok(encode_tag(&bytes))
}

fn encode_tag(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn decode_tag(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64 || !value.bytes().all(is_lower_hex) {
        return None;
    }
    let mut bytes = [0; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

fn is_lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

#[cfg(target_os = "macos")]
mod platform {
    use security_framework::{os::macos::keychain::SecKeychain, passwords};

    const ITEM_NOT_FOUND: i32 = -25300;

    fn options(id: &str, development: bool) -> passwords::PasswordOptions {
        let service = if development {
            "com.eraticx.meerkat.dev.mcp-oauth"
        } else {
            "com.eraticx.meerkat.mcp-oauth"
        };
        let mut options = passwords::PasswordOptions::new_generic_password(service, id);
        options.set_access_synchronized(Some(false));
        options
    }

    /// Reads only this service's non-synchronizing app-owned generic password item.
    pub(super) fn read(id: &str, development: bool) -> Result<Option<String>, ()> {
        let _no_prompt = SecKeychain::disable_user_interaction().map_err(|_| ())?;
        match passwords::generic_password(options(id, development)) {
            Ok(bytes) if bytes.len() <= super::MAX_RECORD_BYTES => {
                String::from_utf8(bytes).map(Some).map_err(|_| ())
            }
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            _ => Err(()),
        }
    }

    /// Replaces a single local Keychain item, without exposing prompts to background MCP requests.
    pub(super) fn write(id: &str, development: bool, record: &[u8]) -> Result<(), ()> {
        let _no_prompt = SecKeychain::disable_user_interaction().map_err(|_| ())?;
        passwords::set_generic_password_options(record, options(id, development)).map_err(|_| ())
    }

    /// Removes only the exact local Keychain item; access errors are not absence.
    pub(super) fn remove(id: &str, development: bool) -> Result<(), ()> {
        let _no_prompt = SecKeychain::disable_user_interaction().map_err(|_| ())?;
        match passwords::delete_generic_password_options(options(id, development)) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(()),
            Err(_) => Err(()),
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    pub(super) fn read(_: &str, _: bool) -> Result<Option<String>, ()> {
        Err(())
    }
    pub(super) fn write(_: &str, _: bool, _: &[u8]) -> Result<(), ()> {
        Err(())
    }
    pub(super) fn remove(_: &str, _: bool) -> Result<(), ()> {
        Err(())
    }
}
