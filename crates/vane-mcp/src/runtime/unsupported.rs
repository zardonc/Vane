use super::{ProcessIdentity, Start};
use std::io;
fn unsupported() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "runtime_platform_not_supported")
}
pub fn identity(_: u32) -> io::Result<ProcessIdentity> {
    Err(unsupported())
}
pub fn has_exited(_: &ProcessIdentity) -> io::Result<bool> {
    Err(unsupported())
}
pub fn observe(_: &ProcessIdentity) -> io::Result<super::ProcessObservation> {
    Err(unsupported())
}
pub struct Owned;
impl Owned {
    pub fn launch(_: &Start) -> io::Result<Self> {
        Err(unsupported())
    }
    pub fn identity(&self) -> io::Result<ProcessIdentity> {
        Err(unsupported())
    }
    pub fn exit_code(&self) -> io::Result<Option<u32>> {
        Err(unsupported())
    }
    pub fn container(&self) -> String {
        String::new()
    }
    pub fn release(&mut self) -> io::Result<()> {
        Err(unsupported())
    }
    pub fn members(&self) -> io::Result<Vec<ProcessIdentity>> {
        Err(unsupported())
    }
    pub fn graceful(&self) -> io::Result<()> {
        Err(unsupported())
    }
    pub fn terminate(&self) -> io::Result<()> {
        Err(unsupported())
    }
    pub fn stopped(&self) -> io::Result<bool> {
        Err(unsupported())
    }
}
