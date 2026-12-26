"""Exit 1 unless the running Python environment is exactly the locked set.

Usage: engine/.venv/bin/python tools/check-engine-lock.py engine/requirements.lock
"""

import re
import sys
from importlib.metadata import distributions

OWN_PACKAGES = {"tradingagents"}


def normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def locked(text: str) -> dict[str, str]:
    found = {}
    for m in re.finditer(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)", text, re.M):
        found[normalize(m.group(1))] = m.group(2)
    return found


def differences(want: dict[str, str], have: dict[str, str]) -> list[str]:
    out = []
    for name in sorted(want.keys() | have.keys()):
        w, h = want.get(name), have.get(name)
        if w != h:
            out.append(f"{name}: locked {w or 'no'}, installed {h or 'no'}")
    return out


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as fh:
        want = locked(fh.read())
    have = {normalize(d.metadata["Name"]): d.version for d in distributions()}
    for own in OWN_PACKAGES:
        have.pop(own, None)
    bad = differences(want, have)
    if not want:
        bad = ["the lock file lists no packages"]
    if bad:
        print("engine/.venv is not the locked set:", file=sys.stderr)
        for line in bad:
            print(f"  {line}", file=sys.stderr)
        print("fix: pip install --require-hashes --no-deps -r engine/requirements.lock", file=sys.stderr)
        return 1
    print(f"{len(want)} packages match the lock")
    return 0


if __name__ == "__main__":
    sys.exit(main())
