//! macOS group control is cooperative, never an OS sandbox. Real-host evidence is required.
use super::macos_diagnostics::{ProofState, Stage, StopProof, at, stop_proof};
use super::stop_observation::SignalFailure;
use super::{ProcessIdentity, Start, invalid};
use std::ffi::{CString, c_char, c_int, c_void};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::ExitStatusExt;
use std::ptr::null_mut;
#[repr(C)]
#[derive(Default)]
struct BsdInfo {
    flags: u32,
    status: u32,
    xstatus: u32,
    pid: u32,
    ppid: u32,
    uid: u32,
    gid: u32,
    ruid: u32,
    rgid: u32,
    svuid: u32,
    svgid: u32,
    reserved: u32,
    comm: [u8; 16],
    name: [u8; 32],
    nfiles: u32,
    pgid: u32,
    jobc: u32,
    tty: u32,
    tty_group: u32,
    nice: i32,
    start_sec: u64,
    start_usec: u64,
}
#[repr(C)]
struct Timeval {
    sec: i64,
    usec: i32,
}
#[link(name = "proc")]
unsafe extern "C" {
    fn proc_pidinfo(pid: c_int, flavor: c_int, arg: u64, buffer: *mut c_void, size: c_int)
    -> c_int;
    fn proc_listpids(kind: u32, info: u32, buffer: *mut c_void, size: c_int) -> c_int;
}
unsafe extern "C" {
    fn __error() -> *mut c_int;
    fn sysctlbyname(
        name: *const c_char,
        old: *mut c_void,
        length: *mut usize,
        new: *mut c_void,
        new_length: usize,
    ) -> c_int;
    fn kill(pid: c_int, signal: c_int) -> c_int;
    fn waitpid(pid: c_int, status: *mut c_int, options: c_int) -> c_int;
    fn posix_spawnattr_init(attr: *mut *mut c_void) -> c_int;
    fn posix_spawnattr_destroy(attr: *mut *mut c_void) -> c_int;
    fn posix_spawnattr_setflags(attr: *mut *mut c_void, flags: i16) -> c_int;
    fn posix_spawnattr_setpgroup(attr: *mut *mut c_void, group: c_int) -> c_int;
    fn posix_spawn_file_actions_init(actions: *mut *mut c_void) -> c_int;
    fn posix_spawn_file_actions_destroy(actions: *mut *mut c_void) -> c_int;
    fn posix_spawn_file_actions_addchdir_np(
        actions: *mut *mut c_void,
        path: *const c_char,
    ) -> c_int;
    fn posix_spawn_file_actions_addopen(
        actions: *mut *mut c_void,
        fd: c_int,
        path: *const c_char,
        flags: c_int,
        mode: u16,
    ) -> c_int;
    fn posix_spawn(
        pid: *mut c_int,
        path: *const c_char,
        actions: *const *mut c_void,
        attr: *const *mut c_void,
        argv: *const *mut c_char,
        env: *const *mut c_char,
    ) -> c_int;
}
fn check(code: c_int) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code))
    }
}
fn info(pid: u32) -> io::Result<BsdInfo> {
    let mut info = BsdInfo::default();
    let size = std::mem::size_of::<BsdInfo>();
    if unsafe {
        proc_pidinfo(
            pid as i32,
            3,
            // PROC_PIDTBSDINFO's nonzero argument includes zombies. Their
            // start time still has to match: ESRCH alone is not stop evidence.
            // xnu/bsd/kern/proc_info.c: proc_pidinfo's findzomb branch.
            1,
            (&mut info as *mut BsdInfo).cast(),
            size as i32,
        )
    } != size as i32
    {
        return at(Stage::PidInfo, Err(io::Error::last_os_error()));
    }
    Ok(info)
}

