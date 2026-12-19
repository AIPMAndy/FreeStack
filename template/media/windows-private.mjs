import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

// Windows PowerShell 5.1 uses .NET Framework, whose Create overloads take a
// security descriptor at creation. Do not grant inherited access then revoke
// it. Only the fixed program goes on the command line. Data travels by pipe.
const program = `
$ErrorActionPreference = 'Stop'
$request = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8).ReadToEnd() | ConvertFrom-Json
$path = $request.path
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
function New-PrivateAcl($acl) {
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
  return $acl
}
function Assert-PrivateAcl($acl) {
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $user -or !$acl.AreAccessRulesProtected) { throw 'owner' }
  $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if (!$rules.Count) { throw 'empty ACL' }
  foreach ($rule in $rules) {
    if ($rule.IdentityReference -ne $user -or $rule.AccessControlType -ne 'Allow') { throw 'non-private ACL' }
  }
}
function Assert-OrdinaryPath {
  $current = $path
  while ($current) {
    if ([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse point' }
    $current = [IO.Path]::GetDirectoryName($current)
  }
}
if ($request.operation -eq 'directory') {
  $dir = [IO.DirectoryInfo]::new($path)
  if (!$dir.Exists -and $request.create) {
    $dir.Create((New-PrivateAcl ([Security.AccessControl.DirectorySecurity]::new())))
  }
  Assert-OrdinaryPath
  Assert-PrivateAcl ($dir.GetAccessControl())
} elseif ($request.operation -eq 'write') {
  $acl = New-PrivateAcl ([Security.AccessControl.FileSecurity]::new())
  $file = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl,
    [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
  try {
    Assert-OrdinaryPath
    Assert-PrivateAcl ($file.GetAccessControl())
    $bytes = [Convert]::FromBase64String($request.data)
    $file.Write($bytes, 0, $bytes.Length)
  } catch {
    $file.Dispose()
    [IO.File]::Delete($path)
    throw
  } finally { $file.Dispose() }
} elseif ($request.operation -eq 'read') {
  Assert-OrdinaryPath
  $file = [IO.File]::Open($path, 'Open', 'Read', 'Read')
  try {
    Assert-PrivateAcl ($file.GetAccessControl())
    if (!$file.CanSeek -or $file.Length -gt 16384) { throw 'file size' }
    $bytes = [IO.BinaryReader]::new($file).ReadBytes(16385)
    if ($bytes.Length -ne $file.Length) { throw 'short read' }
    [Console]::Write([Convert]::ToBase64String($bytes))
  } finally { $file.Dispose() }
} else { throw 'unknown operation' }
[Console]::Write('OK')
`

export function windowsPrivate(operation, path, options = {}) {
  const failure = 'Owner setup requires Windows PowerShell 5.1 and a private ACL with inheritance disabled, owned by and accessible only to your Windows user. Check for links and junctions.'
  const system = process.env.SystemRoot
  if (!system || path.slice(2).includes(':')) throw new Error(failure)
  const result = spawnSync(join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', program], {
      input: JSON.stringify({ operation, path, ...options }), encoding: 'utf8', windowsHide: true, timeout: 15_000,
    })
  if (result.error || result.status !== 0 || !result.stdout.endsWith('OK')) throw new Error(failure)
  return Buffer.from(result.stdout.slice(0, -2), 'base64')
}
