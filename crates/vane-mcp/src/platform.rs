use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

#[cfg(windows)]
pub fn physical_identity(path: &Path) -> io::Result<String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    physical_identity_from_file(&file)
}
#[cfg(windows)]
pub fn physical_identity_from_file(file: &File) -> io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The handle stays open for the call and info points to initialized writable storage.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle().cast(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(format!(
        "{}-{}-{}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

#[cfg(unix)]
pub fn physical_identity(path: &Path) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = path.metadata()?;
    Ok(format!("{}-{}", metadata.dev(), metadata.ino()))
}
#[cfg(unix)]
pub fn physical_identity_from_file(file: &File) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok(format!("{}-{}", metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
pub fn open_lock(path: &Path) -> io::Result<File> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
    // Deny delete-sharing so a held lock cannot be replaced on Windows.
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(3)
        .open(path)?;
    // Clear inheritance explicitly; no Agent process is launched by this binary.
    if unsafe { SetHandleInformation(file.as_raw_handle().cast(), HANDLE_FLAG_INHERIT, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(file)
}

#[cfg(unix)]
pub fn open_lock(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    // Rust opens descriptors close-on-exec. Private permissions limit unrelated users.
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)
}

pub fn control_root() -> io::Result<std::path::PathBuf> {
    #[cfg(windows)]
    let root = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .map(|root| root.join("Vane").join("locks-v1"));
    #[cfg(target_os = "macos")]
    let root = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .map(|root| root.join("Library/Application Support/Vane/locks-v1"));
    #[cfg(not(any(windows, target_os = "macos")))]
    let root: Option<std::path::PathBuf> = None;
    let root =
        root.ok_or_else(|| io::Error::new(io::ErrorKind::Unsupported, "platform_not_supported"))?;
    if !root.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "absolute_control_root_required",
        ));
    }
    Ok(root)
}
