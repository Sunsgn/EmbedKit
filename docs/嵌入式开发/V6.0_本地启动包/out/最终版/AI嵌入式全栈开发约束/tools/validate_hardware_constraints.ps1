[CmdletBinding()]
param(
    [Parameter()]
    [string]$ConstraintRoot = '',

    [Parameter()]
    [string[]]$ForbiddenToken = @(),

    [Parameter()]
    [string]$ProjectRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ConstraintRoot)) {
    $ConstraintRoot = Split-Path -Parent $PSScriptRoot
}

$python = Get-Command python -ErrorAction SilentlyContinue
if ($null -eq $python) {
    throw 'Python 3.10 or later is required. Run the cross-platform validator after installing Python.'
}

$script = Join-Path $PSScriptRoot 'validate_hardware_constraints.py'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) {
    throw "Canonical hardware validator is missing: $script"
}

$arguments = @($script, '--root', $ConstraintRoot)
foreach ($token in $ForbiddenToken) {
    if (-not [string]::IsNullOrWhiteSpace($token)) {
        $arguments += @('--forbidden-token', $token)
    }
}
if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $arguments += @('--project-root', $ProjectRoot)
}

& $python.Source @arguments
exit $LASTEXITCODE
