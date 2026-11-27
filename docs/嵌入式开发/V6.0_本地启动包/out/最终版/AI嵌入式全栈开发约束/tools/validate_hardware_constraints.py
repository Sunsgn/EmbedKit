#!/usr/bin/env python3
"""Cross-platform hardware constraint regression checks."""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote


REQUIRED_FILES = [
    "00-AI嵌入式全栈约束入口.md",
    "02-约束索引与任务路由.md",
    "workflows/专业规范完成度验收.md",
    "references/硬件专业规范成熟度矩阵.md",
    "references/硬件WCCA与降额矩阵模板.md",
    "references/约束文件引用约定.md",
    "rules/02_安全与权限约束.md",
    "rules/03_证据与完成判定.md",
    "disciplines/电子硬件工程总规范.md",
    "disciplines/原理图审核规范.md",
    "disciplines/PCB设计与审核规范.md",
    "disciplines/BOM与器件库配置管理规范.md",
    "disciplines/硬件专项分析触发与门禁规范.md",
    "disciplines/生产制造与校准规范.md",
    "disciplines/机械热与可靠性规范.md",
    "disciplines/供应链与现场维护规范.md",
    "disciplines/硬件质量问题闭环规范.md",
    "disciplines/安全合规与发布规范.md",
    "disciplines/真实测试与交付规范.md",
    "examples/硬件_WCCA降额与可靠性案例.md",
    "examples/硬件_BOM替代料ECO与材料合规案例.md",
    "examples/硬件_制造异常FRACAS与8D案例.md",
    "examples/硬件_SI_PI_DFx与EDA门禁案例.md",
    "examples/硬件_功能安全与发布门禁案例.md",
]

