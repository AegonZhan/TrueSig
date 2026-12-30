import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parent.parent
ENGINE = ROOT / "engine" / "introspect_py.py"


def query(payload):
    proc = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", str(ENGINE)],
        input=json.dumps(payload).encode("utf-8"),
        capture_output=True,
    )
    return proc.returncode, json.loads(proc.stdout.decode("utf-8"))


class TestPyIntrospect(unittest.TestCase):
    def test_json_dumps_signature(self):
        code, data = query({"package": "json", "symbol": "dumps"})
        self.assertEqual(code, 0)
        self.assertTrue(data["data_only"])
        self.assertTrue(data["exists"])
        self.assertIn("json.dumps(", data["signature"])
        names = [p["name"] for p in data["parameters"]]
        self.assertIn("obj", names)
        self.assertIn("ensure_ascii", names)

    def test_pdfplumber_open_if_available(self):
        code, data = query({"package": "pdfplumber", "symbol": "open"})
        self.assertEqual(code, 0)
        self.assertTrue(data["data_only"])
        if data["exists"]:
            self.assertIn("pdfplumber.open(", data["signature"])

    def test_hallucinated_symbol_returns_suggestions(self):
        code, data = query({"package": "json", "symbol": "parse_strict"})
        self.assertEqual(code, 0)
        self.assertFalse(data["exists"])
        self.assertIsInstance(data["suggestions"], list)

    def test_close_match_suggestion_for_typo(self):
        code, data = query({"package": "json", "symbol": "dumpp"})
        self.assertEqual(code, 0)
        self.assertFalse(data["exists"])
        self.assertIn("json.dumps", data["suggestions"])

    def test_optparse_deprecated(self):
        code, data = query({"package": "optparse", "symbol": "OptionParser"})
        self.assertEqual(code, 0)
        self.assertTrue(data["exists"])
        self.assertTrue(data["deprecated"])

    def test_invalid_package_rejected(self):
        code, data = query({"package": "os;rm -rf /", "symbol": "system"})
        self.assertNotEqual(code, 0)
        self.assertEqual(data["error"], "InvalidPackageName")

    def test_dunder_symbol_rejected(self):
        code, data = query({"package": "json", "symbol": "__import__"})
        self.assertNotEqual(code, 0)
        self.assertEqual(data["error"], "ForbiddenSymbol")


    def test_rejects_untrusted_imports_and_invalid_segments(self):
        for pkg, sym in [("this", "s"), ("json.", "loads"), ("json", "x.2"),
                         ("json", "loads."), (["json"], "dumps"), ("json", None)]:
            with self.subTest(pkg=pkg, sym=sym):
                code, data = query({"package": pkg, "symbol": sym})
                self.assertNotEqual(code, 0)
                self.assertIn("error", data)

    def test_version_components_and_nested_suggestions(self):
        _, data = query({"package": "json", "symbol": "dumpp.child",
                         "version": str(sys.version_info.minor)})
        self.assertFalse(data["version_match"])
        self.assertIn("json.dumps", data["suggestions"])

    def test_source_and_signature_failure_are_nonfatal(self):
        from unittest.mock import patch
        from engine.introspect_py import inspect_symbol
        with patch("inspect.getsource", side_effect=OSError()), \
                patch("inspect.signature", side_effect=RuntimeError()):
            data = inspect_symbol({"package": "json", "symbol": "dumps"})
        self.assertTrue(data["exists"])
        self.assertTrue(data["warnings"])
        self.assertEqual(data["parameters"], [])


if __name__ == "__main__":
    unittest.main()
