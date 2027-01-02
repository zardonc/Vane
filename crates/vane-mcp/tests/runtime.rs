#![cfg(any(windows, target_os = "macos"))]
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

struct Peer {
    child: Child,
    output: mpsc::Receiver<Value>,
}
impl Peer {
    fn new() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vane-mcp"))
            .env_remove("__RUST_TEST_INVOKE")
            .env_remove("__RUST_TEST_BENCH_BENCHMARKS")
            .arg("runtime")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let out = child.stdout.take().unwrap();
        let (send, output) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines() {
                if send
                    .send(serde_json::from_str(&line.unwrap()).unwrap())
                    .is_err()
                {
                    break;
                }
            }
        });
        Self { child, output }
    }
    fn send(&mut self, message: Value) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{message}").unwrap();
    }
    fn read(&self) -> Value {
        self.output
            .recv_timeout(Duration::from_secs(10))
            .expect("bounded native response")
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn root() -> PathBuf {
    let root = std::env::current_dir()
        .unwrap()
        .join("../../target/issue-27/fixtures")
        .join(format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
        .join("case");
    std::fs::create_dir_all(&root).unwrap();
    root.canonicalize().unwrap()
}
fn launch(root: &std::path::Path) -> Value {
    let node = Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(node.status.success());
    json!({"type":"start","operationId":"op","ownerIncarnation":"owner-a","workspaceId":"workspace-a",
        "executionIdentity":{"workspaceId":"workspace-a","ownerIncarnation":"owner-a","runId":"op","runEpoch":1,"expectedTurnId":"turn-a","requirementRevision":1},
        "recordPath":root.join("owner.json"),"command":String::from_utf8(node.stdout).unwrap().trim(),
        "args":["-e","require('node:fs').writeFileSync('ran',String(process.pid)); setInterval(()=>{},1000)"],"cwd":root,
        "env":{"VANE_FIXTURE_ROOT":root},"mode":"cooperative","cliTemporaryPaths":[],"outputPath":root.join("child.log")})
}
fn wait_file(path: &std::path::Path) {
    let end = Instant::now() + Duration::from_secs(5);
    while !path.exists() {
        assert!(
            Instant::now() < end,
            "fixture barrier missing: {}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn service_leaf() -> &'static str {
    "const fs=require('node:fs'); const net=require('node:net'); const s=net.createServer(); s.listen(0,'127.0.0.1',()=>{fs.writeFileSync('service.json.next',JSON.stringify({pid:process.pid,port:s.address().port}));fs.renameSync('service.json.next','service.json')})"
}

#[cfg(target_os = "macos")]
#[test]
fn inspection_reports_the_child_exit_code_and_preserves_it_after_reaping() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request["args"] = json!(["-e", "process.exit(9)"]);
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
        let state = peer.read();
        assert_eq!(state["type"], "inspection", "{state}");
        if !state["exitCode"].is_null() {
            assert_eq!(state["exitCode"], 9, "{state}");
            assert!(state["exitSignal"].is_null(), "{state}");
            break;
        }
        assert!(Instant::now() < end, "actual child exit missing: {state}");
        std::thread::sleep(Duration::from_millis(10));
    }
    peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
    let repeated = peer.read();
    assert_eq!(repeated["type"], "inspection", "{repeated}");
    assert_eq!(repeated["exitCode"], 9, "{repeated}");
    assert!(repeated["exitSignal"].is_null(), "{repeated}");
}

#[cfg(target_os = "macos")]
#[test]
fn inspection_reports_signal_exit_without_inventing_a_numeric_exit_code() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("ran"));
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":1000,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
    assert_eq!(stopped["takeoverAllowed"], false, "{stopped}");
    for _ in 0..2 {
        peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
        let state = peer.read();
        assert_eq!(state["type"], "inspection", "{state}");
        assert!(state["exitCode"].is_null(), "{state}");
        assert_eq!(state["exitSignal"], 15, "{state}");
    }
}

#[test]
fn service_fixture_is_published_only_after_payload_write() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request["args"] = json!([
        "-e",
        format!(
            "const fs=require('node:fs'),write=fs.writeFileSync;fs.writeFileSync=(path,data)=>{{const fd=fs.openSync(path,'w');write('payload-open','yes');const end=Date.now()+5000;while(!fs.existsSync('allow-payload')){{if(Date.now()>=end)throw new Error('fixture barrier deadline');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10)}}fs.writeSync(fd,data);fs.closeSync(fd)}};(()=>{{{}}})();",
            service_leaf()
        )
    ]);
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("payload-open"));
    assert!(
        !root.join("service.json").exists(),
        "consumer must not see an opened but unwritten payload"
    );
    std::fs::write(root.join("allow-payload"), b"release payload write").unwrap();
    wait_file(&root.join("service.json"));
    let service: Value =
        serde_json::from_slice(&std::fs::read(root.join("service.json")).unwrap()).unwrap();
    assert!(std::net::TcpStream::connect(format!("127.0.0.1:{}", service["port"])).is_ok());
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    assert_eq!(peer.read()["writerStopped"], true);
}