SCENARIOS = [
    ("02-约束索引与任务路由.md", r"原理图设计或审查.*电子硬件工程总规范、原理图审核规范", "route: schematic review"),
    ("02-约束索引与任务路由.md", r"PCB 布局、布线、DRC、Gerber、制造输出.*PCB设计与审核规范", "route: PCB"),
    ("02-约束索引与任务路由.md", r"SI/PI、受控阻抗.*硬件专项分析触发与门禁规范", "route: hardware specialist gates"),
    ("02-约束索引与任务路由.md", r"BOM、EBOM/MBOM.*BOM与器件库配置管理规范", "route: BOM and configuration"),
    ("02-约束索引与任务路由.md", r"DFM、DFA、DFT、工装.*生产制造与校准规范", "route: manufacturing"),
    ("02-约束索引与任务路由.md", r"结构、公差、散热、环境与可靠性.*机械热与可靠性规范", "route: reliability"),
    ("02-约束索引与任务路由.md", r"RoHS/REACH/PFAS.*安全合规与发布规范", "route: material and functional safety"),
    ("02-约束索引与任务路由.md", r"FRACAS、CAPA、8D.*硬件质量问题闭环规范", "route: hardware quality loop"),
    ("rules/02_安全与权限约束.md", r"专有二进制工程源只能通过所属EDA", "gate: proprietary EDA native write"),
    ("disciplines/PCB设计与审核规范.md", r"DRC_VERIFIED", "state: PCB DRC verified"),
    ("disciplines/BOM与器件库配置管理规范.md", r"ENGINEERING_REVIEWED.*PROCUREMENT_READY.*PRODUCTION_RELEASED", "state: BOM release progression"),
    ("disciplines/硬件专项分析触发与门禁规范.md", r"NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED", "state: specialist gate semantics"),
    ("disciplines/硬件专项分析触发与门禁规范.md", r"轻量评估不等于要求所有项目执行仿真", "boundary: conditional specialist analysis"),
    ("rules/03_证据与完成判定.md", r"PRODUCTION_RELEASED.*REQUIRED_OPEN", "gate: open specialist item blocks production release"),
    ("rules/03_证据与完成判定.md", r"材料环保合规.*功能安全.*制造过程控制.*FRACAS/CAPA", "gate: P1 evidence blocks production release"),
    ("disciplines/安全合规与发布规范.md", r"MATERIAL_COMPLIANCE.*NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED", "state: material compliance gate"),
    ("disciplines/安全合规与发布规范.md", r"RoHS.*REACH.*PFAS.*冲突矿产", "scope: conditional material compliance"),
    ("disciplines/安全合规与发布规范.md", r"候选集合.*不能默认全部适用", "boundary: material rules are not universal"),
    ("disciplines/安全合规与发布规范.md", r"FUNCTIONAL_SAFETY.*NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED", "state: functional safety gate"),
    ("disciplines/安全合规与发布规范.md", r"DFMEA.*PFMEA.*FTA.*FMEDA.*RPN.*不能作为.*唯一依据", "boundary: failure analysis and RPN"),
    ("disciplines/安全合规与发布规范.md", r"只有触发项目才要求完整DFMEA", "boundary: functional safety analysis is conditional"),
    ("disciplines/硬件质量问题闭环规范.md", r"NEW → TRIAGED → CONTAINED → ROOT_CAUSE_CONFIRMED → ACTION_IMPLEMENTED → EFFECTIVENESS_VERIFIED → CLOSED", "state: hardware quality loop"),
    ("disciplines/硬件质量问题闭环规范.md", r"复发.*REOPENED.*EFFECTIVENESS_VERIFIED", "gate: effectiveness and recurrence"),
    ("disciplines/生产制造与校准规范.md", r"MSL.*烘烤.*SPI.*回流.*AOI.*X-ray.*清洁度.*首件.*良率", "scope: manufacturing process controls"),
    ("disciplines/生产制造与校准规范.md", r"只在物料、封装、焊接、法规和失效风险命中时要求", "boundary: manufacturing controls are process-dependent"),
    ("disciplines/生产制造与校准规范.md", r"NOT_EVALUATED / NOT_APPLICABLE / REQUIRED_OPEN / REQUIRED_CLOSED / BLOCKED", "state: manufacturing process gate"),
    ("disciplines/机械热与可靠性规范.md", r"n >= ln\(1-C\) / ln\(R\).*零失效", "method: zero-failure reliability demonstration"),
    ("disciplines/机械热与可靠性规范.md", r"Weibull.*右删失.*置信区间", "method: Weibull and censored data"),
    ("disciplines/机械热与可靠性规范.md", r"Arrhenius.*Eyring.*Coffin-Manson.*逆幂律.*HALT", "boundary: acceleration models and HALT"),
    ("disciplines/电子硬件工程总规范.md", r"WCCA.*RSS.*Monte Carlo.*不能替代确定性极限角", "method: WCCA combination boundaries"),
    ("disciplines/电子硬件工程总规范.md", r"电阻.*电容.*电感/变压器.*MOSFET.*连接器.*TVS/MOV.*电池/储能", "scope: component derating matrix"),
    ("references/约束文件引用约定.md", r"constraint:/.*project:/.*optional:/.*相对当前Markdown文件所在目录", "contract: inline reference resolution"),
    ("references/硬件专业规范成熟度矩阵.md", r"硬件P2关闭条件.*WCCA.*完整教学案例", "maturity: P2 closure contract"),
    ("examples/硬件_WCCA降额与可靠性案例.md", r"输入与版本基线.*初始失败与整改.*回归与交付证据.*未覆盖项", "case: WCCA and reliability"),
    ("examples/硬件_BOM替代料ECO与材料合规案例.md", r"输入与版本基线.*初始失败与整改.*回归与交付证据.*未覆盖项", "case: BOM ECO and material compliance"),
    ("examples/硬件_制造异常FRACAS与8D案例.md", r"输入与版本基线.*根因、整改与8D.*有效性回归与交付证据.*未覆盖项", "case: manufacturing FRACAS and 8D"),
    ("examples/硬件_SI_PI_DFx与EDA门禁案例.md", r"输入与版本基线.*分析、工具操作与初始失败.*整改.*回归与交付证据.*未覆盖项", "case: SI PI DFx and EDA gate"),
    ("examples/硬件_功能安全与发布门禁案例.md", r"输入与版本基线.*初始失败与整改.*回归与发布证据.*未覆盖项", "case: functional safety and release"),
    ("disciplines/真实测试与交付规范.md", r"PASS / FAIL / BLOCKED / BLOCKED_BY_AUTH / NOT_RUN / UNAVAILABLE / NOT_APPLICABLE", "state: test result semantics"),
]


def configure_utf8_stdio() -> None:
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is not None and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


@dataclass
class Result:
    markdown: int = 0
    passes: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    def passed(self, message: str) -> None:
        self.passes.append(message)

    def failed(self, message: str) -> None:
        self.errors.append(message)


def read_utf8(path: Path, result: Result) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeError) as exc:
        result.failed(f"strict UTF-8 decode failed: {path} :: {exc}")
        return None


def require_pattern(root: Path, relative: str, pattern: str, scenario: str, result: Result) -> None:
    path = root / relative
    if not path.is_file():
        result.failed(f"{scenario} :: file missing: {relative}")
        return
    text = read_utf8(path, result)
    if text is None:
        return
    if re.search(pattern, text, re.DOTALL) is None:
        result.failed(f"{scenario} :: expected pattern not found in {relative}")
        return
    result.passed(scenario)


