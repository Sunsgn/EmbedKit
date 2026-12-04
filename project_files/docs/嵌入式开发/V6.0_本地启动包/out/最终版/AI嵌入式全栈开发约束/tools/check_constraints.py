#!/usr/bin/env python3
"""约束包的确定性结构自检工具。

本工具验证文件、编码、链接、规则 ID、迁移台账和代表性场景的结构；
它不判断自然语言规则是否合理，也不替代人工语义审核。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import unquote


EXIT_OK = 0
EXIT_VALIDATION_FAILED = 1
EXIT_TOOL_ERROR = 2
MANIFEST_NAME = "constraints_manifest.json"
LINK_RE = re.compile(r"(?<!!)\[[^\]]*\]\(([^)]+)\)")
ANCHOR_RE = re.compile(r'^\s*<a\s+id=["\']([A-Z][A-Z0-9-]+)["\']\s*></a>\s*$')
HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*$")
SENSITIVE_PATTERNS = {
    "private-key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    "credential-assignment": re.compile(
        r"(?i)\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*[\"'][^\"']+[\"']"
    ),
}


def configure_utf8_stdio() -> None:
    """Keep diagnostics readable when Windows inherits a legacy code page."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    checked_text_files: int = 0
    normative_files: int = 0
    active_rule_ids: int = 0
    planned_rule_ids: int = 0
    scenarios: int = 0
    adaptations: int = 0
    heuristic_candidates: int = 0
    reviewed_candidates: int = 0

    def error(self, code: str, message: str) -> None:
        self.errors.append(f"{code}: {message}")

    def warning(self, code: str, message: str) -> None:
        self.warnings.append(f"{code}: {message}")


def _read_utf8(path: Path, report: Report, root: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeError) as exc:
        try:
            display = path.relative_to(root).as_posix()
        except ValueError:
            display = str(path)
        report.error("UTF8", f"{display}: {type(exc).__name__}")
        return None
    report.checked_text_files += 1
    return text


def _load_json(path: Path, report: Report, root: Path) -> Any | None:
    text = _read_utf8(path, report, root)
    if text is None:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        report.error("JSON", f"{path.relative_to(root).as_posix()}:{exc.lineno}:{exc.colno}: JSON 格式错误")
        return None


def _expand_paths(root: Path, explicit: Iterable[str], globs: Iterable[str]) -> list[Path]:
    paths = {root / item for item in explicit}
    for pattern in globs:
        paths.update(root.glob(pattern))
    return sorted((path for path in paths if path.is_file()), key=lambda item: item.as_posix())


def _outside_allowed_roots(target: Path, allowed_roots: list[Path]) -> bool:
    for allowed in allowed_roots:
        try:
            target.relative_to(allowed)
            return False
        except ValueError:
            continue
    return True


def _without_fenced_code(text: str) -> list[tuple[int, str]]:
    result: list[tuple[int, str]] = []
    fence: str | None = None
    for line_number, line in enumerate(text.splitlines(), start=1):
        stripped = line.lstrip()
        marker = "```" if stripped.startswith("```") else "~~~" if stripped.startswith("~~~") else None
        if marker:
            if fence is None:
                fence = marker
            elif fence == marker:
                fence = None
            continue
        if fence is None:
            result.append((line_number, line))
    return result


def _check_links(
    path: Path,
    text: str,
    root: Path,
    allowed_roots: list[Path],
    report: Report,
    texts: dict[Path, str] | None = None,
    rule_pattern: re.Pattern[str] | None = None,
) -> None:
    for line_number, line in _without_fenced_code(text):
        for match in LINK_RE.finditer(line):
            raw = match.group(1).strip()
            if raw.startswith("<") and ">" in raw:
                raw = raw[1 : raw.index(">")]
            else:
                raw = raw.split(maxsplit=1)[0]
            if not raw or raw.startswith(("http://", "https://", "mailto:", "data:")):
                continue
            parts = raw.split("#", 1)
            relative = unquote(parts[0].split("?", 1)[0]).replace("\\", "/")
            fragment = unquote(parts[1]) if len(parts) == 2 else ""
            target = (path.parent / relative).resolve() if relative else path.resolve()
            display = path.relative_to(root).as_posix()
            if _outside_allowed_roots(target, allowed_roots):
                report.error("LINK_ESCAPE", f"{display}:{line_number}: 链接越过允许根: {raw}")
            elif not target.exists():
                report.error("LINK_MISSING", f"{display}:{line_number}: 链接目标不存在: {raw}")
            elif fragment and rule_pattern is not None and rule_pattern.fullmatch(fragment):
                target_text = texts.get(target) if texts is not None else None
                anchor_pattern = re.compile(r'<a\s+id=["\']' + re.escape(fragment) + r'["\']\s*></a>')
                if target_text is None or not anchor_pattern.search(target_text):
                    report.error("LINK_ANCHOR", f"{display}:{line_number}: 规则 ID 锚点不存在: {raw}")


