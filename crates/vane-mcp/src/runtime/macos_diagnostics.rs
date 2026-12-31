//! Opt-in, bounded stderr diagnostics. Never include request or process data.
use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Copy, Default)]
pub(super) enum ProofState {
    #[default]
    Unobserved,
    Error,
    Yes,
    No,
}

impl From<bool> for ProofState {
    fn from(proved: bool) -> Self {
        if proved { Self::Yes } else { Self::No }
    }
}

impl ProofState {
    fn label(self, yes: &'static str, no: &'static str) -> &'static str {
        match self {
            Self::Unobserved => "unobserved",
            Self::Error => "error",
            Self::Yes => yes,
            Self::No => no,
        }
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct StopProof {
    pub root: ProofState,
    pub inventory: ProofState,
    pub known: ProofState,
}

fn write_stop_proof(output: &mut impl Write, enabled: bool, proof: StopProof) -> io::Result<()> {
    if enabled {
        writeln!(
            output,
            "vane-macos-diagnostic stage=signal_error.stop_proof root={} inventory={} known={}",
            proof.root.label("reaped", "pending"),
            proof.inventory.label("empty", "live"),
            proof.known.label("exited", "live"),
        )?;
    }
    Ok(())
}

pub(super) fn stop_proof(proof: StopProof) {
    // This separate cap survives expected pid_info/ESRCH diagnostic noise.
    // Owned requests one snapshot after each failed stop signal, not per poll.
    static WRITTEN: AtomicUsize = AtomicUsize::new(0);
    let setting = std::env::var_os("VANE_MACOS_RUNTIME_DIAGNOSTICS");
    if enabled(setting.as_deref()) && WRITTEN.fetch_add(1, Ordering::Relaxed) < 8 {
        let _ = write_stop_proof(&mut io::stderr().lock(), true, proof);
    }
}

#[derive(Clone, Copy)]
pub(super) enum Stage {
    PidInfo,
    BootIdentity,
    GroupList,
    GroupMemberInfo,
    GroupMemberIdentity,
    SignalPrecheck,
    SignalRootIdentity,
    SignalKnownExit,
    SignalKnownGroup,
    SignalRelease,
    SignalGraceful,
    SignalTerminate,
    SignalPostcheck,
    StopReap,
    StopInventory,
    StopKnownExit,
    Reap,
    StopFailedStarting,
    StopFailedRunning,
    StopFailedStopping,
    StopFailedUnknown,
    StopFailedOther,
    StopFenceWrite,
    StopFencePersisted,
    StopFencePersistFailed,
}

impl Stage {
    fn label(self) -> &'static str {
        match self {
            Self::PidInfo => "pid_info",
            Self::BootIdentity => "boot_identity",
            Self::GroupList => "group_list",
            Self::GroupMemberInfo => "group_member.info",
            Self::GroupMemberIdentity => "group_member.identity",
            Self::SignalPrecheck => "signal.precheck",
            Self::SignalRootIdentity => "signal.root_identity",
            Self::SignalKnownExit => "signal.known_exit",
            Self::SignalKnownGroup => "signal.known_group",
            Self::SignalRelease => "signal.release",
            Self::SignalGraceful => "signal.graceful",
            Self::SignalTerminate => "signal.terminate",
            Self::SignalPostcheck => "signal.postcheck",
            Self::StopReap => "stopped.reap",
            Self::StopInventory => "stopped.inventory",
            Self::StopKnownExit => "stopped.known_exit",
            Self::Reap => "reap",
            Self::StopFailedStarting => "stop.failed.authenticated.phase_starting",
            Self::StopFailedRunning => "stop.failed.authenticated.phase_running",
            Self::StopFailedStopping => "stop.failed.authenticated.phase_stopping",
            Self::StopFailedUnknown => "stop.failed.authenticated.phase_unknown",
            Self::StopFailedOther => "stop.failed.authenticated.phase_other",
            Self::StopFenceWrite => "stop.fence.unknown.write",
            Self::StopFencePersisted => "stop.fence.unknown.persisted",
            Self::StopFencePersistFailed => "stop.fence.unknown.persist_failed",
        }
    }
}

fn enabled(value: Option<&std::ffi::OsStr>) -> bool {
    value == Some(std::ffi::OsStr::new("1"))
}

fn write_failure(
    output: &mut impl Write,
    enabled: bool,
    stage: Stage,
    error: &io::Error,
) -> io::Result<()> {
    if enabled {
        // Formatting the error itself could copy commands, paths or secrets.
        writeln!(
            output,
            "vane-macos-diagnostic stage={} osCode={}",
            stage.label(),
            error
                .raw_os_error()
                .map_or("none".into(), |code| code.to_string())
        )?;
    }
    Ok(())
}

