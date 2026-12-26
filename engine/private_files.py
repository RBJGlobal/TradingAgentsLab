"""Files the engine writes are readable and writable by their owner only."""

from __future__ import annotations

import os
import sys
from pathlib import Path

_SQLITE_SIDE_FILES = ("", "-wal", "-shm", "-journal")


def use_private_umask() -> None:
    """Every file and folder this process creates from here on is owner-only."""
    os.umask(0o077)


def tighten(path: Path) -> None:
    """Make an existing regular file owner-only. Links are left alone."""
    try:
        if path.is_symlink() or not path.is_file():
            return
        if path.stat().st_mode & 0o077:
            os.chmod(path, 0o600, follow_symlinks=False)
    except OSError as exc:
        sys.stderr.write(f"[files] could not make {path.name} private ({type(exc).__name__})\n")


def tighten_sqlite(db: Path) -> None:
    """The database and the side files SQLite keeps next to it."""
    for suffix in _SQLITE_SIDE_FILES:
        tighten(db.with_name(db.name + suffix))