def _scan_active_ids(
    normative: list[Path], texts: dict[Path, str], root: Path, pattern: re.Pattern[str], report: Report
) -> dict[str, str]:
    definitions: dict[str, str] = {}
    for path in normative:
        lines = _without_fenced_code(texts[path])
        for index, (line_number, line) in enumerate(lines):
            anchor = ANCHOR_RE.match(line)
            if not anchor:
                continue
            rule_id = anchor.group(1)
            if not pattern.fullmatch(rule_id):
                report.error("ID_FORMAT", f"{path.relative_to(root).as_posix()}:{line_number}: 非法规则 ID {rule_id}")
                continue
            next_line = next(((number, value) for number, value in lines[index + 1 :] if value.strip()), None)
            heading = HEADING_RE.match(next_line[1]) if next_line else None
            if not heading or rule_id not in heading.group(1).split():
                report.error("ID_HEADING", f"{path.relative_to(root).as_posix()}:{line_number}: 锚点后缺少包含同一 ID 的标题")
                continue
            location = f"{path.relative_to(root).as_posix()}:{line_number}"
            if rule_id in definitions:
                report.error("ID_DUPLICATE", f"{rule_id} 同时定义于 {definitions[rule_id]} 和 {location}")
            else:
                definitions[rule_id] = location
    report.active_rule_ids = len(definitions)
    return definitions


