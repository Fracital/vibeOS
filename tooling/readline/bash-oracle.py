#!/usr/bin/env python3
"""Capture real Bash Readline bytes and final buffer/point in a fresh PTY."""

import json
import os
import pty
import re
import select
import shlex
import signal
import subprocess
import sys
import time


HISTORY = ["echo alpha", "echo beta alpha", "echo gamma", "echo 'two words'"]
CASES = [
    ("reverse-search", ["\x12alpha", "\x1b"]),
    ("reverse-search-draft", ["draft\x12a", "\x1b"]),
    ("reverse-repeat", ["\x12alpha\x12", "\x1b"]),
    ("reverse-failure", ["\x12alpha\x12\x12", "\x1b"]),
    ("fail-switch", ["draft", "\x12alpha", "\x12", "\x12", "\x13", "\x1b"]),
    ("forward-search", ["\x12alpha\x12\x13", "\x1b"]),
    ("search-abort", ["draft\x02\x12alpha\x07"]),
    ("search-backspace", ["\x12betaz\x7f", "\x1b"]),
    ("search-arrow", ["\x12beta\x1b[D!"]),
    ("search-same-line", ["alpha beta alpha\x12alpha\x12", "\x1b"]),
    ("begin-end", ["echo abc\x01X\x05Y"]),
    ("backward-forward-char", ["abcdef\x02\x02\x06X"]),
    ("backward-forward-word", ["aa/bb.cc dd\x1bb\x1bb\x1bfX"]),
    ("ctrl-left-right", ["aa/bb.cc dd\x1b[1;5D\x1b[1;5D\x1b[1;5CX"]),
    ("kill-line", ["abc def\x01\x1bf\x0b\x19"]),
    ("unix-line-discard", ["abc def\x1bb\x15\x19"]),
    ("unix-word-rubout", ["abc a/b\x17\x19"]),
    ("kill-word", ["abc a/b\x01\x1bf\x1bd"]),
    ("backward-kill-word", ["abc a/b\x1b\x7f"]),
    ("backward-kill-line", ["abc def\x18\x7f\x19"]),
    ("kill-ring-yank-pop", ["one", "\x15", "two", "\x15", "\x19", "\x1by"]),
    ("coalesced-kills", ["one two three\x17\x17\x19"]),
    ("transpose-chars", ["abdc\x14"]),
    ("transpose-chars-middle", ["abcd\x01\x06\x14"]),
    ("transpose-words", ["abc/def,ghi\x1bt"]),
    ("upcase-word", ["a bc de\x01\x1bu"]),
    ("downcase-word", ["A BC DE\x01\x1b2\x1bl"]),
    ("capitalize-word", ["foo-BAR bAZ\x01\x1b3\x1bc"]),
    ("last-argument", ["echo \x1b."]),
    ("last-argument-repeat", ["echo \x1b.\x1b_"]),
    ("nth-argument", ["echo \x1b0\x1b."]),
    ("undo", ["abc\x01X\x1f"]),
    ("undo-group", ["abc\x1f"]),
    ("undo-ctrl-x", ["abc\x01X\x18\x15"]),
    ("revert-line", ["\x10\x01X\x1br"]),
    ("clear-screen", ["abc\x02\x0c"]),
    ("clear-display", ["abc\x02\x1b\x0c"]),
    ("delete-char", ["abc\x01\x04"]),
    ("quoted-insert-tab", ["abc\x16\t"]),
    ("quoted-insert-control", ["abc\x16\x01"]),
    ("quoted-insert-ctrl-q", ["abc\x11\t"]),
    ("beginning-history", ["draft\x1b<"]),
    ("end-history", ["draft\x1b<\x1b>"]),
    ("previous-next-history", ["draft\x10\x10\x0e"]),
    ("digit-argument", ["abc\x1b3\x02X"]),
    ("digit-argument-multi", ["abcdefghijklmnop\x1b1\x1b2\x02X"]),
    ("negative-argument", ["abcdef", "\x01", "\x1b-", "\x1b2", "\x02", "X"]),
    ("numeric-insert", ["\x1b4a"]),
    ("mark-exchange", ["abc\x01\x06\x00\x05\x18\x18X"]),
    ("character-search", ["abc def abc\x01\x1ddX"]),
    ("character-search-backward", ["abc def abc\x1b\x1ddX"]),
    ("delete-horizontal-space", ["abc   def\x01\x1bf\x1b\\"]),
    ("bracketed-paste", ["prefix \x1b[200~one\ttwo\x1b[201~"]),
    ("macro", ["\x18(", "a", "b", "\x18)", "\x18e"]),
]


def drain(fd, timeout=0.035):
    result = bytearray()
    end = time.monotonic() + 2
    while time.monotonic() < end and select.select([fd], [], [], timeout)[0]:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        result.extend(chunk)
    return bytes(result)


def record(name, chunks):
    pid, fd = pty.fork()
    if pid == 0:
        init = [
            "stty -ixon rows 24 cols 80",
            "history -c",
            *["history -s " + shlex.quote(line) for line in HISTORY],
            r"""bind -x '"\C-xz": printf "\n__STATE__%s:%s__END__\n" "$READLINE_POINT" "$READLINE_LINE"'""",
            "unset PROMPT_COMMAND",
        ]
        os.environ.update(
            TERM="xterm-256color", INPUTRC="/dev/null", HISTFILE="/dev/null",
            PS1="P> ", PROMPT_COMMAND="; ".join(init), LC_ALL="C.UTF-8",
        )
        os.execlp("bash", "bash", "--noprofile", "--norc", "-i")
    try:
        initial = drain(fd, 0.15)
        if b"P> " not in initial:
            raise RuntimeError(f"no Bash prompt: {initial!r}")
        output = []
        for chunk in chunks:
            os.write(fd, chunk.encode())
            output.append(drain(fd, 0.15 if chunk == "\x1b" else 0.04))
        os.write(fd, b"\x18z")
        probe = drain(fd, 0.15)
        match = re.search(rb"__STATE__(\d+):(.*?)__END__", probe, re.DOTALL)
        if not match:
            raise RuntimeError(f"no state for {name}: {probe!r}")
        return dict(
            name=name, chunks=chunks, screen=[x.decode("utf8", "replace") for x in output],
            point=int(match[1]), line=match[2].decode(),
        )
    finally:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        os.close(fd)


def main():
    names = set(sys.argv[1:])
    results = [record(name, chunks) for name, chunks in CASES if not names or name in names]
    print(json.dumps({
        "bash": subprocess.check_output(["bash", "--version"], text=True).splitlines()[0],
        "history": HISTORY, "term": "xterm-256color", "cols": 80, "rows": 24,
        "cases": results,
    }, indent=2, ensure_ascii=True))


if __name__ == "__main__":
    main()
