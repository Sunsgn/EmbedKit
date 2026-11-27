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

$errors = [System.Collections.Generic.List[string]]::new()
$passes = [System.Collections.Generic.List[string]]::new()
$utf8Strict = [System.Text.UTF8Encoding]::new($false, $true)

function Add-Pass([string]$Message) {
    $passes.Add($Message)
}

function Add-Failure([string]$Message) {
    $errors.Add($Message)
}

function Read-StrictUtf8([string]$Path) {
    try {
        return $utf8Strict.GetString([System.IO.File]::ReadAllBytes($Path))
    }
    catch {
        Add-Failure "strict UTF-8 decode failed: $Path :: $($_.Exception.Message)"
        return $null
    }
}

function Require-File([string]$RelativePath) {
    $path = Join-Path $ConstraintRoot $RelativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        Add-Failure "required file missing: $RelativePath"
        return $null
    }
    Add-Pass "required file: $RelativePath"
    return $path
}

function Require-Pattern([string]$RelativePath, [string]$Pattern, [string]$Scenario) {
    $path = Join-Path $ConstraintRoot $RelativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        Add-Failure "$Scenario :: file missing: $RelativePath"
        return
    }
    $text = Read-StrictUtf8 $path
    if ($null -eq $text) {
        return
    }
    if ($text -notmatch "(?s)$Pattern") {
        Add-Failure "$Scenario :: expected pattern not found in $RelativePath"
        return
    }
    Add-Pass $Scenario
}

$ConstraintRoot = [System.IO.Path]::GetFullPath($ConstraintRoot)
if (-not (Test-Path -LiteralPath $ConstraintRoot -PathType Container)) {
    throw "Constraint root does not exist: $ConstraintRoot"
}
if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
    if (-not (Test-Path -LiteralPath $ProjectRoot -PathType Container)) {
        throw "Project root does not exist: $ProjectRoot"
    }
}

$requiredFiles = @(
    '00-AI嵌入式全栈约束入口.md',
    '02-约束索引与任务路由.md',
    'workflows/专业规范完成度验收.md',
    'references/硬件专业规范成熟度矩阵.md',
    'references/硬件WCCA与降额矩阵模板.md',
    'references/约束文件引用约定.md',
    'rules/02_安全与权限约束.md',
    'rules/03_证据与完成判定.md',
    'disciplines/电子硬件工程总规范.md',
    'disciplines/原理图审核规范.md',
    'disciplines/PCB设计与审核规范.md',
    'disciplines/BOM与器件库配置管理规范.md',
    'disciplines/硬件专项分析触发与门禁规范.md',
    'disciplines/生产制造与校准规范.md',
    'disciplines/机械热与可靠性规范.md',
    'disciplines/供应链与现场维护规范.md',
    'disciplines/硬件质量问题闭环规范.md',
    'disciplines/安全合规与发布规范.md',
    'disciplines/真实测试与交付规范.md',
    'examples/硬件_WCCA降额与可靠性案例.md',
    'examples/硬件_BOM替代料ECO与材料合规案例.md',
    'examples/硬件_制造异常FRACAS与8D案例.md',
    'examples/硬件_SI_PI_DFx与EDA门禁案例.md',
    'examples/硬件_功能安全与发布门禁案例.md'
)

foreach ($relativePath in $requiredFiles) {
    [void](Require-File $relativePath)
}

$markdownFiles = @(Get-ChildItem -LiteralPath $ConstraintRoot -Recurse -File -Filter '*.md')
if ($markdownFiles.Count -eq 0) {
    Add-Failure 'no Markdown files found'
}