#[cfg(target_os = "macos")]
#[test]
fn stopping_an_empty_group_preserves_verified_exit_and_never_releases_a_suspended_child() {
    for released in [false, true] {
        let root = root();
        let mut peer = Peer::new();
        let mut request = launch(&root);
        request["args"] = json!([
            "-e",
            "require('node:fs').writeFileSync('ran','yes');process.exit(0)"
        ]);
        peer.send(request);
        let starting = peer.read();
        assert_eq!(starting["type"], "starting", "{starting}");
        if released {
            peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
            assert_eq!(peer.read()["type"], "running");
            let end = Instant::now() + Duration::from_secs(5);
            loop {
                peer.send(
                    json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}),
                );
                let inspected = peer.read();
                assert_eq!(inspected["type"], "inspection", "{inspected}");
                if !inspected["exitCode"].is_null() {
                    assert_eq!(inspected["exitCode"], 0, "{inspected}");
                    break;
                }
                assert!(
                    Instant::now() < end,
                    "actual child exit missing: {inspected}"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        for _ in 0..2 {
            peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
            let stopped = peer.read();
            assert_eq!(stopped["type"], "stopped", "released={released}: {stopped}");
            assert_eq!(
                stopped["writerStopped"], true,
                "released={released}: {stopped}"
            );
            assert_eq!(stopped["takeoverAllowed"], false, "{stopped}");
        }
        assert_eq!(root.join("ran").exists(), released);
    }
}

#[test]
fn starting_identity_is_durable_before_any_child_instruction() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    let started = peer.read();
    assert_eq!(started["type"], "starting", "{started}");
    assert_eq!(started["cliCompatibility"], "unknown");
    let record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    assert_eq!(record["phase"], "starting");
    assert_eq!(record["process"], started["process"]);
    assert!(!root.join("ran").exists());
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("ran"));
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":20,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
}

#[test]
fn start_requires_complete_execution_identity() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request.as_object_mut().unwrap().remove("executionIdentity");
    peer.send(request);
    let denied = peer.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert!(!root.join("owner.json").exists());
    assert!(!root.join("ran").exists());
    for field in [
        "workspaceId",
        "ownerIncarnation",
        "runId",
        "runEpoch",
        "expectedTurnId",
        "requirementRevision",
    ] {
        let mut incomplete = launch(&root);
        incomplete["executionIdentity"]
            .as_object_mut()
            .unwrap()
            .remove(field);
        peer.send(incomplete);
        let denied = peer.read();
        assert_eq!(denied["type"], "error", "{field}: {denied}");
        assert!(!root.join("owner.json").exists());
    }
}

#[cfg(windows)]
#[test]
fn failed_child_release_persists_unknown_in_record_and_sidecar() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
    };
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    let started = peer.read();
    assert_eq!(started["type"], "starting", "{started}");
    let pid = started["process"]["pid"].as_u64().unwrap() as u32;
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
        assert!(!handle.is_null());
        assert_ne!(TerminateProcess(handle, 1), 0);
        assert_eq!(WaitForSingleObject(handle, 5000), 0);
        CloseHandle(handle);
    }
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "error");
    let record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    assert_eq!(record["phase"], "unknown");
    let sidecar: Value =
        serde_json::from_slice(&std::fs::read(record["sidecarPath"].as_str().unwrap()).unwrap())
            .unwrap();
    assert_eq!(sidecar["phase"], "unknown");
    assert_eq!(record["writerStopped"], false);
    assert!(!root.join("ran").exists());
}

#[test]
fn live_owner_rejects_same_physical_workspace_even_with_another_record() {
    let root = root();
    let mut first = Peer::new();
    first.send(launch(&root));
    assert_eq!(first.read()["type"], "starting");
    let mut second = Peer::new();
    let mut request = launch(&root);
    request["recordPath"] = json!(root.join("other-owner.json"));
    request["outputPath"] = json!(root.join("other.log"));
    second.send(request);
    let denied = second.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(denied["writerStopped"], false);
    assert!(!root.join("other-owner.json").exists());
}

