"""Files the engine writes are owner-only, including ones from older versions."""

import os
import sqlite3
import stat

import pytest

from engine import private_files, storage


def _mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


@pytest.fixture
def open_umask():
    old = os.umask(0o022)
    yield
    os.umask(old)


def test_new_files_are_owner_only(tmp_path, open_umask):
    before = tmp_path / "before"
    before.write_text("x")
    assert _mode(before) == 0o644  # the control: this is what the fix changes
    private_files.use_private_umask()
    after = tmp_path / "after"
    after.write_text("x")
    (tmp_path / "folder").mkdir()
    assert _mode(after) == 0o600
    assert _mode(tmp_path / "folder") == 0o700


def test_an_existing_database_is_tightened(tmp_path, open_umask, monkeypatch):
    db = tmp_path / "sessions.db"
    sqlite3.connect(db).close()
    db.touch()
    os.chmod(db, 0o644)
    monkeypatch.setenv("TAL_SESSIONS_DB", str(db))
    storage._reset_for_tests()
    try:
        storage._ensure_initialized()
        for name in os.listdir(tmp_path):
            assert _mode(tmp_path / name) == 0o600, name
    finally:
        monkeypatch.undo()
        storage._reset_for_tests()


def test_a_link_is_left_alone(tmp_path, open_umask):
    target = tmp_path / "target"
    target.write_text("x")
    link = tmp_path / "link"
    link.symlink_to(target)
    private_files.tighten(link)
    assert _mode(target) == 0o644


def test_the_engine_sets_the_umask_before_it_writes():
    import inspect

    from engine import __main__ as entry

    src = inspect.getsource(entry.main)
    assert src.index("use_private_umask()") < src.index("_write_pidfile(")
