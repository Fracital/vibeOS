#!/usr/bin/env python3
"""Native Bash interactive oracle. Each input line follows a real PTY prompt."""
import errno
import json
import os
from pathlib import Path
import pty
import select
import signal
import subprocess
import sys
import tempfile
import termios
import time

fixture = json.loads(Path(__file__).with_name("options-oracle.json").read_text())
prompt = b"__DSH_OPTIONS_PROMPT__ "
records = []
raw = bytearray()
with tempfile.TemporaryDirectory(prefix="dsh-options-oracle-") as scratch:
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(scratch)
        attrs = termios.tcgetattr(0)
        attrs[3] &= ~termios.ECHO
        termios.tcsetattr(0, termios.TCSANOW, attrs)
        os.execve("/bin/bash", ["bash", "--noprofile", "--norc", "--noediting", "-i"], {
            "PATH": "/usr/bin:/bin", "HOME": scratch, "TERM": "dumb", "LC_ALL": "C",
            "PS1": prompt.decode(), "PS2": "__CONT__ ", "HISTFILE": "/dev/null",
        })

    def receive(until_prompt):
        data = bytearray()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            ready, _, _ = select.select([fd], [], [], max(0, deadline - time.monotonic()))
            if not ready:
                break
            try:
                chunk = os.read(fd, 65536)
            except OSError as err:
                if err.errno == errno.EIO:
                    return bytes(data), False
                raise
            if not chunk:
                return bytes(data), False
            raw.extend(chunk)
            data.extend(chunk)
            if until_prompt and data.endswith(prompt):
                return bytes(data[:-len(prompt)]), True
        raise RuntimeError("Bash prompt/exit timeout: " + repr(bytes(data)))

    reaped = False
    try:
        _, alive = receive(True)
        assert alive
        for case in fixture:
            line = case["line"]
            os.write(fd, line.encode() + b"\n")
            output, alive = receive(True)
            if alive:
                assert not case.get("exits"), line
                os.write(fd, b"echo $?\n")
                status_bytes, alive = receive(True)
                assert alive
                status = int(status_bytes.strip())
            else:
                assert case.get("exits"), (line, output)
                _, wait = os.waitpid(pid, 0)
                reaped = True
                status = os.waitstatus_to_exitcode(wait)
            records.append({"line": line, "output": output.decode().replace("\r\n", "\n"),
                            "status": status, "exits": not alive})
        assert reaped
    finally:
        os.close(fd)
        if not reaped:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
version = subprocess.check_output(["/bin/bash", "--version"], text=True).splitlines()[0]
result = {"version": version, "cases": records, "rawPty": raw.decode()}
if len(sys.argv) == 2:
    Path(sys.argv[1]).write_text(json.dumps(result, indent=2) + "\n")
else:
    print(json.dumps(result))