// Observe real filesystem events, including probes removed before start returns.
struct ProbeWatch(Child);
impl ProbeWatch {
    fn new(directory: &std::path::Path) -> Self {
        let mut child = Command::new("node")
            .args(["-e", r#"
const fs = require('node:fs'); let count = 0;
const watcher = fs.watch(process.argv[1], (_, name) => { if (String(name).startsWith('.vane-preflight-')) count++; });
process.stdout.write('ready\n');
process.stdin.once('data', () => setTimeout(() => { watcher.close(); process.stdout.write(String(count) + '\n'); process.stdin.destroy(); }, 150));
"#])
            .arg(directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = String::new();
        BufReader::new(child.stdout.as_mut().unwrap())
            .read_line(&mut ready)
            .unwrap();
        assert_eq!(ready.trim(), "ready");
        Self(child)
    }
    fn finish(mut self) -> usize {
        self.0
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"finish\n")
            .unwrap();
        let mut count = String::new();
        BufReader::new(self.0.stdout.as_mut().unwrap())
            .read_line(&mut count)
            .unwrap();
        assert!(self.0.wait().unwrap().success());
        count.trim().parse().unwrap()
    }
}
impl Drop for ProbeWatch {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn rejected_start_never_probes_a_workspace_with_an_existing_owner_or_record() {
    for gate in ["live", "sidecar", "discovery", "record"] {
        let original = root();
        let mut workspace = original.clone();
        let mut prior = Peer::new();
        if gate != "record" {
            prior.send(launch(&original));
            assert_eq!(prior.read()["type"], "starting");
            if gate != "live" {
                prior.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
                let stopped = prior.read();
                assert_eq!(stopped["writerStopped"], true, "{gate}: {stopped}");
            }
        }
        let mut live = if gate == "live" {
            Some(prior)
        } else {
            drop(prior);
            None
        };
        if gate == "discovery" {
            workspace = root().join("moved");
            std::fs::rename(&original, &workspace).unwrap();
        }
        let mut request = launch(&workspace);
        request["recordPath"] = json!(workspace.join("new-owner.json"));
        request["cliTemporaryPaths"] = json!([workspace]);
        if gate == "discovery" {
            request["discoveryRoots"] = json!([original.parent().unwrap()]);
        }
        if gate == "record" {
            std::fs::write(
                workspace.join("new-owner.json"),
                b"preserve existing record",
            )
            .unwrap();
        }
        let watch = ProbeWatch::new(&workspace);
        let mut next = Peer::new();
        next.send(request);
        let denied = next.read();
        let expected = match gate {
            "live" => "workspace_owned",
            "record" => "record_exists_requires_reconciliation",
            _ => "previous_owner_requires_reconciliation",
        };
        assert_eq!(denied["code"], expected, "{gate}: {denied}");
        assert_eq!(watch.finish(), 0, "{gate}: rejected start wrote a probe");
        if let Some(prior) = &mut live {
            prior.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
            let stopped = prior.read();
            assert_eq!(stopped["writerStopped"], true, "{gate}: {stopped}");
        }
    }
}

#[test]
fn admitted_start_checks_temporary_dependency_writability_and_removes_the_probe() {
    let workspace = root();
    let watch = ProbeWatch::new(&workspace);
    let mut request = launch(&workspace);
    request["cliTemporaryPaths"] = json!([workspace]);
    let mut peer = Peer::new();
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    assert!(
        watch.finish() > 0,
        "admitted start must actually probe writability"
    );
    assert!(std::fs::read_dir(&workspace).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".vane-preflight-")
    }));
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
}

#[test]
fn failed_record_preparation_does_not_poison_the_first_workspace_launch() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request["recordPath"] = json!(root.join("not-created/owner.json"));
    peer.send(request);
    assert_eq!(peer.read()["type"], "error");
    assert!(!root.join("ran").exists());
    peer.send(launch(&root));
    let started = peer.read();
    assert_eq!(started["type"], "starting", "{started}");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
}

#[test]
fn missing_registered_inventory_does_not_authorize_a_relocated_workspace_launch() {
    let prior = root();
    let original = prior.join("workspace");
    std::fs::create_dir(&original).unwrap();
    let destination = root();
    let moved = destination.join("workspace");
    let mut peer = Peer::new();
    peer.send(launch(&original));
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
    drop(peer);
    std::fs::rename(&original, &moved).unwrap();
    std::fs::rename(prior.join(".meta"), prior.join("retained-meta")).unwrap();
    let mut next = Peer::new();
    let mut request = launch(&moved);
    request["recordPath"] = json!(moved.join("new-owner.json"));
    request["outputPath"] = json!(moved.join("new-child.log"));
    request["discoveryRoots"] = json!([prior]);
    next.send(request);
    let denied = next.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(denied["code"], "discovery_root_unknown", "{denied}");
    assert!(!moved.join("new-owner.json").exists());
    assert!(moved.join("owner.json").exists());
    assert!(prior.join("retained-meta").exists());
}

