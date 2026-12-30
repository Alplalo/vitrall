"""The gate `ssh_link`: `vitrall FILE` typed in an SSH session opens its window on the computer the session comes from.

An sshd of the gate's own (127.0.0.1, a key and a configuration in its folder) is the cluster, two terminals are two people's
computers, both on one account, connected at once with `ssh` as they always type it, after `vitrall link`. Each gets its own
window, a real one, headless; it is closed, or left open, and both sessions end at once, nothing left behind. What is not a
session typed in a terminal is the real ssh, its arguments untouched; what asks the mailbox for anything but a page gets nothing;
a session begun from another has its windows too, on the first computer; a session without the link says today's lines; `vitrall link --remove` gives the startup file back to the byte."""
from __future__ import annotations

import contextlib
import fcntl
import os
import pty
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import termios
import threading
import time
import uuid
from pathlib import Path

from . import browsers
from .common import ROOT, fail

PDB = ROOT / "tests" / "data" / "pdb"
SSHD = "/usr/sbin/sshd"
OPENED = "opening a window on your computer, through this SSH session"
CLOSED = "the window was closed: vitrall ends (--stay keeps it running)"
STARTUP = "# a startup file of the user's own\nalias here='ssh -F {cfg} here'\nPS1='near$ '"  # no newline at its end

ASK = """\
import json, os, socket, stat, sys
from vitrall import mailbox
boxes = mailbox.mailboxes()
print("BOXES", len(boxes), {oct(stat.S_IMODE(os.stat(b.path).st_mode)) for b in boxes})
path = boxes[0].path
token = "a" * 32
for asked in ({"slot": 0, "token": "http://example.org/"}, {"slot": 0, "token": token + "&x=1"}, {"slot": 99, "token": token}, {"slot": -1, "token": token},
              {"slot": True, "token": token}, {"token": token}, {"url": "http://example.org/"}, [1], "open", None):
    with socket.socket(socket.AF_UNIX) as line:
        line.settimeout(10)
        line.connect(str(path))
        line.sendall(json.dumps(asked).encode() + b"\\n")
        print("ASKED", json.dumps(asked), "GOT", repr(line.recv(200)))
"""

WAYS = """\
import glob, os, stat
from vitrall import mailbox
print("WAYS", [oct(stat.S_IMODE(os.stat(p).st_mode)) for b in mailbox.mailboxes() for p in glob.glob(f"{b.path}.*")])
"""


HOLD = """\
import os, signal, socket, sys, time
from vitrall import mailbox
path = mailbox.mailboxes()[0].path + ".0"
line = socket.socket(socket.AF_UNIX)
line.bind(path)
os.chmod(path, 0o600)
line.listen()
signal.signal(signal.SIGTERM, lambda *_: (os.unlink(path), os._exit(0)))
print("HOLDS", flush=True)
time.sleep(600)
"""


