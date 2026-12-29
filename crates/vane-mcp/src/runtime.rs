//! System primitives only. The daemon retains scheduling and write authorization.
#[cfg(windows)]
#[path = "runtime/windows.rs"]
mod os;
#[cfg(target_os = "macos")]
#[path = "runtime/macos.rs"]
mod os;
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "runtime/unsupported.rs"]
mod os;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessIdentity {
    pub pid: u32,
    pub birth: String,
    pub boot_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Start {
    pub operation_id: String,
    pub owner_incarnation: String,
    pub workspace_id: String,
    pub record_path: PathBuf,
    pub command: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: PathBuf,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub mode: String,
    #[serde(default)]
    pub cli_temporary_paths: Vec<PathBuf>,
    #[serde(default)]
    pub git_metadata_paths: Vec<PathBuf>,
    #[serde(default)]
    pub output_path: Option<PathBuf>,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Message {
    Start(Box<Start>),
    #[serde(rename_all = "camelCase")]
    Release {
        operation_id: String,
        owner_incarnation: String,
    },
    #[serde(rename_all = "camelCase")]
    Stop {
        operation_id: String,
        owner_incarnation: String,
        grace_ms: u64,
        deadline_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Inspect {
        operation_id: String,
        owner_incarnation: String,
    },
    #[serde(rename_all = "camelCase")]
    TrackService {
        operation_id: String,
        owner_incarnation: String,
        process: ProcessIdentity,
    },
    #[serde(rename_all = "camelCase")]
    Reconcile {
        record_path: PathBuf,
        owner_incarnation: String,
        workspace_id: String,
    },
    Capabilities,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    version: u32,
    operation_id: String,
    owner_incarnation: String,
    workspace_id: String,
    owner: ProcessIdentity,
    phase: String,
    process: Option<ProcessIdentity>,
    container: Option<String>,
    services: Vec<ProcessIdentity>,
    members: Vec<ProcessIdentity>,
    directory_identity: String,
    writer_stopped: bool,
    takeover_allowed: bool,
}
struct Owned {
    record: Record,
    file: File,
    directory: PathBuf,
    child: os::Owned,
    workspace_lock: Box<crate::locks::HeldLock>,
}
pub fn invalid(code: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, code)
}
fn persist(file: &mut File, record: &Record) -> io::Result<()> {
    file.rewind()?;
    let bytes = serde_json::to_vec(record)?;
    file.write_all(&bytes)?;
    file.set_len(bytes.len() as u64)?;
    file.sync_all()
}
fn capabilities() -> Value {
    json!({"type":"capabilities","platform":std::env::consts::OS,
        "controlledLaunch":cfg!(any(windows,target_os="macos")),
        "osSandbox":false,"gitMetadataReadOnly":false,"cooperative":true,
        "hostProxyCheck":true,"codeWriteAuthorized":false,"writerStopped":false,"takeoverAllowed":false,
        "physicalStopVerified":false,
        "reason":"R09_and_versioned_platform_evidence_required",
        "limits":["Job_or_process_group_is_not_a_sandbox","host_proxy_check_does_not_control_external_agents",
                  "cooperative_requires_content_and_metadata_drift_checks","macOS_escaped_services_require_explicit_identity_and_exit_checks"]})
}
fn preflight(request: &Start) -> io::Result<()> {
    if request.mode != "cooperative" {
        return Err(invalid("os_sandbox_not_available"));
    }
    if request.operation_id.is_empty()
        || request.operation_id.len() > 128
        || request.owner_incarnation.is_empty()
        || request.owner_incarnation.len() > 128
        || request.workspace_id.is_empty()
        || request.workspace_id.len() > 128
        || !request.record_path.is_absolute()
        || !request.command.is_absolute()
        || !request.cwd.is_absolute()
        || request.args.len() > 256
        || request
            .args
            .iter()
            .any(|v| v.len() > 32768 || v.contains('\0'))
        || request
            .env
            .iter()
            .any(|(k, v)| k.is_empty() || k.contains(['=', '\0']) || v.contains('\0'))
    {
        return Err(invalid("invalid_start"));
    }
    let cwd = request.cwd.canonicalize()?;
    if !cwd.is_dir() || !request.command.is_file() {
        return Err(invalid("invalid_start_path"));
    }
    for metadata in &request.git_metadata_paths {
        if !metadata.is_absolute() || !metadata.exists() {
            return Err(invalid("git_metadata_unknown"));
        }
    }
    for path in &request.cli_temporary_paths {
        if !path.is_absolute() {
            return Err(invalid("temporary_path_unknown"));
        }
        let directory = path.canonicalize()?;
        if !directory.starts_with(&cwd) || !directory.is_dir() {
            return Err(invalid("temporary_path_outside_workspace"));
        }
        // A real create/write/sync proves the declared temporary dependency is writable.
        let probe = directory.join(format!(
            ".vane-preflight-{}-{}",
            std::process::id(),
            crate::now()
        ));
        let result = (|| {
            let mut f = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&probe)?;
            f.write_all(b"vane temporary dependency probe")?;
            f.sync_all()
        })();
        if result.is_ok() {
            std::fs::remove_file(probe)?;
        }
        result?;
    }
    Ok(())
}
fn start(request: Start) -> io::Result<Owned> {
    preflight(&request)?;
    let lock_request = crate::locks::Acquire {
        operation_id: request.operation_id.clone(),
        owner_incarnation: request.owner_incarnation.clone(),
        deadline: crate::now() + 30000,
        kind: crate::locks::LockKind::Target,
        mode: crate::locks::LockMode::Exclusive,
        path: request.cwd.clone(),
    };
    let workspace_lock = match crate::locks::acquire(&lock_request)? {
        crate::locks::Attempt::Busy => return Err(invalid("workspace_owned")),
        crate::locks::Attempt::Held(lock) => lock,
    };
    // Persistent discovery is keyed by physical directory, across DataDirs/record paths.
    // Freeing an OS lock is insufficient: previous work needs explicit daemon reconciliation.
    use sha2::{Digest, Sha256};
    let discovery = crate::platform::control_root()?.join(format!(
        "runtime-owner-{:x}.json",
        Sha256::digest(workspace_lock.physical.as_bytes())
    ));
    let mut marker = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(discovery)
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                invalid("previous_owner_requires_reconciliation")
            } else {
                error
            }
        })?;
    serde_json::to_writer(
        &mut marker,
        &json!({"recordPath":request.record_path,"ownerIncarnation":request.owner_incarnation,
        "workspaceId":request.workspace_id,"physicalIdentity":workspace_lock.physical}),
    )?;
    marker.sync_all()?;
    let directory = request
        .record_path
        .parent()
        .ok_or_else(|| invalid("record_parent_required"))?
        .canonicalize()?;
    let directory_identity = crate::platform::physical_identity(&directory)?;
    let mut file = OpenOptions::new()
        .write(true)
        .read(true)
        .create_new(true)
        .open(&request.record_path)?;
    let mut record = Record {
        version: 1,
        operation_id: request.operation_id.clone(),
        owner_incarnation: request.owner_incarnation.clone(),
        workspace_id: request.workspace_id.clone(),
        owner: os::identity(std::process::id())?,
        phase: "intent".into(),
        process: None,
        container: None,
        services: vec![],
        members: vec![],
        directory_identity,
        writer_stopped: false,
        takeover_allowed: false,
    };
    persist(&mut file, &record)?;
    let child = os::Owned::launch(&request)?;
    record.process = Some(child.identity()?);
    record.container = Some(child.container());
    record.phase = "starting".into();
    record.members = child.members()?;
    // Any failure drops the still-suspended child/container. No instruction is released.
    persist(&mut file, &record)?;
    Ok(Owned {
        record,
        file,
        directory,
        child,
        workspace_lock,
    })
}
impl Owned {
    fn validate(&self, operation_id: &str, owner_incarnation: &str) -> io::Result<()> {
        if self.record.operation_id != operation_id
            || self.record.owner_incarnation != owner_incarnation
        {
            return Err(invalid("stale_identity"));
        }
        if self.record.owner != os::identity(std::process::id())? {
            return Err(invalid("owner_changed"));
        }
        if crate::platform::physical_identity(&self.directory)? != self.record.directory_identity {
            return Err(invalid("record_directory_changed"));
        }
        self.workspace_lock.validate()?;
        Ok(())
    }
    fn event(&self, kind: &str) -> Value {
        json!({"type":kind,"operationId":self.record.operation_id,
        "ownerIncarnation":self.record.owner_incarnation,"workspaceId":self.record.workspace_id,
        "process":self.record.process,"container":self.record.container,"phase":self.record.phase,
        "members":self.record.members,"services":self.record.services,"writerStopped":self.record.writer_stopped,
        "takeoverAllowed":false,"codeWriteAuthorized":false,"capability":"cooperative",
        "osSandbox":false,"gitMetadataReadOnly":false,"cliCompatibility":"declared_paths_only",
        "gracefulDelivery":"not_guaranteed","physicalStopScope":"container_and_explicit_services"})
    }
    fn inspect(&mut self) -> io::Result<Value> {
        self.record.members = self.child.members()?;
        persist(&mut self.file, &self.record)?;
        let mut event = self.event("inspection");
        event["exitCode"] = json!(self.child.exit_code()?);
        Ok(event)
    }
    fn stop(&mut self, grace_ms: u64, deadline_ms: u64) -> io::Result<Value> {
        if deadline_ms == 0 || deadline_ms > 30000 || grace_ms > deadline_ms {
            return Err(invalid("invalid_stop_deadline"));
        }
        self.record.phase = "stopping".into();
        self.record.writer_stopped = false;
        // Persist the fence even if subsequent process enumeration is unavailable.
        persist(&mut self.file, &self.record)?;
        self.record.members = self.child.members()?;
        persist(&mut self.file, &self.record)?; // Fence survives owner loss and rejects release.
        self.child.graceful()?;
        let end = Instant::now() + Duration::from_millis(deadline_ms);
        let grace = Instant::now() + Duration::from_millis(grace_ms);
        while Instant::now() < grace && !self.child.stopped()? {
            std::thread::sleep(Duration::from_millis(10));
        }
        if !self.child.stopped()? {
            self.child.terminate()?;
        }
        loop {
            let all_services = self
                .record
                .services
                .iter()
                .try_fold(true, |all, p| Ok::<_, io::Error>(all && os::has_exited(p)?))?;
            let stopped = self.child.stopped()? && all_services;
            if stopped || Instant::now() >= end {
                self.record.writer_stopped = stopped;
                self.record.phase = if stopped { "stopped" } else { "unknown" }.into();
                persist(&mut self.file, &self.record)?;
                return Ok(self.event(if stopped { "stopped" } else { "unknown" }));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
fn reconcile(path: &Path, owner: &str, workspace: &str) -> io::Result<Value> {
    // Read-only: absence of a launcher/lock never authorizes killing or taking over.
    let mut bytes = vec![];
    File::open(path)?.take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err(invalid("record_too_large"));
    }
    let record: Record = serde_json::from_slice(&bytes)?;
    if record.version != 1 || record.owner_incarnation != owner || record.workspace_id != workspace
    {
        return Err(invalid("stale_identity"));
    }
    let parent = path
        .parent()
        .ok_or_else(|| invalid("record_parent_required"))?;
    if crate::platform::physical_identity(parent)? != record.directory_identity {
        return Err(invalid("record_directory_changed"));
    }
    let mut all_exited = record
        .process
        .as_ref()
        .is_some_and(|_| record.phase == "stopped");
    for process in record
        .process
        .iter()
        .chain(&record.members)
        .chain(&record.services)
        .chain(std::iter::once(&record.owner))
    {
        // The live original owner prevents same-entity takeover even if its child stopped.
        all_exited &= os::has_exited(process)?;
    }
    Ok(
        json!({"type":"reconciled","phase":if all_exited {"stopped"} else {"unknown"},
        "writerStopped":all_exited,"takeoverAllowed":false,"cleanupAllowed":false,
        "reason":"directory_and_preserved_work_require_daemon_reconciliation"}),
    )
}
pub fn run() -> io::Result<()> {
    let mut owned: Option<Owned> = None;
    let mut input = io::stdin().lock();
    loop {
        let mut bytes = vec![];
        let count = (&mut input).take(65537).read_until(b'\n', &mut bytes)?;
        if count == 0 {
            return Ok(());
        } // Drop kills managed descendants; never reports confirmed exit.
        if bytes.len() > 65536 {
            while bytes.last() != Some(&b'\n') {
                bytes.clear();
                if (&mut input).take(65537).read_until(b'\n', &mut bytes)? == 0 {
                    break;
                }
            }
            crate::emit(
                json!({"type":"error","code":"request_too_large","writerStopped":false,"takeoverAllowed":false}),
            )?;
            continue;
        }
        let result = (|| -> io::Result<Value> {
            let message: Message = serde_json::from_slice(&bytes)?;
            match message {
                Message::Capabilities => Ok(capabilities()),
                Message::Start(request) => {
                    if owned.is_some() {
                        return Err(invalid("operation_active"));
                    }
                    let current = start(*request)?;
                    let value = current.event("starting");
                    owned = Some(current);
                    Ok(value)
                }
                Message::Reconcile {
                    record_path,
                    owner_incarnation,
                    workspace_id,
                } => reconcile(&record_path, &owner_incarnation, &workspace_id),
                Message::Release {
                    operation_id,
                    owner_incarnation,
                } => {
                    let current = owned.as_mut().ok_or_else(|| invalid("not_owned"))?;
                    current.validate(&operation_id, &owner_incarnation)?;
                    if current.record.phase != "starting" {
                        return Err(invalid("release_fenced"));
                    }
                    current.record.phase = "running".into();
                    if let Err(error) = persist(&mut current.file, &current.record)
                        .and_then(|_| current.child.release())
                    {
                        let _ = current.child.terminate();
                        current.record.phase = "unknown".into();
                        return Err(error);
                    }
                    Ok(current.event("running"))
                }
                Message::Inspect {
                    operation_id,
                    owner_incarnation,
                } => {
                    let current = owned.as_mut().ok_or_else(|| invalid("not_owned"))?;
                    current.validate(&operation_id, &owner_incarnation)?;
                    current.inspect()
                }
                Message::TrackService {
                    operation_id,
                    owner_incarnation,
                    process,
                } => {
                    let current = owned.as_mut().ok_or_else(|| invalid("not_owned"))?;
                    current.validate(&operation_id, &owner_incarnation)?;
                    if !matches!(current.record.phase.as_str(), "starting" | "running")
                        || current.record.services.len() >= 128
                    {
                        return Err(invalid("service_tracking_fenced"));
                    }
                    if os::identity(process.pid)? != process {
                        return Err(invalid("service_identity_changed"));
                    }
                    current.record.services.push(process);
                    persist(&mut current.file, &current.record)?;
                    Ok(current.event("service_tracked"))
                }
                Message::Stop {
                    operation_id,
                    owner_incarnation,
                    grace_ms,
                    deadline_ms,
                } => {
                    let current = owned.as_mut().ok_or_else(|| invalid("not_owned"))?;
                    current.validate(&operation_id, &owner_incarnation)?;
                    current.stop(grace_ms, deadline_ms)
                }
            }
        })();
        match result {
            Ok(value) => crate::emit(value)?,
            Err(error) => crate::emit(
                json!({"type":"error","code":error.to_string(),"osCode":error.raw_os_error(),
                "writerStopped":false,"takeoverAllowed":false,"cleanupAllowed":false}),
            )?,
        }
    }
}