#[test]
fn an_initialized_empty_registered_inventory_preserves_first_workspace_launch() {
    let registered = root();
    std::fs::create_dir(registered.join(".meta")).unwrap();
    let workspace = registered.join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let mut request = launch(&workspace);
    request["discoveryRoots"] = json!([registered]);
    let mut peer = Peer::new();
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
}

#[test]
fn renamed_physical_workspace_still_discovers_its_preserved_owner_sidecar() {
    let original = root();
    let other_root = root();
    std::fs::create_dir(other_root.join(".meta")).unwrap();
    let moved = other_root.join("relocated");
    let mut peer = Peer::new();
    peer.send(launch(&original));
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
    drop(peer);
    std::fs::rename(&original, &moved).unwrap();
    let mut next = Peer::new();
    let mut request = launch(&moved);
    request["recordPath"] = json!(moved.join("new-owner.json"));
    request["discoveryRoots"] = json!([original.parent().unwrap(), other_root]);
    next.send(request);
    let denied = next.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(
        denied["code"], "previous_owner_requires_reconciliation",
        "{denied}"
    );
    assert!(!moved.join("new-owner.json").exists());
    assert!(moved.join("owner.json").exists());
}

#[test]
fn failed_atomic_checkpoint_preserves_the_last_discoverable_process_identity() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    let started = peer.read();
    assert_eq!(started["type"], "starting", "{started}");
    let path = root.join("owner.json");
    let before = std::fs::read(&path).unwrap();
    #[cfg(windows)]
    let held = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&path)
            .unwrap()
    };
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o500)).unwrap();
    }
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    let denied = peer.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let sidecar: Value =
        serde_json::from_slice(&std::fs::read(started["sidecarPath"].as_str().unwrap()).unwrap())
            .unwrap();
    assert_eq!(sidecar["phase"], "starting");
    assert_eq!(sidecar["process"], started["process"]);
    assert!(!root.join("ran").exists());
    #[cfg(windows)]
    drop(held);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    peer.send(json!({"type":"reconcile","recordPath":path,"ownerIncarnation":"owner-a","workspaceId":"workspace-a"}));
    assert_eq!(peer.read()["type"], "reconciled");
}

#[cfg(windows)]
#[test]
fn failed_stop_checkpoint_preserves_the_original_error_and_can_be_retried() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("ran"));
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(root.join("owner.json"))
        .unwrap();
    let stop = json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000});
    peer.send(stop.clone());
    let error = peer.read();
    assert_eq!(error["type"], "error", "{error}");
    assert_eq!(
        error["osCode"], 5,
        "fallback must not mask original error: {error}"
    );
    assert_eq!(error["writerStopped"], false);
    assert_eq!(error["takeoverAllowed"], false);
    drop(held);
    peer.send(stop);
    assert_eq!(peer.read()["writerStopped"], true);
}

#[test]
fn protocol_errors_are_sanitized_and_correlated_without_copying_request_secrets() {
    let mut peer = Peer::new();
    peer.send(json!({"type":"SYNTHETIC_SECRET_REDACTION_PROBE","operationId":"safe-op","env":{"TOKEN":"SYNTHETIC_SECRET_REDACTION_PROBE"}}));
    let denied = peer.read();
    assert_eq!(denied["type"], "error");
    assert_eq!(denied["operationId"], "safe-op", "{denied}");
    assert_eq!(denied["code"], "invalid_request", "{denied}");
    assert!(
        !denied
            .to_string()
            .contains("SYNTHETIC_SECRET_REDACTION_PROBE")
    );
    peer.send(json!({"type":"stop","operationId":"safe-stop","ownerIncarnation":"other","graceMs":0,"deadlineMs":100}));
    let unowned = peer.read();
    assert_eq!(unowned["operationId"], "safe-stop");
    assert_eq!(unowned["code"], "not_owned");
    assert_eq!(unowned["writerStopped"], false);
}

