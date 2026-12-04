#!/usr/bin/env python3
"""Validate the complete constraint package with one cross-platform command."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


INTEGRITY_FILE = "package_integrity.json"
TEXT_SUFFIXES = {".md", ".json", ".py", ".ps1", ".txt", ".yaml", ".yml"}
CONFLICT_RE = re.compile(r"(?m)^(<<<<<<<|=======|>>>>>>>)\s*$")
PROJECT_PATH_RE = re.compile(
    r"(?i)D:\\(?:pcbcs|xingshan|python\\EmbedKit)(?:\\|$)|"
    r"PRMT-[0-9A-Za-z-]+|Sheet1\.SchDoc"
)


def configure_utf8_stdio() -> None:
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is not None and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


@dataclass
class Step:
    name: str
    status: str
    details: dict[str, Any] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)


def integrity_bytes(path: Path) -> bytes:
    raw = path.read_bytes()
    if path.suffix.lower() in TEXT_SUFFIXES:
        return raw.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")
    return raw


def package_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for path in sorted(root.rglob("*")):
        if path.name == INTEGRITY_FILE or path.name == "__pycache__" or path.suffix == ".pyc":
            continue
        if path.is_symlink():
            raise ValueError(f"symbolic link is not allowed: {path.relative_to(root).as_posix()}")
        if path.is_file():
            files.append(path)
    return files


def build_integrity(root: Path) -> dict[str, Any]:
    manifest = json.loads((root / "constraints_manifest.json").read_text(encoding="utf-8"))
    entries = []
    for path in package_files(root):
        content = integrity_bytes(path)
        entries.append({
            "path": path.relative_to(root).as_posix(),
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest().upper(),
        })
    return {
        "schema_version": 1,
        "package_version": manifest["package_version"],
        "hash_algorithm": "SHA-256",
        "excluded_files": [INTEGRITY_FILE],
        "files": entries,
    }


def write_integrity(root: Path) -> dict[str, Any]:
    data = build_integrity(root)
    target = root / INTEGRITY_FILE
    temporary = root / f"{INTEGRITY_FILE}.tmp"
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    temporary.replace(target)
    return data


def verify_integrity(root: Path) -> Step:
    path = root / INTEGRITY_FILE
    errors: list[str] = []
    if not path.is_file():
        return Step("integrity", "FAIL", errors=[f"missing {INTEGRITY_FILE}"])
    try:
        recorded = json.loads(path.read_text(encoding="utf-8"))
        current = build_integrity(root)
    except (OSError, UnicodeError, json.JSONDecodeError, KeyError, ValueError) as exc:
        return Step("integrity", "FAIL", errors=[str(exc)])
    recorded_entries = {item["path"]: item for item in recorded.get("files", [])}
    current_entries = {item["path"]: item for item in current["files"]}
    missing = sorted(set(recorded_entries) - set(current_entries))
    extra = sorted(set(current_entries) - set(recorded_entries))
    changed = sorted(
        path_name
        for path_name in set(recorded_entries) & set(current_entries)
        if recorded_entries[path_name].get("size") != current_entries[path_name]["size"]
        or recorded_entries[path_name].get("sha256") != current_entries[path_name]["sha256"]
    )
    if recorded.get("package_version") != current.get("package_version"):
        errors.append("integrity package_version does not match constraints_manifest.json")
    errors.extend(f"missing file: {item}" for item in missing)
    errors.extend(f"unexpected file: {item}" for item in extra)
    errors.extend(f"hash mismatch: {item}" for item in changed)
    return Step(
        "integrity",
        "FAIL" if errors else "PASS",
        {"files": len(current_entries), "missing": len(missing), "extra": len(extra), "changed": len(changed)},
        errors,
    )


def check_release_identity(root: Path) -> Step:
    errors: list[str] = []
    try:
        manifest = json.loads((root / "constraints_manifest.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        return Step("release_identity", "FAIL", errors=[str(exc)])
    required = {
        "package_version": str,
        "release_stage": str,
        "production_ready": bool,
        "minimum_python_version": str,
        "target_operating_systems": list,
        "verified_operating_systems": list,
        "validation_command": str,
        "integrity_manifest": str,
    }
    for key, expected_type in required.items():
        if not isinstance(manifest.get(key), expected_type):
            errors.append(f"manifest field missing or invalid: {key}")
    if manifest.get("production_ready") is True and manifest.get("release_stage") != "stable":
        errors.append("production_ready=true requires release_stage=stable")
    if "supported_operating_systems" in manifest:
        errors.append("supported_operating_systems is ambiguous; use target_operating_systems and verified_operating_systems")
    targets = manifest.get("target_operating_systems", [])
    verified = manifest.get("verified_operating_systems", [])
    for field_name, values in (("target_operating_systems", targets), ("verified_operating_systems", verified)):
        if isinstance(values, list) and (
            any(not isinstance(value, str) or not value for value in values) or len(values) != len(set(values))
        ):
            errors.append(f"manifest field has invalid or duplicate values: {field_name}")
    if isinstance(targets, list) and isinstance(verified, list) and not set(verified).issubset(set(targets)):
        errors.append("verified_operating_systems must be a subset of target_operating_systems")
    merge_validation = manifest.get("merge_validation")
    if isinstance(merge_validation, dict) and "legacy_checker_unit_tests" in merge_validation:
        errors.append("legacy_checker_unit_tests is a stale manual statistic; only runtime-checked total_unit_tests is allowed")
    release_path = root.parent / "RELEASE.md"
    if release_path.is_file():
        release_text = release_path.read_text(encoding="utf-8")
        if str(manifest.get("package_version", "")) not in release_text:
            errors.append("RELEASE.md does not contain package_version")
        if "不具备正式生产发布资格" not in release_text and manifest.get("production_ready") is False:
            errors.append("RELEASE.md does not state the candidate boundary")
        for label, expected in (("目标操作系统", targets), ("已验证操作系统", verified)):
            match = re.search(rf"(?m)^- {label}：(.*)$", release_text)
            actual = re.findall(r"`([^`]+)`", match.group(1)) if match else []
            if actual != expected:
                errors.append(f"RELEASE.md {label} does not match constraints_manifest.json")
    return Step(
        "release_identity",
        "FAIL" if errors else "PASS",
        {
            "package_version": manifest.get("package_version"),
            "release_stage": manifest.get("release_stage"),
            "production_ready": manifest.get("production_ready"),
        },
        errors,
    )


def check_static_integrity(root: Path) -> Step:
    errors: list[str] = []
    json_count = 0
    python_count = 0
    powershell_count = 0
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root).as_posix()
        if path.name == "__pycache__" or path.suffix == ".pyc":
            errors.append(f"bytecode artifact: {relative}")
            continue
        if path.is_symlink():
            errors.append(f"symbolic link: {relative}")
            continue
        if not path.is_file() or path.suffix not in TEXT_SUFFIXES:
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="strict")
        except (OSError, UnicodeError) as exc:
            errors.append(f"strict UTF-8 failure: {relative}: {exc}")
            continue
        if CONFLICT_RE.search(text):
            errors.append(f"conflict marker: {relative}")
        if PROJECT_PATH_RE.search(text):
            errors.append(f"concrete project path: {relative}")
        if path.suffix == ".json":
            json_count += 1
            try:
                json.loads(text)
            except json.JSONDecodeError as exc:
                errors.append(f"JSON parse failure: {relative}: {exc}")
        elif path.suffix == ".py":
            python_count += 1
            try:
                compile(text, str(path), "exec")
            except SyntaxError as exc:
                errors.append(f"Python parse failure: {relative}: {exc}")
        elif path.suffix == ".ps1":
            powershell_count += 1

    manifest_path = root / "constraints_manifest.json"
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for relative in manifest.get("required_files", []):
                if not (root / relative).is_file():
                    errors.append(f"required file missing: {relative}")
        except (OSError, UnicodeError, json.JSONDecodeError):
            pass

    usage_path = root / "使用与接入说明.md"
    state_path = root / "references/统一项目状态详细规则.md"
    if usage_path.is_file() and state_path.is_file():
        usage = usage_path.read_text(encoding="utf-8")
        state = state_path.read_text(encoding="utf-8")
        root_entry = "AI嵌入式全栈开发约束/00-AI嵌入式全栈约束入口.md"
        ai_entry = ".ai/AI嵌入式全栈开发约束/00-AI嵌入式全栈约束入口.md"
        if not all(token in usage for token in (root_entry, ai_entry, "选择一种")):
            errors.append("usage guide has inconsistent root/.ai layouts")
        if not all(token in state for token in (root_entry, ai_entry, "不得同时保留两个指向不同副本的有效入口")):
            errors.append("state guide has inconsistent root/.ai layouts")

    agents_path = root.parent / "AGENTS.md"
    if agents_path.is_file():
        agents = agents_path.read_text(encoding="utf-8")
        entry = "AI嵌入式全栈开发约束/00-AI嵌入式全栈约束入口.md"
        if entry not in agents or not (root / "00-AI嵌入式全栈约束入口.md").is_file():
            errors.append("top-level AGENTS.md entry is invalid")

    shell = shutil.which("pwsh") or shutil.which("powershell")
    powershell_status = "NOT_AVAILABLE"
    if shell and powershell_count:
        powershell_status = "PASS"
        for path in sorted(root.rglob("*.ps1")):
            command = (
                "$tokens=$null;$errors=$null;"
                "[System.Management.Automation.Language.Parser]::ParseFile($env:CONSTRAINT_PS_PATH,[ref]$tokens,[ref]$errors)|Out-Null;"
                "if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1}"
            )
            environment = os.environ.copy()
            environment["CONSTRAINT_PS_PATH"] = str(path)
            completed = subprocess.run(
                [shell, "-NoProfile", "-Command", command],
                capture_output=True,
                text=True,
                encoding="utf-8",
                env=environment,
            )
            if completed.returncode:
                powershell_status = "FAIL"
                errors.append(f"PowerShell parse failure: {path.relative_to(root).as_posix()}: {completed.stdout}{completed.stderr}")
    return Step(
        "static_integrity",
        "FAIL" if errors else "PASS",
        {"json": json_count, "python": python_count, "powershell": powershell_count, "powershell_parse": powershell_status},
        errors,
    )


def run_command(name: str, command: list[str], root: Path) -> tuple[Step, str]:
    environment = os.environ.copy()
    environment.update({"PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"})
    completed = subprocess.run(command, cwd=root, capture_output=True, text=True, encoding="utf-8", env=environment)
    output = completed.stdout + completed.stderr
    errors = [] if completed.returncode == 0 else [output.strip() or f"exit code {completed.returncode}"]
    return Step(name, "PASS" if completed.returncode == 0 else "FAIL", {"exit_code": completed.returncode}, errors), output


def check_unit_test_count(step: Step, output: str, root: Path) -> None:
    match = re.search(r"Ran (\d+) tests", output)
    if not match:
        if step.status == "PASS":
            step.status = "FAIL"
            step.errors.append("unit test runner did not report the discovered test count")
        return
    actual_tests = int(match.group(1))
    step.details["tests"] = actual_tests
    try:
        manifest = json.loads((root / "constraints_manifest.json").read_text(encoding="utf-8"))
        expected_tests = manifest["merge_validation"]["total_unit_tests"]
    except (OSError, UnicodeError, json.JSONDecodeError, KeyError, TypeError):
        expected_tests = None
    step.details["expected_tests"] = expected_tests
    if not isinstance(expected_tests, int) or isinstance(expected_tests, bool):
        step.status = "FAIL"
        step.errors.append("constraints_manifest.json merge_validation.total_unit_tests must be an integer")
    elif actual_tests != expected_tests:
        step.status = "FAIL"
        step.errors.append(f"unit test count mismatch: discovered {actual_tests}, manifest records {expected_tests}")


def validate_all(root: Path) -> tuple[list[Step], dict[str, str]]:
    steps = [verify_integrity(root), check_release_identity(root), check_static_integrity(root)]
    outputs: dict[str, str] = {}
    software, outputs["software"] = run_command(
        "software_constraints", [sys.executable, "tools/check_constraints.py", "--root", "."], root
    )
    unit, outputs["unit_tests"] = run_command(
        "unit_tests", [sys.executable, "-m", "unittest", "discover", "-s", "tools/tests", "-p", "test_*.py", "-v"], root
    )
    hardware, outputs["hardware"] = run_command(
        "hardware_regression", [sys.executable, "tools/validate_hardware_constraints.py", "--root", ".", "--json"], root
    )
    software_match = re.search(r"errors=(\d+), warnings=(\d+)", outputs["software"])
    if software_match:
        software.details.update({"errors": int(software_match.group(1)), "warnings": int(software_match.group(2))})
    check_unit_test_count(unit, outputs["unit_tests"], root)
    try:
        payload = json.loads(outputs["hardware"].strip())
        hardware.details.update({"pass": payload["pass"], "fail": payload["fail"], "markdown": payload["markdown"]})
    except (json.JSONDecodeError, KeyError):
        if hardware.status == "PASS":
            hardware.status = "FAIL"
            hardware.errors.append("hardware validator did not return valid JSON")
    steps.extend([software, unit, hardware])
    return steps, outputs


def print_text(steps: list[Step]) -> None:
    for step in steps:
        details = " ".join(f"{key}={value}" for key, value in step.details.items())
        print(f"[{step.status}] {step.name}{' ' + details if details else ''}")
        for error in step.errors:
            print(f"  - {error}")
    status = "PASS" if all(step.status == "PASS" for step in steps) else "FAIL"
    print(f"PACKAGE VALIDATION {status}")


def main(argv: list[str] | None = None) -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--generate-integrity", action="store_true")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    if not root.is_dir():
        parser.error(f"constraint root does not exist: {root}")
    if sys.version_info < (3, 10):
        parser.error("Python 3.10 or later is required")
    if args.generate_integrity:
        data = write_integrity(root)
        print(f"WROTE {root / INTEGRITY_FILE} files={len(data['files'])}")
        return 0
    steps, _ = validate_all(root)
    success = all(step.status == "PASS" for step in steps)
    if args.json:
        print(json.dumps({"status": "PASS" if success else "FAIL", "steps": [step.__dict__ for step in steps]}, ensure_ascii=False, indent=2))
    else:
        print_text(steps)
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
