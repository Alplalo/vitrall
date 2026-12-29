"""The port something of vitrall's listens on when none is asked for: one that a browser in Windows can reach.

Windows sets whole blocks of ports aside, all of them from 49152 up, its own range of ports to lend. WSL cannot lead
those to Linux, so a page served there on one of them never opens in Windows; and Linux, asked for port 0, gives any from
32768 to 60999. A tunnel opened from WSL, for a port that another computer chose, has the same fault: so the rule holds
on every computer, not in WSL alone."""
from __future__ import annotations

import errno
import os
import random
from typing import Callable, TypeVar

FIRST, LAST = 32768, 49151  # from where Linux begins to lend ports to where Windows does
TRIES = 50
TAKEN = (errno.EADDRINUSE, errno.EACCES)  # that port cannot be had: another may

Made = TypeVar("Made")


def on_port(make: Callable[[int], Made], port: int = 0) -> Made:
    """What make, given a port to listen on, makes: on the port asked for, whose error is raised, or with none (0) on a
    free one from FIRST to LAST, drawn at random; the system's own choice after TRIES that were not free. On Windows
    itself it is the system's at once: it lends no port it has set aside, and there two servers can share a port."""
    if port != 0 or os.name == "nt":
        return make(port)
    for drawn in random.sample(range(FIRST, LAST + 1), TRIES):
        try:
            return make(drawn)
        except OSError as e:
            if e.errno not in TAKEN:
                raise
    return make(0)
