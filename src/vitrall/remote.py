"""The client side of the remote channel: where serve keeps its files, the serves of this user on this node, and
one request to one of them, with its token."""
from __future__ import annotations

import http.client
import json
import os
import re
import secrets
import socket
from pathlib import Path

FIELDS = ("host", "port", "token", "pid", "url", "started")


class RemoteError(Exception):
    """No serve to talk to: none is running for this user on this node (or on that port), or it does not answer."""


def state_dir() -> Path:
    """Where serve keeps its files: $VITRALL_STATE when set (and not empty), else ~/.vitrall."""
    return Path(os.environ.get("VITRALL_STATE") or Path.home() / ".vitrall")


def serve_host() -> str:
    """socket.gethostname(), with every character outside [A-Za-z0-9_.-] replaced by '_'."""
    return re.sub(r"[^A-Za-z0-9_.-]", "_", socket.gethostname())


def serve_paths(host: str, port: int) -> tuple[Path, Path]:
    """STATE/serve/HOST-PORT.json, and the temporary name in the same folder it is first written to."""
    path = state_dir() / "serve" / f"{host}-{port}.json"
    return path, path.with_name(f".{path.name}.{os.getpid()}-{secrets.token_hex(4)}.tmp")


def _integer(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _record(path: Path) -> dict | None:
    """The serve file's record, when it is a JSON object with the six fields; None otherwise."""
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(record, dict) or not all(field in record for field in FIELDS):
        return None
    if not (_integer(record["port"]) and _integer(record["pid"])):
        return None
    if not all(isinstance(record[field], str) for field in ("host", "token", "url", "started")):
        return None
    return record


def _running(pid: int) -> bool:
    """Whether pid is a running process of ours: os.kill(pid, 0) succeeds. POSIX only: on Windows os.kill ends
    the process, so servers() never calls this there."""
    if pid <= 0:  # 0 and negative numbers name process groups, not a process
        return False
    try:
        os.kill(pid, 0)
    except (ProcessLookupError, PermissionError):  # gone, or not ours
        return False
    except (OSError, OverflowError, ValueError):
        return False
    return True


def servers() -> list[dict]:
    """The records of the serve files of this host (STATE/serve/HOST-PORT.json) that parse as JSON objects with
    the six fields and whose pid is a running process, newest 'started' first; the other files are skipped. On
    Windows (os.name == 'nt') the pid is not checked, since os.kill there ends the process: every such record
    counts, and one whose serve has ended shows as the RemoteError of a serve that does not answer."""
    posix = os.name != "nt"
    host = serve_host()
    name = re.compile(re.escape(host) + r"-[0-9]+\.json")
    try:
        paths = sorted((state_dir() / "serve").glob(f"{host}-*.json"))
    except OSError:
        return []
    records = []
    for path in paths:
        if not name.fullmatch(path.name):
            continue
        record = _record(path)
        if record is not None and (not posix or _running(record["pid"])):
            records.append(record)
    records.sort(key=lambda record: record["started"], reverse=True)
    return records


def find_server(port: int | None = None) -> dict:
    """The newest record of servers(), or the one on port when given; RemoteError when there is none."""
    records = servers()
    if port is None:
        if not records:
            raise RemoteError(f"no vitrall serve is running for you on {serve_host()}: start one with vitrall serve")
        return records[0]
    for record in records:
        if record["port"] == port:
            return record
    raise RemoteError(f"no vitrall serve of yours on port {port} on {serve_host()}")


def call(record: dict, method: str, path: str, payload=None, timeout: float = 60) -> tuple[int, object]:
    """One request to the serve of record, at http://127.0.0.1:PORT, with its token in X-Vitrall-Token and payload
    as a JSON body when given: the status and the decoded JSON answer. RemoteError when the serve does not answer."""
    port = record["port"]
    headers = {"X-Vitrall-Token": record["token"]}
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        status, answer = response.status, response.read()
    except OSError as e:
        raise RemoteError(f"the vitrall serve on port {port} does not answer ({e.strerror or e})") from None
    finally:
        connection.close()
    return status, json.loads(answer)
