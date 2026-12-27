"""Exit 1 if the frozen engine holds test files, working notes or a path of
the Mac it was built on.

Usage: engine/.venv/bin/python tools/check-engine-bundle.py dist/tal-engine
"""

import os
import re
import sys

TEST_FILE = re.compile(r"(^|/)(tests?|__tests__)/|(^|/)(test_[^/]*|[^/]*_test|conftest)\.pyc?$")
TEST_MODULE = re.compile(r"(^|\.)(tests?|conftest|test_\w+)(\.|$)")
NOTES = re.compile(r"\b(founder|advisor|backlog|worklog|handover|claudelink)\b", re.I)


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, (tuple, frozenset)):
        for v in value:
            yield from strings(v)
    elif hasattr(value, "co_consts"):
        yield value.co_filename
        yield from strings(value.co_consts)


def problems_in_module(name: str, code, home: str) -> list[str]:
    out = [f"test module {name}"] if TEST_MODULE.search(name) else []
    texts = list(strings(code))
    if any(home in t for t in texts):
        out.append(f"build path in module {name}")
    if name.split(".")[0] == "engine" and any(NOTES.search(t) for t in texts):
        out.append(f"note in module {name}")
    return out


def main() -> int:
    from PyInstaller.archive.readers import CArchiveReader

    root = sys.argv[1]
    home = os.path.expanduser("~")
    bad, files = [], 0
    for folder, _, names in os.walk(root):
        for n in names:
            path = os.path.join(folder, n)
            rel = os.path.relpath(path, root)
            files += 1
            if TEST_FILE.search(rel):
                bad.append(f"test file {rel}")
            with open(path, "rb") as fh:
                if home.encode() in fh.read():
                    bad.append(f"build path in file {rel}")
    archive = CArchiveReader(os.path.join(root, "tal-engine")).open_embedded_archive("PYZ.pyz")
    for name in archive.toc:
        bad += problems_in_module(name, archive.extract(name), home)
    if bad:
        print("the engine holds things it should not:", file=sys.stderr)
        for line in bad[:30]:
            print(f"  {line}", file=sys.stderr)
        return 1
    print(f"engine contents checked: {files} files, {len(archive.toc)} modules")
    return 0


if __name__ == "__main__":
    sys.exit(main())
