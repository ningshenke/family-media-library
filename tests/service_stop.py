"""Gracefully stop a disposable desktop host or a container during real work."""
import argparse
from contextlib import closing
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
from urllib.parse import urlencode, urlsplit
import uuid
import xml.etree.ElementTree as ET

from notebook import Client, instance
from windows_comic_upgrade import windows_host


def create_book(guest, code):
    login = dict(name="tester", password=secrets.token_hex(16))
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    admin = Client(guest.base, token)
    path = "/books/" + admin.call("/books?" + urlencode(dict(name="庭院.txt")),
                                  "POST", ("第一章 清晨\n" + "晨光照进庭院。" * 48).encode())["id"]
    admin.call(path + "/shelf", "PUT", {"on": True}, 204)
    return token, path


def saving(admin, path):
    # Wait for 100 Continue so the handler really owns a pending request.
    body = json.dumps(dict(page=0, offset=21, revision=0)).encode()
    sock = socket.create_connection(("127.0.0.1", urlsplit(admin.base).port), timeout=20)
    sock.sendall((f"PUT /api/v1{path}/progress HTTP/1.1\r\nHost: localhost\r\n"
                  f"Authorization: Bearer {admin.token}\r\nContent-Type: application/json\r\n"
                  f"Content-Length: {len(body)}\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n").encode())
    reply = b""
    while not reply.endswith(b"\r\n\r\n") and len(reply) < 1024:
        part = sock.recv(1024)
        assert part
        reply += part
    assert reply.startswith(b"HTTP/1.1 100 ")
    sock.sendall(body[:-1])
    return sock, body[-1:]


def await_closed(base):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        try:
            with closing(http.client.HTTPConnection("127.0.0.1", urlsplit(base).port, timeout=1)) as probe:
                probe.request("GET", "/api/v1/health")
                probe.getresponse().read()
        except (OSError, http.client.HTTPException):
            return
        time.sleep(.05)
    raise AssertionError("server accepted new traffic after shutdown")


def complete(sock, tail):
    sock.sendall(tail)
    with http.client.HTTPResponse(sock) as response:
        response.begin()
        assert response.status == 200 and json.loads(response.read())["revision"] == 1


def check_progress(guest, token, path):
    book = Client(guest.base, token).call(path)
    assert (book["page"], book["offset"], book["revision"]) == (0, 21, 1)


def paused_backup(admin, root, stop):
    # Return a known fixture backup in two parts. This work was queued by
    # an earlier HTTP 202 response, so draining open HTTP requests alone
    # cannot guarantee that the downloaded archive is verified and saved.
    jobs = "/admin/backups"
    admin.call(jobs, "POST", {"operation": "create"}, 202)
    for _ in range(150):
        state = admin.call(jobs + "/job")
        if state["state"] != "running":
            break
        time.sleep(.1)
    assert state["state"] == "complete", state["state"]
    row, = admin.call(jobs)
    data = (root / "backups" / row["id"] / "reader-rs.zip").read_bytes()
    arrived, finish = threading.Event(), threading.Event()

    class Download(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path != "/room/staged.zip":
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data[:128])
            self.wfile.flush()
            arrived.set()
            if finish.wait(18):
                self.wfile.write(data[128:])

    with HTTPServer(("127.0.0.1", 0), Download) as remote:
        serving = threading.Thread(target=remote.serve_forever, daemon=True)
        serving.start()
        try:
            admin.call(jobs + "/webdav", "PUT", dict(url=f"http://127.0.0.1:{remote.server_port}/room/",
                       username="fixture", password=secrets.token_hex(16), limitMiB=64), 204)
            admin.call(jobs, "POST", dict(operation="fetch", name="staged.zip", sha256=row["sha256"]), 202)
            assert arrived.wait(8)
            stop(2, 850)
            await_closed(admin.base)
        finally:
            finish.set()
            remote.shutdown()
            serving.join(timeout=10)
    return row["sha256"]