class Terminal:
    """A shell in a terminal of its own, typed into; what it says is kept."""

    def __init__(self, command: list[str], env: dict, cwd: Path):
        ours, theirs = pty.openpty()

        def own_terminal():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.process = subprocess.Popen(command, stdin=theirs, stdout=theirs, stderr=theirs, env=env, cwd=cwd, preexec_fn=own_terminal)
        os.close(theirs)
        self.line, self.text = ours, ""
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        with contextlib.suppress(OSError):
            while data := os.read(self.line, 1 << 16):
                self.text += re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]|\r", "", data.decode("utf-8", "replace"))

    def type(self, words: str) -> None:
        os.write(self.line, (words + "\n").encode())

    def wait(self, what: str, seconds: float = 60, since: int = 0) -> float:
        """How long until the terminal says `what`, after its first `since` characters."""
        start = time.time()
        while what not in self.text[since:]:
            if time.time() - start > seconds:
                fail(f"ssh_link: {what!r} not said in {seconds:.0f} s; the terminal said: {self.text[-1800:]!r}")
            time.sleep(0.1)
        return time.time() - start

    def run(self, words: str, seconds: float = 60) -> str:
        """What a command typed says, until it ends."""
        mark, since = uuid.uuid4().hex, len(self.text)
        self.type(f"{words}; echo {mark[:9]}''{mark[9:]}")
        self.wait(mark, seconds, since)
        return self.text[since:].split(mark)[0]

    def close(self) -> None:
        with contextlib.suppress(OSError):
            os.killpg(self.process.pid, 9)
        self.process.wait()


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@contextlib.contextmanager
def cluster(folder: Path):
    """The sshd; yields the ssh configuration whose host `here` is it."""
    if not os.path.exists(SSHD):
        fail(f"ssh_link needs {SSHD} (Ubuntu: openssh-server)")
    for name in ("host", "key"):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(folder / name)], check=True)
    port, own = free_port(), folder / "sshd.conf"
    own.write_text(f"Port {port}\nListenAddress 127.0.0.1\nHostKey {folder}/host\nAuthorizedKeysFile {folder}/key.pub\nPidFile none\nUsePAM no\n"
                   "StrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n")
    config = folder / "ssh.conf"
    config.write_text(f"Host here\n HostName 127.0.0.1\n Port {port}\n IdentityFile {folder}/key\n IdentitiesOnly yes\n UserKnownHostsFile {folder}/known\n"
                      " StrictHostKeyChecking no\n LogLevel ERROR\n")
    with (folder / "sshd.txt").open("w") as log:
        process = subprocess.Popen([SSHD, "-D", "-e", "-f", str(own)], stdout=log, stderr=log, stdin=subprocess.DEVNULL)
    try:
        for _ in range(100):
            with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), 1):
                break
            time.sleep(0.1)
        else:
            fail(f"ssh_link: the gate's sshd does not answer: {(folder / 'sshd.txt').read_text()[-800:]}")
        yield config
    finally:
        process.terminate()
        process.wait(timeout=20)