foreach ($file in $markdownFiles) {
    $text = Read-StrictUtf8 $file.FullName
    if ($null -eq $text) {
        continue
    }
    $rootPrefix = $ConstraintRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    $relative = $file.FullName.Substring($rootPrefix.Length)
    if ([string]::IsNullOrWhiteSpace($text)) {
        Add-Failure "empty Markdown file: $relative"
    }
    if ($text -match '(?m)^(<<<<<<<|=======|>>>>>>>)') {
        Add-Failure "conflict marker found: $relative"
    }

    $previousHeading = 0
    $lineNumber = 0
    foreach ($line in ($text -split "`r?`n")) {
        $lineNumber++
        if ($line -match '^(#{1,6})\s') {
            $level = $Matches[1].Length
            if (($previousHeading -gt 0) -and ($level -gt ($previousHeading + 1))) {
                Add-Failure "heading level jump: ${relative}:$lineNumber"
            }
            $previousHeading = $level
        }
    }

    $linkMatches = [regex]::Matches($text, '\[[^\]]+\]\((?<target>[^)]+)\)')
    foreach ($match in $linkMatches) {
        $target = $match.Groups['target'].Value.Trim().Trim('<', '>')
        if (($target -eq '') -or ($target.StartsWith('#')) -or ($target -match '^[a-zA-Z][a-zA-Z0-9+.-]*:')) {
            continue
        }
        $pathPart = ($target -split '#', 2)[0]
        if ([string]::IsNullOrWhiteSpace($pathPart)) {
            continue
        }
        $resolved = Join-Path $file.DirectoryName $pathPart
        if (-not (Test-Path -LiteralPath $resolved)) {
            Add-Failure "broken Markdown link: $relative -> $target"
        }
    }

    foreach ($token in $ForbiddenToken) {
        if ([string]::IsNullOrWhiteSpace($token)) {
            continue
        }
        if ($text.IndexOf($token, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            Add-Failure "forbidden project token '$token' found in $relative"
        }
    }
}

Add-Pass "Markdown structure scanned: $($markdownFiles.Count) files"

$inlineReferenceScope = @($requiredFiles + @('workflows/系统工程工作流.md') | Select-Object -Unique)
foreach ($relativePath in $inlineReferenceScope) {
    $path = Join-Path $ConstraintRoot $relativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        continue
    }
    $text = Read-StrictUtf8 $path
    if ($null -eq $text) {
        continue
    }
    foreach ($match in [regex]::Matches($text, '`(?<ref>[^`\r\n]*\.md)`')) {
        $reference = $match.Groups['ref'].Value
        if ($reference.StartsWith('optional:/', [System.StringComparison]::OrdinalIgnoreCase)) {
            continue
        }
        if ($reference.StartsWith('constraint:/', [System.StringComparison]::OrdinalIgnoreCase)) {
            $resolved = Join-Path $ConstraintRoot $reference.Substring('constraint:/'.Length)
        }
        elseif ($reference.StartsWith('project:/', [System.StringComparison]::OrdinalIgnoreCase)) {
            if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
                continue
            }
            $resolved = Join-Path $ProjectRoot $reference.Substring('project:/'.Length)
        }
        else {
            $resolved = Join-Path (Split-Path -Parent $path) $reference
        }
        if (-not (Test-Path -LiteralPath $resolved -PathType Leaf)) {
            Add-Failure "unresolved inline Markdown reference: $relativePath -> $reference"
        }
    }
}
Add-Pass "inline Markdown references scanned: $($inlineReferenceScope.Count) files"

$maturityPath = Join-Path $ConstraintRoot 'workflows/专业规范完成度验收.md'
$maturityText = Read-StrictUtf8 $maturityPath
if ($null -ne $maturityText) {
    if ($maturityText -match '九项/十项') {
        Add-Failure 'maturity ambiguity remains: 九项/十项'
    }
    else {
        Add-Pass 'maturity ambiguity removed'
    }
    if (($maturityText -notmatch '十个维度均已逐项关闭') -or ($maturityText -notmatch '不得按“满足九项即可”')) {
        Add-Failure 'READY_FOR_PILOT does not explicitly require all ten dimensions to close'
    }
    else {
        Add-Pass 'READY_FOR_PILOT ten-dimension gate'
    }
}