def exercise_windows(root, host):
    os.environ.pop("WEBDAV_PROXY", None)
    os.environ.pop("WEBDAV_CA_FILE", None)
    host = host.resolve(strict=True)
    app = host.parent / "FamilyMediaLibrary.exe"
    control = Path(__file__).with_name("desktop_stop.ps1").resolve()
    profile = root / "profile"
    content = root / "content"
    profile.mkdir()
    content.mkdir()
    for folder in ("书籍", "影片", "音乐", "有声书"):
        (content / folder).mkdir()
    for folder in ("data", "backups", "cache"):
        (root / folder).mkdir()
    identity = str(uuid.uuid4())
    (content / ".family-library-id").write_text(identity, encoding="utf-8")
    xml = ET.Element("host")
    for key in ("data", "backups", "cache", "content"):
        ET.SubElement(xml, key).text = str(root / key)
    ET.SubElement(xml, "id").text = identity
    ET.ElementTree(xml).write(root / "host.restore.xml", encoding="utf-8")
    settings = profile / "host.xml"

    def stop(expected, timeout=15000, bin_path=host):
        ps = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        result = subprocess.run([ps, "-NoProfile", "-NonInteractive", "-File", control,
                                 "-App", app, "-Fixture", profile, "-Bin", bin_path,
                                 "-Timeout", str(timeout)], timeout=25)
        assert result.returncode == expected, (result.returncode, expected)

    stop(3)
    assert not settings.exists()
    with windows_host(root, host, setup=True, desktop_content=content, graceful=True) as (guest, code):
        token, path = create_book(guest, code)
        admin = Client(guest.base, token)
        assert admin.call("/instance")["desktopInstance"] == identity
        settings.write_text(f"<host><id>{uuid.uuid4()}</id></host>", encoding="utf-8")
        stop(3)
        ET.ElementTree(xml).write(settings, encoding="utf-8")
        stop(3, bin_path=root)
        assert admin.call("/instance")["desktopInstance"] == identity
        sock, tail = saving(admin, path)
        with sock:
            stop(2, 850)
            await_closed(guest.base)
            complete(sock, tail)
    print("PASS no bootstrap, wrong ID and wrong host ignored, in-flight progress saved", flush=True)
    with windows_host(root, host, desktop_content=content, graceful=True) as (guest, _):
        check_progress(guest, token, path)
        admin = Client(guest.base, token)
        (content / "影片" / "清晨.mp4").write_bytes(b"\0\0\0\x18ftypisom" + bytes(range(128)))
        database = root / "data" / "reader.sqlite3"
        with closing(sqlite3.connect(database)) as db:
            db.execute("BEGIN IMMEDIATE")
            admin.call("/videos/scan", "POST", status=202)
            for _ in range(50):
                if admin.call("/videos/scan")["phase"] == "publishing":
                    break
                time.sleep(.04)
            else:
                raise AssertionError("scan never entered commit phase")
            stop(2, 850)
            await_closed(guest.base)
            db.rollback()
    with windows_host(root, host, desktop_content=content, graceful=True) as (guest, _):
        check_progress(guest, token, path)
        with closing(sqlite3.connect(database)) as db:
            assert db.execute("SELECT count(*) FROM video_files").fetchone() == (1,)
            assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert not db.execute("PRAGMA foreign_key_check").fetchall()
        expected = paused_backup(Client(guest.base, token), root, stop)
    with windows_host(root, host, desktop_content=content, graceful=True) as (guest, _):
        check_progress(guest, token, path)
        archives = Client(guest.base, token).call("/admin/backups")
        assert len(archives) == 2
        assert any(a["sha256"] == expected and a["name"] == "staged.zip" for a in archives)
        stop(0)
    print("PASS WebDAV transfer finished and verified after the listener stopped", flush=True)
    print("PASS scan committed during drain, clean exit, restart and database integrity", flush=True)


def exercise_container(root, image):
    with instance(root, image) as (guest, container):
        code = subprocess.check_output(["docker", "exec", container, "reader-rs-server", "setup-code"],
                                       text=True).strip()
        token, path = create_book(guest, code)
        sock, tail = saving(Client(guest.base, token), path)
        with sock:
            subprocess.run(["docker", "kill", "--signal=TERM", container], check=True,
                           stdout=subprocess.DEVNULL)
            await_closed(guest.base)
            complete(sock, tail)
        assert subprocess.check_output(["docker", "wait", container], timeout=15).strip() == b"0"
    with instance(root, image) as (guest, _):
        check_progress(guest, token, path)
    print("PASS SIGTERM stopped accepting new traffic, progress committed and survived recreation")


def exercise_compose(root, image):
    # Copy only the tracked compose file. Never load a developer's .env,
    # storage paths, default project or published ports.
    (root / "compose.yaml").write_bytes((Path(__file__).resolve().parents[1] / "compose.yaml").read_bytes())
    override = {"services": {"server": {"image": image, "network_mode": "bridge"}}}
    (root / "test.json").write_text(json.dumps(override), encoding="utf-8")
    for folder in ("books", "videos", "data", "cache", "music", "audiobooks", "webdav-backups",
                   "music/.family-inbox", "audiobooks/.family-inbox"):
        directory = root / ".runtime" / folder
        directory.mkdir(parents=True, exist_ok=True)
        directory.chmod(0o777)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("READER_RS_", "COMPOSE_"))}
    env["READER_RS_PORT"] = "0"
    prefix = ["docker", "compose", "-p", "stop-" + secrets.token_hex(6),
              "-f", "compose.yaml", "-f", "test.json"]

    def run(*args):
        return subprocess.check_output([*prefix, *args], cwd=root, env=env, text=True, timeout=60).strip()

    def start():
        run("up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "40")
        addr = run("port", "server", "5890")
        assert addr.startswith("127.0.0.1:") and int(addr.split(":")[1]) != 5890
        return Client("http://" + addr)

    try:
        config = json.loads(run("config", "--format", "json"))["services"]["server"]
        assert config["stop_grace_period"] == "2m0s"
        guest = start()
        code = run("exec", "-T", "server", "reader-rs-server", "setup-code")
        token, path = create_book(guest, code)
        sock, tail = saving(Client(guest.base, token), path)
        with subprocess.Popen([*prefix, "stop", "server"], cwd=root, env=env) as stopping, sock:
            await_closed(guest.base)
            time.sleep(12)
            assert stopping.poll() is None
            complete(sock, tail)
            assert stopping.wait(timeout=20) == 0
        run("down")
        check_progress(start(), token, path)
        print("PASS Compose shutdown held an active save for 12 seconds and restored its exact position")
    finally:
        run("down")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    target.add_argument("--compose-image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        if args.host:
            exercise_windows(Path(temp), args.host)
        elif args.compose_image:
            exercise_compose(Path(temp), args.compose_image)
        else:
            exercise_container(Path(temp), args.image)
