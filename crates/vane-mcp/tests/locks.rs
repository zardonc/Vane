use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    mpsc,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

struct Peer {
    child: Child,
    input: Option<ChildStdin>,
    output: mpsc::Receiver<Value>,
}
impl Peer {
    fn new() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vane-mcp"))
            .arg("lock")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (send, output) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let Ok(value) = serde_json::from_str(&line) else {
                    break;
                };
                if send.send(value).is_err() {
                    break;
                }
            }
        });
        Self {
            input: child.stdin.take(),
            output,
            child,
        }
    }
    fn send(&mut self, message: Value) {
        writeln!(self.input.as_mut().unwrap(), "{message}").unwrap();
        self.input.as_mut().unwrap().flush().unwrap();
    }
    fn send_raw(&mut self, line: &str) {
        writeln!(self.input.as_mut().unwrap(), "{line}").unwrap();
        self.input.as_mut().unwrap().flush().unwrap();
    }
    fn read(&mut self) -> Value {
        self.output
            .recv_timeout(Duration::from_secs(10))
            .expect("bounded native protocol response")
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}
fn fixture() -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "vane-native-{}-{}-{}",
        std::process::id(),
        now(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn target(path: &std::path::Path, id: &str, mode: &str) -> Value {
    json!({"type":"acquire", "operationId":id, "ownerIncarnation":"owner-a", "deadline":now()+5000,
        "kind":"target", "path":path, "mode":mode})
}
fn release(peer: &mut Peer, id: &str) {
    peer.send(json!({"type":"release", "operationId":id, "ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "released");
}

#[test]
fn shared_target_readers_exclude_a_writer_across_hard_link_aliases() {
    let dir = fixture();
    let path = dir.join("knowledge.md");
    let alias = dir.join("alias.md");
    std::fs::write(&path, "knowledge").unwrap();
    std::fs::hard_link(&path, &alias).unwrap();
    let mut first = Peer::new();
    first.send(target(&path, "read-1", "shared"));
    let a = first.read();
    let mut second = Peer::new();
    second.send(target(&alias, "read-2", "shared"));
    let b = second.read();
    assert_eq!(a["type"], "acquired");
    assert_eq!(b["type"], "acquired");
    assert_eq!(a["physicalIdentity"], b["physicalIdentity"]);
    let mut writer = Peer::new();
    writer.send(target(&alias, "write", "exclusive"));
    assert_eq!(writer.read()["type"], "waiting");
    release(&mut first, "read-1");
    assert!(
        writer
            .output
            .recv_timeout(Duration::from_millis(100))
            .is_err()
    );
    release(&mut second, "read-2");
    assert_eq!(writer.read()["type"], "acquired");
    release(&mut writer, "write");
}

#[test]
fn waiting_operations_cancel_and_expire_without_conflating_busy_with_io_errors() {
    let dir = fixture();
    let mut owner = Peer::new();
    owner.send(acquire(&dir, "owner"));
    assert_eq!(owner.read()["type"], "acquired");
    let mut canceled = Peer::new();
    canceled.send(acquire(&dir, "cancel"));
    assert_eq!(canceled.read()["type"], "waiting");
    canceled.send(json!({"type":"cancel", "operationId":"cancel", "ownerIncarnation":"owner-a"}));
    assert_eq!(canceled.read()["type"], "canceled");
    let mut timeout = Peer::new();
    let mut request = acquire(&dir, "timeout");
    request["deadline"] = json!(now() + 150);
    timeout.send(request);
    assert_eq!(timeout.read()["type"], "waiting");
    assert_eq!(timeout.read()["code"], "deadline");
    let mut missing = Peer::new();
    missing.send(acquire(&dir.join("missing"), "missing"));
    assert_eq!(missing.read()["code"], "not_found");
}

#[test]
fn stale_owner_cannot_release_and_kernel_owner_death_does_not_authorize_takeover() {
    let dir = fixture();
    let mut owner = Peer::new();
    let request = acquire(&dir, "owner");
    owner.send(request.clone());
    let first = owner.read();
    assert_eq!(first["type"], "acquired");
    owner.send(request);
    assert_eq!(owner.read()["physicalIdentity"], first["physicalIdentity"]);
    owner.send(json!({"type":"release", "operationId":"owner", "ownerIncarnation":"old-owner"}));
    assert_eq!(owner.read()["code"], "stale_owner");
    let mut waiter = Peer::new();
    waiter.send(acquire(&dir, "next"));
    assert_eq!(waiter.read()["type"], "waiting");
    owner.child.kill().unwrap();
    owner.child.wait().unwrap();
    let acquired = waiter.read();
    assert_eq!(acquired["type"], "acquired");
    assert_eq!(acquired["writerStopped"], false);
    assert_eq!(acquired["takeoverAllowed"], false);
}

#[test]
fn same_normalized_key_cannot_bind_two_distinct_physical_files() {
    let dir = fixture();
    let composed = dir.join("é.md");
    let decomposed = dir.join("e\u{301}.md");
    std::fs::write(&composed, "a").unwrap();
    std::fs::write(&decomposed, "b").unwrap();
    // Some macOS filesystems normalize filenames physically; there is one identity there.
    let mut first = Peer::new();
    first.send(target(&composed, "first", "exclusive"));
    let a = first.read();
    release(&mut first, "first");
    let mut second = Peer::new();
    second.send(target(&decomposed, "second", "exclusive"));
    let b = second.read();
    if b["type"] == "acquired" {
        assert_eq!(a["physicalIdentity"], b["physicalIdentity"]);
    } else {
        assert_eq!(b["code"], "alias_collision");
    }
}

#[test]
fn permission_denied_on_a_persistent_lock_is_an_error_not_busy() {
    let dir = fixture();
    let mut owner = Peer::new();
    owner.send(acquire(&dir, "owner"));
    let held = owner.read();
    release(&mut owner, "owner");
    drop(owner);
    let path = PathBuf::from(held["lockPath"].as_str().unwrap());
    let original = std::fs::metadata(&path).unwrap().permissions();
    let mut denied = original.clone();
    #[cfg(windows)]
    denied.set_readonly(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        denied.set_mode(0o000);
    }
    std::fs::set_permissions(&path, denied).unwrap();
    let mut peer = Peer::new();
    peer.send(acquire(&dir, "denied"));
    let response = peer.read();
    std::fs::set_permissions(&path, original).unwrap();
    assert_eq!(response["code"], "permission_denied");
}

#[test]
fn eof_releases_handles_but_leaves_persistent_files() {
    let dir = fixture();
    let mut owner = Peer::new();
    owner.send(acquire(&dir, "owner"));
    let held = owner.read();
    drop(owner.input.take());
    owner.child.wait().unwrap();
    let mut next = Peer::new();
    next.send(acquire(&dir, "next"));
    assert_eq!(next.read()["type"], "acquired");
    assert!(PathBuf::from(held["lockPath"].as_str().unwrap()).exists());
}

#[test]
fn symlink_aliases_and_independent_data_dirs_use_physical_identity() {
    let dir = fixture();
    let a = dir.join("data-a");
    let b = dir.join("data-b");
    std::fs::create_dir(&a).unwrap();
    std::fs::create_dir(&b).unwrap();
    let mut first = Peer::new();
    first.send(acquire(&a, "a"));
    assert_eq!(first.read()["type"], "acquired");
    let mut second = Peer::new();
    second.send(acquire(&b, "b"));
    assert_eq!(second.read()["type"], "acquired");
    let alias = dir.join("alias");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&a, &alias).unwrap();
    #[cfg(windows)]
    {
        let output = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&alias)
            .arg(&a)
            .output()
            .unwrap();
        assert!(output.status.success(), "directory junction fixture");
    }
    let mut third = Peer::new();
    third.send(acquire(&alias, "alias"));
    assert_eq!(third.read()["type"], "waiting");
    release(&mut first, "a");
    assert_eq!(third.read()["type"], "acquired");
}

#[test]
fn oversized_record_cannot_execute_a_valid_release_in_its_tail() {
    let dir = fixture();
    let mut owner = Peer::new();
    let request = acquire(&dir, "owner");
    owner.send(request.clone());
    assert_eq!(owner.read()["type"], "acquired");
    let release_request =
        json!({"type":"release", "operationId":"owner", "ownerIncarnation":"owner-a"});
    owner.send_raw(&format!("{}{release_request}", " ".repeat(16_385)));
    assert_eq!(owner.read()["code"], "invalid_request");
    owner.send(request);
    assert_eq!(owner.read()["type"], "acquired");
    let mut waiter = Peer::new();
    waiter.send(acquire(&dir, "waiter"));
    assert_eq!(waiter.read()["type"], "waiting");
    release(&mut owner, "owner");
    assert_eq!(waiter.read()["type"], "acquired");
}
fn acquire(dir: &std::path::Path, id: &str) -> Value {
    json!({"type":"acquire", "operationId":id, "ownerIncarnation":"owner-a", "deadline":now()+5000,
        "kind":"data_dir", "path":dir, "mode":"exclusive"})
}

#[test]
fn same_data_dir_is_exclusive_across_processes_until_controlled_release() {
    let dir = fixture();
    let mut owner = Peer::new();
    owner.send(acquire(&dir, "owner"));
    let held = owner.read();
    assert_eq!(held["type"], "acquired");
    let mut waiter = Peer::new();
    waiter.send(acquire(&dir, "waiter"));
    assert_eq!(waiter.read()["type"], "waiting");
    owner.send(json!({"type":"release", "operationId":"owner", "ownerIncarnation":"owner-a"}));
    assert_eq!(owner.read()["type"], "released");
    assert_eq!(waiter.read()["type"], "acquired");
    assert!(PathBuf::from(held["lockPath"].as_str().unwrap()).exists());
}
