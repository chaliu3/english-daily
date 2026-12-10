param(
    [Parameter(Mandatory=$true)]
    [string]$RepoUrl,
    [string]$Branch = "main",
    [string]$UserName = "",
    [string]$UserEmail = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

function Resolve-Git {
    $cmd = Get-Command git -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $paths = @(
        "C:\Program Files\Git\cmd\git.exe",
        "C:\Program Files\Git\bin\git.exe",
        "C:\Program Files (x86)\Git\cmd\git.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\git.exe"
    )
    $minGit = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "git.exe" -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -like "*\cmd\git.exe" } | Select-Object -First 1
    if ($minGit) { $paths += $minGit.FullName }
    foreach ($p in $paths) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

$GitExe = Resolve-Git
if (-not $GitExe) {
    Write-Host "未检测到 Git，正在尝试通过 winget 安装 Git..." -ForegroundColor Yellow
    winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
    $GitExe = Resolve-Git
    if (-not $GitExe) {
        throw "Git 安装后仍未找到可执行文件，请手动重启终端或安装 Git for Windows。"
    }
}

Write-Host "使用 Git: $GitExe" -ForegroundColor Green

if (-not (Test-Path ".git")) {
    & $GitExe init -b $Branch
} else {
    & $GitExe branch -M $Branch
}

if ($UserName) { & $GitExe config user.name $UserName }
if ($UserEmail) { & $GitExe config user.email $UserEmail }

$existingName = & $GitExe config user.name 2>$null
$existingEmail = & $GitExe config user.email 2>$null
if (-not $existingName) { & $GitExe config user.name "EnglishDailyUser" }
if (-not $existingEmail) { & $GitExe config user.email "english-daily@users.noreply.github.com" }

$hasGcm = & $GitExe credential-manager --version 2>$null
if ($LASTEXITCODE -eq 0) {
    & $GitExe config credential.helper manager
} else {
    & $GitExe config credential.helper wincred
}

$hasOrigin = & $GitExe remote 2>$null | Where-Object { $_ -eq "origin" }
if ($hasOrigin) {
    & $GitExe remote set-url origin $RepoUrl
} else {
    & $GitExe remote add origin $RepoUrl
}

# Update config.json git_branch and git_auto_push
$cfgPath = Join-Path $ProjectRoot "config.json"
$cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
$cfg.git_auto_push = $true
$cfg.git_branch = $Branch
$cfg | ConvertTo-Json -Depth 5 | Set-Content $cfgPath -Encoding UTF8

& $GitExe add -A
$status = & $GitExe status --porcelain
if ($status) {
    & $GitExe commit -m "feat: initialize 30-day English daily training system"
}

Write-Host "正在推送到远程仓库 $RepoUrl ($Branch)..." -ForegroundColor Cyan
Write-Host "如果首次推送弹出 GitHub 登录窗口，请按提示完成浏览器授权登录。" -ForegroundColor Yellow
& $GitExe push -u origin $Branch

Write-Host "`n推送完成！请在 GitHub 仓库页面的 Settings -> Pages 中配置：" -ForegroundColor Green
Write-Host "  Source: Deploy from a branch"
Write-Host "  Branch: $Branch  /  Folder: /docs"
