"""A PDB entry by its code: its mmCIF file, downloaded from the RCSB PDB once and kept in STATE/pdb. The core's only
use of the network: the command line's (`vitrall 4g73`, `vitrall open 4g73`) and the server's (POST /api/library
{"code"}, which the view's `open 4g73` and `add 4g73` ask for)."""
from __future__ import annotations

import http.client
import os
import re
import stat
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

from .remote import state_dir

DEFAULT_URL = "https://files.rcsb.org/download"
URL_VARIABLE = "VITRALL_PDB_URL"  # another place to download from: how the tests reach a server of their own
CODE = re.compile(r"[0-9][A-Za-z0-9]{3}")
BLOCK = 1 << 16
# What a DownloadError says went wrong (its problem): the word is not a code; the PDB has no such entry; the entry could
# not be had otherwise (the PDB not reached, or its copy not read or not kept). The server answers 400, 404 and 502.
NOT_A_CODE = "not a code"
NO_SUCH_ENTRY = "no such entry"
NOT_REACHED = "not reached"


class DownloadError(Exception):
    """An entry that cannot be downloaded: its message is the plain text the user reads, its problem NOT_A_CODE,
    NO_SUCH_ENTRY or NOT_REACHED."""

    def __init__(self, message: str, problem: str = NOT_REACHED):
        super().__init__(message)
        self.problem = problem


def is_pdb_code(word: str) -> bool:
    """Whether word is a PDB code: four characters, a digit then three letters or digits, case ignored."""
    return CODE.fullmatch(word) is not None


def entry_path(code: str) -> Path:
    """Where the entry's mmCIF file is kept: STATE/pdb/CODE.cif, CODE upper case."""
    return state_dir() / "pdb" / f"{code.upper()}.cif"


def kept(code: str) -> Path | None:
    """The entry's kept file, when one is there, a file and not empty; else None. Looked at with one stat: a missing
    file is a miss; any other error (a folder that cannot be read) a DownloadError, so no download starts."""
    path = entry_path(code)
    try:
        status = path.stat()
    except FileNotFoundError:
        return None
    except OSError as e:
        raise DownloadError(f"{code.upper()}: its kept copy {path} could not be read ({_reason(e)})") from None
    return path if stat.S_ISREG(status.st_mode) and status.st_size > 0 else None


def base_url() -> str:
    """Where entries are downloaded from: $VITRALL_PDB_URL when set and not empty, else the RCSB PDB's."""
    return (os.environ.get(URL_VARIABLE) or DEFAULT_URL).rstrip("/")


def _reason(error: BaseException) -> str:
    """The error's own text: an HTTP status's line, a URLError's reason, an OSError's strerror, when it has one."""
    if isinstance(error, urllib.error.HTTPError):
        return str(error)
    if isinstance(error, urllib.error.URLError):
        if not isinstance(error.reason, BaseException):
            return str(error.reason)
        error = error.reason
    if isinstance(error, OSError):
        return error.strerror or str(error)
    return str(error) or type(error).__name__


def _length(header: str | None) -> int | None:
    """The answer's advertised length in bytes, from its Content-Length; None when it has none that reads."""
    try:
        return int(header) if header is not None else None
    except ValueError:
        return None


def download(code: str, timeout: float = 60.0) -> Path:
    """The entry's mmCIF file, kept at STATE/pdb/CODE.cif: as it is when there and not empty, else downloaded from
    BASE/CODE.cif into a temporary file of that folder, then renamed into place; the state folder and its pdb folder
    made private (0700) when missing. DownloadError when it cannot be had, and nothing is left in the folder."""
    if not is_pdb_code(code):  # the word as given: an upper case of it may be longer (ß is SS)
        raise DownloadError(f"{code.upper()}: not a PDB code", NOT_A_CODE)
    code = code.upper()
    path = kept(code)
    if path is not None:
        return path
    path = entry_path(code)
    part = _Part(code)
    _UNDER_WAY.append(part)
    try:
        return _download(code, path, timeout, part)
    except DownloadError as failure:
        problem = _remove(part)
        if problem is not None:  # the failure is still the one raised; the removal's error is only added to it
            raise DownloadError(f"{failure}; {part.path.name} could not be removed ({problem})",
                                failure.problem) from None
        raise
    except BaseException:  # an interruption: it goes on as it is, whatever the removal gives
        _remove(part)
        raise
    finally:
        _UNDER_WAY.remove(part)


