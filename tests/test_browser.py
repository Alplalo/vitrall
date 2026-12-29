"""Finding the user's browser and opening the view in it with Vitrall's own profile."""
import os
import posixpath
import subprocess
import unittest
from unittest import mock

from vitrall import browser

EDGE_CORE = "/mnt/c/Program Files (x86)/Microsoft/EdgeCore"


class Platform:
    """Patches what browser.py sees of the machine: the platform, WSL, the files that exist, shutil.which,
    the EdgeCore folders and the environment."""

    def __init__(self, platform: str, wsl: bool = False, files=(), which=None, edge_core=(), env=None):
        self.patches = [
            mock.patch.object(browser.sys, "platform", platform),
            mock.patch.object(browser, "_os_release", lambda: "6.6.87.2-microsoft-standard-WSL2\n" if wsl
                              else "6.8.0-generic\n"),
            mock.patch.object(browser, "_exists", lambda path: path in set(files)),
            mock.patch.object(browser.shutil, "which", lambda name: (which or {}).get(name)),
            mock.patch.object(browser.glob, "glob", lambda pattern: list(edge_core) if pattern == browser.WSL_EDGE_CORE
                              else []),
            mock.patch.dict(os.environ, env or {}, clear=True),
        ]

    def __enter__(self):
        for patch in self.patches:
            patch.start()
        return self

    def __exit__(self, *exc):
        for patch in reversed(self.patches):
            patch.stop()


