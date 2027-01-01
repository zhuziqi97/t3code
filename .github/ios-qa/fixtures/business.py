"""Run on the disposable Business simulator created by run.sh."""
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack, closing
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote
from uuid import UUID


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=12)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def bootstrap(state):
    data = state / "userdata"
    identity = (data / "environment-id").read_text().strip()
    with closing(sqlite3.connect((data / "statev2.sqlite").as_uri() + "?mode=ro", uri=True)) as db:
        rows = db.execute("SELECT thread_id FROM orchestration_v2_projection_threads "
                          "WHERE deleted_at IS NULL").fetchall()
    if identity and len(rows) == 1:
        return identity, rows[0][0]


def classify(stream, status):
    # Never persist raw server output, including startup links and credentials.
    with stream:
        for line in stream:
            for marker in ("EADDRINUSE", "ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND",
                           "ERR_DLOPEN_FAILED", "SQLITE_BUSY", "SQLITE_ERROR",
                           "EACCES", "ENOSPC", "ProjectInvalidError", "Unknown option"):
                if marker.encode() in line:
                    status["diagnostic"] = marker
                    break


TERMINAL_INPUT = b"echo C3QA19 >> once.txt\n"


class Machine:
    def __init__(self, root, name, port, stack, status, node):
        self.status = status
        self.port = port
        self.marker = f"Aurora / {name}\n".encode()
        self.project = root / name / "Aurora"
        self.project.mkdir(parents=True)
        (self.project / "target.txt").write_bytes(self.marker)
        (self.project / f"{name}-only.txt").touch()
        if name == "B":
            (self.project / "input.txt").write_bytes(TERMINAL_INPUT)
        self.once = self.project / "once.txt"
        self.once.touch()
        home = self.project.parent
        # Manager starts /bin/bash -l on macOS. A keyboard alone does not imply a ready PTY.
        self.shell_cwd = home / "shell-cwd"
        (home / ".bash_profile").write_text('pwd -P > "$HOME/shell-cwd"\n')
        self.state = home / "state"
        self.cli = [node, Path(os.environ["GITHUB_WORKSPACE"]) / "apps/server/dist/bin.mjs"]
        self.options = dict(cwd=self.project, stderr=subprocess.DEVNULL, env={
            "HOME": str(home), "TMPDIR": str(home), "LANG": "en_US.UTF-8",
            "PATH": f"{node.parent}:/usr/bin:/bin:/usr/sbin:/sbin",
            "SHELL": "/bin/bash", "T3CODE_TERMINAL_SHELL": "/bin/bash", "NO_COLOR": "1",
        })
        self.process = subprocess.Popen(
            [*self.cli, "--base-dir", self.state, "--host", "127.0.0.1", "--port", str(port),
             "--no-browser", "--auto-bootstrap-project-from-cwd"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
            cwd=self.project, env=self.options["env"])
        reader = Thread(target=classify, args=(self.process.stdout, status), daemon=True)
        reader.start()
        stack.callback(reader.join, 2)
        stack.callback(stop, self.process)

    def ready(self):
        started = time.monotonic()
        deadline = started + 180
        while self.process.poll() is None and time.monotonic() < deadline:
            try:
                self.status["state"] = "waiting-thread"
                result = bootstrap(self.state)
                if result:
                    self.status.update(state="ready", seconds=round(time.monotonic() - started, 1))
                    self.identity, self.thread = result
                    return
            except FileNotFoundError:
                self.status["state"] = "waiting-identity"
            except sqlite3.OperationalError as exc:
                self.status["state"] = "waiting-db"
                self.status["sqliteCode"] = getattr(exc, "sqlite_errorcode", None)
            time.sleep(0.25)
        self.status.update(exitCode=self.process.poll(), seconds=round(time.monotonic() - started, 1))
        if self.status["exitCode"] is None:
            raise TimeoutError("isolated project bootstrap timeout")
        raise RuntimeError("isolated server exited")

    def link(self):
        result = subprocess.run([*self.cli, "pair", "--base-dir", self.state],
                                stdout=subprocess.PIPE, timeout=25, check=True, **self.options)
        token = re.search(rb"^Token: (\S+)", result.stdout, re.M)
        if not token:
            raise RuntimeError("pairing unavailable")
        return f"http://127.0.0.1:{self.port}/pair#token={quote(token[1], safe='')}".encode()


STEPS = ["A/form", "A/paste", "A/clear", "A/thread", "A/files", "A/read",
         "B/form", "B/paste", "B/clear", "B/thread", "B/files", "B/read",
         "B/files", "B/terminal", "B/ready", "B/check", "B/files", "B/result", "A/files", "A/read"]


def verify(machines):
    return all(m.process.poll() is None and (m.project / "target.txt").read_bytes() == m.marker
               for m in machines.values()) and machines["A"].once.read_bytes() == b"" and (
               machines["B"].once.read_bytes() == b"C3QA19\n")


def run(language, device, *command):
    if (sys.platform != "darwin"
            or language not in ("Chinese", "English") or str(UUID(device)) != device.lower()
            or not command):
        raise SystemExit("Requires a dedicated Business simulator on macOS")
    devices = json.loads(subprocess.check_output(
        ["xcrun", "simctl", "list", "devices", "booted", "-j"], timeout=15))["devices"]
    if not any(d["udid"].lower() == device.lower() and d["name"] == "QA-Business-" + language
               for group in devices.values() for d in group):
        raise SystemExit("Not the expected booted Business simulator")
    evidence = Path(os.environ["QA_EVIDENCE"]) / f"business-{language}.json"
    report = {"language": language, "passed": False, "completed": []}

    started = time.monotonic()

    def stage(name):
        report["stage"] = name
        report["elapsedSeconds"] = round(time.monotonic() - started, 1)
        evidence.write_text(json.dumps(report, indent=2) + "\n")

    def sim(action, *args, data=b""):
        return subprocess.run(["xcrun", "simctl", action, device, *args], input=data,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=10, check=True).stdout

    def dispatch(step):
        name, action = step.split("/")
        machine = machines[name]
        if action == "paste":
            sim("pbcopy", data=machine.link())
        elif action == "clear":
            sim("pbcopy")
        elif action == "ready":
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                if machine.shell_cwd.exists() and machine.shell_cwd.read_text().strip():
                    report["terminalInProject"] = (
                        machine.shell_cwd.read_text().strip() == str(machine.project.resolve()))
                    if not report["terminalInProject"]:
                        raise RuntimeError("terminal outside project")
                    # Replacing even identical bytes via simctl changes the paste source.
                    report["terminalInputMatches"] = sim("pbpaste") == TERMINAL_INPUT
                    if not report["terminalInputMatches"]:
                        raise RuntimeError("terminal clipboard mismatch")
                    return
                time.sleep(0.2)
            raise TimeoutError("terminal shell not ready")
        elif action in ("read", "check", "result"):
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if action != "check":
                    expected = machine.marker if action == "read" else b"C3QA19\n"
                    if sim("pbpaste") == expected:
                        sim("pbcopy")
                        return
                elif verify(machines):
                    report["terminalBytes"] = {k: m.once.stat().st_size for k, m in machines.items()}
                    sim("pbcopy")
                    return
                time.sleep(0.2)
            if action == "check":
                report["terminalBytes"] = {k: m.once.stat().st_size for k, m in machines.items()}
            raise RuntimeError("missing exact business result")
        else:
            route = "connections/new"
            if action != "form":
                route = f"threads/{quote(machine.identity, safe='')}/{quote(machine.thread, safe='')}"
                if action != "thread":
                    route += "/" + action
            sim("openurl", "t3code-convene://" + route)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            completed = report["completed"]
            if len(completed) >= len(STEPS) or self.path != "/" + STEPS[len(completed)]:
                self.send_error(409)
                return
            stage(STEPS[len(completed)])
            try:
                dispatch(self.path[1:])
            except Exception as exc:
                report["stepError"] = type(exc).__name__
                self.send_error(500)
                return
            completed.append(self.path[1:])
            self.send_response(204)
            self.end_headers()

    try:
        with ExitStack() as stack:
            stage("node")
            # Vite+ dispatches by argv[0]. Resolving its node symlink invokes vp instead.
            runtime = subprocess.check_output(
                ["node", "-p", "JSON.stringify([process.execPath, process.versions.node])"],
                stderr=subprocess.DEVNULL, timeout=15)
            executable, version = json.loads(runtime)
            node = Path(executable)
            if not node.is_absolute() or not re.fullmatch(r"26\.\d+\.\d+", version):
                raise RuntimeError("expected Node 26")
            report["nodeVersion"] = version
            stage("setup")
            root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"])))
            # Avoid two concurrent cold module loads and database migrations on the simulator host.
            machines = {}
            for key, port in (("A", 19791), ("B", 19792)):
                report[key] = {}
                stage(key + "/bootstrap")
                machines[key] = Machine(root, key, port, stack, report[key], node)
                machines[key].ready()
            stage("bridge")
            if machines["A"].identity == machines["B"].identity:
                raise RuntimeError("duplicate environment")
            stack.callback(sim, "pbcopy")
            server = stack.enter_context(HTTPServer(("127.0.0.1", 19793), Handler))
            Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            stage("xcodebuild")
            test = subprocess.Popen(command)
            stack.callback(stop, test)
            code = test.wait(timeout=900)
            report["testExitCode"] = code
            if code or report["completed"] != STEPS or not verify(machines):
                raise SystemExit(code or 1)
            stage("cleanup")
        report["passed"] = True
        report["stage"] = "done"
    except BaseException as exc:
        report["error"] = type(exc).__name__
        raise
    finally:
        stage(report.get("stage", "setup"))


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    run(*sys.argv[1:])
