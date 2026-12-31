use super::{ProcessIdentity, Start, invalid};
use std::ffi::c_void;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::Console::{CTRL_BREAK_EVENT, GenerateConsoleCtrlEvent};
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::*;

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
fn handle(value: HANDLE) -> io::Result<Handle> {
    if value.is_null() || value == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        Ok(Handle(value))
    }
}
fn check(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}
#[repr(C)]
struct BootEnvironment {
    id: [u8; 16],
    firmware: u32,
    flags: u64,
}
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQuerySystemInformation(
        class: u32,
        buffer: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}
fn boot_id() -> io::Result<String> {
    let mut boot = BootEnvironment {
        id: [0; 16],
        firmware: 0,
        flags: 0,
    };
    // SystemBootEnvironmentInformation returns the kernel's boot GUID, not an uptime estimate.
    let status = unsafe {
        NtQuerySystemInformation(
            90,
            (&mut boot as *mut BootEnvironment).cast(),
            std::mem::size_of::<BootEnvironment>() as u32,
            null_mut(),
        )
    };
    if status < 0 {
        return Err(invalid("boot_identity_unknown"));
    }
    Ok(boot.id.iter().map(|b| format!("{b:02x}")).collect())
}
fn identity_handle(pid: u32, process: HANDLE) -> io::Result<ProcessIdentity> {
    let (mut birth, mut exit, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    check(unsafe { GetProcessTimes(process, &mut birth, &mut exit, &mut kernel, &mut user) })?;
    Ok(ProcessIdentity {
        pid,
        birth: format!(
            "{}",
            ((birth.dwHighDateTime as u64) << 32) | birth.dwLowDateTime as u64
        ),
        boot_id: boot_id()?,
    })
}
pub fn identity(pid: u32) -> io::Result<ProcessIdentity> {
    let process = handle(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    })?;
    identity_handle(pid, process.0)
}
pub fn observe(expected: &ProcessIdentity) -> io::Result<super::ProcessObservation> {
    if expected.boot_id != boot_id()? {
        return Err(invalid("boot_identity_changed"));
    }
    let raw = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            expected.pid,
        )
    };
    if raw.is_null() {
        let error = io::Error::last_os_error();
        return if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            Ok(super::ProcessObservation::Exited)
        } else {
            Err(error)
        };
    }
    let process = Handle(raw);
    if identity_handle(expected.pid, process.0)? != *expected {
        return Ok(super::ProcessObservation::IdentityReplaced);
    }
    match unsafe { WaitForSingleObject(process.0, 0) } {
        WAIT_OBJECT_0 => Ok(super::ProcessObservation::Exited),
        WAIT_TIMEOUT => Ok(super::ProcessObservation::Running),
        _ => Err(io::Error::last_os_error()),
    }
}
pub fn has_exited(expected: &ProcessIdentity) -> io::Result<bool> {
    match observe(expected)? {
        super::ProcessObservation::Exited => Ok(true),
        super::ProcessObservation::Running => Ok(false),
        super::ProcessObservation::IdentityReplaced => Err(invalid("process_identity_changed")),
    }
}
// Quote arguments according to the Windows CRT rules; never invoke a shell implicitly.
fn quote(value: &str) -> String {
    let mut result = String::from("\"");
    let mut slashes = 0;
    for c in value.chars() {
        if c == '\\' {
            slashes += 1;
        } else {
            result.push_str(&"\\".repeat(if c == '\"' { slashes * 2 + 1 } else { slashes }));
            result.push(c);
            slashes = 0;
        }
    }
    result.push_str(&"\\".repeat(slashes * 2));
    result.push('"');
    result
}
pub struct Owned {
    job: Handle,
    process: Handle,
    thread: Handle,
    pid: u32,
    birth: ProcessIdentity,
    name: String,
    released: bool,
}
struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.0);
        }
    }
}
impl Owned {
    pub fn launch(request: &Start) -> io::Result<Self> {
        let name = format!(
            "Local\\Vane-owned-{}-{}-{}",
            std::process::id(),
            crate::now(),
            request.operation_id
        );
        // Unnamed and never inherited: another process cannot accidentally retain a named
        // Job handle and defeat kill-on-last-close after this owner crashes.
        let job = handle(unsafe { CreateJobObjectW(null(), null()) })?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // No BREAKAWAY_OK/SILENT_BREAKAWAY_OK, UI or CPU restrictions. Compatible nested Jobs.
        check(unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        })?;
        let executable = wide(request.command.as_os_str());
        let cwd = wide(request.cwd.as_os_str());
        let command = std::iter::once(request.command.to_string_lossy().as_ref().to_owned())
            .chain(request.args.clone())
            .map(|v| quote(&v))
            .collect::<Vec<_>>()
            .join(" ");
        let mut command = wide(command.as_ref());
        let mut environment = std::env::vars()
            .map(|(k, v)| (k.to_uppercase(), v))
            .collect::<std::collections::BTreeMap<_, _>>();
        environment.extend(
            request
                .env
                .iter()
                .map(|(k, v)| (k.to_uppercase(), v.clone())),
        );
        environment.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
        let mut env = environment
            .iter()
            .flat_map(|(k, v)| wide(format!("{k}={v}").as_ref()))
            .collect::<Vec<_>>();
        env.push(0);
        // Only three explicit NUL stdio handles cross this boundary. Without valid stdio,
        // headless CLI runtimes can fail before running their program. No owner/Job/lock leaks.
        let output = if let Some(path) = &request.output_path {
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(path)?
        } else {
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open("NUL")?
        };
        let nulls = [
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open("NUL")?,
            output.try_clone()?,
            output,
        ];
        let handles = nulls
            .iter()
            .map(|file| file.as_raw_handle().cast())
            .collect::<Vec<HANDLE>>();
        for raw in &handles {
            check(unsafe { SetHandleInformation(*raw, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) })?;
        }
        let mut size = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        }
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let pointer = storage.as_mut_ptr().cast();
        check(unsafe { InitializeProcThreadAttributeList(pointer, 1, 0, &mut size) })?;
        let attributes = Attributes(pointer);
        check(unsafe {
            UpdateProcThreadAttribute(
                attributes.0,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                std::mem::size_of_val(handles.as_slice()),
                null_mut(),
                null(),
            )
        })?;
        let startup = STARTUPINFOEXW {
            StartupInfo: STARTUPINFOW {
                cb: std::mem::size_of::<STARTUPINFOEXW>() as u32,
                dwFlags: STARTF_USESTDHANDLES,
                hStdInput: handles[0],
                hStdOutput: handles[1],
                hStdError: handles[2],
                ..Default::default()
            },
            lpAttributeList: attributes.0,
        };
        let mut info = PROCESS_INFORMATION::default();
        check(unsafe {
            CreateProcessW(
                executable.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_SUSPENDED
                    | CREATE_NEW_PROCESS_GROUP
                    | CREATE_UNICODE_ENVIRONMENT
                    | DETACHED_PROCESS
                    | EXTENDED_STARTUPINFO_PRESENT,
                env.as_ptr().cast(),
                cwd.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        })?;
        let process = Handle(info.hProcess);
        let thread = Handle(info.hThread);
        // On any bind/identity failure, terminate this exact never-released process handle.
        let bind = (|| {
            check(unsafe { AssignProcessToJobObject(job.0, process.0) })?;
            let mut member = 0;
            check(unsafe { IsProcessInJob(process.0, job.0, &mut member) })?;
            if member == 0 {
                return Err(invalid("job_binding_unknown"));
            }
            identity_handle(info.dwProcessId, process.0)
        })();
        match bind {
            Ok(birth) => Ok(Self {
                job,
                process,
                thread,
                pid: info.dwProcessId,
                birth,
                name,
                released: false,
            }),
            Err(error) => {
                unsafe {
                    TerminateProcess(process.0, 1);
                    WaitForSingleObject(process.0, 5000);
                }
                Err(error)
            }
        }
    }
    pub fn identity(&self) -> io::Result<ProcessIdentity> {
        Ok(self.birth.clone())
    }
    pub fn exit_code(&self) -> io::Result<Option<u32>> {
        let mut code = 0;
        check(unsafe { GetExitCodeProcess(self.process.0, &mut code) })?;
        Ok((code != STILL_ACTIVE as u32).then_some(code))
    }
    pub fn container(&self) -> String {
        self.name.clone()
    }
    pub fn release(&mut self) -> io::Result<()> {
        if self.released || identity_handle(self.pid, self.process.0)? != self.birth {
            return Err(invalid("release_identity_changed"));
        }
        let count = unsafe { ResumeThread(self.thread.0) };
        if count == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        if count != 1 {
            return Err(io::Error::other(format!(
                "unexpected_suspend_count:{count}"
            )));
        }
        self.released = true;
        Ok(())
    }
    pub fn members(&self) -> io::Result<Vec<ProcessIdentity>> {
        let mut storage = vec![0usize; 4098];
        check(unsafe {
            QueryInformationJobObject(
                self.job.0,
                JobObjectBasicProcessIdList,
                storage.as_mut_ptr().cast(),
                (storage.len() * std::mem::size_of::<usize>()) as u32,
                null_mut(),
            )
        })?;
        let info = unsafe { &*(storage.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()) };
        if info.NumberOfAssignedProcesses != info.NumberOfProcessIdsInList
            || info.NumberOfProcessIdsInList > 4096
        {
            return Err(invalid("job_members_unknown"));
        }
        let pids = unsafe {
            std::slice::from_raw_parts(
                info.ProcessIdList.as_ptr(),
                info.NumberOfProcessIdsInList as usize,
            )
        };
        pids.iter().map(|pid| identity(*pid as u32)).collect()
    }
    pub fn graceful(&self) -> io::Result<()> {
        // Console delivery can be unavailable for headless CLIs. Escalation remains bounded.
        if !self.stopped()? {
            unsafe {
                GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, self.pid);
            }
        }
        Ok(())
    }
    pub fn terminate(&self) -> io::Result<()> {
        check(unsafe { TerminateJobObject(self.job.0, 1) })
    }
    pub fn stopped(&self) -> io::Result<bool> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        check(unsafe {
            QueryInformationJobObject(
                self.job.0,
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&accounting) as u32,
                null_mut(),
            )
        })?;
        Ok(accounting.ActiveProcesses == 0
            && unsafe { WaitForSingleObject(self.process.0, 0) } == WAIT_OBJECT_0)
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            TerminateJobObject(self.job.0, 1);
        } /* KILL_ON_JOB_CLOSE also covers owner crash. */
    }
}
