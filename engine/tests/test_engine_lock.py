"""The engine is built only from the exact, hashed set in requirements.lock."""

import importlib.util
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_engine_lock", REPO / "tools" / "check-engine-lock.py")
lock = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lock)
TEXT = (REPO / "engine" / "requirements.lock").read_text(encoding="utf-8")


def test_every_package_is_pinned_with_a_hash():
    entries = [e for e in re.split(r"\n(?=[A-Za-z0-9])", re.sub(r"(?m)^\s*#.*\n", "", TEXT)) if e.strip()]
    assert len(entries) == len(lock.locked(TEXT)) > 50
    for e in entries:
        assert re.match(r"[A-Za-z0-9._-]+==\S+", e) and "--hash=sha256:" in e, e[:80]


def test_the_build_tools_are_locked_too():
    assert {"pip", "pyinstaller"} <= lock.locked(TEXT).keys()


def test_differences_are_reported():
    assert lock.differences({"a": "1"}, {"a": "1"}) == []
    assert lock.differences({"a": "1"}, {"a": "2"}) == ["a: locked 1, installed 2"]
    assert lock.differences({"a": "1"}, {}) == ["a: locked 1, installed no"]
    assert lock.differences({}, {"b": "3"}) == ["b: locked no, installed 3"]


def test_the_lock_meets_the_stated_minimums():
    from packaging.requirements import Requirement

    have = lock.locked(TEXT)
    for line in (REPO / "engine" / "requirements.txt").read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            r = Requirement(line)
            assert r.specifier.contains(have[lock.normalize(r.name)], prereleases=True), line


def test_the_engine_build_checks_the_lock():
    assert "tools/check-engine-lock.py engine/requirements.lock" in (REPO / "tools" / "build-engine.sh").read_text()
