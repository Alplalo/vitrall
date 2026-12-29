"""What a script of `vitrall cmd` that opens scenes rests on: how long the answer to each line is waited for
(command_channel.py), and a scene that cannot be built saying why. The channel itself: test_commands_api.py."""
import json
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from vitrall import command_channel, server
from vitrall.command_channel import COMMAND_SECONDS, MAX_COMMAND_SECONDS, command_seconds, run_command
from vitrall.events import Events
from vitrall.inbox import Inbox
from vitrall.library import Library
from vitrall.readers.poses import read_poses

POSES = Path(__file__).parent / "data" / "poses" / "benzamidine_poses_v2000.sdf"


class CommandSecondsTest(unittest.TestCase):
    def test_a_line_that_opens_or_adds_has_the_longest_wait(self):
        self.assertEqual((COMMAND_SECONDS, MAX_COMMAND_SECONDS), (30, 300))
        for line in ("open path", "add dna", "OPEN path", "Add dna as x", "  open path", "\topen\tpath", "open"):
            with self.subTest(line=line):
                self.assertEqual(command_seconds(line), 300)

    def test_any_other_line_has_the_short_one(self):
        for line in ("close path", "select all", "frame 4", "session open figure", "pose add 2", "opened path", "address",
                     "", "   "):
            with self.subTest(line=line):
                self.assertEqual(command_seconds(line), 30)


class Unwaited(command_channel.Commands):
    """Commands whose wait ends at once, no view having answered; it keeps the timeouts they were opened with."""

    def __init__(self):
        super().__init__()
        self.timeouts = []

    def open(self, timeout):
        self.timeouts.append(timeout)
        return super().open(timeout)

    def wait(self, key):
        pass


class RunCommandTest(unittest.TestCase):
    def test_the_wait_is_the_lines_unless_a_timeout_is_given(self):
        commands, events = Unwaited(), Events()
        self.addCleanup(events.close)
        events.subscribe()
        for body, seconds in (({"line": "open path"}, 300), ({"line": "ADD dna"}, 300), ({"line": "close dna"}, 30),
                              ({"line": "select all"}, 30), ({"line": "open path", "timeout": 2.5}, 2.5),
                              ({"line": "select all", "timeout": 60}, 60)):
            with self.subTest(body=body):
                self.assertEqual(run_command(commands, events, json.dumps(body).encode()),
                                 (504, {"error": f"no view answered within {seconds} s"}))
                self.assertEqual(commands.timeouts[-1], seconds)
        self.assertEqual(commands.count(), 0)

    def test_the_server_still_names_the_class(self):
        self.assertIs(server.Commands, command_channel.Commands)


class SceneNotBuiltTest(unittest.TestCase):
    """GET /api/scene/NAME, and /api/poses/NAME, of an entry that cannot be built when it is asked for."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.library = Library()
        self.server = server.start(self.root, self.library, Inbox(self.root / "results"))
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def get(self, path: str) -> tuple[int, bytes]:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.server.server_address[1]}{path}", timeout=10) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read()

    def refusal(self, name: str, what: str = "scene") -> str:
        status, body = self.get(f"/api/{what}/{name}")
        self.assertEqual(status, 422)
        answer = json.loads(body)
        self.assertEqual(set(answer), {"error"})
        return answer["error"]

    def test_a_reader_that_raises_says_why_and_is_asked_again(self):
        asked = []

        def read():
            asked.append(True)
            if len(asked) < 3:
                raise ValueError("geometry 1 is not whole")
            return b"{}", None

        self.library.add_orbital("broken", read)
        for _ in range(2):
            self.assertEqual(self.refusal("broken"), "broken: geometry 1 is not whole")
            self.assertEqual(json.loads(self.get("/api/scenes")[1]), [{"name": "broken", "kind": "orbital"}])
        self.assertEqual(self.get("/api/scene/broken"), (200, b"{}"))  # read again, whole by now
        self.assertEqual(self.get("/api/scene/broken"), (200, b"{}"))
        self.assertEqual(len(asked), 3)

    def test_a_file_gone_since_it_was_listed(self):
        path = self.root / "cage.pdb"
        self.library.add("cage", "structure", path.read_bytes)
        self.assertRegex(self.refusal("cage"), r"^cage: .*cage\.pdb")
        path.write_bytes(b"VTRL...")
        self.assertEqual(self.get("/api/scene/cage"), (200, b"VTRL..."))
        self.assertEqual(self.get("/api/scene/nothing")[0], 404)

    def test_a_docking_says_why_by_its_pose_list_as_by_its_scene(self):
        path = self.root / "poses.sdf"
        self.library.add_poses("dock", lambda: read_poses(path))
        self.assertRegex(self.refusal("dock", "poses"), r"^dock: .*poses\.sdf")  # gone since it was listed
        path.write_text("")
        for what in ("poses", "scene", "poses"):
            self.assertEqual(self.refusal("dock", what), f"dock: {path}: no molecule")
            self.assertEqual(json.loads(self.get("/api/scenes")[1]), [{"name": "dock", "kind": "poses"}])
        path.write_bytes(POSES.read_bytes())
        status, body = self.get("/api/poses/dock")
        self.assertEqual((status, json.loads(body)["count"]), (200, 9))
        self.assertEqual(self.get("/api/scene/dock")[0], 200)
        self.assertEqual(self.get("/api/poses/nothing")[0], 404)


if __name__ == "__main__":
    unittest.main()