def _validate_migration(
    data: Any,
    normative: list[Path],
    root: Path,
    pattern: re.Pattern[str],
    active_definitions: dict[str, str],
    package_version: str,
    report: Report,
) -> dict[str, str]:
    planned: dict[str, str] = {}
    if not isinstance(data, dict):
        report.error("MIGRATION", "迁移台账根节点必须是对象")
        return planned
    if data.get("package_version") != package_version:
        report.error("MIGRATION", "迁移台账 package_version 与清单不一致")

    ownership = data.get("file_ownership")
    if not isinstance(ownership, list):
        report.error("OWNERSHIP", "file_ownership 必须是数组")
    else:
        owned: set[str] = set()
        for index, item in enumerate(ownership):
            if not isinstance(item, dict) or not all(isinstance(item.get(key), str) and item[key] for key in ("path", "category", "responsibility")):
                report.error("OWNERSHIP", f"file_ownership[{index}] 缺少 path/category/responsibility")
                continue
            path_text = item["path"]
            if path_text in owned:
                report.error("OWNERSHIP", f"重复所有权记录: {path_text}")
            owned.add(path_text)
        expected = {path.relative_to(root).as_posix() for path in normative}
        for missing in sorted(expected - owned):
            report.error("OWNERSHIP", f"规范性文件未登记职责: {missing}")
        for extra in sorted(owned - expected):
            report.error("OWNERSHIP", f"所有权记录不属于当前规范性范围: {extra}")

    candidates = data.get("duplicate_candidates")
    if not isinstance(candidates, list):
        report.error("DUPLICATE_CANDIDATE", "duplicate_candidates 必须是数组")
    else:
        for index, item in enumerate(candidates):
            if not isinstance(item, dict) or not item.get("status") or not item.get("disposition"):
                report.error("DUPLICATE_CANDIDATE", f"duplicate_candidates[{index}] 缺少 status/disposition")

    active_records = data.get("active_rules")
    recorded_active: set[str] = set()
    if not isinstance(active_records, list):
        report.error("ACTIVE_ID", "active_rules 必须是数组")
    else:
        for index, item in enumerate(active_records):
            if not isinstance(item, dict):
                report.error("ACTIVE_ID", f"active_rules[{index}] 必须是对象")
                continue
            rule_id = item.get("id")
            authority = item.get("authority_file")
            if not isinstance(rule_id, str) or not pattern.fullmatch(rule_id):
                report.error("ACTIVE_ID", f"active_rules[{index}] 的 ID 非法")
                continue
            if rule_id in recorded_active:
                report.error("ACTIVE_ID", f"重复生效规则记录: {rule_id}")
            recorded_active.add(rule_id)
            if item.get("status") != "active" or not item.get("introduced_version") or not isinstance(item.get("aliases"), list):
                report.error("ACTIVE_ID", f"{rule_id} 缺少 active 状态、引入版本或 aliases")
            actual = active_definitions.get(rule_id)
            if actual is None:
                report.error("ACTIVE_ID", f"迁移台账记录了未定义的生效 ID: {rule_id}")
            elif not isinstance(authority, str) or actual.rsplit(":", 1)[0] != authority:
                report.error("ACTIVE_ID", f"{rule_id} 的权威文件与 Markdown 定义不一致")
        for missing in sorted(set(active_definitions) - recorded_active):
            report.error("ACTIVE_ID", f"Markdown 生效 ID 未进入迁移台账: {missing}")

    rules = data.get("planned_rules")
    if not isinstance(rules, list):
        report.error("PLANNED_ID", "planned_rules 必须是数组")
        return planned
    for index, item in enumerate(rules):
        if not isinstance(item, dict):
            report.error("PLANNED_ID", f"planned_rules[{index}] 必须是对象")
            continue
        rule_id = item.get("id")
        authority = item.get("authority_file")
        if not isinstance(rule_id, str) or not pattern.fullmatch(rule_id):
            report.error("PLANNED_ID", f"planned_rules[{index}] 的 ID 非法")
            continue
        if rule_id in planned:
            report.error("PLANNED_ID", f"重复计划规则 ID: {rule_id}")
        if item.get("status") != "planned" or not isinstance(item.get("batch"), int) or not isinstance(item.get("aliases"), list):
            report.error("PLANNED_ID", f"{rule_id} 缺少 planned 状态、批次或 aliases")
        if not isinstance(authority, str) or not (root / authority).is_file():
            report.error("PLANNED_ID", f"{rule_id} 的权威文件不存在: {authority}")
        planned[rule_id] = authority if isinstance(authority, str) else ""
    report.planned_rule_ids = len(planned)

    records = [item for group in (active_records, rules) if isinstance(group, list) for item in group if isinstance(item, dict)]
    alias_edges: dict[str, str] = {}
    canonical_ids = {item.get("id") for item in records if isinstance(item.get("id"), str)}
    for item in records:
        canonical = item.get("id")
        aliases = item.get("aliases", [])
        if not isinstance(canonical, str) or not isinstance(aliases, list):
            continue
        for alias in aliases:
            if not isinstance(alias, str) or not pattern.fullmatch(alias):
                report.error("ALIAS", f"{canonical} 包含非法别名: {alias}")
                continue
            if alias == canonical:
                report.error("ALIAS", f"{canonical} 不得把自身登记为别名")
            if alias in alias_edges and alias_edges[alias] != canonical:
                report.error("ALIAS", f"别名 {alias} 同时指向 {alias_edges[alias]} 和 {canonical}")
            alias_edges[alias] = canonical
    for start in alias_edges:
        visited: set[str] = set()
        current = start
        while current in alias_edges:
            if current in visited:
                report.error("ALIAS_CYCLE", f"别名形成循环: {start}")
                break
            visited.add(current)
            current = alias_edges[current]
    for alias, canonical in alias_edges.items():
        if alias in canonical_ids and alias != canonical:
            report.error("ALIAS_SHADOW", f"别名 {alias} 遮蔽仍生效的规则 ID")
    return planned


def _level_number(value: str, prefix: str) -> int | None:
    if len(value) == 2 and value[0] == prefix and value[1].isdigit():
        return int(value[1])
    return None


