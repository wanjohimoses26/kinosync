#!/usr/bin/env python3
"""Bump version in Cargo.toml, web/package.json, and CHANGELOG.md for release."""
import datetime
import json
import re
import sys
from pathlib import Path

if len(sys.argv) != 2 or not re.match(r"^\d+\.\d+\.\d+$", sys.argv[1]):
    print("Usage: python3 tools/bump_release.py X.Y.Z", file=sys.stderr)
    sys.exit(2)

version = sys.argv[1]
today = datetime.date.today().isoformat()

# 1. Cargo.toml
cargo_path = Path("Cargo.toml")
cargo = cargo_path.read_text(encoding="utf-8")
cargo_new, n = re.subn(r'(?m)^version\s*=\s*"[^"]+"', f'version = "{version}"', cargo, count=1)
assert n == 1, "Could not update version in Cargo.toml"
cargo_path.write_text(cargo_new, encoding="utf-8")

# 2. web/package.json
pkg_path = Path("web/package.json")
pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
pkg["version"] = version
pkg_path.write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")

# 3. CHANGELOG.md
cl_path = Path("CHANGELOG.md")
cl = cl_path.read_text(encoding="utf-8")
m = re.search(r"(?ms)^## \[Unreleased\]\s*\n(.*?)(?=^## \[|\Z)", cl)
if m and m.group(1).strip():
    unreleased_body = m.group(1).strip()
    replacement = f"## [Unreleased]\n\n## [{version}] - {today}\n\n{unreleased_body}\n\n"
    cl_new = cl[: m.start()] + replacement + cl[m.end() :]
    cl_path.write_text(cl_new, encoding="utf-8")
elif f"## [{version}]" not in cl:
    print(f"ERROR: Add release notes under '## [Unreleased]' in CHANGELOG.md first.", file=sys.stderr)
    sys.exit(1)

print(f"Bumped KinoSync to v{version}")