#[test]
fn selected_cli_git_staging_dependencies_are_declared_without_a_false_read_only_guarantee() {
    for dependency in ["gitAdd", "gitCommit", "indexLock"] {
        let root = root();
        let mut peer = Peer::new();
        let mut request = launch(&root);
        request["cliGitDependencies"] = json!({"gitAdd":false,"gitCommit":false,"indexLock":false});
        request["cliGitDependencies"][dependency] = json!(true);
        request["mode"] = json!("os_sandbox");
        peer.send(request.clone());
        let denied = peer.read();
        assert_eq!(
            denied["code"], "cli_staging_requires_cooperative",
            "{denied}"
        );
        assert!(!root.join("owner.json").exists());
        request["mode"] = json!("cooperative");
        peer.send(request);
        let started = peer.read();
        assert_eq!(started["type"], "starting", "{started}");
        assert_eq!(started["cliCompatibility"], "requires_git_metadata_write");
        assert_eq!(started["cliGitDependencies"][dependency], true);
        assert_eq!(started["gitMetadataReadOnly"], false);
        assert_eq!(started["codeWriteAuthorized"], false);
        peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
        let stopped = peer.read();
        assert_eq!(stopped["writerStopped"], true, "{stopped}");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn descendants_first_observed_during_stop_remain_in_recovery_after_owner_loss() {
    let root = root();
    struct Finish(PathBuf);
    impl Drop for Finish {
        fn drop(&mut self) {
            let _ = std::fs::write(self.0.join("finish"), b"yes");
        }
    }
    let _finish = Finish(root.clone());
    // Load the interpreter before the readiness barrier. Only fork the child
    // on SIGTERM, after the native stop's initial inventory. The child still
    // waits for its birth identity to be persisted before escaping the group.
    let python = r#"import os,time,pathlib,json,signal
def descendant():
 signal.signal(signal.SIGTERM,signal.SIG_IGN)
 pid=os.getpid()
 pathlib.Path('member').write_text(str(pid))
 while not pathlib.Path('finish').exists():
  try:
   record=json.loads(pathlib.Path('owner.json').read_text())
   if any(member['pid']==pid for member in record['members']): break
  except (OSError,ValueError,KeyError): pass
  time.sleep(.01)
 if pathlib.Path('finish').exists(): os._exit(0)
 os.setsid()
 pathlib.Path('escaped').write_text('yes')
 while not pathlib.Path('finish').exists(): time.sleep(.01)
 os._exit(0)
def stopping(signum,frame):
 if os.fork()==0:
  try: descendant()
  except BaseException as error:
   pathlib.Path('escape-exit').write_text(repr(error))
   raise
signal.signal(signal.SIGTERM,stopping)
pathlib.Path('root-ready').write_text('yes')
while not pathlib.Path('finish').exists(): time.sleep(.01)
"#;
    let mut request = launch(&root);
    request["command"] = json!("/usr/bin/python3");
    request["args"] = json!(["-c", python]);
    let mut peer = Peer::new();
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("root-ready"));
    assert!(!root.join("member").exists());
    assert!(!root.join("escaped").exists());
    // No inspect captures this descendant before the stop grace period.
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":1000,"deadlineMs":2000}));
    let stopped = peer.read();
    let escape_stderr = std::fs::read_to_string(root.join("child.log")).unwrap_or_default();
    let escape_exit = std::fs::read_to_string(root.join("escape-exit")).unwrap_or_default();
    assert_eq!(
        stopped["writerStopped"], false,
        "{stopped}; escape stderr={escape_stderr}; exit={escape_exit}"
    );
    assert!(
        root.join("escaped").exists(),
        "escape stderr={escape_stderr}; exit={escape_exit}"
    );
    let pid: u32 = std::fs::read_to_string(root.join("member"))
        .unwrap()
        .parse()
        .unwrap();
    drop(peer);
    let record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    assert_eq!(record["phase"], "unknown");
    assert!(
        record["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| member["pid"] == pid)
    );
    let mut recovery = Peer::new();
    recovery.send(json!({"type":"reconcile","recordPath":root.join("owner.json"),"ownerIncarnation":"owner-a","workspaceId":"workspace-a"}));
    assert_eq!(recovery.read()["writerStopped"], false);
}

#[cfg(target_os = "macos")]
#[test]
fn observed_descendant_that_leaves_the_group_never_counts_as_physically_stopped() {
    let root = root();
    struct Finish(PathBuf);
    impl Drop for Finish {
        fn drop(&mut self) {
            let _ = std::fs::write(self.0.join("finish"), b"yes");
        }
    }
    let _finish = Finish(root.clone());
    let python = "import os,time,pathlib\npathlib.Path('member').write_text(str(os.getpid()))\nwhile not pathlib.Path('escape').exists(): time.sleep(.01)\nos.setsid()\npathlib.Path('escaped').write_text('yes')\nwhile not pathlib.Path('finish').exists(): time.sleep(.01)";
    let mut request = launch(&root);
    request["args"] = json!([
        "-e",
        format!(
            "require('node:child_process').spawn('/usr/bin/python3',['-c',{}],{{stdio:'ignore'}});setInterval(()=>{{if(require('node:fs').existsSync('finish'))process.exit(0)}},10)",
            serde_json::to_string(python).unwrap()
        )
    ]);
    let mut peer = Peer::new();
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    peer.read();
    wait_file(&root.join("member"));
    let pid: u32 = std::fs::read_to_string(root.join("member"))
        .unwrap()
        .parse()
        .unwrap();
    peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
    let inspected = peer.read();
    assert!(
        inspected["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| member["pid"] == pid)
    );
    std::fs::write(root.join("escape"), b"yes").unwrap();
    wait_file(&root.join("escaped"));
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":100,"deadlineMs":1000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], false, "{stopped}");
    let record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    assert!(
        record["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| member["pid"] == pid)
    );
    assert_ne!(record["phase"], "stopped");
}

#[test]
fn descendants_and_tcp_service_exit_even_after_the_root_exits() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    let leaf = service_leaf();
    request["args"] = json!([
        "-e",
        format!(
            "const child=require('node:child_process').spawn(process.execPath,['-e',{}],{{stdio:'ignore',detached:process.platform==='win32'}});child.unref();const fs=require('node:fs');setInterval(()=>{{if(fs.existsSync('exit-root'))process.exit(0)}},10);",
            serde_json::to_string(leaf).unwrap()
        )
    ]);
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("service.json"));
    let service: Value =
        serde_json::from_slice(&std::fs::read(root.join("service.json")).unwrap()).unwrap();
    peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
    let inspection = peer.read();
    let identity = inspection["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["pid"] == service["pid"])
        .expect("real service is container member");
    peer.send(json!({"type":"track_service","operationId":"op","ownerIncarnation":"owner-a","process":identity}));
    assert_eq!(peer.read()["type"], "service_tracked");
    let address = format!("127.0.0.1:{}", service["port"]);
    assert!(std::net::TcpStream::connect(&address).is_ok());
    std::fs::write(root.join("exit-root"), b"fixture release barrier").unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
        let state = peer.read();
        if state["type"] == "inspection" && !state["exitCode"].is_null() {
            break;
        }
        assert!(Instant::now() < end, "actual root exit missing: {state}");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        std::net::TcpStream::connect(&address).is_ok(),
        "descendant survives its parent before physical stop"
    );
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":20,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
    assert!(std::net::TcpStream::connect(address).is_err());
}

#[test]
fn unrelated_live_service_is_preserved_and_stop_remains_unknown() {
    let root = root();
    let other_root = super_root(&root);
    let mut other = Peer::new();
    other.send(launch(&other_root));
    let other_started = other.read();
    assert_eq!(other_started["type"], "starting");
    other.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(other.read()["type"], "running");
    wait_file(&other_root.join("ran"));
    let mut peer = Peer::new();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"track_service","operationId":"op","ownerIncarnation":"owner-a","process":other_started["process"]}));
    assert_eq!(peer.read()["type"], "service_tracked");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":100}));
    let unknown = peer.read();
    assert_eq!(unknown["type"], "unknown", "{unknown}");
    assert_eq!(unknown["writerStopped"], false);
    other.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
    assert!(!other.read()["members"].as_array().unwrap().is_empty());
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "error");
    other.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    assert_eq!(other.read()["writerStopped"], true);
}
fn super_root(root: &std::path::Path) -> PathBuf {
    let p = root.join("independent");
    std::fs::create_dir(&p).unwrap();
    p
}

