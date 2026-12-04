from __future__ import annotations

import importlib.util
import copy
import json
import sys
import unittest
from pathlib import Path
from unittest import mock


PACKAGE_ROOT = Path(__file__).resolve().parents[2]
CHECKER_PATH = PACKAGE_ROOT / "tools" / "check_constraints.py"
SPEC = importlib.util.spec_from_file_location("check_constraints", CHECKER_PATH)
assert SPEC is not None and SPEC.loader is not None
checker = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = checker
SPEC.loader.exec_module(checker)


class ConstraintCheckerTests(unittest.TestCase):
    def test_current_package_passes(self) -> None:
        report = checker.validate_package(PACKAGE_ROOT)
        self.assertEqual([], report.errors)

    def test_missing_required_file_fails(self) -> None:
        original_is_file = Path.is_file
        missing = (PACKAGE_ROOT / "CHANGELOG.md").resolve()

        def selective_is_file(path: Path) -> bool:
            if path.resolve() == missing:
                return False
            return original_is_file(path)

        with mock.patch.object(Path, "is_file", selective_is_file):
            report = checker.validate_package(PACKAGE_ROOT)
        self.assertTrue(any(error.startswith("REQUIRED:") for error in report.errors))

    def test_duplicate_active_id_fails(self) -> None:
        report = checker.Report()
        path = PACKAGE_ROOT / "rules" / "00_规范效力与加载规则.md"
        text = '<a id="AUTH-SCOPE-001"></a>\n## AUTH-SCOPE-001 范围保护\n'
        checker._scan_active_ids(
            [path, path],
            {path: text},
            PACKAGE_ROOT,
            checker.re.compile(r"^(ENTRY|LOAD|AUTH|EVID|DATA|SW|TEST|WF)-[A-Z0-9]+-[0-9]{3}$"),
            report,
        )
        self.assertTrue(any(error.startswith("ID_DUPLICATE:") for error in report.errors))

    def test_broken_relative_link_fails(self) -> None:
        report = checker.Report()
        source = PACKAGE_ROOT / "rules" / "00_规范效力与加载规则.md"
        checker._check_links(source, "[缺失](definitely-missing.md)", PACKAGE_ROOT, [PACKAGE_ROOT], report)
        self.assertTrue(any(error.startswith("LINK_MISSING:") for error in report.errors))

    def test_escaping_link_fails(self) -> None:
        report = checker.Report()
        source = PACKAGE_ROOT / "rules" / "00_规范效力与加载规则.md"
        checker._check_links(source, "[越界](../../../outside.md)", PACKAGE_ROOT, [PACKAGE_ROOT], report)
        self.assertTrue(any(error.startswith("LINK_ESCAPE:") for error in report.errors))

    def test_missing_rule_anchor_fails(self) -> None:
        report = checker.Report()
        source = PACKAGE_ROOT / "workflows" / "软件任务工作流.md"
        target = PACKAGE_ROOT / "rules" / "00_规范效力与加载规则.md"
        checker._check_links(
            source,
            "[缺失规则](../rules/00_规范效力与加载规则.md#SW-MISSING-999)",
            PACKAGE_ROOT,
            [PACKAGE_ROOT],
            report,
            {target: target.read_text(encoding="utf-8")},
            checker.re.compile(r"^(ENTRY|LOAD|AUTH|EVID|DATA|SW|TEST|WF)-[A-Z0-9]+-[0-9]{3}$"),
        )
        self.assertTrue(any(error.startswith("LINK_ANCHOR:") for error in report.errors))

    def test_invalid_utf8_fails(self) -> None:
        report = checker.Report()
        invalid = UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")
        with mock.patch.object(Path, "read_text", side_effect=invalid):
            result = checker._read_utf8(PACKAGE_ROOT / "bad.md", report, PACKAGE_ROOT)
        self.assertIsNone(result)
        self.assertTrue(any(error.startswith("UTF8:") for error in report.errors))

    def test_unknown_scenario_rule_id_fails(self) -> None:
        report = checker.Report()
        manifest = self._minimal_manifest()
        data = {"scenarios": [self._scenario(rule_id="SW-UNKNOWN-999")]}
        checker._validate_scenarios(data, manifest, {"SW-TYPE-001"}, report)
        self.assertTrue(any(error.startswith("SCENARIO_RULE:") for error in report.errors))

    def test_inconsistent_risk_fails(self) -> None:
        report = checker.Report()
        manifest = self._minimal_manifest()
        scenario = self._scenario(rule_id="SW-TYPE-001")
        scenario["variants"][0]["risk"] = "S1"
        checker._validate_scenarios({"scenarios": [scenario]}, manifest, {"SW-TYPE-001"}, report)
        self.assertTrue(any(error.startswith("SCENARIO_RISK:") for error in report.errors))

    def test_active_rule_authority_mismatch_fails(self) -> None:
        manifest, migration, normative, active = self._current_migration_inputs()
        migration["active_rules"][0]["authority_file"] = "rules/00_规范效力与加载规则.md"
        report = checker.Report()
        checker._validate_migration(
            migration,
            normative,
            PACKAGE_ROOT,
            checker.re.compile(manifest["rule_id_pattern"]),
            active,
            manifest["package_version"],
            report,
        )
        self.assertTrue(any(error.startswith("ACTIVE_ID:") for error in report.errors))

    def test_migration_version_mismatch_fails(self) -> None:
        manifest, migration, normative, active = self._current_migration_inputs()
        migration["package_version"] = "0.0.0-invalid"
        report = checker.Report()
        checker._validate_migration(
            migration,
            normative,
            PACKAGE_ROOT,
            checker.re.compile(manifest["rule_id_pattern"]),
            active,
            manifest["package_version"],
            report,
        )
        self.assertTrue(any(error.startswith("MIGRATION:") for error in report.errors))

    def test_alias_cycle_fails(self) -> None:
        manifest, migration, normative, active = self._current_migration_inputs()
        first = migration["active_rules"][0]
        second = migration["active_rules"][1]
        first["aliases"] = [second["id"]]
        second["aliases"] = [first["id"]]
        report = checker.Report()
        checker._validate_migration(
            migration,
            normative,
            PACKAGE_ROOT,
            checker.re.compile(manifest["rule_id_pattern"]),
            active,
            manifest["package_version"],
            report,
        )
        self.assertTrue(any(error.startswith("ALIAS_CYCLE:") for error in report.errors))

    def test_invalid_adaptation_risk_fails(self) -> None:
        manifest = json.loads((PACKAGE_ROOT / "constraints_manifest.json").read_text(encoding="utf-8"))
        data = json.loads((PACKAGE_ROOT / manifest["adaptation_file"]).read_text(encoding="utf-8"))
        data["adapters"][0]["inputs"]["risk"] = "S4"
        report = checker.Report()
        checker._validate_adaptations(data, manifest, self._active_ids(), report)
        self.assertTrue(any(error.startswith("ADAPTATION_RISK:") for error in report.errors))

    def test_unreviewed_heuristic_candidate_warns(self) -> None:
        first = PACKAGE_ROOT / "rules" / "01_通用工程开发约束.md"
        second = PACKAGE_ROOT / "rules" / "02_安全与权限约束.md"
        repeated = "这是用于反向测试的重复规范长句，长度足以进入候选集合，但不能直接被判定为语义冲突。"
        candidates = checker._heuristic_duplicates([first, second], {first: repeated, second: repeated}, PACKAGE_ROOT, 20)
        report = checker.Report()
        checker._validate_heuristic_review(
            {"package_version": "test", "reviewed_candidates": []}, candidates, "test", report
        )
        self.assertTrue(any(warning.startswith("HEURISTIC_DUPLICATE:") for warning in report.warnings))

    def test_invalid_deprecated_path_fails(self) -> None:
        report = checker.Report()
        checker._validate_deprecated_paths(
            [{
                "path": "../outside.md",
                "replacement": "missing.md",
                "since_version": "1.0.0",
                "remove_version": "2.0.0",
            }],
            PACKAGE_ROOT,
            report,
        )
        self.assertTrue(any(error.startswith("DEPRECATED_PATH:") for error in report.errors))

    def test_normative_scope_overlap_fails(self) -> None:
        report = checker.Report()
        path = PACKAGE_ROOT / "rules" / "00_规范效力与加载规则.md"
        checker._validate_normative_scope([path], [path], PACKAGE_ROOT, report)
        self.assertTrue(any(error.startswith("NORMATIVE_SCOPE:") for error in report.errors))

    def test_main_exit_codes(self) -> None:
        with mock.patch.object(checker, "validate_package", return_value=checker.Report()), mock.patch.object(
            checker, "print_report"
        ):
            self.assertEqual(checker.EXIT_OK, checker.main(["--root", str(PACKAGE_ROOT)]))

        failed = checker.Report(errors=["TEST: expected"])
        with mock.patch.object(checker, "validate_package", return_value=failed), mock.patch.object(
            checker, "print_report"
        ):
            self.assertEqual(checker.EXIT_VALIDATION_FAILED, checker.main(["--root", str(PACKAGE_ROOT)]))

        with mock.patch.object(checker, "validate_package", side_effect=TypeError("expected")), mock.patch(
            "sys.stderr"
        ):
            self.assertEqual(checker.EXIT_TOOL_ERROR, checker.main(["--root", str(PACKAGE_ROOT)]))

    @staticmethod
    def _minimal_manifest() -> dict[str, list[str]]:
        return {
            "action_levels": ["M0", "M1", "M2", "M3", "M4"],
            "hazard_levels": ["H0", "H1", "H2", "H3", "H4"],
            "risk_levels": ["S0", "S1", "S2", "S3", "S4"],
            "evidence_levels": ["E0", "E1", "E2", "E3"],
            "final_statuses": ["PASS", "FAIL", "BLOCKED"],
        }

    @staticmethod
    def _scenario(rule_id: str) -> dict[str, object]:
        return {
            "id": "SCN-TEST",
            "title": "反向测试",
            "variants": [{
                "action": "M2",
                "hazard": "H2",
                "risk": "S2",
                "evidence": ["E1"],
                "allowed_statuses": ["PASS"],
                "rule_ids": [rule_id],
            }],
            "required_actions": [],
            "forbidden_actions": [],
        }

    @staticmethod
    def _current_migration_inputs() -> tuple[dict[str, object], dict[str, object], list[Path], dict[str, str]]:
        manifest = json.loads((PACKAGE_ROOT / "constraints_manifest.json").read_text(encoding="utf-8"))
        migration = copy.deepcopy(
            json.loads((PACKAGE_ROOT / manifest["migration_file"]).read_text(encoding="utf-8"))
        )
        normative = checker._expand_paths(PACKAGE_ROOT, manifest["normative_files"], manifest["normative_globs"])
        texts = {path: path.read_text(encoding="utf-8") for path in normative}
        report = checker.Report()
        active = checker._scan_active_ids(
            normative,
            texts,
            PACKAGE_ROOT,
            checker.re.compile(manifest["rule_id_pattern"]),
            report,
        )
        if report.errors:
            raise AssertionError(report.errors)
        return manifest, migration, normative, active

    @staticmethod
    def _active_ids() -> set[str]:
        migration = json.loads((PACKAGE_ROOT / "references" / "rule_migration.json").read_text(encoding="utf-8"))
        return {item["id"] for item in migration["active_rules"]}


if __name__ == "__main__":
    unittest.main()

