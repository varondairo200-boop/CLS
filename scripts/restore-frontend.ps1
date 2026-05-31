# Restore frontend from GitHub. Run from project root when things are messed:
#   .\scripts\restore-frontend.ps1
# Requires: git remote "origin" set and at least one backup pushed.

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
Set-Location $ProjectRoot

$branch = "main"
$remote = "origin"

$frontendPaths = @(
    "login.html",
    "student.html",
    "teacher-dashboard.html",
    "teacher-view.html",
    "agreement.html",
    "styles.css",
    "assets"
)

if (-not (Test-Path ".git")) {
    Write-Host "Not a git repo. Clone your backup repo here first, or run backup-frontend.ps1 once." -ForegroundColor Red
    exit 1
}

Write-Host "Fetching from $remote..."
cmd /c "git fetch $remote $branch 2>nul"
if ($LASTEXITCODE -ne 0) {
    Write-Host "Fetch failed. Is 'origin' set? git remote add origin <your-repo-url>" -ForegroundColor Red
    exit 1
}

$ref = "${remote}/${branch}"
Write-Host "Restoring frontend from $ref..."
foreach ($path in $frontendPaths) {
    cmd /c "git checkout $ref -- $path 2>nul"
    if ($LASTEXITCODE -eq 0) { Write-Host "  restored: $path" } else { Write-Host "  skip (missing): $path" }
}

Write-Host "Frontend restored from GitHub. Restart your server if needed."
