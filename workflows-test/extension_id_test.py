import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from zipfile import ZIP_DEFLATED, ZipFile


# Synthetic SPKIs and IDs computed independently with Node's crypto module.
KEY_A = (
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQD2Hn4/uSqE3Yh/ciI8xNfLtB/6WBCkgGOs"
    "E84b0khakYGFa8/35jMvr5N3X9nNN6LODWxOPOwSBWK4e0+hwDrmfRzvL3bSqhyw97vlRzrB"
    "2OFEuDERr/BPun+ZqUlmUNqULMSqh+A47tSsXMXal35yi08xeAqmWN9GuGWwY1UT7wIDAQAB"
)
KEY_B = (
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCnLTd3Hwmsff5v7x3m6RgihnUmqOfOKZfw"
    "C5wudqMjHQWN5rBkvoBnvnqyJ6aV21p3MwAsnpjnCwoa3T511cEV4uVPfrlwERXaxhqqLk7i"
    "o8UO2XIqwB24A4bfBL7t8AWNtw0lhWMdBZMglUszAmQKNjrPxPxEuPwitSkoxPp2vwIDAQAB"
)
ID_A = "icdjiamkihhaahkhaflamobnfaimheoi"
ID_B = "cneldiikggnfnkccmahkifimcepkaoad"


class ExtensionIdTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.channels = [
            {"cws_item_id": ID_A, "zips": ["a.zip", "a-alt.zip"]},
            {"cws_item_id": ID_B, "zips": ["b.zip"]},
        ]
        self.write_zip("a.zip", KEY_A)
        self.write_zip("a-alt.zip", KEY_A)
        self.write_zip("b.zip", KEY_B)

    def write_zip(self, name, key):
        with ZipFile(self.root / name, "w", ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps({"key": key}))

    def check(self, expected=1):
        result = subprocess.run(
            ["/usr/bin/python3", "-I", "-B", "extension-id/check.py"],
            cwd=Path(__file__).resolve().parents[1],
            env={"PATH": os.environ["PATH"], "ZIP_DIRECTORY": str(self.root),
                 "CHANNELS": json.dumps(self.channels)},
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_all_submissions_match(self):
        self.check(0)

    def test_second_archive_must_match_its_own_channel(self):
        self.write_zip("a-alt.zip", KEY_B)
        self.check()

    def test_unlisted_archive(self):
        self.write_zip("extra.zip", KEY_A)
        self.check()

    def test_missing_archive(self):
        (self.root / "b.zip").unlink()
        self.check()

    def test_duplicate_assignment(self):
        self.channels[0]["zips"].append("a.zip")
        self.check()

    def test_channel_without_store_id(self):
        self.channels[1] = {"own_extension_id": ID_B, "zips": ["b.zip"]}
        self.check()

    def test_empty_submission(self):
        for path in self.root.iterdir():
            path.unlink()
        self.channels = []
        self.check()

    def test_invalid_zip(self):
        (self.root / "b.zip").write_bytes(b"not an archive")
        self.check()

    def test_ambiguous_root_manifest(self):
        with ZipFile(self.root / "b.zip", "a") as archive:
            archive.writestr("./manifest.json", json.dumps({"key": KEY_B}))
        self.check()

    def test_windows_alias_of_manifest(self):
        with ZipFile(self.root / "b.zip", "a") as archive:
            archive.writestr("manifest.json.", json.dumps({"key": KEY_A}))
        self.check()

    def test_invalid_manifest(self):
        for body in (json.dumps({"key": KEY_B, "number": float("nan")}), "{", "{}", '{"key":"!"}', '{"key":"YQ=="}',
                     f'{{"key":"{KEY_A}","key":"{KEY_B}"}}'):
            with self.subTest(body=body):
                with ZipFile(self.root / "b.zip", "w") as archive:
                    archive.writestr("manifest.json", body)
                self.check()


if __name__ == "__main__":
    unittest.main()