#[test]
fn stale_birth_and_owner_never_kill_a_live_writer() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    let started = peer.read();
    assert_eq!(started["type"], "starting");
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"old-owner","graceMs":0,"deadlineMs":2000}));
    assert_eq!(peer.read()["type"], "error");
    let mut record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    record["process"]["birth"] = json!("wrong-birth");
    std::fs::write(
        root.join("stale.json"),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    let mut probe = Peer::new();
    probe.send(json!({"type":"reconcile","recordPath":root.join("stale.json"),"ownerIncarnation":"owner-a","workspaceId":"workspace-a"}));
    let denied = probe.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(denied["writerStopped"], false);
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("ran"));
    peer.send(json!({"type":"stop","operationId":"op","ownerIncarnation":"owner-a","graceMs":0,"deadlineMs":2000}));
    let stopped = peer.read();
    assert_eq!(stopped["writerStopped"], true, "{stopped}");
}

#[test]
fn unsupported_sandbox_and_failed_records_never_release_instructions() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request["mode"] = json!("os_sandbox");
    peer.send(request);
    assert_eq!(peer.read()["type"], "error");
    assert!(!root.join("ran").exists());
    assert!(!root.join("owner.json").exists());
    std::fs::write(root.join("owner.json"), b"preserve unknown existing owner").unwrap();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "error");
    assert!(!root.join("ran").exists());
    assert_eq!(
        std::fs::read(root.join("owner.json")).unwrap(),
        b"preserve unknown existing owner"
    );
}

