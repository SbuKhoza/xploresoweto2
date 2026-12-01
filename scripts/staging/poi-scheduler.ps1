#Requires -Version 5.1
<#
.SYNOPSIS
  Manages the Person of Interest housekeeping Cloud Scheduler job for the STAGING project only.
.DESCRIPTION
  The staging project id is a literal below; there is no parameter to change it. Every action is READ-ONLY unless -Apply is given, and the job and the
  function URL are resolved from the deployed project (nothing is stored). See docs/poi/SCHEDULER.md.
    plan                    show what apply would do
    apply                   create/update the job and the invoker binding (idempotent: running it twice changes nothing)
    verify                  read-only: job, IAM (service, inherited project policy), invoker check, unauthenticated probes, TTL policies, Storage rules agent role
    pause | remove          rollback of the job only
    delete-legacy-function  one-time migration step: deletes the OLD Firebase-managed scheduled poiSweep so the HTTP version can be deployed (typed confirmation)
.EXAMPLE
  .\scripts\staging\poi-scheduler.ps1 -Action plan
  .\scripts\staging\poi-scheduler.ps1 -Action apply -Apply
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [ValidateSet('plan', 'apply', 'verify', 'pause', 'remove', 'delete-legacy-function')] [string]$Action,
  [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Project = 'xploresoweto-staging'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Repo
foreach ($tool in 'node', 'gcloud') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Write-Host "BLOCKED: $tool is not installed or not on PATH" -ForegroundColor Red; exit 1 } }
if ($Action -eq 'delete-legacy-function') {
  Write-Host "This DELETES the existing poiSweep function in $Project (africa-south1). Cleanup pauses until the HTTP version is deployed and 'apply' is run." -ForegroundColor Yellow
  if (-not $Apply) { Write-Host 'DRY RUN: add -Apply to execute.'; exit 0 }
  $typed = Read-Host "Type the project id ($Project) to continue"
  if ($typed -cne $Project) { Write-Host 'BLOCKED: confirmation did not match; nothing was deleted' -ForegroundColor Red; exit 1 }
  & firebase functions:delete poiSweep --region africa-south1 --project $Project
  exit $LASTEXITCODE
}
$args2 = @('scripts/staging/poi-scheduler.js', $Action, '--project', $Project)
if ($Apply) { $args2 += '--apply' }
& node @args2
exit $LASTEXITCODE