fn boot_id() -> io::Result<String> {
    let mut boot = Timeval { sec: 0, usec: 0 };
    let mut size = std::mem::size_of::<Timeval>();
    if unsafe {
        sysctlbyname(
            c"kern.boottime".as_ptr(),
            (&mut boot as *mut Timeval).cast(),
            &mut size,
            null_mut(),
            0,
        )
    } != 0
    {
        return at(Stage::BootIdentity, Err(io::Error::last_os_error()));
    }
    if size != std::mem::size_of::<Timeval>() || boot.sec <= 0 {
        return Err(invalid("boot_identity_unknown"));
    }
    Ok(format!("{}:{}", boot.sec, boot.usec))
}
pub fn identity(pid: u32) -> io::Result<ProcessIdentity> {
    let info = info(pid)?;
    Ok(ProcessIdentity {
        pid,
        birth: format!("{}:{}", info.start_sec, info.start_usec),
        boot_id: boot_id()?,
    })
}
pub fn observe(expected: &ProcessIdentity) -> io::Result<super::ProcessObservation> {
    if boot_id()? != expected.boot_id {
        return Err(invalid("boot_identity_changed"));
    }
    match info(expected.pid) {
        Ok(current) => {
            if format!("{}:{}", current.start_sec, current.start_usec) != expected.birth {
                return Ok(super::ProcessObservation::IdentityReplaced);
            }
            Ok(if current.status == 5 {
                super::ProcessObservation::Exited
            } else {
                super::ProcessObservation::Running
            })
        }
        Err(error) => {
            if unsafe { kill(expected.pid as i32, 0) } != 0
                && io::Error::last_os_error().raw_os_error() == Some(3)
            {
                Ok(super::ProcessObservation::Exited)
            } else {
                Err(error)
            }
        }
    }
}
pub fn has_exited(expected: &ProcessIdentity) -> io::Result<bool> {
    match observe(expected)? {
        super::ProcessObservation::Exited => Ok(true),
        super::ProcessObservation::Running => Ok(false),
        super::ProcessObservation::IdentityReplaced => Err(invalid("process_identity_changed")),
    }
}
struct Attr(*mut c_void);
impl Drop for Attr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                posix_spawnattr_destroy(&mut self.0);
            }
        }
    }
}
struct Actions(*mut c_void);
impl Drop for Actions {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                posix_spawn_file_actions_destroy(&mut self.0);
            }
        }
    }
}
fn string(bytes: &[u8]) -> io::Result<CString> {
    CString::new(bytes).map_err(|_| invalid("invalid_spawn_argument"))
}
pub struct Owned {
    pid: u32,
    birth: ProcessIdentity,
    released: bool,
    reaped: std::cell::Cell<bool>,
    exit_status: std::cell::Cell<Option<std::process::ExitStatus>>,
    known: std::cell::RefCell<Vec<ProcessIdentity>>,
    diagnose_stop: std::cell::Cell<bool>,
}
impl Owned {
    pub fn launch(request: &Start) -> io::Result<Self> {
        let mut attr = Attr(null_mut());
        check(unsafe { posix_spawnattr_init(&mut attr.0) })?;
        check(unsafe { posix_spawnattr_setflags(&mut attr.0, 0x0002 | 0x0080 | 0x4000) })?;
        check(unsafe { posix_spawnattr_setpgroup(&mut attr.0, 0) })?;
        let mut actions = Actions(null_mut());
        check(unsafe { posix_spawn_file_actions_init(&mut actions.0) })?;
        let cwd = string(request.cwd.as_os_str().as_bytes())?;
        check(unsafe { posix_spawn_file_actions_addchdir_np(&mut actions.0, cwd.as_ptr()) })?;
        check(unsafe {
            posix_spawn_file_actions_addopen(&mut actions.0, 0, c"/dev/null".as_ptr(), 0, 0)
        })?;
        let output = if let Some(path) = &request.output_path {
            string(path.as_os_str().as_bytes())?
        } else {
            CString::from(c"/dev/null")
        };
        check(unsafe {
            posix_spawn_file_actions_addopen(
                &mut actions.0,
                1,
                output.as_ptr(),
                if request.output_path.is_some() {
                    0x0a01
                } else {
                    1
                },
                0o600,
            )
        })?;
        check(unsafe {
            posix_spawn_file_actions_addopen(&mut actions.0, 2, output.as_ptr(), 1, 0o600)
        })?;
        let command = string(request.command.as_os_str().as_bytes())?;
        let arguments = std::iter::once(command.clone())
            .chain(
                request
                    .args
                    .iter()
                    .map(|s| string(s.as_bytes()))
                    .collect::<io::Result<Vec<_>>>()?,
            )
            .collect::<Vec<_>>();
        let mut argv = arguments
            .iter()
            .map(|s| s.as_ptr().cast_mut())
            .collect::<Vec<_>>();
        argv.push(null_mut());
        let mut environment = std::env::vars().collect::<std::collections::BTreeMap<_, _>>();
        environment.extend(request.env.clone());
        environment.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
        let strings = environment
            .iter()
            .map(|(k, v)| string(format!("{k}={v}").as_bytes()))
            .collect::<io::Result<Vec<_>>>()?;
        let mut env = strings
            .iter()
            .map(|s| s.as_ptr().cast_mut())
            .collect::<Vec<_>>();
        env.push(null_mut());
        let mut pid = 0;
        check(unsafe {
            posix_spawn(
                &mut pid,
                command.as_ptr(),
                &actions.0,
                &attr.0,
                argv.as_ptr(),
                env.as_ptr(),
            )
        })?;
        let validation = (|| {
            let birth = identity(pid as u32)?;
            if info(pid as u32)?.pgid != pid as u32 {
                return Err(invalid("group_binding_unknown"));
            }
            Ok(birth)
        })();
        match validation {
            Ok(birth) => Ok(Self {
                pid: pid as u32,
                birth,
                released: false,
                diagnose_stop: std::cell::Cell::new(false),
                reaped: std::cell::Cell::new(false),
                exit_status: std::cell::Cell::new(None),
                known: std::cell::RefCell::new(vec![]),
            }),
            Err(error) => {
                unsafe {
                    kill(pid, 9);
                    waitpid(pid, null_mut(), 0);
                }
                Err(error)
            }
        }
    }
    pub fn identity(&self) -> io::Result<ProcessIdentity> {
        Ok(self.birth.clone())
    }
    pub fn exit_code(&self) -> io::Result<Option<u32>> {
        self.reap()?;
        Ok(self
            .exit_status
            .get()
            .and_then(|status| status.code())
            .map(|code| code as u32))
    }
    pub fn exit_signal(&self) -> io::Result<Option<i32>> {
        self.reap()?;
        Ok(self.exit_status.get().and_then(|status| status.signal()))
    }
    pub fn container(&self) -> String {
        format!("pgid:{}", self.pid)
    }
    fn signal(&self, signal: i32) -> io::Result<()> {
        self.signal_with(signal, Self::send_signal)
    }
    fn send_signal(pid: i32, signal: i32) -> io::Result<()> {
        if unsafe { kill(pid, signal) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
    fn signal_with(
        &self,
        signal: i32,
        send: impl FnOnce(i32, i32) -> io::Result<()>,
    ) -> io::Result<()> {
        self.signal_attempt(signal, send, true)
            .map_err(SignalFailure::into_error)
    }
    fn signal_attempt(
        &self,
        signal: i32,
        send: impl FnOnce(i32, i32) -> io::Result<()>,
        immediate_proof: bool,
    ) -> Result<(), SignalFailure> {
        // XNU killpg1 excludes zombies and can return EPERM for a group
        // with no signalable members. Prove the complete stop before sending
        // another stop signal; a permission error is never exit evidence.
        if signal != 19 && at(Stage::SignalPrecheck, self.stopped())? {
            return Ok(());
        }
        if !self.reaped.get() && at(Stage::SignalRootIdentity, identity(self.pid))? != self.birth {
            return Err(invalid("process_identity_changed").into());
        }
        if self.reaped.get() {
            let mut anchor = false;
            for member in self.known.borrow().iter() {
                if !at(Stage::SignalKnownExit, has_exited(member))? {
                    if at(Stage::SignalKnownGroup, info(member.pid))?.pgid != self.pid {
                        return Err(invalid("known_member_escaped_group").into());
                    }
                    anchor = true;
                }
            }
            if !anchor {
                if signal == 19 {
                    return Err(invalid("release_container_exited").into());
                }
                if unsafe { kill(-(self.pid as i32), 0) } != 0
                    && io::Error::last_os_error().raw_os_error() == Some(3)
                {
                    return Ok(());
                }
                return Err(invalid("group_identity_unknown").into());
            }
        }
        let stage = match signal {
            19 => Stage::SignalRelease,
            15 => Stage::SignalGraceful,
            _ => Stage::SignalTerminate,
        };
        if let Err(error) = at(stage, send(-(self.pid as i32), signal)) {
            if signal != 19 {
                self.diagnose_stop.set(true);
            }
            // The last live member can exit after the precheck. Only a fresh
            // complete proof (reaped root, successful inventory and known birth
            // identities) can supersede the signal error. Unknown stays failed.
            // Release must never turn an error into instruction authorization.
            if immediate_proof
                && signal != 19
                && at(Stage::SignalPostcheck, self.stopped()).unwrap_or(false)
            {
                return Ok(());
            }
            if signal == 19 || !immediate_proof || error.raw_os_error() != Some(3) {
                return Err(SignalFailure::sent(signal, error));
            }
        }
        Ok(())
    }
    pub fn release(&mut self) -> io::Result<()> {
        if self.released {
            return Err(invalid("release_fenced"));
        }
        self.signal(19)?;
        self.released = true;
        Ok(())
    }
    pub fn members(&self) -> io::Result<Vec<ProcessIdentity>> {
        let mut pids = vec![0i32; 65536];
        let capacity = (pids.len() * 4) as i32;
        // libproc maps syscall failure to zero, which is also the successful
        // empty-list result. Clear this thread's errno and capture it before
        // any other syscall; kill(-pgid, 0) cannot distinguish these outcomes.
        unsafe { *__error() = 0 };
        let bytes = unsafe { proc_listpids(2, self.pid, pids.as_mut_ptr().cast(), capacity) };
        let error = io::Error::last_os_error();
        if bytes == 0 && error.raw_os_error() != Some(0) {
            return at(Stage::GroupList, Err(error));
        }
        if bytes < 0 || bytes >= capacity || bytes % 4 != 0 {
            return Err(invalid("group_members_unknown"));
        }
        let mut members = vec![];
        for pid in &pids[..bytes as usize / 4] {
            if *pid > 0 {
                match info(*pid as u32) {
                    Ok(current) if current.pgid == self.pid && current.status != 5 => {
                        members.push(at(Stage::GroupMemberIdentity, identity(*pid as u32))?)
                    }
                    Ok(_) => {}
                    Err(error) => {
                        if unsafe { kill(*pid, 0) } == 0
                            || io::Error::last_os_error().raw_os_error() != Some(3)
                        {
                            return at(Stage::GroupMemberInfo, Err(error));
                        }
                    }
                }
            }
        }
        let mut known = self.known.borrow_mut();
        for member in &members {
            if !known.contains(member) {
                known.push(member.clone());
            }
        }
        if known.len() > 4096 {
            return Err(invalid("group_history_limit"));
        }
        Ok(members)
    }
    pub fn graceful(&self) -> io::Result<()> {
        self.signal(15)
    }
    pub fn member_history(&self) -> Vec<ProcessIdentity> {
        self.known.borrow().clone()
    }
    pub fn terminate(&self) -> io::Result<()> {
        self.signal(9)
    }
    pub(super) fn terminate_for_stop(&self) -> Result<(), SignalFailure> {
        // The caller checks proof against its original deadline. Do not accept
        // an unbounded immediate postcheck before handing back the send error.
        self.signal_attempt(9, Self::send_signal, false)
    }
    pub fn stopped(&self) -> io::Result<bool> {
        let report = self.diagnose_stop.replace(false);
        let mut proof = StopProof::default();
        let result = (|| {
            proof.root = ProofState::Error;
            at(Stage::StopReap, self.reap())?;
            proof.root = ProofState::from(self.reaped.get());
            proof.inventory = ProofState::Error;
            let current = at(Stage::StopInventory, self.members())?;
            proof.inventory = ProofState::from(current.is_empty());
            proof.known = ProofState::Error;
            let known_exited = self.known.borrow().iter().try_fold(true, |all, member| {
                Ok::<_, io::Error>(at(Stage::StopKnownExit, has_exited(member))? && all)
            })?;
            proof.known = ProofState::from(known_exited);
            Ok(current.is_empty() && self.reaped.get() && known_exited)
        })();
        if report {
            stop_proof(proof);
        }
        result
    }
    fn reap(&self) -> io::Result<()> {
        if !self.reaped.get() {
            let mut exit_status = 0;
            let status = unsafe { waitpid(self.pid as i32, &mut exit_status, 1) };
            if status == self.pid as i32 {
                self.reaped.set(true);
                self.exit_status
                    .set(Some(std::process::ExitStatus::from_raw(exit_status)));
            } else if status < 0 {
                return at(Stage::Reap, Err(io::Error::last_os_error()));
            }
        }
        Ok(())
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        let _ = self.signal(9);
        unsafe {
            waitpid(self.pid as i32, null_mut(), 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn suspended_child() -> Owned {
        let cwd = std::env::current_dir().unwrap();
        let request: Start = serde_json::from_value(serde_json::json!({
            "executionIdentity":{"workspaceId":"workspace","ownerIncarnation":"owner",
                "runId":"run","runEpoch":1,"expectedTurnId":"turn","requirementRevision":1},
            "operationId":"run","ownerIncarnation":"owner","workspaceId":"workspace",
            "recordPath":cwd.join("unused-owner.json"),"command":"/bin/sleep",
            "args":["30"],"cwd":cwd,"mode":"cooperative"
        }))
        .unwrap();
        Owned::launch(&request).unwrap()
    }

    fn kill_and_observe_zombie(child: &Owned) {
        assert_eq!(unsafe { kill(child.pid as i32, 9) }, 0);
        let end = Instant::now() + Duration::from_secs(2);
        while info(child.pid).unwrap().status != 5 {
            assert!(Instant::now() < end, "fixture zombie deadline");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn signal_error_after_the_precheck_requires_a_fresh_complete_stop_proof() {
        let child = suspended_child();
        let result = child.signal_with(9, |pid, signal| {
            assert_eq!((pid, signal), (-(child.pid as i32), 9));
            // Deterministically exit between the precheck and the signal result.
            kill_and_observe_zombie(&child);
            Err(io::Error::from_raw_os_error(1))
        });
        result.unwrap();
        assert!(child.stopped().unwrap());
        assert_eq!(child.exit_code().unwrap(), None);
        assert_eq!(child.exit_signal().unwrap(), Some(9));
    }

    #[test]
    fn signal_permission_error_preserves_live_or_unknown_member_failure() {
        for unknown in [false, true] {
            let child = suspended_child();
            let result = child.signal_with(9, |_, _| {
                if unknown {
                    let mut stale = child.birth.clone();
                    stale.birth = "stale_birth".into();
                    child.known.borrow_mut().push(stale);
                }
                Err(io::Error::from_raw_os_error(1))
            });
            // Remove the injected stale identity before task-owned cleanup.
            child.known.borrow_mut().clear();
            kill_and_observe_zombie(&child);
            child.reap().unwrap();
            assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
        }
    }

    #[test]
    fn release_signal_error_is_never_converted_into_release_authorization() {
        let child = suspended_child();
        let result = child.signal_with(19, |_, _| {
            kill_and_observe_zombie(&child);
            Err(io::Error::from_raw_os_error(1))
        });
        child.reap().unwrap();
        assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
        assert!(!child.released);
    }

    #[test]
    fn release_missing_process_error_is_never_converted_into_authorization() {
        let child = suspended_child();
        let result = child.signal_with(19, |_, _| {
            kill_and_observe_zombie(&child);
            Err(io::Error::from_raw_os_error(3))
        });
        child.reap().unwrap();
        assert_eq!(result.unwrap_err().raw_os_error(), Some(3));
        assert!(!child.released);
    }

    #[test]
    fn reaped_missing_container_never_acknowledges_release() {
        let child = suspended_child();
        kill_and_observe_zombie(&child);
        child.reap().unwrap();
        let result = child.signal_with(19, |_, _| panic!("gone container must not be released"));
        assert_eq!(result.unwrap_err().to_string(), "release_container_exited");
        assert!(!child.released);
        assert!(child.stopped().unwrap());
    }

    #[test]
    fn an_unreaped_zombie_keeps_its_birth_identity_and_proves_execution_exit() {
        let mut child = Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let expected = identity(child.id()).unwrap();
        // EOF is the deterministic exit barrier; keep wait() until after the
        // identity/exit assertions so this child remains an unreaped zombie.
        drop(child.stdin.take());
        let end = Instant::now() + Duration::from_secs(2);
        let result = (|| {
            loop {
                if info(child.id())?.status == 5 {
                    break;
                }
                if Instant::now() >= end {
                    return Err(invalid("fixture_zombie_not_observed"));
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            assert_eq!(identity(child.id())?, expected);
            assert!(has_exited(&expected)?);
            let mut stale = expected;
            stale.birth = "stale_birth".into();
            assert_eq!(
                has_exited(&stale).unwrap_err().to_string(),
                "process_identity_changed"
            );
            Ok::<_, io::Error>(())
        })();
        child.wait().unwrap();
        result.unwrap();
    }
}