def check(gates) -> None:
    exe = gates.browser()
    tags, profiles = zip(*(browsers.own_profile(exe, "window") for _ in range(2)))
    folder = Path(tempfile.mkdtemp(prefix="vlink-"))
    opened: list[Terminal] = []
    base = {key: value for key, value in gates.environment().items()
            if key not in ("SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS", "VITRALL_STATE", "TMUX", "BASH_ENV")}
    vitrall = [sys.executable, "-B", "-m", "vitrall.cli"]
    try:
        with cluster(folder) as config:
            home, near, far = folder / "home", folder / "near", folder / "far"
            for each in (home, near, far, folder / "bin"):
                each.mkdir()
            startup, first = home / ".bashrc", STARTUP.format(cfg=config)
            startup.write_text(first)
            near_env = base | {"HOME": str(home), "SHELL": "/bin/bash", "TMPDIR": str(near), "TERM": "xterm", "VITRALL_BROWSER_ARGS": "--headless=new"}
            for _ in range(2):
                done = subprocess.run([*vitrall, "link"], env=near_env, capture_output=True, text=True, timeout=60)
                if done.returncode or str(startup) not in done.stdout:
                    fail(f"ssh_link: `vitrall link` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            if startup.read_text().count("function ssh") != 1 or not startup.read_text().startswith(first):
                fail(f"ssh_link: `vitrall link` twice leaves {startup.read_text()!r}")

            def terminal(k: int, **more) -> Terminal:
                opened.append(Terminal(["bash", "--rcfile", str(startup), "-i"], near_env | {"VITRALL_BROWSER_PROFILE": profiles[k]} | more, folder))
                opened[-1].wait("near$ ")
                return opened[-1]

            untouched(terminal(0, PATH=f"{folder / 'bin'}:{base['PATH']}"), folder, config)
            without_vitrall(near_env | {"PATH": f"{folder / 'bin'}:{base['PATH']}"}, folder, config, opened)

            # Two people, one account, at once: `here` is an alias of theirs for ssh.
            people = [terminal(k) for k in range(2)]
            for each in people:
                each.type("here")
            states = [folder / f"state{k}" for k in range(2)]
            setting = f"cd {far}; export PYTHONPATH={ROOT / 'src'} PYTHONDONTWRITEBYTECODE=1; vitrall() {{ {shlex.quote(sys.executable)} -m vitrall.cli \"$@\"; }}"
            for each, state in zip(people, states):
                said = each.run(f"{setting}; export VITRALL_STATE={state}; echo CONNECTED ${{SSH_CONNECTION:+yes}}")
                if "CONNECTED yes" not in said:
                    fail(f"ssh_link: `here` opened no SSH session: {said!r}")
            for name, entry in (("cage", "1L2Y"), ("dna", "1BNA")):
                shutil.copy(PDB / f"{entry}.pdb", far / f"{name}.pdb")
            (far / "ask.py").write_text(ASK)
            (far / "ways.py").write_text(WAYS)
            hostile(people[0].run(f"{shlex.quote(sys.executable)} ask.py"))
            for each, words in zip(people, ("vitrall cage.pdb", "vitrall dna.pdb &")):
                each.type(words)
            for each in people:
                each.wait(OPENED, 60)

            def shown(k: int) -> str:
                return subprocess.run([*vitrall, "cmd", "objects"], env=base | {"VITRALL_STATE": str(states[k])}, capture_output=True, text=True,
                                      timeout=60).stdout.strip()

            for k, name in enumerate(("cage", "dna")):
                deadline = time.time() + 30
                while not (got := shown(k)).startswith(f"{name} (structure"):
                    if time.time() > deadline:
                        fail(f"ssh_link: the window of person {k + 1} shows {got!r}, not {name}; their terminal said {people[k].text[-1500:]!r}")
                    time.sleep(0.5)
                if "over SSH" in people[k].text or people[k].text.count(OPENED) != 1:
                    fail(f"ssh_link: with its window open, the terminal of person {k + 1} said {people[k].text[-1500:]!r}")
            sockets(people[1])

            # The first closes the window, which ends vitrall, and leaves; the second leaves with the window open.
            if browsers.stop(exe, tags[0], profiles[0]) < 1:
                fail("ssh_link: the first person's window is not in their own browser profile")
            people[0].wait(CLOSED, 40)
            if not shown(1).startswith("dna (structure"):
                fail("ssh_link: closing one person's window took the other's away")
            for each, how in zip(people, ("its window closed", "its window open")):
                since = len(each.text)
                each.type("exit")
                took = each.wait("near$ ", 30, since)
                if took > 12:
                    fail(f"ssh_link: a session with {how} took {took:.0f} s to end after `exit`")
            left(folder, near, states)

            onward(people[0], folder, config, setting, shown, lambda: browsers.stop(exe, tags[0], profiles[0]), profiles[1])
            left(folder, near, states)

            # Without the link, what is said today, and how to have it.
            plain = people[0]
            plain.type(f"command ssh -F {config} here")
            plain.run(f"{setting}; export VITRALL_STATE={states[0]}")
            said = plain.run(f"HOME={home} SHELL=/bin/bash vitrall link; echo GAVE $?")
            if "GAVE 1" not in said or "on your own computer" not in said:
                fail(f"ssh_link: `vitrall link` in a session with no way back said {said!r}")
            since = len(plain.text)
            plain.type("vitrall cage.pdb")
            plain.wait("vitrall link", 30, since)
            if "over SSH: ssh -N -L" not in plain.text[since:] or OPENED in plain.text[since:]:
                fail(f"ssh_link: without the link the terminal said {plain.text[-1500:]!r}")

            done = subprocess.run([*vitrall, "link", "--remove"], env=near_env, capture_output=True, text=True, timeout=60)
            if done.returncode or startup.read_text() != first:
                fail(f"ssh_link: `vitrall link --remove` gave {done.returncode} and leaves {startup.read_text()!r}, not {first!r}")
    finally:
        for each in opened:
            each.close()
        for tag, profile in zip(tags, profiles):
            browsers.stop(exe, tag, profile)
        shutil.rmtree(folder, ignore_errors=True)
    print("ssh_link: `vitrall FILE` in an SSH session opens its window where the session comes from, each of two people on one account their "
          "own, and the sessions end clean; git's, scp's and scripts' ssh is untouched")


def onward(person: Terminal, folder: Path, config: Path, setting: str, shown, close, other: str) -> None:
    """From the session of a computer to one more, `beyond`, `ssh` there being the shell's function after `vitrall link`: `vitrall FILE` opens
    its window on the person's own, on a way of the first session that is free, its first one held; both sessions then end at once, and
    leave nothing. A browser started on the computer between would have the profile `other`. One window: a headless browser takes no second."""
    before = set(Path("/tmp").glob(".vitrall-*"))
    middle, there, python = folder / "middle", folder / "beyond", shlex.quote(sys.executable)
    for each in (middle, there):
        each.mkdir()
    (folder / "far" / "hold.py").write_text(HOLD)
    with cluster(there) as second:
        with config.open("a") as file:
            file.write(second.read_text().replace("Host here", "Host beyond"))
        person.type("here")
        person.run(f"{setting}; export VITRALL_STATE={folder / 'state0'} TMPDIR={middle} VITRALL_BROWSER_ARGS=--headless=new VITRALL_BROWSER_PROFILE={shlex.quote(other)}")
        said = person.run(f"unset -f ssh; HOME={middle} SHELL=/bin/bash vitrall link; . {middle}/.bashrc; PS1='middle$ '; type ssh | head -1")
        if "ssh is a function" not in said:
            fail(f"ssh_link: `vitrall link` in a session that has its windows said {said!r}")
        since = len(person.text)
        person.type(f"{python} hold.py &")
        person.wait("HOLDS", 20, since)
        person.type(f"ssh -F {config} beyond")
        person.run(f"{setting}; export VITRALL_STATE={folder / 'state1'}")
        hostile(person.run(f"{python} ask.py"))
        since = len(person.text)
        person.type("vitrall dna.pdb")
        person.wait(OPENED, 60, since)
        waits(lambda: shown(1).startswith("dna (structure"), 30, lambda: f"the window of a session begun from another shows {shown(1)!r}, not dna: {person.text[since:]!r}")
        modes = {oct(p.stat().st_mode & 0o777) for p in set(Path("/tmp").glob(".vitrall-*")) - before if p.exists()}
        if modes != {"0o600"}:
            fail(f"ssh_link: the sockets of a session begun from another have the modes {modes}, not their user's alone")
        since = len(person.text)
        if close() < 1:
            fail("ssh_link: the window of a session begun from another is not in the person's own browser profile")
        person.wait(CLOSED, 40, since)
        for what, prompt in (("begun from another", "middle$ "), ("it was begun from", "near$ ")):
            since = len(person.text)
            person.type("exit")
            took = person.wait(prompt, 30, since)
            if took > 12:
                fail(f"ssh_link: the session {what} took {took:.0f} s to end after `exit`")
            if prompt == "middle$ ":
                waits(lambda: "WAYS ['0o600']" in person.run(f"{python} ways.py"), 10, lambda: f"a session begun from another, and ended, left its ways taken: {person.text[-400:]!r}")
                person.run("kill %1; wait")
        waits(lambda: not [p for p in middle.iterdir() if p.name.startswith("vitrall-ssh-")], 10, lambda: f"the sessions left {list(middle.iterdir())} on the computer between")


def waits(what, seconds: float, why) -> None:
    deadline = time.time() + seconds
    while not what():
        if time.time() > deadline:
            fail(f"ssh_link: {why()}")
        time.sleep(0.3)


def untouched(terminal: Terminal, folder: Path, config: Path) -> None:
    """With an `ssh` that writes its arguments down: those of a session typed in a terminal gain the ways, any others go as they are."""
    said, stand_in = folder / "asked.txt", folder / "bin" / "ssh"
    real = shutil.which("ssh")
    stand_in.write_text(f"#!/bin/sh\ncase \" $* \" in *\" -G \"*) exec {real} \"$@\";; esac\nprintf '%s\\n' \"$*\" >> {said}\n")
    stand_in.chmod(0o755)
    for words, given in (("ssh -F {c} here ls -l", None), ("ssh -F {c} -N here", None), ("ssh -F {c} -o RemoteCommand=ls here", None),
                         ("ssh -F {c} -o ExitOnForwardFailure=yes here", None), ("echo x | ssh -F {c} here", "-F {c} here"), ("ssh -F {c} here | cat", "-F {c} here"),
                         ("bash -c 'ssh -F {c} here'", "-F {c} here"), ("ssh -V", None)):
        said.write_text("")
        terminal.run(words.format(c=config))
        want = (given or words.removeprefix("ssh ")).format(c=config)
        if said.read_text() != want + "\n":
            fail(f"ssh_link: `{words}` typed in a terminal ran ssh with {said.read_text()!r}, not {want!r}")
    for words, given in (("here", "-F {c} here"), ("ssh -F {c} -p 22 here", "-F {c} -p 22 here")):
        said.write_text("")
        terminal.run(words.format(c=config))
        got = said.read_text()
        if not got.startswith("-R /tmp/.vitrall-") or not got.endswith(f" {given.format(c=config)}\n"):
            fail(f"ssh_link: `{words}` typed in a terminal ran ssh with {got!r}")


def without_vitrall(env: dict[str, str], folder: Path, config: Path, opened: list[Terminal]) -> None:
    """Linked from a copy of vitrall that is then an older one, a half-copied one and one that fails: ssh is the ssh that was typed, and says why."""
    package, home, said, out = folder / "lib" / "vitrall", folder / "home2", folder / "asked.txt", folder / "out.txt"
    home.mkdir()
    for damage, file, text in (("an older vitrall", "link.py", None), ("a half-copied vitrall", "link.py", "def ssh("),
                               ("a vitrall that fails", "link.py", "def ssh(args):\n    raise RuntimeError('no')\n"),
                               ("a vitrall that does not load", "__init__.py", "raise OSError('no')\n")):
        shutil.rmtree(package, ignore_errors=True)
        shutil.copytree(ROOT / "src" / "vitrall", package, ignore=shutil.ignore_patterns("__pycache__"))
        own = env | {"HOME": str(home)}
        subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "link"], env=own | {"PYTHONPATH": str(package.parent)}, capture_output=True, timeout=60, check=True)
        if text is None:
            (package / file).unlink()
        else:
            (package / file).write_text(text)
        opened.append(Terminal(["bash", "--rcfile", str(home / ".bashrc"), "-i"], own | {"PS1": "near$ "}, folder))
        typed = opened[-1]
        for words in (f"-F {config} here", f"-F {config} here ls"):
            said.write_text("")
            told = typed.run(f"ssh {words} > {out}")
            if said.read_text() != words + "\n" or "vitrall link" not in told or out.read_text():
                fail(f"ssh_link: with {damage}, `ssh {words}` ran ssh with {said.read_text()!r}, wrote {out.read_text()!r} and said {told[-600:]!r}")
        typed.close()


