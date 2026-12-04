#requires -version 5.1
$ErrorActionPreference = 'Stop'
$Base = $PSScriptRoot
$Manifest = Join-Path $Base 'SHA256-文件清单.txt'
if (-not (Test-Path -LiteralPath $Manifest -PathType Leaf)) { throw '缺失 SHA256 清单。' }
$lines = Get-Content -LiteralPath $Manifest -Encoding UTF8
$checked=0
foreach ($line in $lines) {
    if (-not $line.Trim() -or $line.StartsWith('#')) { continue }
    if ($line -notmatch '^([0-9a-fA-F]{64})  (.+)$') { throw "无效清单行：$line" }
    $expected = $matches[1].ToLowerInvariant()
    $relative = $matches[2]
    if ([System.IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)') {
        throw "危险的清单路径：$relative"
    }
    $path = Join-Path $Base ($relative -replace '/', '\')
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "缺失输入文件：$relative" }
    $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "哈希不匹配：$relative" }
    $checked++
}
if ($checked -lt 10) { throw "清单文件数量异常：$checked" }
Write-Host ("[PASS] 输入文件 SHA256 验证成功，共 {0} 个文件。" -f $checked) -ForegroundColor Green
