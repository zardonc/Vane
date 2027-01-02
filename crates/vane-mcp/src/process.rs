use std::io;

#[cfg(not(windows))]
pub fn run(_args: &[String]) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "platform_not_supported",
    ))
}

#[cfg(windows)]
pub fn run(args: &[String]) -> io::Result<()> {
    imp::run(args)
}

#[cfg(windows)]
mod imp {
    use crate::fault::invalid;
    use serde_json::{Value, json};
    use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
    use std::io::{self, Write};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, FILETIME,
        HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
    };

    // Exact 100ns offset between 0001-01-01 UTC (.NET DateTime.Ticks epoch) and 1601-01-01 UTC (FILETIME epoch).
    const FILETIME_TO_DOTNET_TICKS: u64 = 504_911_232_000_000_000;
    const MAX_IDS: usize = 4096;

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    fn creation_ticks_handle(handle: HANDLE) -> io::Result<u64> {
        let (mut birth, mut exit, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        if unsafe { GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let raw = ((birth.dwHighDateTime as u64) << 32) | birth.dwLowDateTime as u64;
        if raw == 0 {
            return Err(invalid("missing_identity"));
        }
        raw.checked_add(FILETIME_TO_DOTNET_TICKS)
            .ok_or_else(|| invalid("missing_identity"))
    }

    fn open_query(pid: u32) -> io::Result<Option<Handle>> {
        let raw = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        if raw.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                return Ok(None);
            }
            return Err(err);
        }
        Ok(Some(Handle(raw)))
    }

    fn is_exited(handle: HANDLE) -> io::Result<bool> {
        match unsafe { WaitForSingleObject(handle, 0) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }

    fn snapshot_processes() -> io::Result<Vec<(u32, u32)>> {
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if raw.is_null() || raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = Handle(raw);
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut result = Vec::new();
        if unsafe { Process32FirstW(snapshot.0, &mut entry) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                return Ok(result);
            }
            return Err(err);
        }
        loop {
            result.push((entry.th32ProcessID, entry.th32ParentProcessID));
            if unsafe { Process32NextW(snapshot.0, &mut entry) } == 0 {
                let err = io::Error::last_os_error();
                if err.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                    break;
                }
                return Err(err);
            }
        }
        Ok(result)
    }

    fn emit_json(rows: Vec<Value>) -> io::Result<()> {
        let mut stdout = io::stdout().lock();
        serde_json::to_writer(&mut stdout, &Value::Array(rows))?;
        writeln!(stdout)?;
        stdout.flush()
    }

    fn parse_pid(value: &str) -> io::Result<u32> {
        let pid: u32 = value.parse().map_err(|_| invalid("invalid_pid"))?;
        if pid == 0 {
            return Err(invalid("invalid_pid"));
        }
        Ok(pid)
    }

    fn parse_spec(value: &str) -> io::Result<(u32, u64)> {
        let (pid_str, birth_str) = value
            .split_once(':')
            .ok_or_else(|| invalid("invalid_spec"))?;
        let pid = parse_pid(pid_str)?;
        let birth: u64 = birth_str.parse().map_err(|_| invalid("invalid_birth"))?;
        if birth == 0 {
            return Err(invalid("invalid_birth"));
        }
        Ok((pid, birth))
    }

    fn remaining_ms(deadline: Instant) -> u32 {
        deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .min(u32::MAX as u128) as u32
    }

    fn terminate_and_wait(handle: HANDLE, deadline: Instant) -> io::Result<()> {
        if unsafe { TerminateProcess(handle, 1) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(ERROR_ACCESS_DENIED as i32) {
                return Err(err);
            }
            let wait_ms = remaining_ms(deadline).min(100);
            return match unsafe { WaitForSingleObject(handle, wait_ms) } {
                WAIT_OBJECT_0 => Ok(()),
                WAIT_TIMEOUT => Err(err),
                _ => Err(io::Error::last_os_error()),
            };
        }
        let wait_ms = remaining_ms(deadline);
        match unsafe { WaitForSingleObject(handle, wait_ms) } {
            WAIT_OBJECT_0 => Ok(()),
            WAIT_TIMEOUT => Err(invalid("terminate_timeout")),
            _ => Err(io::Error::last_os_error()),
        }
    }

    fn open_and_terminate(
        pid: u32,
        actual_birth: u64,
        query_handle: Handle,
        deadline: Instant,
        held: &mut Vec<Handle>,
        frontier: &mut Vec<(u32, u64)>,
    ) -> io::Result<()> {
        // Keep query_handle open while acquiring the terminate handle so the PID cannot be reused.
        let raw_term = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        if raw_term.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32)
                && unsafe { WaitForSingleObject(query_handle.0, remaining_ms(deadline).min(50)) }
                    == WAIT_OBJECT_0
            {
                held.push(query_handle);
                frontier.push((pid, actual_birth));
                return Ok(());
            }
            return Err(err);
        }
        let term = Handle(raw_term);
        if creation_ticks_handle(term.0)? != actual_birth {
            return Err(invalid("process_identity_changed"));
        }
        drop(query_handle);
        terminate_and_wait(term.0, deadline)?;
        held.push(term);
        frontier.push((pid, actual_birth));
        Ok(())
    }

    fn cmd_tree(args: &[String]) -> io::Result<()> {
        if args.len() != 1 {
            return Err(invalid("invalid_args"));
        }
        let root = parse_pid(&args[0])?;
        let Some(root_handle) = open_query(root)? else {
            return emit_json(Vec::new());
        };
        if is_exited(root_handle.0)? {
            return emit_json(Vec::new());
        }
        let root_birth = creation_ticks_handle(root_handle.0)?;
        let snapshot = snapshot_processes()?;
        let Some((_, root_parent)) = snapshot.iter().copied().find(|(pid, _)| *pid == root) else {
            return emit_json(Vec::new());
        };
        if is_exited(root_handle.0)? {
            return emit_json(Vec::new());
        }
        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, parent) in snapshot {
            if pid == 0 || pid == parent {
                continue;
            }
            children.entry(parent).or_default().push(pid);
        }
        let mut visited = HashSet::new();
        visited.insert(root);
        let mut rows = vec![json!({
            "ProcessId": root,
            "ParentProcessId": root_parent,
            "CreationTicks": root_birth.to_string(),
        })];
        let mut queue = VecDeque::new();
        queue.push_back((root, root_birth));
        while let Some((parent_pid, parent_birth)) = queue.pop_front() {
            if let Some(child_pids) = children.get(&parent_pid) {
                for &child_pid in child_pids {
                    if !visited.insert(child_pid) {
                        continue;
                    }
                    let Some(handle) = open_query(child_pid)? else {
                        continue;
                    };
                    let child_birth = creation_ticks_handle(handle.0)?;
                    if child_birth < parent_birth {
                        continue;
                    }
                    if rows.len() >= MAX_IDS {
                        return Err(invalid("process_limit"));
                    }
                    rows.push(json!({
                        "ProcessId": child_pid,
                        "ParentProcessId": parent_pid,
                        "CreationTicks": child_birth.to_string(),
                    }));
                    queue.push_back((child_pid, child_birth));
                }
            }
        }
        emit_json(rows)
    }

    fn cmd_ids(args: &[String]) -> io::Result<()> {
        if args.is_empty() || args.len() > MAX_IDS {
            return Err(invalid("invalid_args"));
        }
        let mut seen = HashSet::new();
        let mut rows = Vec::new();
        for arg in args {
            let pid = parse_pid(arg)?;
            if !seen.insert(pid) {
                continue;
            }
            let Some(handle) = open_query(pid)? else {
                continue;
            };
            if is_exited(handle.0)? {
                continue;
            }
            let birth = creation_ticks_handle(handle.0)?;
            rows.push(json!({
                "ProcessId": pid,
                "CreationTicks": birth.to_string(),
            }));
        }
        emit_json(rows)
    }

    fn cmd_terminate(args: &[String]) -> io::Result<()> {
        if args.is_empty() || args.len() > MAX_IDS {
            return Err(invalid("invalid_args"));
        }
        let mut specs: BTreeMap<u32, u64> = BTreeMap::new();
        for arg in args {
            let (pid, birth) = parse_spec(arg)?;
            if let Some(prev) = specs.insert(pid, birth)
                && prev != birth
            {
                return Err(invalid("conflicting_birth"));
            }
        }
        let deadline = Instant::now() + Duration::from_millis(2000);
        let mut held: Vec<Handle> = Vec::new();
        let mut visited: HashSet<u32> = HashSet::new();
        let mut frontier: Vec<(u32, u64)> = Vec::new();

        for (pid, expected_birth) in specs {
            visited.insert(pid);
            let Some(query_handle) = open_query(pid)? else {
                continue;
            };
            if is_exited(query_handle.0)? {
                continue;
            }
            let actual_birth = creation_ticks_handle(query_handle.0)?;
            if actual_birth != expected_birth {
                continue;
            }
            open_and_terminate(
                pid,
                actual_birth,
                query_handle,
                deadline,
                &mut held,
                &mut frontier,
            )?;
        }

        while !frontier.is_empty() {
            let parent_births: HashMap<u32, u64> = frontier.drain(..).collect();
            let snapshot = snapshot_processes()?;
            for (pid, parent_pid) in snapshot {
                if pid == 0 || pid == parent_pid || visited.contains(&pid) {
                    continue;
                }
                let Some(&parent_birth) = parent_births.get(&parent_pid) else {
                    continue;
                };
                let Some(query_handle) = open_query(pid)? else {
                    continue;
                };
                if is_exited(query_handle.0)? {
                    continue;
                }
                let actual_birth = creation_ticks_handle(query_handle.0)?;
                if actual_birth < parent_birth {
                    // Older process under a reused parent PID: drop without requesting terminate access.
                    continue;
                }
                visited.insert(pid);
                open_and_terminate(
                    pid,
                    actual_birth,
                    query_handle,
                    deadline,
                    &mut held,
                    &mut frontier,
                )?;
            }
        }

        drop(held);
        Ok(())
    }

    pub fn run(args: &[String]) -> io::Result<()> {
        let Some((sub, rest)) = args.split_first() else {
            return Err(invalid("invalid_args"));
        };
        match sub.as_str() {
            "tree" => cmd_tree(rest),
            "ids" => cmd_ids(rest),
            "terminate" => cmd_terminate(rest),
            _ => Err(invalid("invalid_args")),
        }
    }
}