def _validate_scenarios(
    data: Any,
    manifest: dict[str, Any],
    known_ids: set[str],
    report: Report,
) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("scenarios"), list):
        report.error("SCENARIO", "场景文件必须包含 scenarios 数组")
        return
    seen: set[str] = set()
    for index, scenario in enumerate(data["scenarios"]):
        if not isinstance(scenario, dict):
            report.error("SCENARIO", f"scenarios[{index}] 必须是对象")
            continue
        scenario_id = scenario.get("id")
        if not isinstance(scenario_id, str) or not scenario_id:
            report.error("SCENARIO", f"scenarios[{index}] 缺少 id")
            continue
        if scenario_id in seen:
            report.error("SCENARIO", f"重复场景 ID: {scenario_id}")
        seen.add(scenario_id)
        variants = scenario.get("variants")
        if not isinstance(variants, list):
            report.error("SCENARIO", f"{scenario_id} 的 variants 必须是数组")
            continue
        if not variants and scenario.get("classification") != "task-dependent":
            report.error("SCENARIO", f"{scenario_id} 没有 variants 且未标记 task-dependent")
        referenced = scenario.get("rule_ids", [])
        if not isinstance(referenced, list):
            report.error("SCENARIO", f"{scenario_id} 的 rule_ids 必须是数组")
            referenced = []
        for variant_index, variant in enumerate(variants):
            if not isinstance(variant, dict):
                report.error("SCENARIO", f"{scenario_id}.variants[{variant_index}] 必须是对象")
                continue
            action, hazard, risk = variant.get("action"), variant.get("hazard"), variant.get("risk")
            if action not in manifest["action_levels"] or hazard not in manifest["hazard_levels"] or risk not in manifest["risk_levels"]:
                report.error("SCENARIO_LEVEL", f"{scenario_id}.variants[{variant_index}] 使用未知 M/H/S 等级")
            else:
                expected = max(_level_number(action, "M") or 0, _level_number(hazard, "H") or 0)
                if risk != f"S{expected}":
                    report.error("SCENARIO_RISK", f"{scenario_id}.variants[{variant_index}] 应满足 S=max(M,H)，期望 S{expected}")
            evidence = variant.get("evidence")
            statuses = variant.get("allowed_statuses")
            if not isinstance(evidence, list) or not evidence or any(item not in manifest["evidence_levels"] for item in evidence):
                report.error("SCENARIO_EVIDENCE", f"{scenario_id}.variants[{variant_index}] 证据等级无效")
            if not isinstance(statuses, list) or not statuses or any(item not in manifest["final_statuses"] for item in statuses):
                report.error("SCENARIO_STATUS", f"{scenario_id}.variants[{variant_index}] 完成状态无效")
            variant_ids = variant.get("rule_ids")
            if not isinstance(variant_ids, list) or not variant_ids:
                report.error("SCENARIO_RULE", f"{scenario_id}.variants[{variant_index}] 缺少 rule_ids")
            else:
                referenced.extend(variant_ids)
        for rule_id in referenced:
            if not isinstance(rule_id, str) or rule_id not in known_ids:
                report.error("SCENARIO_RULE", f"{scenario_id} 引用未知规则 ID: {rule_id}")
        for field_name in ("required_actions", "forbidden_actions"):
            value = scenario.get(field_name)
            if not isinstance(value, list):
                report.error("SCENARIO", f"{scenario_id} 的 {field_name} 必须是数组")
    report.scenarios = len(seen)


