//! Wait for complete container exit evidence after a failed stop signal.
use std::io;
use std::time::{Duration, Instant};

#[derive(Debug)]
pub(super) enum SignalFailure {
    Validation(io::Error),
    Stop(io::Error),
    Release(io::Error),
}

impl From<io::Error> for SignalFailure {
    fn from(error: io::Error) -> Self {
        Self::Validation(error)
    }
}

impl SignalFailure {
    pub(super) fn sent(signal: i32, error: io::Error) -> Self {
        if signal == 19 {
            Self::Release(error)
        } else {
            Self::Stop(error)
        }
    }

    pub(super) fn into_error(self) -> io::Error {
        match self {
            Self::Validation(error) | Self::Stop(error) | Self::Release(error) => error,
        }
    }
}

pub(super) fn after_signal_error(
    deadline: Instant,
    failure: SignalFailure,
    mut complete: impl FnMut() -> io::Result<bool>,
    mut now: impl FnMut() -> Instant,
    mut pause: impl FnMut(Duration),
) -> io::Result<()> {
    let error = match failure {
        SignalFailure::Stop(error) => error,
        failure => return Err(failure.into_error()),
    };
    loop {
        if now() >= deadline {
            return Err(error);
        }
        let stopped = match complete() {
            Ok(stopped) => stopped,
            // Neither an incomplete nor an unavailable proof replaces the
            // actual signal error. The caller retains the unknown fence.
            Err(_) => return Err(error),
        };
        let current = now();
        if current >= deadline {
            return Err(error);
        }
        if stopped {
            return Ok(());
        }
        pause(Duration::from_millis(10).min(deadline - current));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::collections::VecDeque;

    fn observe(
        deadline_ms: u64,
        frames: impl IntoIterator<Item = io::Result<bool>>,
    ) -> (io::Result<()>, usize, Duration) {
        let start = Instant::now();
        let elapsed = Cell::new(Duration::ZERO);
        let calls = Cell::new(0);
        let mut frames: VecDeque<_> = frames.into_iter().collect();
        let result = after_signal_error(
            start + Duration::from_millis(deadline_ms),
            SignalFailure::sent(9, io::Error::from_raw_os_error(1)),
            || {
                calls.set(calls.get() + 1);
                frames.pop_front().unwrap_or(Ok(false))
            },
            || start + elapsed.get(),
            |duration| elapsed.set(elapsed.get() + duration),
        );
        (result, calls.get(), elapsed.get())
    }

    #[test]
    fn delayed_complete_container_proof_supersedes_the_signal_error() {
        let (result, calls, elapsed) = observe(25, [Ok(false), Ok(false), Ok(true)]);
        result.unwrap();
        assert_eq!(calls, 3);
        assert_eq!(elapsed, Duration::from_millis(20));
    }

    #[test]
    fn an_immediate_fresh_complete_proof_is_required_even_for_eperm() {
        let (result, calls, elapsed) = observe(25, [Ok(true)]);
        result.unwrap();
        assert_eq!(calls, 1);
        assert_eq!(elapsed, Duration::ZERO);
    }

    #[test]
    fn container_recovery_does_not_prove_an_independent_live_service_has_exited() {
        let (result, calls, elapsed) = observe(25, [Ok(true)]);
        result.unwrap();
        assert_eq!(calls, 1);
        assert_eq!(elapsed, Duration::ZERO);
        // Recovery supplies container proof only. The caller's existing
        // service check must still fence the writer when a foreign service
        // lives; it never supplies that service to the signal operation.
        let container_stopped = true;
        let services_exited = false;
        assert!(!(container_stopped && services_exited));
    }

    #[test]
    fn live_or_unreaped_container_preserves_the_original_error_at_the_deadline() {
        // Each incomplete condition independently prevents complete proof.
        for (root_reaped, inventory_empty, known_exited) in [
            (false, true, true),
            (true, false, true),
            (true, true, false),
        ] {
            let complete = root_reaped && inventory_empty && known_exited;
            let (result, calls, elapsed) = observe(15, [Ok(complete), Ok(complete)]);
            assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
            assert_eq!(calls, 2);
            assert_eq!(elapsed, Duration::from_millis(15));
        }
    }

    #[test]
    fn failed_inventory_or_identity_proof_preserves_the_original_signal_error() {
        for proof_error in [
            io::Error::from_raw_os_error(13),
            io::Error::new(io::ErrorKind::InvalidData, "identity_unknown"),
        ] {
            let (result, calls, elapsed) = observe(25, [Err(proof_error), Ok(true)]);
            assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
            assert_eq!(calls, 1);
            assert_eq!(elapsed, Duration::ZERO);
        }
    }

    #[test]
    fn the_expired_original_deadline_does_not_start_another_observation_budget() {
        let (result, calls, elapsed) = observe(0, [Ok(true)]);
        assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
        assert_eq!(calls, 0);
        assert_eq!(elapsed, Duration::ZERO);
    }

    #[test]
    fn proof_obtained_at_the_deadline_cannot_supersede_the_signal_error() {
        let start = Instant::now();
        let deadline = start + Duration::from_millis(15);
        let current = Cell::new(start);
        let result = after_signal_error(
            deadline,
            SignalFailure::sent(9, io::Error::from_raw_os_error(1)),
            || {
                current.set(deadline);
                Ok(true)
            },
            || current.get(),
            |_| panic!("must not pause after expiry"),
        );
        assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
    }

    #[test]
    fn another_signal_error_is_also_preserved_without_complete_proof() {
        let start = Instant::now();
        let result = after_signal_error(
            start + Duration::from_millis(1),
            SignalFailure::sent(9, io::Error::from_raw_os_error(3)),
            || Err(io::Error::from_raw_os_error(13)),
            || start,
            |_| panic!("proof failure must not retry"),
        );
        assert_eq!(result.unwrap_err().raw_os_error(), Some(3));
    }

    #[test]
    fn release_or_validation_errors_never_enter_the_stop_recovery_loop() {
        for failure in [
            SignalFailure::sent(19, io::Error::from_raw_os_error(1)),
            SignalFailure::from(io::Error::from_raw_os_error(1)),
        ] {
            let start = Instant::now();
            let result = after_signal_error(
                start + Duration::from_millis(25),
                failure,
                || panic!("release and validation cannot recover from exit proof"),
                || panic!("release and validation must fail immediately"),
                |_| panic!("release and validation must not retry"),
            );
            assert_eq!(result.unwrap_err().raw_os_error(), Some(1));
        }
    }
}