class FindBrowserTest(unittest.TestCase):
    def test_wsl_order(self):
        chrome, chrome86, edge86, edge = browser.WSL_BROWSERS
        core = f"{EDGE_CORE}/120.0.1.2/msedge.exe"
        cases = [((chrome, chrome86, edge86, edge), chrome), ((chrome86, edge86, edge), chrome86),
                 ((edge86, edge), edge86), ((edge,), edge), ((), core)]
        for files, expected in cases:
            with Platform("linux", wsl=True, files=files, edge_core=[core]):
                self.assertEqual(browser.find_browser(), expected, files)
        with Platform("linux", wsl=True):
            self.assertIsNone(browser.find_browser())

    def test_wsl_from_the_distribution_name(self):
        chrome = browser.WSL_BROWSERS[0]
        with Platform("linux", files=[chrome], which={"google-chrome": "/usr/bin/google-chrome"},
                      env={"WSL_DISTRO_NAME": "Ubuntu"}):
            self.assertTrue(browser.is_wsl())
            self.assertEqual(browser.find_browser(), chrome)
        with Platform("linux", files=[chrome], which={"google-chrome": "/usr/bin/google-chrome"}):
            self.assertFalse(browser.is_wsl())
            self.assertEqual(browser.find_browser(), "/usr/bin/google-chrome")
        with mock.patch.object(browser, "_os_release", lambda: "5.15.0-Microsoft-Standard\n"), \
                mock.patch.object(browser.sys, "platform", "linux"), mock.patch.dict(os.environ, {}, clear=True):
            self.assertTrue(browser.is_wsl())  # case-insensitive
        with Platform("darwin", wsl=True, env={"WSL_DISTRO_NAME": "Ubuntu"}):
            self.assertFalse(browser.is_wsl())

    def test_edge_core_takes_the_highest_version(self):
        folders = ["9.0.0.0", "120.0.2210.91", "120.0.2210.133", "99.9.9.9", "not-a-version", "120.0.2210"]
        found = [f"{EDGE_CORE}/{folder}/msedge.exe" for folder in folders]
        with Platform("linux", wsl=True, edge_core=found):
            self.assertEqual(browser.find_browser(), f"{EDGE_CORE}/120.0.2210.133/msedge.exe")
        with Platform("linux", wsl=True, edge_core=[f"{EDGE_CORE}/beta/msedge.exe"]):
            self.assertIsNone(browser.find_browser())

    def test_linux_order(self):
        names = list(browser.LINUX_BROWSERS)
        self.assertEqual(names, ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
                                 "microsoft-edge", "microsoft-edge-stable"])
        for k, name in enumerate(names):
            which = {other: f"/usr/bin/{other}" for other in names[k:]}
            with Platform("linux", which=which):
                self.assertEqual(browser.find_browser(), f"/usr/bin/{name}")
        with Platform("linux"):
            self.assertIsNone(browser.find_browser())

    def test_macos_order(self):
        chrome, edge, chromium = browser.MACOS_BROWSERS
        self.assertEqual(chrome, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        for files, expected in (((chrome, edge, chromium), chrome), ((edge, chromium), edge), ((chromium,), chromium),
                                ((), None)):
            with Platform("darwin", files=files, which={"google-chrome": "/usr/local/bin/google-chrome"}):
                self.assertEqual(browser.find_browser(), expected)

    def test_windows_order(self):
        env = {"PROGRAMFILES": "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
               "LOCALAPPDATA": "C:\\Users\\u\\AppData\\Local"}
        chrome = "Google\\Chrome\\Application\\chrome.exe"
        edge = "Microsoft\\Edge\\Application\\msedge.exe"
        order = [f"{env[root]}\\{exe}" for exe in (chrome, edge)
                 for root in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
        for k, expected in enumerate(order):
            with Platform("win32", files=order[k:], env=env):
                self.assertEqual(browser.find_browser(), expected)
        with Platform("win32", env=env):
            self.assertIsNone(browser.find_browser())
        with Platform("win32", files=[order[2]], env={"LOCALAPPDATA": env["LOCALAPPDATA"]}):
            self.assertEqual(browser.find_browser(), order[2])  # unset roots are skipped


class ProfileTest(unittest.TestCase):
    def test_variable_wins(self):
        for platform, wsl in (("linux", True), ("linux", False), ("darwin", False), ("win32", False)):
            with Platform(platform, wsl=wsl, env={"VITRALL_BROWSER_PROFILE": "D:\\some where\\p",
                                                  "LOCALAPPDATA": "C:\\x"}), \
                    mock.patch.object(browser.subprocess, "run", side_effect=AssertionError("no cmd.exe")):
                self.assertEqual(browser.profile_dir("/mnt/c/x/chrome.exe"), "D:\\some where\\p")

    def test_empty_variable_is_used_verbatim(self):
        with Platform("linux", env={"VITRALL_BROWSER_PROFILE": "", "XDG_DATA_HOME": "/data"}):
            self.assertEqual(browser.profile_dir("/usr/bin/chromium"), "")

    def test_windows_browser_from_wsl(self):
        for local in ("C:\\Users\\u\\AppData\\Local", "C:\\Users\\José\\AppData\\Local"):
            # cmd.exe /u writes UTF-16LE to the pipe, whatever the console code page
            ran = subprocess.CompletedProcess([], 0, stdout=(local + "\r\n").encode("utf-16-le"), stderr=b"")
            with Platform("linux", wsl=True), mock.patch.object(browser.subprocess, "run", return_value=ran) as run:
                self.assertEqual(browser.profile_dir(browser.WSL_BROWSERS[0]), local + "\\vitrall\\browser-profile")
            self.assertEqual(run.call_args.args[0], ["cmd.exe", "/u", "/c", "echo %LOCALAPPDATA%"])
            self.assertEqual(run.call_args.kwargs["cwd"], "/mnt/c")

    def test_linux_browser_on_wsl(self):
        with Platform("linux", wsl=True, env={"HOME": "/home/u"}), \
                mock.patch.object(browser.subprocess, "run", side_effect=AssertionError("no cmd.exe")):
            self.assertEqual(browser.profile_dir("/usr/bin/chromium"), "/home/u/.local/share/vitrall/browser-profile")

    def test_native_windows(self):
        with Platform("win32", env={"LOCALAPPDATA": "C:\\Users\\u\\AppData\\Local"}):
            self.assertEqual(browser.profile_dir("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
                             "C:\\Users\\u\\AppData\\Local\\vitrall\\browser-profile")

    def test_macos(self):
        with Platform("darwin", env={"HOME": "/Users/u"}):
            self.assertEqual(browser.profile_dir(browser.MACOS_BROWSERS[0]),
                             "/Users/u/Library/Application Support/vitrall/browser-profile")

    def test_linux(self):
        with Platform("linux", env={"HOME": "/home/u"}):
            self.assertEqual(browser.profile_dir("/usr/bin/chromium"), "/home/u/.local/share/vitrall/browser-profile")
        with Platform("linux", env={"HOME": "/home/u", "XDG_DATA_HOME": "/data/u"}):
            self.assertEqual(browser.profile_dir("/usr/bin/chromium"), "/data/u/vitrall/browser-profile")


class ViewLineTest(unittest.TestCase):
    def test_lines(self):
        def adapter(vendor, architecture):
            return {"webgpu": True, "adapter": {"vendor": vendor, "architecture": architecture}, "error": None}

        self.assertEqual(browser.view_line(adapter("intel", "gen-12lp")), "view: WebGPU on intel gen-12lp")
        self.assertEqual(browser.view_line(adapter("apple", "")), "view: WebGPU on apple")
        self.assertEqual(browser.view_line(adapter("", "rdna-3")), "view: WebGPU on rdna-3")
        self.assertEqual(browser.view_line(adapter(" nvidia ", "  ampere ")), "view: WebGPU on nvidia ampere")
        self.assertEqual(browser.view_line(adapter("", "")), "view: WebGPU on")
        self.assertEqual(browser.view_line(adapter(" ", None)), "view: WebGPU on")
        self.assertEqual(browser.view_line({"webgpu": True, "adapter": None, "error": "no WebGPU adapter"}),
                         "view: no WebGPU adapter - turn on graphics acceleration (chrome://settings/system or "
                         "edge://settings/system) and relaunch the browser, or run vitrall serve --open")
        self.assertEqual(browser.view_line({"webgpu": False, "adapter": None, "error": "this browser has no WebGPU"}),
                         "view: this browser has no WebGPU - use a recent Chrome or Edge, or run vitrall serve --open")


class OpenCommandTest(unittest.TestCase):
    def test_without_extra_arguments(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            extra = browser.extra_args()
        self.assertEqual(extra, [])
        self.assertEqual(browser.open_command("/usr/bin/chromium", "http://localhost:8000/", "/p", extra),
                         ["/usr/bin/chromium", "--app=http://localhost:8000/", "--user-data-dir=/p", "--no-first-run",
                          "--no-default-browser-check", "--force-high-performance-gpu"])

    def test_with_extra_arguments(self):
        with mock.patch.dict(os.environ, {"VITRALL_BROWSER_ARGS": "--headless=new  --disable-gpu '--x=a b'"},
                             clear=True):
            extra = browser.extra_args()
        self.assertEqual(extra, ["--headless=new", "--disable-gpu", "--x=a b"])
        self.assertEqual(browser.open_command("C:/b.exe", "http://localhost:1/", "C:\\p q", extra),
                         ["C:/b.exe", "--app=http://localhost:1/", "--user-data-dir=C:\\p q", "--no-first-run",
                          "--no-default-browser-check", "--force-high-performance-gpu", "--headless=new",
                          "--disable-gpu", "--x=a b"])

    def test_high_performance_gpu_comes_before_the_extra_arguments(self):
        with mock.patch.dict(os.environ, {"VITRALL_BROWSER_ARGS": "--use-angle=d3d11 --enable-unsafe-webgpu"},
                             clear=True):
            extra = browser.extra_args()
        command = browser.open_command("/usr/bin/chromium", "http://localhost:1/", "/p", extra)
        self.assertEqual(command.count(browser.HIGH_PERFORMANCE_GPU), 1)
        at = command.index(browser.HIGH_PERFORMANCE_GPU)
        self.assertEqual(command[at - 1], "--no-default-browser-check")
        self.assertEqual(command[at + 1:], ["--use-angle=d3d11", "--enable-unsafe-webgpu"])

    def test_launch(self):
        for exe, wsl, cwd in (("/mnt/c/b/chrome.exe", True, "/mnt/c"), ("/usr/bin/chromium", True, None),
                              ("/usr/bin/chromium", False, None)):
            with Platform("linux", wsl=wsl), mock.patch.object(browser.subprocess, "Popen") as popen:
                browser.launch([exe, "--app=http://localhost:1/"])
            args, kwargs = popen.call_args
            self.assertEqual(args[0], [exe, "--app=http://localhost:1/"])
            self.assertEqual(kwargs["cwd"], cwd)
            for stream in ("stdin", "stdout", "stderr"):
                self.assertEqual(kwargs[stream], subprocess.DEVNULL)
            self.assertEqual(kwargs["start_new_session"], os.name == "posix")

    def test_launch_keeps_a_relative_windows_browser_from_wsl(self):
        # Run from /mnt/c, a relative path given to serve is made absolute first; a bare name stays for PATH.
        for exe, expected in (("./b/chrome.exe", posixpath.abspath("./b/chrome.exe")),
                              ("b/chrome.exe", posixpath.abspath("b/chrome.exe")),
                              ("chrome.exe", "chrome.exe"), ("/mnt/c/b/chrome.exe", "/mnt/c/b/chrome.exe")):
            with Platform("linux", wsl=True), mock.patch.object(browser.subprocess, "Popen") as popen:
                browser.launch([exe, "--app=http://localhost:1/"])
            self.assertEqual(popen.call_args.args[0], [expected, "--app=http://localhost:1/"])
            self.assertEqual(popen.call_args.kwargs["cwd"], "/mnt/c")


if __name__ == "__main__":
    unittest.main()
