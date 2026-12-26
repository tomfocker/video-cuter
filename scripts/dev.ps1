param(
    [int]$Port = 4173,
    [string]$Bind = '127.0.0.1'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "Video Cuter 本地静态开发服务" -ForegroundColor Cyan
Write-Host "  纯净工作台: http://${Bind}:${Port}/" -ForegroundColor Green
Write-Host "  带外部语音插件: http://${Bind}:${Port}/?plugins=speech" -ForegroundColor DarkGray
Write-Host "  按 Ctrl+C 停止服务" -ForegroundColor DarkGray

Push-Location $RepoRoot
try {
    python -m http.server $Port --bind $Bind
} finally {
    Pop-Location
}
