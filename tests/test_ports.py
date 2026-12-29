"""The port something listens on when none is asked for: below those Windows sets aside."""
import errno
import os
import socket
import unittest
from unittest import mock

from vitrall import ports


def refusal(code: int) -> OSError:
    return OSError(code, os.strerror(code))


class PortsTest(unittest.TestCase):
    def setUp(self):
        self.system("posix")
        self.tried = []

    def system(self, name: str) -> None:
        patch = mock.patch.object(ports.os, "name", name)
        patch.start()
        self.addCleanup(patch.stop)

    def make(self, *refusals: OSError):
        """What makes a server: it writes down each port it is given, and fails with those errors first, in order."""
        left = list(refusals)

        def made(port: int) -> str:
            self.tried.append(port)
            if left:
                raise left.pop(0)
            return f"on {port}"

        return made

    def listening(self, port: int) -> socket.socket:
        line = socket.socket()
        self.addCleanup(line.close)
        line.bind(("127.0.0.1", port))
        line.listen()
        return line

    def test_drawn_within_the_range(self):
        for _ in range(500):
            self.assertEqual(ports.on_port(self.make()), f"on {self.tried[-1]}")
        self.assertEqual(len(self.tried), 500)
        self.assertGreaterEqual(min(self.tried), 32768)
        self.assertLessEqual(max(self.tried), 49151)
        self.assertGreater(len(set(self.tried)), 100)

    def test_a_port_in_use_leads_to_another(self):
        for code in (errno.EADDRINUSE, errno.EACCES):
            with self.subTest(code=errno.errorcode[code]):
                self.tried.clear()
                self.assertEqual(ports.on_port(self.make(refusal(code), refusal(code))), f"on {self.tried[2]}")
                self.assertEqual((len(self.tried), len(set(self.tried))), (3, 3))

    def test_a_port_really_in_use(self):
        held = ports.on_port(self.listening).getsockname()[1]
        draw = ports.random.sample
        with mock.patch.object(ports.random, "sample", side_effect=lambda *among: [held, *draw(*among)]):
            self.assertNotEqual(ports.on_port(self.listening).getsockname()[1], held)
        with self.assertRaises(OSError) as raised:
            ports.on_port(self.listening, held)
        self.assertEqual(raised.exception.errno, errno.EADDRINUSE)

    def test_a_port_asked_for_is_used_as_it_is(self):
        for port in (80, 8000, 60000):
            self.assertEqual(ports.on_port(self.make(), port), f"on {port}")
        self.tried.clear()
        for code in (errno.EADDRINUSE, errno.EACCES):
            error = refusal(code)
            with self.assertRaises(OSError) as raised:
                ports.on_port(self.make(error), 8000)
            self.assertIs(raised.exception, error)
        self.assertEqual(self.tried, [8000, 8000])

    def test_another_error_is_raised_at_once(self):
        for error in (refusal(errno.EMFILE), refusal(errno.EADDRNOTAVAIL), ValueError("no")):
            with self.subTest(error=error):
                self.tried.clear()
                with self.assertRaises(type(error)) as raised:
                    ports.on_port(self.make(error))
                self.assertIs(raised.exception, error)
                self.assertEqual(len(self.tried), 1)

    def test_none_free(self):
        self.assertEqual(ports.on_port(self.make(*[refusal(errno.EADDRINUSE)] * 50)), "on 0")
        self.assertEqual((len(self.tried), len(set(self.tried))), (51, 51))
        self.assertGreaterEqual(min(self.tried[:50]), 32768)
        self.assertLessEqual(max(self.tried[:50]), 49151)

    def test_on_windows_itself(self):
        self.system("nt")
        self.assertEqual(ports.on_port(self.make()), "on 0")
        self.assertEqual(ports.on_port(self.make(), 8000), "on 8000")
        self.assertEqual(self.tried, [0, 8000])


if __name__ == "__main__":
    unittest.main()