class _Part:
    """A download under way: its temporary file, while there is one to remove. The file is made, written, renamed and, by
    give_up, removed under lock, and open only then: Windows removes no open file."""

    def __init__(self, code: str):
        self.lock = threading.Lock()
        self.path: Path | None = None
        self.given_up = False
        self._code = code

    def go_on(self) -> None:
        """DownloadError once it was given up."""
        if self.given_up:
            raise DownloadError(f"{self._code}: its download was given up")


_UNDER_WAY: list[_Part] = []  # the downloads of this process, in whatever thread


def give_up() -> None:
    """End the downloads under way in this process, whose threads may be waiting for the network and die with it: their
    temporary files are removed now, and they make no other. Each fails in its own thread, once that goes on."""
    for part in tuple(_UNDER_WAY):
        with part.lock:
            part.given_up = True
            _remove(part)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Redirects refused: a 3xx answer stays an HTTPError, a status other than 200, never the page it points to."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

    def http_error_302(self, req, fp, code, msg, headers):
        """As urllib's, but an answer whose target urllib cannot parse (a ValueError, raised on) is closed first."""
        try:
            return super().http_error_302(req, fp, code, msg, headers)
        except ValueError:
            fp.close()
            raise

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def _opener() -> urllib.request.OpenerDirector:
    """An opener of this module's own: urllib's usual handlers (proxies as the environment gives them now) but for
    redirects, which it does not follow."""
    return urllib.request.build_opener(_NoRedirect)


def _make_private_dirs(folder: Path) -> None:
    """Create folder and its missing parents, each with mode 0700, as the command line makes the state folder;
    existing ones are left as they are."""
    missing = []
    while not folder.is_dir():
        missing.append(folder)
        if folder.parent == folder:
            break
        folder = folder.parent
    for each in reversed(missing):
        try:
            os.mkdir(each, 0o700)
        except FileExistsError:
            if not each.is_dir():
                raise


def _remove(part: _Part) -> str | None:
    """Remove the temporary file, when there is one: None when it is gone, else the removal's error as text."""
    if part.path is None:
        return None
    try:
        part.path.unlink(missing_ok=True)
    except OSError as e:
        return _reason(e)
    return None


def _download(code: str, path: Path, timeout: float, part: _Part) -> Path:
    """Download BASE/CODE.cif into a temporary file beside path, part's while it is there, then rename it to
    path. Only an HTTP 200 answer, whole, is taken; any failure is a DownloadError, the temporary file left to the
    caller to remove. Redirects are not followed: a 3xx is an HTTP status other than 200."""
    try:
        _make_private_dirs(path.parent)
        with _opener().open(f"{base_url()}/{code}.cif", timeout=timeout) as response:
            status = getattr(response, "status", None)
            if status != 200:  # a 206 Partial Content, or any other answer that is not the whole entry
                answer = " ".join(str(part) for part in (status, getattr(response, "reason", None)) if part)
                raise DownloadError(f"{code}: the PDB could not be reached (HTTP {answer or 'answer of no status'})")
            expected = _length(response.headers.get("Content-Length"))
            with part.lock:
                part.go_on()
                descriptor, name = tempfile.mkstemp(prefix=f".{code}.", suffix=".part", dir=path.parent)
                part.path = Path(name)
                os.close(descriptor)
            size = 0
            while block := response.read(BLOCK):
                with part.lock:
                    part.go_on()
                    with part.path.open("ab") as file:
                        file.write(block)
                size += len(block)
        if size == 0:
            raise DownloadError(f"{code}: the PDB could not be reached (an empty answer)")
        if expected is not None and size != expected:  # a read that meets the end early raises nothing
            raise DownloadError(f"{code}: the PDB could not be reached (an answer cut short: {size} of {expected} bytes)")
        with part.lock:
            part.go_on()
            os.replace(part.path, path)
            part.path = None
        return path
    except urllib.error.HTTPError as e:
        e.close()
        if e.code == 404:
            raise DownloadError(f"{code}: no such entry in the PDB", NO_SUCH_ENTRY) from None
        raise DownloadError(f"{code}: the PDB could not be reached ({_reason(e)})") from None
    # URLError, a timeout, a write that failed, an answer cut short; a ValueError, a URL urllib cannot parse (a
    # redirect's malformed target, parsed before the redirect is refused)
    except (OSError, ValueError, http.client.HTTPException) as e:
        raise DownloadError(f"{code}: the PDB could not be reached ({_reason(e)})") from None
