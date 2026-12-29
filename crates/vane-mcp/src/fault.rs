use std::io;

#[derive(Debug)]
struct PrimitiveFault(&'static str);
impl std::fmt::Display for PrimitiveFault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for PrimitiveFault {}
pub fn invalid(code: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, PrimitiveFault(code))
}
pub fn error_code(error: &io::Error) -> &'static str {
    if let Some(fault) = error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<PrimitiveFault>())
    {
        return fault.0;
    }
    match error.kind() {
        io::ErrorKind::PermissionDenied => "permission_denied",
        io::ErrorKind::NotFound => "path_not_found",
        io::ErrorKind::AlreadyExists => "already_exists",
        io::ErrorKind::Unsupported => "platform_not_supported",
        _ => "io_error",
    }
}
