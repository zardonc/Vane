import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { privateDirectory, writePrivate } from './private-files.js';

describe.skipIf(process.platform !== 'win32')('Windows private credential directory', () => {
  it('creates a private directory and keeps repeated credential publication private', async () => {
    const directory = resolve('target', `private-acl-${randomUUID()}`);
    try {
      await privateDirectory(directory);
      writePrivate(directory, 'credential.json', { fixture: 'first' });
      await privateDirectory(directory);
      writePrivate(directory, 'credential.json', { fixture: 'replacement' });
      const result = execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference="Stop"; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; foreach ($p in @($env:VANE_TEST_DIRECTORY,(Join-Path $env:VANE_TEST_DIRECTORY "credential.json"))) { $a=Get-Acl -LiteralPath $p; $rules=$a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); if (!@($rules | Where-Object { $_.AccessControlType -eq "Allow" -and $_.IdentityReference.Value -eq $sid }).Count -or @($rules | Where-Object { $_.AccessControlType -eq "Allow" -and $_.IdentityReference.Value -ne $sid }).Count) { throw "nonprivate" } }; "private"'],
      { windowsHide: true, timeout: 3000, env: { ...process.env, VANE_TEST_DIRECTORY: directory }, encoding: 'utf8' });
      expect(result.trim()).toBe('private');
      expect(JSON.parse(readFileSync(join(directory, 'credential.json'), 'utf8'))).toEqual({ fixture: 'replacement' });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('removes foreign explicit grants while preserving credentials and deny rules', async () => {
    const directory = resolve('target', `private-acl-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
    try {
      writePrivate(directory, 'existing.json', { fixture: 'preserved' });
      execFileSync('icacls.exe', [directory, '/grant', '*S-1-1-0:(OI)(CI)R', '/deny', '*S-1-5-32-546:D'], { windowsHide: true, timeout: 3000 });
      await privateDirectory(directory);
      writePrivate(directory, 'published.json', { fixture: 'private' });
      const result = execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference="Stop"; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $a=Get-Acl -LiteralPath $env:VANE_TEST_DIRECTORY; $rules=$a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); if (!$a.AreAccessRulesProtected) { throw "inherited directory" }; if (@($rules | Where-Object { $_.AccessControlType -eq "Allow" -and $_.IdentityReference.Value -ne $sid }).Count) { throw "foreign grant" }; if (!@($rules | Where-Object { $_.AccessControlType -eq "Deny" -and $_.IdentityReference.Value -eq "S-1-5-32-546" }).Count) { throw "lost deny" }; foreach ($name in @("existing.json","published.json")) { $f=Get-Acl -LiteralPath (Join-Path $env:VANE_TEST_DIRECTORY $name); if (@($f.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq "Allow" -and $_.IdentityReference.Value -ne $sid }).Count) { throw "foreign file grant" } }; "private"'],
      { windowsHide: true, timeout: 3000, env: { ...process.env, VANE_TEST_DIRECTORY: directory }, encoding: 'utf8' });
      expect(result.trim()).toBe('private');
      expect(JSON.parse(readFileSync(join(directory, 'existing.json'), 'utf8'))).toEqual({ fixture: 'preserved' });
      expect(JSON.parse(readFileSync(join(directory, 'published.json'), 'utf8'))).toEqual({ fixture: 'private' });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
