mod fault;
mod locks;
mod platform;
mod process;
mod runtime;

use locks::{Acquire, Attempt, HeldLock};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Message {
    Acquire(Acquire),
    #[serde(rename_all = "camelCase")]
    Release {
        operation_id: String,
        owner_incarnation: String,
    },
    #[serde(rename_all = "camelCase")]
    Cancel {
        operation_id: String,
        owner_incarnation: String,
    },
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn emit(value: Value) -> io::Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &value)?;
    writeln!(output)?;
    output.flush()
}
fn error(id: &str, code: &str, os_code: Option<i32>) -> io::Result<()> {
    emit(json!({"type":"error", "operationId":id, "code":code, "osCode":os_code}))
}
fn io_error(id: &str, failure: io::Error) -> io::Result<()> {
    let code = match failure.kind() {
        io::ErrorKind::PermissionDenied => "permission_denied",
        io::ErrorKind::Unsupported => "unsupported",
        io::ErrorKind::NotFound => "not_found",
        io::ErrorKind::InvalidData => match failure.to_string().as_str() {
            "alias_collision" => "alias_collision",
            "path_replaced" => "path_replaced",
            "lock_replaced" => "lock_replaced",
            _ => "invalid_binding",
        },
        _ => "io_error",
    };
    error(id, code, failure.raw_os_error())
}
fn acquired(lock: &HeldLock) -> io::Result<()> {
    emit(
        json!({"type":"acquired", "operationId":lock.request.operation_id,
        "ownerIncarnation":lock.request.owner_incarnation, "canonicalPath":lock.canonical,
        "physicalIdentity":lock.physical, "lockPath":lock.lock_path,
        "mode":if lock.request.mode == locks::LockMode::Shared { "shared" } else { "exclusive" }, "writerStopped":false, "takeoverAllowed":false}),
    )
}
fn run() -> io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["runtime"] {
        return runtime::run();
    }
    if args.first().map(String::as_str) == Some("process") {
        return process::run(&args[1..]);
    }
    if args != ["lock"] {
        return error("", "usage_vane_mcp_lock_stdin_json", None);
    }
    let (send, receive) = mpsc::sync_channel(32);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut bytes = Vec::new();
            let result = (&mut input).take(16_385).read_until(b'\n', &mut bytes);
            match result {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let message = if bytes.len() > 16_384 {
                        // Reject the entire record: its remaining bytes cannot become a command.
                        if bytes.last() != Some(&b'\n') {
                            loop {
                                let mut tail = Vec::new();
                                match (&mut input).take(16_385).read_until(b'\n', &mut tail) {
                                    Ok(0) | Err(_) => break,
                                    Ok(_) if tail.last() == Some(&b'\n') => break,
                                    Ok(_) => {}
                                }
                            }
                        }
                        Err(())
                    } else {
                        serde_json::from_slice::<Message>(&bytes).map_err(|_| ())
                    };
                    if send.send(message).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let mut pending: Option<Acquire> = None;
    let mut held: Option<HeldLock> = None;
    let mut announced_wait = false;
    loop {
        match receive.recv_timeout(Duration::from_millis(20)) {
            Ok(Err(())) => error("", "invalid_request", None)?,
            Ok(Ok(Message::Acquire(request))) => {
                let id = &request.operation_id;
                if id.is_empty()
                    || id.len() > 128
                    || request.owner_incarnation.is_empty()
                    || request.owner_incarnation.len() > 128
                {
                    error(id, "invalid_identity", None)?;
                } else if let Some(lock) = &held {
                    if lock.request == request {
                        if let Err(failure) = lock.validate() {
                            io_error(id, failure)?;
                        } else {
                            acquired(lock)?;
                        }
                    } else {
                        error(id, "operation_active", None)?;
                    }
                } else if pending
                    .as_ref()
                    .is_some_and(|previous| previous != &request)
                {
                    error(id, "operation_active", None)?;
                } else if request.deadline <= now() {
                    error(id, "deadline", None)?;
                } else if request.deadline.saturating_sub(now()) > 300_000 {
                    error(id, "invalid_deadline", None)?;
                } else {
                    if pending.is_none() {
                        announced_wait = false;
                    }
                    pending = Some(request);
                }
            }
            Ok(Ok(Message::Release {
                operation_id,
                owner_incarnation,
            })) => {
                if let Some(lock) = held.as_ref().filter(|lock| {
                    lock.request.operation_id == operation_id
                        && lock.request.owner_incarnation == owner_incarnation
                }) {
                    if let Err(failure) = lock.validate() {
                        io_error(&operation_id, failure)?;
                    } else if let Err(failure) = lock.release() {
                        io_error(&operation_id, failure)?;
                    } else {
                        held = None;
                        emit(json!({"type":"released", "operationId":operation_id}))?;
                    }
                } else {
                    error(&operation_id, "stale_owner", None)?;
                }
            }
            Ok(Ok(Message::Cancel {
                operation_id,
                owner_incarnation,
            })) => {
                if pending.as_ref().is_some_and(|request| {
                    request.operation_id == operation_id
                        && request.owner_incarnation == owner_incarnation
                }) {
                    pending = None;
                    emit(json!({"type":"canceled", "operationId":operation_id}))?;
                } else {
                    error(&operation_id, "stale_owner", None)?;
                }
            }
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if let Some(request) = pending.as_ref() {
            if request.deadline <= now() {
                error(&request.operation_id, "deadline", None)?;
                pending = None;
            } else {
                match locks::acquire(request) {
                    Ok(Attempt::Busy) => {
                        // Emit once on entry; subsequent retries never spin or flood stdout.
                        if !announced_wait {
                            emit(json!({"type":"waiting", "operationId":request.operation_id}))?;
                            announced_wait = true;
                        }
                    }
                    Ok(Attempt::Held(lock)) => {
                        if request.deadline <= now() {
                            error(&request.operation_id, "deadline", None)?;
                            // Dropping both OS handles releases a result completed after deadline.
                        } else {
                            acquired(&lock)?;
                            held = Some(*lock);
                        }
                        pending = None;
                    }
                    Err(failure) => {
                        io_error(&request.operation_id, failure)?;
                        pending = None;
                    }
                }
            }
        }
    }
}
fn main() {
    if run().is_err() {
        std::process::exit(1);
    }
}
