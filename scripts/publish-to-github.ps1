param(
  [Parameter(Mandatory = $true)]
  [string]$RepoUrl,

  [string]$Tag = ""
)

$ErrorActionPreference = "Stop"

Write-Host "Running public safety checks..." -ForegroundColor Cyan
node scripts/check-public-safety.mjs
if ($LASTEXITCODE -ne 0) {
  throw "Safety check failed. Fix violations before pushing."
}

$worktree = Join-Path $PSScriptRoot "..\.worktrees\public"
if (-not (Test-Path $worktree)) {
  throw "Public worktree not found at $worktree. Run: git worktree add .worktrees/public main"
}

$branch = (git -C $worktree branch --show-current).Trim()
if ($branch -ne "main") {
  throw "Refusing to push: expected worktree on 'main', found '$branch'. NEVER push 'personal' to origin."
}

$existingRemote = git -C $worktree remote get-url origin 2>$null
if ($LASTEXITCODE -eq 0 -and $existingRemote) {
  git -C $worktree remote set-url origin $RepoUrl
} else {
  git -C $worktree remote add origin $RepoUrl
}

Write-Host "Pushing ONLY 'main' to $RepoUrl..." -ForegroundColor Cyan
git -C $worktree push -u origin main
if ($LASTEXITCODE -ne 0) { throw "Failed to push main." }

if ($Tag) {
  if ($Tag -notmatch '^v\d+\.\d+\.\d+') {
    throw "Tag must look like v1.0.0"
  }
  $tagExists = git -C $worktree tag -l $Tag
  if (-not $tagExists) {
    git -C $worktree tag -a $Tag -m "YARG Party Mode $Tag"
  }
  Write-Host "Pushing release tag $Tag..." -ForegroundColor Cyan
  git -C $worktree push origin $Tag
  if ($LASTEXITCODE -ne 0) { throw "Failed to push tag $Tag." }
}

Write-Host ""
Write-Host "Done! Two quick GitHub repo settings to enable:" -ForegroundColor Green
Write-Host "  1. Settings -> Pages -> Source: GitHub Actions"
Write-Host "  2. Settings -> Secrets and variables -> Actions -> VIRUSTOTAL_API_KEY (optional, for automatic VT uploads)"