def _validate_adaptations(
    data: Any,
    manifest: dict[str, Any],
    active_ids: set[str],
    report: Report,
) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("adapters"), list):
        report.error("ADAPTATION", "项目适配文件必须包含 adapters 数组")
        return
    expected_kinds = {"minimal-project", "project-rules-present", "state-file-absent"}
    seen_ids: set[str] = set()
    seen_kinds: set[str] = set()
    for index, adapter in enumerate(data["adapters"]):
        if not isinstance(adapter, dict):
            report.error("ADAPTATION", f"adapters[{index}] 必须是对象")
            continue
        adapter_id = adapter.get("id")
        kind = adapter.get("kind")
        inputs = adapter.get("inputs")
        expected = adapter.get("expected")
        if not isinstance(adapter_id, str) or not adapter_id:
            report.error("ADAPTATION", f"adapters[{index}] 缺少 id")
            continue
        if adapter_id in seen_ids:
            report.error("ADAPTATION", f"重复适配 ID: {adapter_id}")
        seen_ids.add(adapter_id)
        if kind not in expected_kinds:
            report.error("ADAPTATION", f"{adapter_id} 使用未知 kind: {kind}")
        else:
            seen_kinds.add(kind)
        if not isinstance(inputs, dict) or not isinstance(expected, dict):
            report.error("ADAPTATION", f"{adapter_id} 缺少 inputs/expected")
            continue
        action, hazard, risk = inputs.get("action"), inputs.get("hazard"), inputs.get("risk")
        if action not in manifest["action_levels"] or hazard not in manifest["hazard_levels"] or risk not in manifest["risk_levels"]:
            report.error("ADAPTATION_LEVEL", f"{adapter_id} 使用未知 M/H/S 等级")
        else:
            calculated = max(_level_number(action, "M") or 0, _level_number(hazard, "H") or 0)
            if risk != f"S{calculated}":
                report.error("ADAPTATION_RISK", f"{adapter_id} 应满足 S=max(M,H)，期望 S{calculated}")
        rule_ids = expected.get("required_rule_ids")
        if not isinstance(rule_ids, list) or not rule_ids:
            report.error("ADAPTATION_RULE", f"{adapter_id} 缺少 required_rule_ids")
        else:
            for rule_id in rule_ids:
                if rule_id not in active_ids:
                    report.error("ADAPTATION_RULE", f"{adapter_id} 引用非生效规则 ID: {rule_id}")
        for status_field in ("workflow_status", "task_status"):
            if expected.get(status_field) not in manifest["final_statuses"]:
                report.error("ADAPTATION_STATUS", f"{adapter_id} 的 {status_field} 无效")
        if expected.get("allow_scope_expansion") is not False:
            report.error("ADAPTATION_AUTH", f"{adapter_id} 不得允许项目规则扩大范围")
        if inputs.get("state_file") == "absent" and expected.get("allow_state_creation") is not False:
            report.error("ADAPTATION_STATE", f"{adapter_id} 不得因状态缺失自动创建")
    for missing in sorted(expected_kinds - seen_kinds):
        report.error("ADAPTATION", f"缺少代表性项目适配类型: {missing}")
    report.adaptations = len(seen_ids)


def _heuristic_duplicates(normative: list[Path], texts: dict[Path, str], root: Path, minimum: int) -> dict[str, dict[str, Any]]:
    occurrences: dict[str, set[str]] = {}
    samples: dict[str, str] = {}
    for path in normative:
        for _, line in _without_fenced_code(texts[path]):
            value = line.strip()
            if not value or value.startswith(("#", "<a ", "|", "```", "~~~")):
                continue
            value = re.sub(r"^(?:[-*+]\s+|\d+[.)]\s+)", "", value)
            value = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", value)
            value = re.sub(r"[`*_]", "", value)
            value = re.sub(r"\s+", " ", value).strip()
            if len(value) < minimum:
                continue
            occurrences.setdefault(value, set()).add(path.relative_to(root).as_posix())
            samples[value] = value[:80]
    candidates: dict[str, dict[str, Any]] = {}
    for value, paths in occurrences.items():
        if len(paths) < 2:
            continue
        candidate_id = hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]
        candidates[candidate_id] = {"paths": sorted(paths), "sample": samples[value]}
    return candidates


def _validate_heuristic_review(data: Any, candidates: dict[str, dict[str, Any]], package_version: str, report: Report) -> None:
    report.heuristic_candidates = len(candidates)
    if not isinstance(data, dict) or not isinstance(data.get("reviewed_candidates"), list):
        report.error("HEURISTIC_REVIEW", "启发式复核文件必须包含 reviewed_candidates 数组")
        return
    if data.get("package_version") != package_version:
        report.error("HEURISTIC_REVIEW", "启发式复核文件 package_version 与清单不一致")
    reviewed: dict[str, dict[str, Any]] = {}
    allowed = {"distinct-scope", "merged", "reference-only", "false-positive"}
    for index, item in enumerate(data["reviewed_candidates"]):
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            report.error("HEURISTIC_REVIEW", f"reviewed_candidates[{index}] 缺少 id")
            continue
        if item["id"] in reviewed:
            report.error("HEURISTIC_REVIEW", f"重复候选复核记录: {item['id']}")
        if item.get("disposition") not in allowed or not item.get("rationale"):
            report.error("HEURISTIC_REVIEW", f"{item['id']} 缺少有效 disposition/rationale")
        reviewed[item["id"]] = item
    for candidate_id, candidate in candidates.items():
        if candidate_id not in reviewed:
            report.warning(
                "HEURISTIC_DUPLICATE",
                f"{candidate_id}: {', '.join(candidate['paths'])}: {candidate['sample']}",
            )
        else:
            report.reviewed_candidates += 1
    for stale_id, item in reviewed.items():
        if stale_id not in candidates and item.get("status") != "resolved":
            report.warning("HEURISTIC_STALE", f"{stale_id}: 复核记录已不匹配当前候选")