pub(super) fn failure(stage: Stage, error: &io::Error) {
    static WRITTEN: AtomicUsize = AtomicUsize::new(0);
    let setting = std::env::var_os("VANE_MACOS_RUNTIME_DIAGNOSTICS");
    if enabled(setting.as_deref()) && WRITTEN.fetch_add(1, Ordering::Relaxed) < 64 {
        let _ = write_failure(&mut io::stderr().lock(), true, stage, error);
    }
}

pub(super) fn at<T>(stage: Stage, result: io::Result<T>) -> io::Result<T> {
    observe(stage, result, failure)
}

fn observe<T>(
    stage: Stage,
    result: io::Result<T>,
    report: impl FnOnce(Stage, &io::Error),
) -> io::Result<T> {
    if let Err(error) = &result {
        report(stage, error);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_signal_snapshot_distinguishes_incomplete_and_unavailable_proofs() {
        let mut output = vec![];
        write_stop_proof(
            &mut output,
            true,
            StopProof {
                root: ProofState::No,
                inventory: ProofState::Yes,
                known: ProofState::No,
            },
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(output).unwrap(),
            "vane-macos-diagnostic stage=signal_error.stop_proof root=pending inventory=empty known=live\n"
        );
        let mut output = vec![];
        write_stop_proof(
            &mut output,
            true,
            StopProof {
                root: ProofState::Yes,
                inventory: ProofState::Error,
                known: ProofState::Unobserved,
            },
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(output).unwrap(),
            "vane-macos-diagnostic stage=signal_error.stop_proof root=reaped inventory=error known=unobserved\n"
        );
        let mut output = vec![];
        write_stop_proof(&mut output, false, StopProof::default()).unwrap();
        assert!(output.is_empty());
    }

    #[test]
    fn only_an_exact_opt_in_enables_diagnostics() {
        assert!(enabled(Some(std::ffi::OsStr::new("1"))));
        for setting in [None, Some(""), Some("true"), Some("0"), Some("1\n")] {
            assert!(!enabled(setting.map(std::ffi::OsStr::new)));
        }
        let mut output = vec![];
        write_failure(
            &mut output,
            false,
            Stage::PidInfo,
            &io::Error::from_raw_os_error(1),
        )
        .unwrap();
        assert!(output.is_empty());
    }

    #[test]
    fn diagnostics_include_only_a_static_stage_and_raw_os_code() {
        for code in [1, 3, 13] {
            let mut output = vec![];
            write_failure(
                &mut output,
                true,
                Stage::GroupList,
                &io::Error::from_raw_os_error(code),
            )
            .unwrap();
            assert_eq!(
                String::from_utf8(output).unwrap(),
                format!("vane-macos-diagnostic stage=group_list osCode={code}\n")
            );
        }
        let mut output = vec![];
        let error = io::Error::other("secret-token command private/path pid=123 birth=456");
        write_failure(&mut output, true, Stage::StopFailedStopping, &error).unwrap();
        assert_eq!(
            String::from_utf8(output).unwrap(),
            "vane-macos-diagnostic stage=stop.failed.authenticated.phase_stopping osCode=none\n"
        );
    }

    #[test]
    fn injected_permission_error_and_success_are_returned_unchanged() {
        let error =
            at::<()>(Stage::SignalRelease, Err(io::Error::from_raw_os_error(1))).unwrap_err();
        assert_eq!(error.raw_os_error(), Some(1));
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(!at(Stage::StopKnownExit, Ok(false)).unwrap());
        assert_eq!(
            observe(Stage::StopInventory, Ok(17), |_, _| panic!(
                "success must be silent"
            ))
            .unwrap(),
            17
        );
        let error = at::<()>(
            Stage::StopInventory,
            Err(io::Error::other("retained-error")),
        )
        .unwrap_err();
        assert_eq!(error.to_string(), "retained-error");
    }

    #[test]
    fn diagnostic_writer_failure_cannot_replace_the_operation_error() {
        struct Broken;
        impl Write for Broken {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::Error::from_raw_os_error(32))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let error = observe::<()>(
            Stage::SignalTerminate,
            Err(io::Error::from_raw_os_error(1)),
            |stage, error| {
                let _ = write_failure(&mut Broken, true, stage, error);
            },
        )
        .unwrap_err();
        assert_eq!(error.raw_os_error(), Some(1));
    }
}