def hostile(said: str) -> None:
    """What ask.py asked of the mailbox: one mailbox, the user's alone, and no answer to anything that is no page's."""
    if "BOXES 1 {'0o600'}" not in said:
        fail(f"ssh_link: one session has not one mailbox of its user's alone: {said!r}")
    answers = re.findall(r"^ASKED (.*) GOT (.*)$", said, re.M)
    if len(answers) != 10 or any(got != "b''" for _, got in answers):
        fail(f"ssh_link: the mailbox answers what it should not: {answers} {said[-600:]!r}")


def sockets(terminal: Terminal) -> None:
    """The page's own socket is the user's alone."""
    said = terminal.run(f"{shlex.quote(sys.executable)} ways.py")
    if "WAYS ['0o600']" not in said:
        fail(f"ssh_link: a session with one window open has not one page's socket, its user's alone: {said!r}")


def left(folder: Path, near: Path, states: list[Path]) -> None:
    """Nothing of the sessions: the helpers' folders, the serves' files."""
    deadline = time.time() + 10
    while there := [str(p.relative_to(folder)) for place in (near, *states) for p in place.rglob("*") if not p.is_dir() or p.name.startswith("vitrall-ssh-")]:
        if time.time() > deadline:
            fail(f"ssh_link: the sessions left {there}")
        time.sleep(0.2)