#[cfg(windows)]
#[test]
fn constrained_parent_job_launch_failure_never_releases_child() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::{JobObjects::*, Threading::*};
    let root = root();
    let mut peer = Peer::new();
    let outer = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    assert!(!outer.is_null());
    let mut restrictions = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    restrictions.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    restrictions.BasicLimitInformation.ActiveProcessLimit = 1;
    assert_ne!(
        unsafe {
            SetInformationJobObject(
                outer,
                JobObjectExtendedLimitInformation,
                (&restrictions as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&restrictions) as u32,
            )
        },
        0
    );
    let proxy = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, peer.child.id()) };
    assert!(!proxy.is_null());
    assert_ne!(unsafe { AssignProcessToJobObject(outer, proxy) }, 0);
    unsafe {
        CloseHandle(proxy);
    }
    peer.send(launch(&root));
    let denied = peer.read();
    assert_eq!(denied["type"], "error", "{denied}");
    assert_eq!(denied["writerStopped"], false);
    assert!(!root.join("ran").exists());
    peer.child.kill().unwrap();
    peer.child.wait().unwrap();
    unsafe {
        CloseHandle(outer);
    }
}

#[cfg(windows)]
#[test]
fn protected_pid_permission_error_preserves_unknown_without_killing() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "starting");
    let mut record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    record["process"]["pid"] = json!(4);
    std::fs::write(
        root.join("protected.json"),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    let mut probe = Peer::new();
    probe.send(json!({"type":"reconcile","recordPath":root.join("protected.json"),"ownerIncarnation":"owner-a","workspaceId":"workspace-a"}));
    let result = probe.read();
    assert_eq!(result["type"], "error", "{result}");
    assert_eq!(result["writerStopped"], false);
    assert_eq!(result["takeoverAllowed"], false);
}

