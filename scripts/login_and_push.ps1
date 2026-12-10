param(
    [string]$UserName = "chaliu3",
    [string]$Branch = "main"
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
    throw "未找到 git.exe。"
}

$GitExe = Resolve-Git

Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host " 绑定 GitHub 推送凭据并首次推送到 english-daily" -ForegroundColor Cyan
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "请在浏览器打开：https://github.com/settings/tokens?type=beta"
Write-Host "创建一个 Token（仅勾选 english-daily 仓库，Repository permissions -> Contents 选 Read and write）"
Write-Host ""

$secToken = Read-Host "请粘贴您的 GitHub Token（输入时不会回显，直接右键粘贴后回车）" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secToken)
try {
    $plainToken = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

if ([string]::IsNullOrWhiteSpace($plainToken)) {
    throw "Token 不能为空。"
}

# Ensure credential helper is wincred (or manager if present)
$hasGcm = & $GitExe credential-manager --version 2>$null
if ($LASTEXITCODE -eq 0) {
    & $GitExe config credential.helper manager
    $credInput = "protocol=https`nhost=github.com`nusername=$UserName`npassword=$plainToken`n`n"
    $credInput | & $GitExe credential approve
} else {
    & $GitExe config credential.helper wincred
    $credInput = "protocol=https`nhost=github.com`nusername=$UserName`npassword=$plainToken`n`n"
    $credInput | & $GitExe credential-wincred store
}

Write-Host "`n凭据已安全保存至 Windows 凭据管理器，正在推送到 GitHub..." -ForegroundColor Green
& $GitExe push -u origin $Branch

Write-Host "`n推送成功！" -ForegroundColor Green
Write-Host "最后一步：打开 https://github.com/$UserName/english-daily/settings/pages" -ForegroundColor Yellow
Write-Host "  1. Source 选择 Deploy from a branch"
Write-Host "  2. Branch 选择 $Branch ，文件夹选择 /docs ，点击 Save"
Write-Host "  3. 等待约 1 分钟，手机即可固定收藏访问：https://$UserName.github.io/english-daily/" -ForegroundColor Cyan
