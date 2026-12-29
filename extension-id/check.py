"""Check final extension archives without unpacking or executing their contents."""

import base64
import hashlib
import json
import os
from pathlib import Path
import posixpath
import re
import stat
import subprocess
import sys
import zipfile


class Invalid(Exception):
    pass


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Invalid("Duplicate JSON field")
    return result


def invalid_number(_):
    raise Invalid("Invalid JSON number")


def parse_json(text):
    return json.loads(text, object_pairs_hook=unique_fields, parse_constant=invalid_number)


def expected_ids(channels):
    if not isinstance(channels, list) or not channels:
        raise Invalid("Expected a nonempty channel list")
    expected = {}
    for channel in channels:
        if not isinstance(channel, dict) or channel.keys() != {"cws_item_id", "zips"}:
            raise Invalid("Each channel needs cws_item_id and zips")
        item, names = channel["cws_item_id"], channel["zips"]
        if not isinstance(item, str) or not re.fullmatch("[a-p]{32}", item):
            raise Invalid("Missing or invalid Chrome Web Store ID")
        if item in expected.values():
            raise Invalid("Repeated Chrome Web Store ID")
        if not isinstance(names, list) or not names:
            raise Invalid("Each channel needs at least one ZIP")
        for name in names:
            if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*\.[zZ][iI][pP]", name):
                raise Invalid("Invalid ZIP name")
            if name in expected:
                raise Invalid("Repeated ZIP name")
            expected[name] = item
    return expected


def ambiguous(name):
    # Artel rejects names that different extractors could map to manifest.json.
    if name.startswith("/") or re.search(r"[\\:\x00-\x1f\x7f]", name):
        return True
    return any(part != "." and part.endswith((".", " ")) for part in name.split("/"))


def read_key(path):
    with zipfile.ZipFile(path) as archive:
        matches = []
        for entry in archive.infolist():
            name = entry.orig_filename
            if ambiguous(name):
                raise Invalid("Ambiguous archive path")
            if posixpath.normpath(name).casefold() == "manifest.json":
                matches.append(entry)
        if len(matches) != 1 or matches[0].filename != "manifest.json":
            raise Invalid("Expected exactly one root manifest.json")
        entry = matches[0]
        if entry.file_size > 1024 * 1024 or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG):
            raise Invalid("Expected a regular manifest up to 1 MiB")
        manifest = parse_json(archive.read(entry).decode("utf-8"))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("key"), str):
        raise Invalid("Missing manifest key")
    return manifest["key"]


def extension_id(key):
    der = base64.b64decode(key, validate=True)
    # Compare the round trip so trailing bytes or another key format cannot pass.
    parsed = subprocess.run(
        ["/usr/bin/openssl", "pkey", "-pubin", "-inform", "DER", "-outform", "DER"],
        input=der, capture_output=True, timeout=5, check=False,
    )
    if not der or parsed.returncode or parsed.stdout != der:
        raise Invalid("Expected a DER SubjectPublicKeyInfo public key")
    return hashlib.sha256(der).hexdigest()[:32].translate(
        str.maketrans("0123456789abcdef", "abcdefghijklmnop")
    )


def main():
    if not os.environ.get("ZIP_DIRECTORY"):
        raise Invalid("Missing ZIP directory")
    directory = Path(os.environ["ZIP_DIRECTORY"])
    expected = expected_ids(parse_json(os.environ["CHANNELS"]))
    if directory.is_symlink() or {p.name for p in directory.iterdir()} != expected.keys():
        raise Invalid("The ZIP directory must match the channel list exactly")
    for name, item in expected.items():
        path = directory / name
        if path.is_symlink() or not path.is_file():
            raise Invalid(f"{name} must be a regular file")
        try:
            actual = extension_id(read_key(path))
        except Invalid as error:
            raise Invalid(f"{name}: {error}") from error
        if actual != item:
            raise Invalid(f"{name}: manifest key does not match the Artel channel")
        print(f"{name}: verified {actual}")


if __name__ == "__main__":
    try:
        main()
    except Invalid as error:
        sys.exit(str(error))
    except (KeyError, OSError, ValueError, RuntimeError, zipfile.BadZipFile, subprocess.TimeoutExpired):
        sys.exit("Cannot read channel data, ZIP, manifest or public key")