#[cfg(windows)]
#[test]
fn job_rejects_an_actual_breakaway_process_request() {
    let root = root();
    let mut peer = Peer::new();
    let mut request = launch(&root);
    request["env"]["VANE_BREAKAWAY_FIXTURE"] = json!(root);
    request["env"]["VANE_BREAKAWAY_NODE"] = request["command"].clone();
    let source = root.join("breakaway.rs");
    let binary = root.join("breakaway.exe");
    std::fs::write(&source, BREAKAWAY_FIXTURE).unwrap();
    let build = Command::new("rustc")
        .args(["--edition=2024", "-o"])
        .arg(&binary)
        .arg(&source)
        .output()
        .unwrap();
    assert!(
        build.status.success(),
        "{}",
        String::from_utf8_lossy(&build.stderr)
    );
    request["command"] = json!(binary);
    request["args"] = json!([]);
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    let end = Instant::now() + Duration::from_secs(5);
    while !root.join("breakaway.json").exists() {
        if Instant::now() >= end {
            peer.send(json!({"type":"inspect","operationId":"op","ownerIncarnation":"owner-a"}));
            panic!(
                "breakaway fixture missing: {}; state: {}; output: {}",
                root.display(),
                peer.read(),
                std::fs::read_to_string(root.join("child.log")).unwrap()
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let result: Value =
        serde_json::from_slice(&std::fs::read(root.join("breakaway.json")).unwrap()).unwrap();
    assert_eq!(result["launched"], false, "{result}");
    assert_eq!(result["osCode"], 5, "{result}");
}

#[test]
fn boot_mismatch_and_owner_loss_do_not_authorize_same_workspace_takeover() {
    let root = root();
    let mut peer = Peer::new();
    peer.send(launch(&root));
    assert_eq!(peer.read()["type"], "starting");
    let mut record: Value =
        serde_json::from_slice(&std::fs::read(root.join("owner.json")).unwrap()).unwrap();
    record["process"]["bootId"] = json!("another-boot");
    std::fs::write(root.join("boot.json"), serde_json::to_vec(&record).unwrap()).unwrap();
    let mut probe = Peer::new();
    probe.send(json!({"type":"reconcile","recordPath":root.join("boot.json"),"ownerIncarnation":"owner-a","workspaceId":"workspace-a"}));
    let result = probe.read();
    assert_eq!(result["type"], "error");
    assert_eq!(result["writerStopped"], false);
    peer.child.kill().unwrap();
    peer.child.wait().unwrap();
    let mut next = Peer::new();
    let mut request = launch(&root);
    request["recordPath"] = json!(root.join("new.json"));
    next.send(request);
    assert_eq!(next.read()["type"], "error");
    assert!(!root.join("new.json").exists());
}

#[cfg(windows)]
#[test]
fn nested_job_and_owner_death_kill_real_descendants() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::{JobObjects::*, Threading::*};
    let root = root();
    let mut peer = Peer::new();
    let outer = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    assert!(!outer.is_null());
    let proxy = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, peer.child.id()) };
    assert!(!proxy.is_null());
    assert_ne!(unsafe { AssignProcessToJobObject(outer, proxy) }, 0);
    unsafe {
        CloseHandle(proxy);
    }
    let mut request = launch(&root);
    request["args"] = json!([
        "-e",
        format!(
            "require('node:child_process').spawn(process.execPath,['-e',{}],{{stdio:'ignore'}});setInterval(()=>{{}},1000)",
            serde_json::to_string(service_leaf()).unwrap()
        )
    ]);
    peer.send(request);
    assert_eq!(peer.read()["type"], "starting");
    peer.send(json!({"type":"release","operationId":"op","ownerIncarnation":"owner-a"}));
    assert_eq!(peer.read()["type"], "running");
    wait_file(&root.join("service.json"));
    let service: Value =
        serde_json::from_slice(&std::fs::read(root.join("service.json")).unwrap()).unwrap();
    let address = format!("127.0.0.1:{}", service["port"]);
    assert!(std::net::TcpStream::connect(&address).is_ok());
    peer.child.kill().unwrap();
    peer.child.wait().unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while std::net::TcpStream::connect(&address).is_ok() {
        assert!(
            Instant::now() < end,
            "Job close must terminate descendant service"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    unsafe {
        CloseHandle(outer);
    }
}

// Standalone fixture avoids a second libtest/console host inside the owned Job.
#[cfg(windows)]
const BREAKAWAY_FIXTURE: &str = r#"
use std::ffi::c_void;
type Handle = *mut c_void;
#[repr(C)]
#[derive(Default)]
struct Startup { cb:u32, reserved:*mut u16, desktop:*mut u16, title:*mut u16,
    x:u32,y:u32,x_size:u32,y_size:u32,x_chars:u32,y_chars:u32,fill:u32,flags:u32,
    show:u16,reserved_len:u16,reserved_bytes:*mut u8,input:Handle,output:Handle,error:Handle }
#[repr(C)]
#[derive(Default)]
struct Process { process:Handle,thread:Handle,pid:u32,tid:u32 }
#[link(name="kernel32")]
unsafe extern "system" {
 fn CreateProcessW(app:*const u16,cmd:*mut u16,a:*const c_void,b:*const c_void,inherit:i32,
    flags:u32,env:*const c_void,cwd:*const u16,startup:*const Startup,process:*mut Process)->i32;
 fn TerminateProcess(process:Handle,code:u32)->i32;
 fn WaitForSingleObject(process:Handle,timeout:u32)->u32;
 fn CloseHandle(handle:Handle)->i32;
}
fn main() {
 let root=std::env::var_os("VANE_BREAKAWAY_FIXTURE").unwrap();
 let node=std::env::var("VANE_BREAKAWAY_NODE").unwrap();
 let app:Vec<u16>=node.encode_utf16().chain([0]).collect();
 let mut cmd:Vec<u16>=format!("\"{node}\" -e \"setInterval(()=>{{}},1000)\"").encode_utf16().chain([0]).collect();
 let startup=Startup{cb:std::mem::size_of::<Startup>() as u32,..Default::default()};
 let mut process=Process::default();
 let launched=unsafe {CreateProcessW(app.as_ptr(),cmd.as_mut_ptr(),std::ptr::null(),std::ptr::null(),
   0,0x09000000,std::ptr::null(),std::ptr::null(),&startup,&mut process)}!=0;
 let code=std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
 if launched {unsafe {TerminateProcess(process.process,1);WaitForSingleObject(process.process,5000);
    CloseHandle(process.thread);CloseHandle(process.process);}}
 let root=std::path::PathBuf::from(root);
 std::fs::write(root.join("breakaway.json.next"),
    format!("{{\"launched\":{launched},\"osCode\":{code}}}")).unwrap();
 std::fs::rename(root.join("breakaway.json.next"),root.join("breakaway.json")).unwrap();
}
"#;
