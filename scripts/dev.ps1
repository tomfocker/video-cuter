param(
    [int]$Port = 5173,
    [string]$Bind = '127.0.0.1',
    [string]$OpenTtsUrl = 'http://127.0.0.1:8765'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "Video Cuter 本地开发服务（含审片模式与 OpenTTS 同源代理）" -ForegroundColor Cyan
Write-Host "  纯净剪辑 + 审片工作台: http://${Bind}:${Port}/" -ForegroundColor Green
Write-Host "  自动启用 OpenTTS 插件: http://${Bind}:${Port}/?plugins=speech" -ForegroundColor Yellow
if ($OpenTtsUrl) {
    Write-Host "  OpenTTS 同源代理:      /api/opentts -> ${OpenTtsUrl}" -ForegroundColor DarkGray
}
Write-Host "  按 Ctrl+C 停止服务" -ForegroundColor DarkGray

Push-Location $RepoRoot
try {
    if ($OpenTtsUrl) {
        node scripts/dev-server.mjs --host $Bind --port $Port --opentts $OpenTtsUrl
    } else {
        node scripts/dev-server.mjs --host $Bind --port $Port --no-opentts
    }
} finally {
    Pop-Location
}
