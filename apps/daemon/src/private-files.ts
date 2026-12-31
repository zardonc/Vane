import { execFile } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execute = promisify(execFile);
/** Refuse unsafe links and restrict the entire credential directory before writing. */
export async function privateDirectory(path: string): Promise<void> {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('INVALID_DATA_DIR');
  if (process.platform === 'win32') {
    const identity = await execute('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 3000 });
    const sid = identity.stdout.match(/S-1-\d+(?:-\d+)+/)?.[0];
    if (!sid) throw new Error('CREDENTIAL_PERMISSIONS');
    await execute('icacls.exe', [path, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], { windowsHide: true, timeout: 3000 });
    const check = await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
      // /grant:r replaces this SID's grants only; explicit grants to other SIDs survive.
      // Remove only foreign Allow rules, retaining the owner and existing Deny rules.
      '$ErrorActionPreference="Stop"; $directory=[System.IO.DirectoryInfo]::new($env:VANE_PRIVATE_PATH); $a=[System.IO.FileSystemAclExtensions]::GetAccessControl($directory,[System.Security.AccessControl.AccessControlSections]::Access); $r=$a.GetAccessRules($true,$false,[System.Security.Principal.SecurityIdentifier]); foreach ($rule in $r) { if ($rule.AccessControlType -eq "Allow" -and $rule.IdentityReference.Value -ne $env:VANE_PRIVATE_SID) { $a.RemoveAccessRuleSpecific($rule) } }; [System.IO.FileSystemAclExtensions]::SetAccessControl($directory,$a); $a=Get-Acl -LiteralPath $env:VANE_PRIVATE_PATH; $r=$a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); if (!$a.AreAccessRulesProtected -or @($r | Where-Object { $_.AccessControlType -eq "Allow" -and $_.IdentityReference.Value -ne $env:VANE_PRIVATE_SID }).Count -gt 0) { exit 1 }'],
    { windowsHide: true, timeout: 3000, env: { ...process.env, VANE_PRIVATE_PATH: path, VANE_PRIVATE_SID: sid } });
    if (check.stderr.trim()) throw new Error('CREDENTIAL_PERMISSIONS');
  } else chmodSync(path, 0o700);
}
export function writePrivate(directory: string, name: string, value: unknown): void {
  const path = join(directory, name), temporary = join(directory, `.${name}-${randomUUID()}`);
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
/** A linked ledger could write outside the locked DataDir. */
export function requireRegularFile(path: string): void {
  let stat;
  try { stat = lstatSync(path); }
  catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('INVALID_DATA_FILE');
}