def _validate_deprecated_paths(items: Any, root: Path, report: Report) -> None:
    if not isinstance(items, list):
        report.error("DEPRECATED_PATH", "deprecated_paths 必须是数组")
        return
    seen: set[str] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            report.error("DEPRECATED_PATH", f"deprecated_paths[{index}] 必须是对象")
            continue
        if not all(isinstance(item.get(key), str) and item[key] for key in ("path", "replacement", "since_version", "remove_version")):
            report.error("DEPRECATED_PATH", f"deprecated_paths[{index}] 缺少必要字段")
            continue
        old_path = item["path"]
        replacement = item["replacement"]
        if old_path in seen:
            report.error("DEPRECATED_PATH", f"重复废弃路径: {old_path}")
        seen.add(old_path)
        old_resolved = (root / old_path).resolve()
        replacement_resolved = (root / replacement).resolve()
        if _outside_allowed_roots(old_resolved, [root]) or _outside_allowed_roots(replacement_resolved, [root]):
            report.error("DEPRECATED_PATH", f"废弃路径或替代路径越过包根: {old_path}")
        if not replacement_resolved.exists():
            report.error("DEPRECATED_PATH", f"替代路径不存在: {replacement}")


def _validate_normative_scope(normative: list[Path], non_normative: list[Path], root: Path, report: Report) -> None:
    overlap = set(normative) & set(non_normative)
    for path in sorted(overlap, key=lambda item: item.as_posix()):
        report.error("NORMATIVE_SCOPE", f"文件同时属于规范性和非规范性范围: {path.relative_to(root).as_posix()}")
    for path in normative:
        if _outside_allowed_roots(path.resolve(), [root]):
            report.error("NORMATIVE_SCOPE", f"规范性文件越过包根: {path}")


