use crate::platform;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, TryLockError};
use std::io::{self, Read};
use std::path::PathBuf;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LockKind {
    DataDir,
    Target,
}
#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LockMode {
    Exclusive,
    Shared,
}
#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Acquire {
    pub operation_id: String,
    pub owner_incarnation: String,
    pub deadline: u64,
    pub kind: LockKind,
    pub mode: LockMode,
    pub path: PathBuf,
}
#[derive(Serialize, Deserialize)]
struct Binding {
    physical_identity: String,
    canonical_path: String,
}
pub struct HeldLock {
    pub request: Acquire,
    pub canonical: PathBuf,
    pub physical: String,
    pub lock_path: PathBuf,
    physical_path: PathBuf,
    logical: File,
    physical_lock: File,
}
pub enum Attempt {
    Busy,
    Held(Box<HeldLock>),
}
fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn fault(code: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, code)
}
fn lock(file: &File, mode: &LockMode) -> io::Result<bool> {
    match if *mode == LockMode::Shared {
        file.try_lock_shared()
    } else {
        file.try_lock()
    } {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(TryLockError::Error(error)) => Err(error),
    }
}
pub fn acquire(request: &Acquire) -> io::Result<Attempt> {
    if !request.path.is_absolute() {
        return Err(fault("absolute_path_required"));
    }
    if request.kind == LockKind::DataDir && request.mode != LockMode::Exclusive {
        return Err(fault("data_dir_exclusive_required"));
    }
    let canonical = fs::canonicalize(&request.path)?;
    if request.kind == LockKind::DataDir && !canonical.is_dir() {
        return Err(fault("data_dir_required"));
    }
    let physical = platform::physical_identity(&canonical)?;
    let native = canonical
        .to_str()
        .ok_or_else(|| fault("non_unicode_path"))?;
    let normalized: String = native.nfc().collect();
    // Preserve native spelling; conservative case folding only forms a Windows logical key.
    #[cfg(windows)]
    let normalized = normalized.to_lowercase();
    let root = platform::control_root()?;
    fs::create_dir_all(&root)?;
    let lock_path = root.join(format!("logical-{}.lock", digest(&normalized)));
    let mut logical = platform::open_lock(&lock_path)?;
    if !lock(&logical, &LockMode::Exclusive)? {
        return Ok(Attempt::Busy);
    }
    let physical_path = root.join(format!("physical-{}.lock", digest(&physical)));
    let physical_lock = platform::open_lock(&physical_path)?;
    if !lock(&physical_lock, &request.mode)? {
        return Ok(Attempt::Busy);
    }
    if logical.metadata()?.len() > 16_384 {
        return Err(fault("invalid_lock_binding"));
    }
    let mut previous = String::new();
    logical.read_to_string(&mut previous)?;
    if !previous.is_empty() {
        let binding: Binding =
            serde_json::from_str(&previous).map_err(|_| fault("invalid_lock_binding"))?;
        if binding.physical_identity != physical {
            return Err(fault("alias_collision"));
        }
    } else {
        let binding = Binding {
            physical_identity: physical.clone(),
            canonical_path: native.to_owned(),
        };
        serde_json::to_writer(&mut logical, &binding).map_err(|_| fault("binding_write_failed"))?;
        logical.sync_all()?;
    }
    // Revalidate after acquiring both locks: an alias/path replacement must not gain access.
    if platform::physical_identity(&request.path)? != physical {
        return Err(fault("path_replaced"));
    }
    logical.unlock()?;
    Ok(Attempt::Held(Box::new(HeldLock {
        request: request.clone(),
        canonical,
        physical,
        lock_path,
        physical_path,
        logical,
        physical_lock,
    })))
}
impl HeldLock {
    pub fn validate(&self) -> io::Result<()> {
        if platform::physical_identity(&self.request.path)? != self.physical {
            return Err(fault("path_replaced"));
        }
        if platform::physical_identity(&self.lock_path)?
            != platform::physical_identity_from_file(&self.logical)?
        {
            return Err(fault("lock_replaced"));
        }
        if platform::physical_identity(&self.physical_path)?
            != platform::physical_identity_from_file(&self.physical_lock)?
        {
            return Err(fault("lock_replaced"));
        }
        Ok(())
    }
    pub fn release(&self) -> io::Result<()> {
        self.physical_lock.unlock()
    }
}
