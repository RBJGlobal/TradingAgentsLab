"""The real engine process: handshake on stdout, credentials on stdin,
an ack per push. Started by the app (pidfile set) it stops when stdin
closes; started by hand it keeps serving."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def _readline(proc, timeout=20.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        line = proc.stdout.readline()
        if line:
            return line.decode().strip()
        time.sleep(0.05)
    raise AssertionError("no line from engine")


def test_push_ack_and_survives_stdin_eof(tmp_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith("TAL_")}
    env["TAL_SESSIONS_DB"] = str(tmp_path / "s.db")
    proc = subprocess.Popen(
        [sys.executable, "-m", "engine"], cwd=REPO, env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        hs = json.loads(_readline(proc))
        assert set(hs) == {"port", "token"}
        push = {"seq": 7, "type": "secrets", "secrets": {"llm": {"openai": "CANARYsubprocKEY0001"}}}
        proc.stdin.write((json.dumps(push) + "\n").encode())
        proc.stdin.flush()
        assert json.loads(_readline(proc)) == {"ack": 7}
        proc.stdin.close()  # EOF: the engine must keep running
        url = f"http://127.0.0.1:{hs['port']}/health"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {hs['token']}"})
        deadline = time.time() + 20
        while True:
            try:
                with urllib.request.urlopen(req, timeout=2) as r:
                    assert r.status == 200
                break
            except OSError:
                if time.time() > deadline:
                    raise
                time.sleep(0.2)
        assert proc.poll() is None
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        err = proc.stderr.read()
    assert b"CANARYsubprocKEY0001" not in err


def test_app_started_engine_stops_when_stdin_closes(tmp_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith("TAL_")}
    env["TAL_SESSIONS_DB"] = str(tmp_path / "s.db")
    env["TAL_ENGINE_PIDFILE"] = str(tmp_path / "engine.pid")
    proc = subprocess.Popen(
        [sys.executable, "-m", "engine"], cwd=REPO, env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        json.loads(_readline(proc))
        push = {"seq": 1, "type": "secrets", "secrets": {"llm": {"openai": "CANARYsubprocKEY0002"}}}
        proc.stdin.write((json.dumps(push) + "\n").encode())
        proc.stdin.flush()
        assert json.loads(_readline(proc)) == {"ack": 1}
        proc.stdin.close()
        proc.wait(timeout=20)  # it stops by itself
    finally:
        if proc.poll() is None:
            proc.kill()
