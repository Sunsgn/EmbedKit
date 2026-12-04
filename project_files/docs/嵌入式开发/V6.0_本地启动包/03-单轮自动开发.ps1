#requires -version 5.1
$ErrorActionPreference = 'Stop'
$ExpectedHostName = 'ZJZL-20240201AB'
$ExpectedRoot = 'D:\python\EmbedKit\docs\嵌入式开发\V6.0_本地启动包'
$ActualHostName = [System.Net.Dns]::GetHostName()
if ($ActualHostName -ine $ExpectedHostName) {
    throw "主机名不匹配：当前 $ActualHostName，预期 $ExpectedHostName。已停止，防止误操作其它电脑。"
}
$ResolvedRoot = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
$ResolvedExpected = [System.IO.Path]::GetFullPath($ExpectedRoot).TrimEnd('\')
if ($ResolvedRoot -ine $ResolvedExpected) {
    throw "目录不匹配：当前 $ResolvedRoot，预期 $ResolvedExpected。请将 ZIP 解压到指定 D 盘目录。"
}
if (-not (Get-Command 'codex' -ErrorAction SilentlyContinue)) {
    throw "未检测到 Codex CLI。请先运行 Get-Command codex 验证安装及 PATH。"
}
& (Join-Path $PSScriptRoot '04-核对输入完整性.ps1')
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw '输入校验失败。' }
Set-Location -LiteralPath $PSScriptRoot

$PromptFile = Join-Path $PSScriptRoot '05-Codex首次启动指令.md'
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'out\HANDOFF.md')) {
    $PromptFile = Join-Path $PSScriptRoot '06-Codex续跑指令.md'
}
$Prompt = Get-Content -LiteralPath $PromptFile -Raw -Encoding UTF8
Write-Host '[V6.0] 单轮受限工作区自动执行，禁止跳过审批或扩大访问权限。' -ForegroundColor Cyan
& codex exec --sandbox workspace-write $Prompt
if ($LASTEXITCODE -ne 0) { throw "codex exec 失败，退出码：$LASTEXITCODE。可先运行 codex exec --help 检查版本。" }
