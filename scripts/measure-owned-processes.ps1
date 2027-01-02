param([Parameter(Mandatory=$true)][string]$RootPids)
$ErrorActionPreference = 'Stop'
$taskWatch = [Diagnostics.Stopwatch]::StartNew()
$taskRoots = @($RootPids.Split(',') | ForEach-Object { [int]$_ } | Select-Object -Unique)
if (!$taskRoots.Count -or @($taskRoots | Where-Object { $_ -le 0 }).Count) { throw 'INVALID_ROOTS' }
$taskRows = @{}
$taskMissing = @()
$taskFrontier = $taskRoots
$taskComplete = $true
try {
    $taskFilter = ($taskRoots | ForEach-Object { "ProcessId = $_" }) -join ' OR '
    foreach ($taskRow in @(Get-CimInstance Win32_Process -Filter $taskFilter)) { $taskRows[[int]$taskRow.ProcessId] = $taskRow }
    foreach ($taskRoot in $taskRoots) { if (!$taskRows.ContainsKey($taskRoot)) { $taskMissing += $taskRoot; $taskComplete = $false } }
    for ($taskDepth = 0; $taskFrontier.Count -gt 0 -and $taskDepth -lt 16; $taskDepth++) {
        if ($taskWatch.ElapsedMilliseconds -ge 2000) { $taskComplete = $false; break }
        $taskFilter = ($taskFrontier | ForEach-Object { "ParentProcessId = $_" }) -join ' OR '
        $taskFrontier = @()
        foreach ($taskRow in @(Get-CimInstance Win32_Process -Filter $taskFilter)) {
            $taskPid = [int]$taskRow.ProcessId
            if ($taskPid -eq $PID) { continue } # exclude the measurement observer itself
            if (!$taskRows.ContainsKey($taskPid)) { $taskRows[$taskPid] = $taskRow; $taskFrontier += $taskPid }
        }
    }
    if ($taskFrontier.Count) { $taskComplete = $false }
} catch { $taskComplete = $false }
$taskObservations = @()
foreach ($taskRow in $taskRows.Values) {
    $taskPrivate = $null; $taskResident = $null; $taskCpu = $null
    try {
        $taskProcess = Get-Process -Id ([int]$taskRow.ProcessId) -ErrorAction Stop
        # Bind Get-Process metrics to the CIM birth identity before recording.
        if ([Math]::Abs(($taskProcess.StartTime.ToUniversalTime() - $taskRow.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 1) { throw 'BIRTH_MISMATCH' }
        $taskPrivate = [double]$taskProcess.PrivateMemorySize64
        $taskResident = [double]$taskProcess.WorkingSet64
        $taskCpu = ([double]$taskRow.KernelModeTime + [double]$taskRow.UserModeTime) / 10000
    } catch { $taskComplete = $false }
    $taskObservations += @{ pid=[int]$taskRow.ProcessId; parentPid=[int]$taskRow.ParentProcessId; birth=$taskRow.CreationDate.ToUniversalTime().ToString('o'); name=$taskRow.Name; cpuMs=$taskCpu; privateBytes=$taskPrivate; residentBytes=$taskResident }
}
@{ rows=$taskObservations; complete=$taskComplete; missing=$taskMissing; durationMs=$taskWatch.Elapsed.TotalMilliseconds; semantics='Windows private commit bytes; resident working set bytes; lifetime kernel+user CPU ms. Shared resident pages may appear in multiple processes.' } | ConvertTo-Json -Depth 6 -Compress