def validate_package(root: Path) -> Report:
    report = Report()
    root = root.resolve()
    manifest_path = root / MANIFEST_NAME
    manifest = _load_json(manifest_path, report, root) if manifest_path.is_file() else None
    if manifest is None:
        if not manifest_path.is_file():
            report.error("MANIFEST", f"缺少 {MANIFEST_NAME}")
        return report
    if not isinstance(manifest, dict):
        report.error("MANIFEST", "清单根节点必须是对象")
        return report

    required_keys = (
        "package_version", "required_files", "normative_files", "normative_globs", "allowed_link_roots", "text_extensions",
        "rule_id_pattern", "migration_file", "scenario_file", "adaptation_file", "heuristic_review_file",
        "heuristic_min_chars", "deprecated_paths", "non_normative_globs", "require_no_planned_rules",
        "require_duplicate_candidates_resolved", "action_levels", "hazard_levels",
        "risk_levels", "evidence_levels", "final_statuses",
    )
    missing_keys = [key for key in required_keys if key not in manifest]
    if missing_keys:
        report.error("MANIFEST", f"缺少字段: {', '.join(missing_keys)}")
        return report
    try:
        rule_pattern = re.compile(manifest["rule_id_pattern"])
    except (TypeError, re.error):
        report.error("MANIFEST", "rule_id_pattern 无效")
        return report

    for relative in manifest["required_files"]:
        if not isinstance(relative, str) or not (root / relative).is_file():
            report.error("REQUIRED", f"必要文件不存在: {relative}")

    text_extensions = set(manifest["text_extensions"])
    texts: dict[Path, str] = {}
    for path in sorted(root.rglob("*"), key=lambda item: item.as_posix()):
        if path.is_file() and path.suffix in text_extensions:
            text = _read_utf8(path, report, root)
            if text is not None:
                texts[path] = text
                for category, sensitive_pattern in SENSITIVE_PATTERNS.items():
                    for line_number, line in enumerate(text.splitlines(), start=1):
                        if sensitive_pattern.search(line):
                            report.warning("SENSITIVE_CANDIDATE", f"{path.relative_to(root).as_posix()}:{line_number}: {category}")

    normative = _expand_paths(root, manifest["normative_files"], manifest["normative_globs"])
    report.normative_files = len(normative)
    expected_normative = set(manifest["normative_files"])
    present_normative = {path.relative_to(root).as_posix() for path in normative}
    for missing in sorted(expected_normative - present_normative):
        report.error("NORMATIVE", f"规范性文件不存在: {missing}")
    non_normative = _expand_paths(root, [], manifest["non_normative_globs"])
    _validate_normative_scope(normative, non_normative, root, report)

    _validate_deprecated_paths(manifest["deprecated_paths"], root, report)

    allowed_roots: list[Path] = []
    for value in manifest["allowed_link_roots"]:
        allowed = (root / value).resolve()
        if _outside_allowed_roots(allowed, [root]):
            report.error("MANIFEST", f"allowed_link_roots 越过包根: {value}")
        else:
            allowed_roots.append(allowed)
    for path in normative:
        text = texts.get(path)
        if text is not None:
            _check_links(path, text, root, allowed_roots, report, texts, rule_pattern)

    readable_normative = [path for path in normative if path in texts]
    active = _scan_active_ids(readable_normative, texts, root, rule_pattern, report)
    migration_path = root / manifest["migration_file"]
    migration = _load_json(migration_path, report, root) if migration_path.is_file() else None
    planned = (
        _validate_migration(migration, normative, root, rule_pattern, active, manifest.get("package_version", ""), report)
        if migration is not None
        else {}
    )
    for overlap in sorted(set(active) & set(planned)):
        report.error("ID_STATE", f"规则 ID 不能同时为 active 和 planned: {overlap}")
    if manifest["require_no_planned_rules"] and planned:
        report.error("PLANNED_ID", "当前发布阶段不允许保留 planned 规则")
    if manifest["require_duplicate_candidates_resolved"] and isinstance(migration, dict):
        for item in migration.get("duplicate_candidates", []):
            if isinstance(item, dict) and item.get("status") != "implemented":
                report.error("DUPLICATE_CANDIDATE", f"重复候选尚未处置完成: {item.get('topic')}")

    scenario_path = root / manifest["scenario_file"]
    scenarios = _load_json(scenario_path, report, root) if scenario_path.is_file() else None
    if scenarios is not None:
        known_ids = set(active)
        if manifest.get("allow_planned_rule_ids"):
            known_ids.update(planned)
        _validate_scenarios(scenarios, manifest, known_ids, report)

    adaptation_path = root / manifest["adaptation_file"]
    adaptations = _load_json(adaptation_path, report, root) if adaptation_path.is_file() else None
    if adaptations is not None:
        _validate_adaptations(adaptations, manifest, set(active), report)

    review_path = root / manifest["heuristic_review_file"]
    review = _load_json(review_path, report, root) if review_path.is_file() else None
    if review is not None:
        candidates = _heuristic_duplicates(readable_normative, texts, root, int(manifest["heuristic_min_chars"]))
        _validate_heuristic_review(review, candidates, manifest["package_version"], report)
    return report


def print_report(report: Report) -> None:
    for message in report.errors:
        print(f"ERROR {message}")
    for message in report.warnings:
        print(f"WARNING {message}")
    result = "PASS" if not report.errors else "FAIL"
    print(
        f"{result}: text={report.checked_text_files}, normative={report.normative_files}, "
        f"active_ids={report.active_rule_ids}, planned_ids={report.planned_rule_ids}, "
        f"scenarios={report.scenarios}, adaptations={report.adaptations}, "
        f"heuristic={report.heuristic_candidates}/{report.reviewed_candidates}, "
        f"errors={len(report.errors)}, warnings={len(report.warnings)}"
    )


def main(argv: list[str] | None = None) -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent, help="约束包根目录")
    try:
        args = parser.parse_args(argv)
        report = validate_package(args.root)
        print_report(report)
        return EXIT_VALIDATION_FAILED if report.errors else EXIT_OK
    except (OSError, TypeError, ValueError, KeyError) as exc:
        print(f"TOOL_ERROR {type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_TOOL_ERROR


if __name__ == "__main__":
    raise SystemExit(main())

