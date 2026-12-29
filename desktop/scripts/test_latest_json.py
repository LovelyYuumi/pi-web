import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("generate-latest-json.py")
spec = importlib.util.spec_from_file_location("generate_latest_json", SCRIPT)
mod = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(mod)


class LatestJsonTests(unittest.TestCase):
    def test_builds_manifest_for_macos_and_windows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in [
                "Pi-Studio-0.31.0-arm64.app.tar.gz",
                "Pi-Studio-0.31.0-x64.app.tar.gz",
                "Pi-Studio-0.31.0-x64-setup.exe",
            ]:
                (root / name).write_bytes(b"artifact-" + name.encode())
                (root / f"{name}.sig").write_text("SIG_" + name, encoding="utf-8")

            manifest = mod.build_manifest(
                tag="v0.31.0",
                repo="LovelyYuumi/pi-web",
                artifacts_dir=root,
                notes="Release notes",
                pub_date="2026-12-29T12:00:00Z",
                strict=True,
            )
            assert manifest is not None
            self.assertEqual(manifest["version"], "0.31.0")
            self.assertEqual(manifest["notes"], "Release notes")
            self.assertEqual(
                sorted(manifest["platforms"].keys()),
                ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"],
            )
            self.assertIn("sha256", manifest["platforms"]["windows-x86_64"])
            self.assertEqual(
                manifest["platforms"]["darwin-aarch64"]["url"],
                "https://github.com/LovelyYuumi/pi-web/releases/download/v0.31.0/Pi-Studio-0.31.0-arm64.app.tar.gz",
            )

    def test_strict_mode_rejects_missing_platform(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "Pi-Studio-0.31.0-arm64.app.tar.gz").write_bytes(b"mac")
            (root / "Pi-Studio-0.31.0-arm64.app.tar.gz.sig").write_text("SIG", encoding="utf-8")
            with self.assertRaises(ValueError):
                mod.build_manifest(tag="v0.31.0", repo="LovelyYuumi/pi-web", artifacts_dir=root, strict=True)


if __name__ == "__main__":
    unittest.main()