def validate(root: Path, forbidden_tokens: list[str], project_root: Path | None) -> Result:
    result = Result()
    for relative in REQUIRED_FILES:
        if (root / relative).is_file():
            result.passed(f"required file: {relative}")
        else:
            result.failed(f"required file missing: {relative}")

    markdown_files = sorted(root.rglob("*.md"))
    result.markdown = len(markdown_files)
    if not markdown_files:
        result.failed("no Markdown files found")

    for path in markdown_files:
        text = read_utf8(path, result)
        if text is None:
            continue
        relative = path.relative_to(root).as_posix()
        if not text.strip():
            result.failed(f"empty Markdown file: {relative}")
        if re.search(r"(?m)^(<<<<<<<|=======|>>>>>>>)", text):
            result.failed(f"conflict marker found: {relative}")
        previous = 0
        for number, line in enumerate(text.splitlines(), 1):
            match = re.match(r"^(#{1,6})\s", line)
            if match:
                level = len(match.group(1))
                if previous and level > previous + 1:
                    result.failed(f"heading level jump: {relative}:{number}")
                previous = level
        for match in re.finditer(r"\[[^\]]+\]\((?P<target>[^)]+)\)", text):
            target = match.group("target").strip().strip("<>")
            if not target or target.startswith("#") or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
                continue
            path_part = unquote(target.split("#", 1)[0])
            if path_part and not (path.parent / path_part).exists():
                result.failed(f"broken Markdown link: {relative} -> {target}")
        for token in forbidden_tokens:
            if token and token.casefold() in text.casefold():
                result.failed(f"forbidden project token '{token}' found in {relative}")
    result.passed(f"Markdown structure scanned: {len(markdown_files)} files")

    inline_scope = list(dict.fromkeys(REQUIRED_FILES + ["workflows/系统工程工作流.md"]))
    for relative in inline_scope:
        path = root / relative
        if not path.is_file():
            continue
        text = read_utf8(path, result)
        if text is None:
            continue
        for match in re.finditer(r"`(?P<ref>[^`\r\n]*\.md)`", text):
            reference = match.group("ref")
            if reference.lower().startswith("optional:/"):
                continue
            if reference.lower().startswith("constraint:/"):
                resolved = root / reference[len("constraint:/") :]
            elif reference.lower().startswith("project:/"):
                if project_root is None:
                    continue
                resolved = project_root / reference[len("project:/") :]
            else:
                resolved = path.parent / reference
            if not resolved.is_file():
                result.failed(f"unresolved inline Markdown reference: {relative} -> {reference}")
    result.passed(f"inline Markdown references scanned: {len(inline_scope)} files")

    maturity = read_utf8(root / "workflows/专业规范完成度验收.md", result)
    if maturity is not None:
        if "九项/十项" in maturity:
            result.failed("maturity ambiguity remains: 九项/十项")
        else:
            result.passed("maturity ambiguity removed")
        if "十个维度均已逐项关闭" in maturity and "不得按“满足九项即可”" in maturity:
            result.passed("READY_FOR_PILOT ten-dimension gate")
        else:
            result.failed("READY_FOR_PILOT does not explicitly require all ten dimensions to close")

    matrix = read_utf8(root / "references/硬件专业规范成熟度矩阵.md", result)
    if matrix is not None:
        for relative in (item for item in REQUIRED_FILES if item.startswith("disciplines/")):
            if relative not in matrix:
                result.failed(f"maturity matrix missing discipline: {relative}")
        if re.search(r"PRODUCTION_APPROVED.*AI不得执行批准", matrix, re.DOTALL):
            result.passed("maturity approval boundary")
        else:
            result.failed("maturity matrix lacks AI approval boundary")

    for relative, pattern, scenario in SCENARIOS:
        require_pattern(root, relative, pattern, scenario, result)
    return result


def main(argv: list[str] | None = None) -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", "--constraint-root", dest="root", default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument("--forbidden-token", action="append", default=[])
    parser.add_argument("--project-root")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    if not root.is_dir():
        parser.error(f"constraint root does not exist: {root}")
    project_root = Path(args.project_root).resolve() if args.project_root else None
    if project_root is not None and not project_root.is_dir():
        parser.error(f"project root does not exist: {project_root}")
    result = validate(root, args.forbidden_token, project_root)
    payload = {
        "markdown": result.markdown,
        "pass": len(result.passes),
        "fail": len(result.errors),
        "passes": result.passes,
        "errors": result.errors,
    }
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for message in result.passes:
            print(f"[PASS] {message}")
        for message in result.errors:
            print(f"[FAIL] {message}")
        print(f"SUMMARY markdown={result.markdown} pass={len(result.passes)} fail={len(result.errors)}")
    return 1 if result.errors else 0


if __name__ == "__main__":
    sys.exit(main())
