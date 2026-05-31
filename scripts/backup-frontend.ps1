# Backup frontend to GitHub. Run from project root:
#   .\scripts\backup-frontend.ps1
#   .\scripts\backup-frontend.ps1 -Push
# First-time: create a repo on GitHub, then:
#   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git

param([switch]$Push)
$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
Set-Location $ProjectRoot

$frontendFiles = @(
    "login.html",
    "student.html",
    "teacher-dashboard.html",
    "teacher-view.html",
    "agreement.html",
    "styles.css",
    "assets"
)

$branch = "main"
$remote = "origin"

if (-not (Test-Path ".git")) {
    Write-Host "Initializing git repo..."
    git init
    git branch -M $branch
}

foreach ($f in $frontendFiles) {
    if (Test-Path $f) {
        git add $f
        Write-Host "  + $f"
    }
}
git status --short

$msg = "Backup frontend " + (Get-Date -Format "yyyy-MM-dd HH:mm")
git commit -m $msg 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
    Write-Host "Committed: $msg"
} else {
    Write-Host "Nothing to commit (no changes) or commit failed."
}

if ($Push) {
    git push -u $remote $branch 2>&1
    if ($LASTEXITCODE -eq 0) { Write-Host "Pushed to $remote/$branch" } else { Write-Host "Push failed. Add remote with: git remote add origin <your-repo-url>" }
}

Write-Host "Done. To push later: git push $remote $branch"
