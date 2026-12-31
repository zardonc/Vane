//! System primitives only. The daemon retains scheduling and write authorization.
#[cfg(target_os = "macos")]
#[path = "runtime/macos_diagnostics.rs"]
mod macos_diagnostics;
#[cfg(windows)]
#[path = "runtime/windows.rs"]
mod os;
#[cfg(target_os = "macos")]
#[path = "runtime/macos.rs"]
mod os;
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "runtime/unsupported.rs"]
mod os;
#[cfg(target_os = "macos")]
#[path = "runtime/stop_observation.rs"]
mod stop_observation;

use crate::fault::error_code;
pub use crate::fault::invalid;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessIdentity {
    pub pid: u32,
    pub birth: String,
    pub boot_id: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProcessObservation {
    Exited,
    Running,
    IdentityReplaced,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionIdentity {
    workspace_id: String,
    owner_incarnation: String,
    run_id: String,
    run_epoch: u64,
    expected_turn_id: String,
    requirement_revision: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CliGitDependencies {
    git_add: bool,
    git_commit: bool,
    index_lock: bool,
}
impl CliGitDependencies {
    fn requires_write(&self) -> bool {
        self.git_add || self.git_commit || self.index_lock
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Start {
    #[serde(default)]
    pub discovery_roots: Vec<PathBuf>,
    #[serde(default)]
    pub cli_git_dependencies: Option<CliGitDependencies>,
    pub execution_identity: ExecutionIdentity,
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
    #[serde(default)]
    workspace_physical_identity: Option<String>,
    #[serde(default)]
    sidecar_path: Option<PathBuf>,
    #[serde(default)]
    sidecar_directory_identity: Option<String>,
    #[serde(default)]
    cli_git_dependencies: Option<CliGitDependencies>,
    #[serde(default)]
    record_path: Option<PathBuf>,
    #[serde(default)]
    execution_identity: Option<ExecutionIdentity>,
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
    record_path: PathBuf,
    sidecar_path: PathBuf,
    directory: PathBuf,
    child: os::Owned,
    workspace_lock: Box<crate::locks::HeldLock>,
}
fn safe_operation(bytes: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let id = value.get("operationId")?.as_str()?;
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_:.".contains(&c))
    {
        return None;
    }
    Some(id.to_owned())
}
fn persist(path: &Path, record: &Record) -> io::Result<()> {
    let bytes = serde_json::to_vec(record)?;
    if bytes.len() > 65536 {
        return Err(invalid("record_too_large"));
    }
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    static NEXT_CHECKPOINT: AtomicU64 = AtomicU64::new(0);
    let (next, mut file) = loop {
        let mut name = path.as_os_str().to_os_string();
        name.push(format!(
            ".next-{}-{}",
            std::process::id(),
            NEXT_CHECKPOINT.fetch_add(1, Ordering::Relaxed)
        ));
        let next = PathBuf::from(name);
        match options.open(&next) {
            Ok(file) => break (next, file),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };
    let written = (|| {
        file.write_all(&bytes)?;
        file.sync_all()?;
        #[cfg(target_os = "macos")]
        full_sync(&file)?;
        Ok::<_, io::Error>(())
    })();
    drop(file);
    if let Err(error) = written.and_then(|_| atomic_replace(&next, path)) {
        // Only this attempt owns this scratch file. Preserve historical checkpoints.
        let _ = std::fs::remove_file(&next);
        return Err(error);
    }
    #[cfg(unix)]
    {
        File::open(
            path.parent()
                .ok_or_else(|| invalid("record_parent_required"))?,
        )?
        .sync_all()?;
    }
    Ok(())
}
#[cfg(windows)]
fn atomic_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    let end = Instant::now() + Duration::from_millis(250);
    loop {
        if unsafe {
            MoveFileExW(
                from.as_ptr(),
                to.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } != 0
        {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if !matches!(error.raw_os_error(), Some(5 | 32)) || Instant::now() >= end {
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}
#[cfg(not(windows))]
fn atomic_replace(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::rename(from, to)
}
#[cfg(target_os = "macos")]
fn full_sync(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    unsafe extern "C" {
        fn fcntl(fd: i32, command: i32, ...) -> i32;
    }
    if unsafe { fcntl(file.as_raw_fd(), 51) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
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
fn registered_inventory(root: &Path) -> io::Result<PathBuf> {
    let known = root.canonicalize()?.join(".meta");
    if !known.try_exists()? {
        return Err(invalid("discovery_root_unknown"));
    }
    let metadata = std::fs::symlink_metadata(&known)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(invalid("discovery_root_unknown"));
    }
    Ok(known)
}
fn preflight(request: &Start) -> io::Result<Vec<PathBuf>> {
    if request.discovery_roots.len() > 128 {
        return Err(invalid("discovery_root_limit"));
    }
    for root in &request.discovery_roots {
        if !root.is_absolute() || !root.is_dir() {
            return Err(invalid("discovery_root_unknown"));
        }
        // Explicit roots are registered recovery inventories. Only the implicit
        // current parent may initialize its first .meta directory below.
        registered_inventory(root)?;
    }
    if request.mode == "os_sandbox"
        && request
            .cli_git_dependencies
            .as_ref()
            .is_some_and(CliGitDependencies::requires_write)
    {
        return Err(invalid("cli_staging_requires_cooperative"));
    }
    let identity = &request.execution_identity;
    if identity.workspace_id != request.workspace_id
        || identity.owner_incarnation != request.owner_incarnation
        || identity.run_id != request.operation_id
        || identity.expected_turn_id.is_empty()
        || identity.run_epoch == 0
        || identity.requirement_revision == 0
    {
        return Err(invalid("execution_identity_mismatch"));
    }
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
    let mut temporary_directories = vec![];
    for path in &request.cli_temporary_paths {
        if !path.is_absolute() {
            return Err(invalid("temporary_path_unknown"));
        }
        let directory = path.canonicalize()?;
        if !directory.starts_with(&cwd) || !directory.is_dir() {
            return Err(invalid("temporary_path_outside_workspace"));
        }
        temporary_directories.push(directory);
    }
    Ok(temporary_directories)
}
fn probe_temporary_file(probe: &Path) -> io::Result<()> {
    // Opening first distinguishes our file from a preexisting collision. Only
    // remove the file we created, including after a failed write or sync.
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(probe)?;
    let result = file
        .write_all(b"vane temporary dependency probe")
        .and_then(|()| file.sync_all());
    drop(file);
    let cleanup = std::fs::remove_file(probe);
    result.and(cleanup)
}
fn start(request: Start) -> io::Result<Owned> {
    let temporary_directories = preflight(&request)?;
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
    // Only read the former global registry to preserve unresolved legacy owners.
    // New admission authority is the known workspace's external sidecar and OS lock.
    use sha2::{Digest, Sha256};
    let legacy = crate::platform::control_root()?.join(format!(
        "runtime-owner-{:x}.json",
        Sha256::digest(workspace_lock.physical.as_bytes())
    ));
    let directory = request
        .record_path
        .parent()
        .ok_or_else(|| invalid("record_parent_required"))?
        .canonicalize()?;
    let directory_identity = crate::platform::physical_identity(&directory)?;
    let workspace = request.cwd.canonicalize()?;
    let control = workspace
        .parent()
        .ok_or_else(|| invalid("workspace_parent_required"))?
        .join(".meta");
    if !control.try_exists()? {
        match std::fs::create_dir(&control) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    let metadata = std::fs::symlink_metadata(&control)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(invalid("workspace_control_unknown"));
    }
    let mut sidecar_name = workspace
        .file_name()
        .ok_or_else(|| invalid("workspace_name_required"))?
        .to_os_string();
    sidecar_name.push(".json");
    let sidecar_path = control.join(sidecar_name);
    if sidecar_path.try_exists()? || legacy.try_exists()? {
        return Err(invalid("previous_owner_requires_reconciliation"));
    }
    let mut roots = request.discovery_roots.clone();
    roots.push(
        workspace
            .parent()
            .ok_or_else(|| invalid("workspace_parent_required"))?
            .to_path_buf(),
    );
    roots.sort();
    roots.dedup();
    for root in &roots {
        let known = registered_inventory(root)?;
        let mut count = 0;
        for entry in std::fs::read_dir(&known)? {
            count += 1;
            if count > 4096 {
                return Err(invalid("discovery_record_limit"));
            }
            let entry = entry?;
            let path = entry.path();
            if path.extension().is_none_or(|extension| extension != "json") {
                continue;
            }
            let kind = entry.file_type()?;
            if !kind.is_file() || kind.is_symlink() {
                return Err(invalid("discovery_record_unknown"));
            }
            let mut bytes = vec![];
            File::open(&path)?.take(65537).read_to_end(&mut bytes)?;
            if bytes.len() > 65536 {
                return Err(invalid("discovery_record_unknown"));
            }
            let prior: Record =
                serde_json::from_slice(&bytes).map_err(|_| invalid("discovery_record_unknown"))?;
            let physical = prior
                .workspace_physical_identity
                .as_ref()
                .unwrap_or(&prior.directory_identity);
            if physical == &workspace_lock.physical {
                return Err(invalid("previous_owner_requires_reconciliation"));
            }
        }
    }
    if request.record_path.try_exists()? {
        return Err(invalid("record_exists_requires_reconciliation"));
    }
    // Writability checks are writes: every ownership/preservation gate must
    // pass first, while the exclusive workspace lock remains held.
    for directory in temporary_directories {
        probe_temporary_file(&directory.join(format!(
            ".vane-preflight-{}-{}",
            std::process::id(),
            crate::now()
        )))?;
    }
    let mut record = Record {
        workspace_physical_identity: Some(workspace_lock.physical.clone()),
        sidecar_path: Some(sidecar_path.clone()),
        sidecar_directory_identity: Some(crate::platform::physical_identity(&control)?),
        cli_git_dependencies: request.cli_git_dependencies.clone(),
        record_path: Some(request.record_path.clone()),
        execution_identity: Some(request.execution_identity.clone()),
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
    persist(&request.record_path, &record)?;
    if request.record_path != sidecar_path {
        persist(&sidecar_path, &record)?;
    }
    let child = os::Owned::launch(&request)?;
    record.process = Some(child.identity()?);
    record.container = Some(child.container());
    record.phase = "starting".into();
    record.members = child.members()?;
    // Any failure drops the still-suspended child/container. No instruction is released.
    persist(&request.record_path, &record)?;
    if request.record_path != sidecar_path {
        persist(&sidecar_path, &record)?;
    }
    Ok(Owned {
        record,
        record_path: request.record_path,
        sidecar_path,
        directory,
        child,
        workspace_lock,
    })
}
impl Owned {
    fn release(&mut self) -> io::Result<Value> {
        self.release_with_checkpoint(Self::persist)
    }
    fn release_with_checkpoint(
        &mut self,
        mut checkpoint: impl FnMut(&mut Self) -> io::Result<()>,
    ) -> io::Result<Value> {
        self.record.phase = "starting".into();
        let released = checkpoint(self)
            .and_then(|_| self.child.release())
            .and_then(|_| {
                self.record.phase = "running".into();
                checkpoint(self)
            });
        if let Err(error) = released {
            let _ = self.child.terminate();
            self.record.phase = "unknown".into();
            self.record.writer_stopped = false;
            self.record.takeover_allowed = false;
            // A failed recovery write must not replace the operation's error.
            // The last durable checkpoint remains uncertain until reconciliation.
            let _ = checkpoint(self);
            return Err(error);
        }
        Ok(self.event("running"))
    }
    fn remember_observed_members(&mut self) -> io::Result<bool> {
        #[cfg(target_os = "macos")]
        {
            let mut changed = false;
            for member in self.child.member_history() {
                if !self.record.members.contains(&member) {
                    self.record.members.push(member);
                    changed = true;
                }
            }
            if self.record.members.len() > 4096 {
                return Err(invalid("member_history_limit"));
            }
            Ok(changed)
        }
        #[cfg(not(target_os = "macos"))]
        Ok(false)
    }
    fn remember_members(&mut self) -> io::Result<()> {
        for member in self.child.members()? {
            if !self.record.members.contains(&member) {
                self.record.members.push(member);
            }
        }
        if self.record.members.len() > 4096 {
            return Err(invalid("member_history_limit"));
        }
        Ok(())
    }
    fn persist(&mut self) -> io::Result<()> {
        // Also capture observations made inside the OS stop/signal paths, even
        // when the operation subsequently fails and checkpoints unknown.
        self.remember_observed_members()?;
        persist(&self.record_path, &self.record)?;
        if self.record_path != self.sidecar_path {
            persist(&self.sidecar_path, &self.record)?;
        }
        Ok(())
    }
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
        if Some(crate::platform::physical_identity(
            self.sidecar_path
                .parent()
                .ok_or_else(|| invalid("record_parent_required"))?,
        )?) != self.record.sidecar_directory_identity
        {
            return Err(invalid("sidecar_directory_changed"));
        }
        self.workspace_lock.validate()?;
        Ok(())
    }
    fn event(&self, kind: &str) -> Value {
        let cli_compatibility = match &self.record.cli_git_dependencies {
            Some(dependencies) if dependencies.requires_write() => "requires_git_metadata_write",
            Some(_) => "declared_no_git_metadata_write",
            None => "unknown",
        };
        json!({"type":kind,"operationId":self.record.operation_id,
        "executionIdentity":self.record.execution_identity,
        "sidecarPath":self.sidecar_path,
        "ownerIncarnation":self.record.owner_incarnation,"workspaceId":self.record.workspace_id,
        "process":self.record.process,"container":self.record.container,"phase":self.record.phase,
        "members":self.record.members,"services":self.record.services,"writerStopped":self.record.writer_stopped,
        "takeoverAllowed":false,"codeWriteAuthorized":false,"capability":"cooperative",
        "osSandbox":false,"gitMetadataReadOnly":false,"cliCompatibility":cli_compatibility,
        "cliGitDependencies":self.record.cli_git_dependencies,"cliCompatibilitySource":"driver_declaration_not_sandbox_proof",
        "gracefulDelivery":"not_guaranteed","physicalStopScope":"container_and_explicit_services"})
    }
    fn inspect(&mut self) -> io::Result<Value> {
        self.remember_members()?;
        self.persist()?;
        let mut event = self.event("inspection");
        event["exitCode"] = json!(self.child.exit_code()?);
        #[cfg(target_os = "macos")]
        {
            event["exitSignal"] = json!(self.child.exit_signal()?);
        }
        Ok(event)
    }
    fn container_stopped(&mut self) -> io::Result<bool> {
        self.remember_members()?;
        let container_stopped = self.child.stopped();
        if self.remember_observed_members()? {
            self.persist()?;
        }
        let all_members = self
            .record
            .members
            .iter()
            .try_fold(true, |all, p| Ok::<_, io::Error>(os::has_exited(p)? && all))?;
        Ok(container_stopped? && all_members)
    }
    fn stop(&mut self, grace_ms: u64, deadline_ms: u64) -> io::Result<Value> {
        if deadline_ms == 0 || deadline_ms > 30000 || grace_ms > deadline_ms {
            return Err(invalid("invalid_stop_deadline"));
        }
        self.record.phase = "stopping".into();
        self.record.writer_stopped = false;
        // Persist the fence even if subsequent process enumeration is unavailable.
        self.persist()?;
        self.remember_members()?;
        self.persist()?; // Fence survives owner loss and rejects release.
        self.child.graceful()?;
        let end = Instant::now() + Duration::from_millis(deadline_ms);
        let grace = Instant::now() + Duration::from_millis(grace_ms);
        #[cfg(target_os = "macos")]
        let mut recovered_signal = false;
        while Instant::now() < grace {
            let stopped = self.child.stopped();
            if self.remember_observed_members()? {
                self.persist()?;
            }
            if stopped? {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if !self.child.stopped()? {
            #[cfg(target_os = "macos")]
            if let Err(error) = self.child.terminate_for_stop() {
                // The signal targets only the authenticated container. Keep
                // the existing deadline and require complete fresh container
                // and recorded-member proof; services remain independent.
                stop_observation::after_signal_error(
                    end,
                    error,
                    || self.container_stopped(),
                    Instant::now,
                    std::thread::sleep,
                )?;
                recovered_signal = true;
            }
            #[cfg(not(target_os = "macos"))]
            self.child.terminate()?;
        }
        loop {
            let all_services = self
                .record
                .services
                .iter()
                .try_fold(true, |all, p| Ok::<_, io::Error>(all && os::has_exited(p)?))?;
            let stopped = self.container_stopped()? && all_services;
            #[cfg(target_os = "macos")]
            let stopped = stopped && (!recovered_signal || Instant::now() < end);
            if stopped || Instant::now() >= end {
                self.record.writer_stopped = stopped;
                self.record.phase = if stopped { "stopped" } else { "unknown" }.into();
                self.persist()?;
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
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| invalid("invalid_record"))?;
    if record.version != 1 || record.owner_incarnation != owner || record.workspace_id != workspace
    {
        return Err(invalid("stale_identity"));
    }
    let parent = path
        .parent()
        .ok_or_else(|| invalid("record_parent_required"))?;
    let expected_directory = if record
        .sidecar_path
        .as_ref()
        .is_some_and(|sidecar| sidecar == path)
    {
        record
            .sidecar_directory_identity
            .as_ref()
            .ok_or_else(|| invalid("sidecar_directory_unknown"))?
    } else {
        &record.directory_identity
    };
    if crate::platform::physical_identity(parent)? != *expected_directory {
        return Err(invalid("record_directory_changed"));
    }
    let stopped_record = record.phase == "stopped" && record.writer_stopped;
    let mut all_exited = record.process.is_some() && stopped_record;
    for process in record
        .process
        .iter()
        .chain(&record.members)
        .chain(&record.services)
        .chain(std::iter::once(&record.owner))
    {
        // A changed birth proves only that this preserved identity is no longer
        // the process at that PID. Use it as stop evidence only for a record
        // whose prior native owner already sealed physical stop. Keep all other
        // identity changes strict, and preserve query/permission failures.
        match os::observe(process)? {
            ProcessObservation::Exited => {}
            ProcessObservation::Running => all_exited = false,
            ProcessObservation::IdentityReplaced if stopped_record => {}
            ProcessObservation::IdentityReplaced => {
                return Err(invalid("process_identity_changed"));
            }
        }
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
                json!({"type":"error","code":"request_too_large","operationId":owned.as_ref().map(|current|&current.record.operation_id),"writerStopped":false,"takeoverAllowed":false,"cleanupAllowed":false}),
            )?;
            continue;
        }
        let result = (|| -> io::Result<Value> {
            let message: Message =
                serde_json::from_slice(&bytes).map_err(|_| invalid("invalid_request"))?;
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
                    current.release()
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
                    current.persist()?;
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
                    match current.stop(grace_ms, deadline_ms) {
                        Ok(evidence) => Ok(evidence),
                        Err(error) => {
                            #[cfg(target_os = "macos")]
                            {
                                use macos_diagnostics::{Stage, failure};
                                failure(
                                    match current.record.phase.as_str() {
                                        "starting" => Stage::StopFailedStarting,
                                        "running" => Stage::StopFailedRunning,
                                        "stopping" => Stage::StopFailedStopping,
                                        "unknown" => Stage::StopFailedUnknown,
                                        _ => Stage::StopFailedOther,
                                    },
                                    &error,
                                );
                            }
                            current.record.phase = "unknown".into();
                            current.record.writer_stopped = false;
                            current.record.takeover_allowed = false;
                            let persisted = current.persist();
                            #[cfg(target_os = "macos")]
                            let persisted = macos_diagnostics::at(
                                macos_diagnostics::Stage::StopFenceWrite,
                                persisted,
                            );
                            #[cfg(target_os = "macos")]
                            macos_diagnostics::failure(
                                if persisted.is_ok() {
                                    macos_diagnostics::Stage::StopFencePersisted
                                } else {
                                    macos_diagnostics::Stage::StopFencePersistFailed
                                },
                                &error,
                            );
                            let _ = persisted;
                            Err(error)
                        }
                    }
                }
            }
        })();
        match result {
            Ok(value) => crate::emit(value)?,
            Err(error) => crate::emit(
                json!({"type":"error","code":error_code(&error),"osCode":error.raw_os_error(),
                "operationId":safe_operation(&bytes),
                "writerStopped":false,"takeoverAllowed":false,"cleanupAllowed":false}),
            )?,
        }
    }
}

#[cfg(all(test, windows))]
mod checkpoint_tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use std::process::Command;

    fn fixture(name: &str) -> Owned {
        let root = std::env::current_dir()
            .unwrap()
            .join("../../target/pr-16-round4/fixtures")
            .join(format!("{name}-{}-{}", std::process::id(), crate::now()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(node.status.success());
        start(serde_json::from_value(json!({
            "operationId":"op","ownerIncarnation":"owner-a","workspaceId":"workspace-a",
            "executionIdentity":{"workspaceId":"workspace-a","ownerIncarnation":"owner-a",
                "runId":"op","runEpoch":1,"expectedTurnId":"turn-a","requirementRevision":1},
            "recordPath":root.join("owner.json"),"command":String::from_utf8(node.stdout).unwrap().trim(),
            "args":["-e","setInterval(()=>{},1000)"],"cwd":root,"mode":"cooperative"
        })).unwrap()).unwrap()
    }

    struct LiveChild(std::process::Child);
    impl Drop for LiveChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn node_executable() -> PathBuf {
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(node.status.success());
        PathBuf::from(String::from_utf8(node.stdout).unwrap().trim())
    }

    #[test]
    fn stopped_reconcile_accepts_only_a_sealed_synthetic_reused_identity() {
        let node = node_executable();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/stopped-reconcile-repair/cases")
            .join(format!("reuse-{}-{}", std::process::id(), crate::now()));
        let workspace = root.join("workspace");
        let records = root.join("records");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&records).unwrap();
        let record_path = records.join("owned.json");
        let mut current = start(serde_json::from_value(json!({
            "operationId":"reconcile-reuse","ownerIncarnation":"owner-reuse",
            "workspaceId":"workspace-reuse",
            "executionIdentity":{"workspaceId":"workspace-reuse","ownerIncarnation":"owner-reuse",
                "runId":"reconcile-reuse","runEpoch":1,"expectedTurnId":"turn-reuse","requirementRevision":1},
            "recordPath":record_path,"command":node,
            "args":["-e","setInterval(()=>{},1000)"],"cwd":workspace,"mode":"cooperative"
        })).unwrap()).unwrap();
        let stopped = current.stop(0, 5000).unwrap();
        assert_eq!(stopped["phase"], "stopped");
        assert_eq!(stopped["writerStopped"], true);

        let mut unrelated = LiveChild(
            Command::new(&node)
                .args(["-e", "setInterval(()=>{},1000)"])
                .spawn()
                .unwrap(),
        );
        let replacement_identity = os::identity(unrelated.0.id()).unwrap();
        // Synthetic PID-reuse fixture: the original owner birth is deliberately
        // replaced while preserving the PID of this unrelated, live child.
        current.record.owner = ProcessIdentity {
            pid: replacement_identity.pid,
            birth: format!("synthetic-prior-birth:{}", replacement_identity.birth),
            boot_id: replacement_identity.boot_id.clone(),
        };
        persist(&current.record_path, &current.record).unwrap();
        persist(&current.sidecar_path, &current.record).unwrap();
        let before = std::fs::read(&current.record_path).unwrap();

        assert_eq!(
            os::has_exited(&current.record.owner)
                .as_ref()
                .err()
                .map(crate::fault::error_code),
            Some("process_identity_changed"),
            "the global strict process observation must remain unchanged"
        );
        let result = reconcile(&current.record_path, "owner-reuse", "workspace-reuse");
        assert_eq!(
            result.as_ref().unwrap()["phase"],
            "stopped",
            "a prior physical-stop receipt makes a replaced PID proof that the preserved identity exited"
        );
        assert_eq!(result.as_ref().unwrap()["writerStopped"], true);
        assert_eq!(result.as_ref().unwrap()["takeoverAllowed"], false);
        assert_eq!(result.as_ref().unwrap()["cleanupAllowed"], false);
        let replacement_still_running = unrelated.0.try_wait().unwrap().is_none();
        assert!(replacement_still_running);
        let record_bytes_unchanged = std::fs::read(&current.record_path).unwrap() == before;
        assert!(record_bytes_unchanged);

        // A member PID replacement has the same read-only interpretation after
        // the owner is known absent; it still must leave the replacement alone.
        current.record.owner = ProcessIdentity {
            pid: u32::MAX,
            birth: "synthetic-missing-owner".into(),
            boot_id: replacement_identity.boot_id.clone(),
        };
        current.record.members.push(ProcessIdentity {
            pid: replacement_identity.pid,
            birth: format!(
                "synthetic-prior-member-birth:{}",
                replacement_identity.birth
            ),
            boot_id: replacement_identity.boot_id.clone(),
        });
        persist(&current.record_path, &current.record).unwrap();
        persist(&current.sidecar_path, &current.record).unwrap();
        let before_member_reconcile = std::fs::read(&current.record_path).unwrap();
        let member_replaced =
            reconcile(&current.record_path, "owner-reuse", "workspace-reuse").unwrap();
        assert_eq!(member_replaced["phase"], "stopped");
        let member_replacement_stayed_alive = unrelated.0.try_wait().unwrap().is_none();
        assert!(member_replacement_stayed_alive);
        let member_record_bytes_unchanged =
            std::fs::read(&current.record_path).unwrap() == before_member_reconcile;
        assert!(member_record_bytes_unchanged);

        // Same-birth, live owner remains a hard reconciliation block.
        current.record.owner = replacement_identity.clone();
        persist(&current.record_path, &current.record).unwrap();
        persist(&current.sidecar_path, &current.record).unwrap();
        let live_owner = reconcile(&current.record_path, "owner-reuse", "workspace-reuse").unwrap();
        assert_eq!(live_owner["phase"], "unknown");
        assert_eq!(live_owner["writerStopped"], false);

        // Identity replacement cannot repair a record without the sealed stop state.
        current.record.owner.birth =
            format!("synthetic-prior-birth:{}", replacement_identity.birth);
        current.record.phase = "running".into();
        current.record.writer_stopped = false;
        persist(&current.record_path, &current.record).unwrap();
        let running_replacement = reconcile(&current.record_path, "owner-reuse", "workspace-reuse");
        assert_eq!(
            running_replacement
                .as_ref()
                .err()
                .map(crate::fault::error_code),
            Some("process_identity_changed")
        );

        current.record.phase = "stopped".into();
        current.record.writer_stopped = false;
        persist(&current.record_path, &current.record).unwrap();
        let unsealed_replacement =
            reconcile(&current.record_path, "owner-reuse", "workspace-reuse");
        assert_eq!(
            unsealed_replacement
                .as_ref()
                .err()
                .map(crate::fault::error_code),
            Some("process_identity_changed")
        );

        // Existing directory and boot identity fences continue to reject drift.
        current.record.writer_stopped = true;
        current.record.directory_identity = "synthetic-changed-directory".into();
        persist(&current.record_path, &current.record).unwrap();
        let changed_directory = reconcile(&current.record_path, "owner-reuse", "workspace-reuse");
        assert_eq!(
            changed_directory
                .as_ref()
                .err()
                .map(crate::fault::error_code),
            Some("record_directory_changed")
        );
        current.record.directory_identity = crate::platform::physical_identity(&records).unwrap();
        current.record.owner.boot_id = "synthetic-changed-boot".into();
        persist(&current.record_path, &current.record).unwrap();
        let changed_boot = reconcile(&current.record_path, "owner-reuse", "workspace-reuse");
        assert_eq!(
            changed_boot.as_ref().err().map(crate::fault::error_code),
            Some("boot_identity_changed")
        );

        let report = json!({
            "fixture":"synthetic_pid_reuse_on_test_owned_live_unrelated_child",
            "nativePlatform":"windows",
            "ownedWriterStop":"native_stop_returned_phase_stopped_writerStopped_true",
            "replacedIdentity":"owner",
            "replacementPid":replacement_identity.pid,
            "replacementBirth":replacement_identity.birth,
            "replacementStayedAliveDuringReconcile":replacement_still_running,
            "recordBytesUnchangedDuringReadOnlyReconcile":record_bytes_unchanged,
            "replacedMember":"accepted_as_original_exited",
            "memberReplacementStayedAliveDuringReconcile":member_replacement_stayed_alive,
            "recordBytesUnchangedDuringMemberReconcile":member_record_bytes_unchanged,
            "globalHasExitedStillRejectsReplacedIdentity":true,
            "sealedStoppedReconcile":"passed",
            "sameIdentityLiveOwner":"blocked_unknown",
            "runningRecordIdentityReplacement":"rejected",
            "writerStoppedFalseIdentityReplacement":"rejected",
            "changedDirectory":"rejected",
            "changedBootIdentity":"rejected"
        });
        let evidence = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/stopped-reconcile-repair/windows-regression.json");
        std::fs::write(evidence, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }

    #[test]
    fn historical_next_does_not_block_or_get_overwritten_by_a_checkpoint() {
        let mut current = fixture("historical-next");
        let mut next = current.record_path.as_os_str().to_os_string();
        next.push(".next");
        let next = PathBuf::from(next);
        std::fs::write(&next, b"preserved historical checkpoint").unwrap();
        current.record.phase = "stopping".into();
        current.persist().unwrap();
        assert_eq!(
            std::fs::read(&next).unwrap(),
            b"preserved historical checkpoint"
        );
        for path in [&current.record_path, &current.sidecar_path] {
            let record: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            assert_eq!(record["phase"], "stopping");
            assert_eq!(record["writerStopped"], false);
        }
    }

    #[test]
    fn failed_replace_cleans_owned_scratch_and_allows_a_later_checkpoint() {
        let current = fixture("failed-replace");
        let path = current.directory.join("checkpoint.json");
        std::fs::create_dir(&path).unwrap();
        let error = persist(&path, &current.record).unwrap_err();
        assert_ne!(error.kind(), io::ErrorKind::AlreadyExists);
        assert!(path.is_dir());
        let leftovers = std::fs::read_dir(&current.directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("checkpoint.json.next"))
            .collect::<Vec<_>>();
        assert!(
            leftovers.is_empty(),
            "owned failed checkpoint scratch: {leftovers:?}"
        );
        std::fs::remove_dir(&path).unwrap();
        persist(&path, &current.record).unwrap();
        let record: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(record["phase"], "starting");
    }

    #[test]
    fn checkpoint_retries_a_short_delete_sharing_conflict() {
        let current = fixture("delete-sharing");
        let path = current.directory.join("checkpoint.json");
        std::fs::write(&path, b"original checkpoint").unwrap();
        let mut held = OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&path)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            let mut original = Vec::new();
            held.read_to_end(&mut original).unwrap();
            assert_eq!(original, b"original checkpoint");
        });
        let written = persist(&path, &current.record);
        release.join().unwrap();
        written.unwrap();
        let record: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(record["phase"], "starting");
    }
}

#[cfg(all(test, windows))]
mod release_tests {
    use super::*;
    use std::process::Command;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
    };

    #[test]
    fn double_failure_preserves_release_error_and_unreleased_checkpoint() {
        let root = std::env::current_dir()
            .unwrap()
            .join("../../target/pr-16-round2/fixtures")
            .join(format!("double-{}-{}", std::process::id(), crate::now()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(node.status.success());
        let request: Start = serde_json::from_value(json!({
            "operationId":"op","ownerIncarnation":"owner-a","workspaceId":"workspace-a",
            "executionIdentity":{"workspaceId":"workspace-a","ownerIncarnation":"owner-a",
                "runId":"op","runEpoch":1,"expectedTurnId":"turn-a","requirementRevision":1},
            "recordPath":root.join("owner.json"),"command":String::from_utf8(node.stdout).unwrap().trim(),
            "args":["-e","require('node:fs').writeFileSync('ran','yes');setInterval(()=>{},1000)"],
            "cwd":root,"mode":"cooperative"
        })).unwrap();
        let mut current = start(request).unwrap();
        let pid = current.record.process.as_ref().unwrap().pid;
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
            assert!(!handle.is_null());
            assert_ne!(TerminateProcess(handle, 1), 0);
            assert_eq!(WaitForSingleObject(handle, 5000), 0);
            CloseHandle(handle);
        }
        let original = current
            .child
            .release()
            .expect_err("terminated suspended child");
        let mut recovery_failed = false;
        let result = current
            .release_with_checkpoint(|current| {
                if current.record.phase == "unknown" {
                    let result = persist(&root.join("missing-parent/owner.json"), &current.record);
                    recovery_failed = result.is_err();
                    return result;
                }
                current.persist()
            })
            .unwrap_err();
        assert!(
            recovery_failed,
            "recovery checkpoint failure must be exercised"
        );
        let record: Value =
            serde_json::from_slice(&std::fs::read(&current.record_path).unwrap()).unwrap();
        assert_ne!(
            record["phase"], "running",
            "unreleased child must not have a running checkpoint"
        );
        assert_eq!(result.raw_os_error(), original.raw_os_error());
        assert_eq!(current.record.phase, "unknown");
        assert!(!current.record.writer_stopped && !current.record.takeover_allowed);
        assert!(!root.join("ran").exists());
    }
}