$matrixPath = Join-Path $ConstraintRoot 'references/硬件专业规范成熟度矩阵.md'
$matrixText = Read-StrictUtf8 $matrixPath
if ($null -ne $matrixText) {
    foreach ($relativePath in $requiredFiles | Where-Object { $_ -like 'disciplines/*' }) {
        if ($matrixText -notmatch [regex]::Escape($relativePath)) {
            Add-Failure "maturity matrix missing discipline: $relativePath"
        }
    }
    if ($matrixText -match 'PRODUCTION_APPROVED.*AI不得执行批准') {
        Add-Pass 'maturity approval boundary'
    }
    else {
        Add-Failure 'maturity matrix lacks AI approval boundary'
    }
}

$scenarios = @(
    @('02-约束索引与任务路由.md', '原理图设计或审查.*电子硬件工程总规范、原理图审核规范', 'route: schematic review'),
    @('02-约束索引与任务路由.md', 'PCB 布局、布线、DRC、Gerber、制造输出.*PCB设计与审核规范', 'route: PCB'),
    @('02-约束索引与任务路由.md', 'SI/PI、受控阻抗.*硬件专项分析触发与门禁规范', 'route: hardware specialist gates'),
    @('02-约束索引与任务路由.md', 'BOM、EBOM/MBOM.*BOM与器件库配置管理规范', 'route: BOM and configuration'),
    @('02-约束索引与任务路由.md', 'DFM、DFA、DFT、工装.*生产制造与校准规范', 'route: manufacturing'),
    @('02-约束索引与任务路由.md', '结构、公差、散热、环境与可靠性.*机械热与可靠性规范', 'route: reliability'),
    @('02-约束索引与任务路由.md', 'RoHS/REACH/PFAS.*安全合规与发布规范', 'route: material and functional safety'),
    @('02-约束索引与任务路由.md', 'FRACAS、CAPA、8D.*硬件质量问题闭环规范', 'route: hardware quality loop'),
    @('rules/02_安全与权限约束.md', '专有二进制工程源只能通过所属EDA', 'gate: proprietary EDA native write'),
    @('disciplines/PCB设计与审核规范.md', 'DRC_VERIFIED', 'state: PCB DRC verified'),
    @('disciplines/BOM与器件库配置管理规范.md', 'ENGINEERING_REVIEWED.*PROCUREMENT_READY.*PRODUCTION_RELEASED', 'state: BOM release progression'),
    @('disciplines/硬件专项分析触发与门禁规范.md', 'NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED', 'state: specialist gate semantics'),
    @('disciplines/硬件专项分析触发与门禁规范.md', '轻量评估不等于要求所有项目执行仿真', 'boundary: conditional specialist analysis'),
    @('rules/03_证据与完成判定.md', 'PRODUCTION_RELEASED.*REQUIRED_OPEN', 'gate: open specialist item blocks production release'),
    @('rules/03_证据与完成判定.md', '材料环保合规.*功能安全.*制造过程控制.*FRACAS/CAPA', 'gate: P1 evidence blocks production release'),
    @('disciplines/安全合规与发布规范.md', 'MATERIAL_COMPLIANCE.*NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED', 'state: material compliance gate'),
    @('disciplines/安全合规与发布规范.md', 'RoHS.*REACH.*PFAS.*冲突矿产', 'scope: conditional material compliance'),
    @('disciplines/安全合规与发布规范.md', '候选集合.*不能默认全部适用', 'boundary: material rules are not universal'),
    @('disciplines/安全合规与发布规范.md', 'FUNCTIONAL_SAFETY.*NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED', 'state: functional safety gate'),
    @('disciplines/安全合规与发布规范.md', 'DFMEA.*PFMEA.*FTA.*FMEDA.*RPN.*不能作为.*唯一依据', 'boundary: failure analysis and RPN'),
    @('disciplines/安全合规与发布规范.md', '只有触发项目才要求完整DFMEA', 'boundary: functional safety analysis is conditional'),
    @('disciplines/硬件质量问题闭环规范.md', 'NEW → TRIAGED → CONTAINED → ROOT_CAUSE_CONFIRMED → ACTION_IMPLEMENTED → EFFECTIVENESS_VERIFIED → CLOSED', 'state: hardware quality loop'),
    @('disciplines/硬件质量问题闭环规范.md', '复发.*REOPENED.*EFFECTIVENESS_VERIFIED', 'gate: effectiveness and recurrence'),
    @('disciplines/生产制造与校准规范.md', 'MSL.*烘烤.*SPI.*回流.*AOI.*X-ray.*清洁度.*首件.*良率', 'scope: manufacturing process controls'),
    @('disciplines/生产制造与校准规范.md', '只在物料、封装、焊接、法规和失效风险命中时要求', 'boundary: manufacturing controls are process-dependent'),
    @('disciplines/生产制造与校准规范.md', 'NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED', 'state: manufacturing process gate'),
    @('disciplines/机械热与可靠性规范.md', 'n >= ln\(1-C\) / ln\(R\).*零失效', 'method: zero-failure reliability demonstration'),
    @('disciplines/机械热与可靠性规范.md', 'Weibull.*右删失.*置信区间', 'method: Weibull and censored data'),
    @('disciplines/机械热与可靠性规范.md', 'Arrhenius.*Eyring.*Coffin-Manson.*逆幂律.*HALT', 'boundary: acceleration models and HALT'),
    @('disciplines/电子硬件工程总规范.md', 'WCCA.*RSS.*Monte Carlo.*不能替代确定性极限角', 'method: WCCA combination boundaries'),
    @('disciplines/电子硬件工程总规范.md', '电阻.*电容.*电感/变压器.*MOSFET.*连接器.*TVS/MOV.*电池/储能', 'scope: component derating matrix'),
    @('references/约束文件引用约定.md', 'constraint:/.*project:/.*optional:/.*相对当前Markdown文件所在目录', 'contract: inline reference resolution'),
    @('references/硬件专业规范成熟度矩阵.md', '硬件P2关闭条件.*WCCA.*完整教学案例', 'maturity: P2 closure contract'),
    @('examples/硬件_WCCA降额与可靠性案例.md', '输入与版本基线.*初始失败与整改.*回归与交付证据.*未覆盖项', 'case: WCCA and reliability'),
    @('examples/硬件_BOM替代料ECO与材料合规案例.md', '输入与版本基线.*初始失败与整改.*回归与交付证据.*未覆盖项', 'case: BOM ECO and material compliance'),
    @('examples/硬件_制造异常FRACAS与8D案例.md', '输入与版本基线.*根因、整改与8D.*有效性回归与交付证据.*未覆盖项', 'case: manufacturing FRACAS and 8D'),
    @('examples/硬件_SI_PI_DFx与EDA门禁案例.md', '输入与版本基线.*分析、工具操作与初始失败.*整改.*回归与交付证据.*未覆盖项', 'case: SI PI DFx and EDA gate'),
    @('examples/硬件_功能安全与发布门禁案例.md', '输入与版本基线.*初始失败与整改.*回归与发布证据.*未覆盖项', 'case: functional safety and release'),
    @('disciplines/真实测试与交付规范.md', 'PASS / FAIL / BLOCKED / BLOCKED_BY_AUTH / NOT_RUN / UNAVAILABLE / NOT_APPLICABLE', 'state: test result semantics')
)

foreach ($scenario in $scenarios) {
    Require-Pattern $scenario[0] $scenario[1] $scenario[2]
}

foreach ($message in $passes) {
    Write-Output "[PASS] $message"
}
foreach ($message in $errors) {
    Write-Output "[FAIL] $message"
}

Write-Output "SUMMARY markdown=$($markdownFiles.Count) pass=$($passes.Count) fail=$($errors.Count)"
if ($errors.Count -gt 0) {
    exit 1
}
exit 0
