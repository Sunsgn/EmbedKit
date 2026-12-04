from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path


PACKAGE_ROOT = Path(__file__).resolve().parents[2]


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


VALIDATOR = load_module("validate_package", PACKAGE_ROOT / "tools" / "validate_package.py")
HARDWARE = load_module("validate_hardware_constraints", PACKAGE_ROOT / "tools" / "validate_hardware_constraints.py")


class PackageValidatorTests(unittest.TestCase):
    def make_minimal_package(self, directory: Path) -> None:
        (directory / "constraints_manifest.json").write_text(
            json.dumps({"package_version": "test"}), encoding="utf-8"
        )
        (directory / "payload.md").write_text("# Payload\n", encoding="utf-8")
        VALIDATOR.write_integrity(directory)

    def test_integrity_detects_missing_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_minimal_package(root)
            (root / "payload.md").unlink()
            result = VALIDATOR.verify_integrity(root)
            self.assertEqual("FAIL", result.status)
            self.assertTrue(any("missing file" in error for error in result.errors))

    def test_integrity_passes_after_generation(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_minimal_package(root)
            result = VALIDATOR.verify_integrity(root)
            self.assertEqual("PASS", result.status)
            self.assertEqual([], result.errors)

    def test_integrity_normalizes_text_line_endings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_minimal_package(root)
            before = VALIDATOR.build_integrity(root)
            (root / "payload.md").write_bytes(b"# Payload\r\n")
            after = VALIDATOR.build_integrity(root)
            self.assertEqual(before, after)
            self.assertEqual("PASS", VALIDATOR.verify_integrity(root).status)

    def test_integrity_detects_unexpected_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_minimal_package(root)
            (root / "unexpected.md").write_text("# Unexpected\n", encoding="utf-8")
            result = VALIDATOR.verify_integrity(root)
            self.assertEqual("FAIL", result.status)
            self.assertTrue(any("unexpected file" in error for error in result.errors))

    def test_integrity_detects_hash_change(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_minimal_package(root)
            (root / "payload.md").write_text("# Changed\n", encoding="utf-8")
            result = VALIDATOR.verify_integrity(root)
            self.assertEqual("FAIL", result.status)
            self.assertTrue(any("hash mismatch" in error for error in result.errors))

    def test_static_check_detects_concrete_project_path(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "leak.md").write_text("D:\\pcbcs\\private\\source.c\n", encoding="utf-8")
            result = VALIDATOR.check_static_integrity(root)
            self.assertEqual("FAIL", result.status)
            self.assertTrue(any("concrete project path" in error for error in result.errors))

    def test_release_identity_rejects_invalid_release_claims(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "package"
            root.mkdir()
            (root / "constraints_manifest.json").write_text(
                json.dumps(
                    {
                        "package_version": "test",
                        "release_stage": "candidate",
                        "production_ready": True,
                        "minimum_python_version": "3.10",
                        "target_operating_systems": ["Windows", "Linux", "macOS"],
                        "verified_operating_systems": ["Windows", "Linux"],
                        "validation_command": "python tools/validate_package.py --root .",
                        "integrity_manifest": "package_integrity.json",
                    }
                ),
                encoding="utf-8",
            )
            (root.parent / "RELEASE.md").write_text(
                "# test\n\n- 目标操作系统：`Windows`、`Linux`、`macOS`\n- 已验证操作系统：`Windows`\n",
                encoding="utf-8",
            )
            result = VALIDATOR.check_release_identity(root)
            self.assertEqual("FAIL", result.status)
            self.assertTrue(any("release_stage=stable" in error for error in result.errors))
            self.assertTrue(any("已验证操作系统" in error for error in result.errors))
            manifest = json.loads((root / "constraints_manifest.json").read_text(encoding="utf-8"))
            manifest["merge_validation"] = {"total_unit_tests": 27}
            (root / "constraints_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            unit_step = VALIDATOR.Step("unit_tests", "PASS")
            VALIDATOR.check_unit_test_count(unit_step, "Ran 28 tests\n\nOK\n", root)
            self.assertEqual("FAIL", unit_step.status)
            self.assertTrue(any("discovered 28, manifest records 27" in error for error in unit_step.errors))

    def test_current_package_static_and_release_identity_pass(self) -> None:
        static = VALIDATOR.check_static_integrity(PACKAGE_ROOT)
        identity = VALIDATOR.check_release_identity(PACKAGE_ROOT)
        self.assertEqual([], static.errors)
        self.assertEqual([], identity.errors)
        manifest = json.loads((PACKAGE_ROOT / "constraints_manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(["Windows", "Linux", "macOS"], manifest["target_operating_systems"])
        self.assertEqual(["Windows"], manifest["verified_operating_systems"])
        self.assertEqual(28, manifest["merge_validation"]["total_unit_tests"])
        self.assertNotIn("legacy_checker_unit_tests", manifest["merge_validation"])

    def test_current_hardware_regression_remains_68(self) -> None:
        result = HARDWARE.validate(PACKAGE_ROOT, [], None)
        self.assertEqual([], result.errors)
        self.assertEqual(68, len(result.passes))
        self.assertEqual(86, result.markdown)

    def test_hardware_regression_rejects_missing_package(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            result = HARDWARE.validate(Path(temporary), [], None)
            self.assertTrue(result.errors)
            self.assertTrue(any("required file missing" in error for error in result.errors))

    def test_hardware_regression_rejects_forbidden_token(self) -> None:
        result = HARDWARE.validate(PACKAGE_ROOT, ["DRC_VERIFIED"], None)
        self.assertTrue(any("forbidden project token" in error for error in result.errors))


if __name__ == "__main__":
    unittest.main()
