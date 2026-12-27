"""The check that runs on every frozen engine."""

import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_engine_bundle", REPO / "tools" / "check-engine-bundle.py")
bundle = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bundle)
HOME = "/Users/someone"


def _problems(name, source):
    return bundle.problems_in_module(name, compile(source, "x.py", "exec"), HOME)


def test_a_clean_module_passes():
    assert _problems("engine.server", "def f():\n    'Starts it.'\n    return ('a', 1)") == []


def test_what_does_not_belong_is_named():
    assert _problems("google.genai.tests.a", "x = 1") == ["test module google.genai.tests.a"]
    assert _problems("lib", f"d = {{'k': ('{HOME}/python', 2)}}") == ["build path in module lib"]
    assert _problems("engine.a", "def f():\n    'see the backlog'") == ["note in module engine.a"]
    assert _problems("socket", "def f():\n    'the listen backlog'") == []


def test_test_files_are_recognised():
    assert bundle.TEST_FILE.search("_internal/google/genai/tests/a.py")
    assert not bundle.TEST_FILE.search("_internal/latest.py")


def test_the_build_runs_it():
    assert "tools/check-engine-bundle.py dist/tal-engine" in (REPO / "tools" / "build-engine.sh").read_text()
