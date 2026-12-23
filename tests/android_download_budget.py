"""Gate one range in a disposable Android installation and stop the app mid-download."""
import argparse
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
import tempfile
import threading
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


@contextmanager
def gate(base):
    # Loopback-only fixture forwarding to this test's own host. Hold the
    # response to the second range until the WebView has been terminated.
    assert urlsplit(base).hostname == "127.0.0.1"
    requested, release = threading.Event(), threading.Event()
    ranges = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def forward(self):
            assert self.path.startswith("/")
            if self.path.startswith("/api/v1/offline/media/audio/") and self.headers.get("Range"):
                ranges.append(self.headers["Range"])
                if len(ranges) == 2:
                    requested.set()
                    release.wait(45)
                    return
            connection = HTTPConnection("127.0.0.1", urlsplit(base).port, timeout=30)
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "connection")}
                connection.request(self.command, self.path, body=body, headers=headers)
                response = connection.getresponse()
                self.send_response(response.status)
                for k, v in response.getheaders():
                    if k.lower() not in ("transfer-encoding", "connection"):
                        self.send_header(k, v)
                self.end_headers()
                self.wfile.write(response.read())
            except ConnectionError:
                pass
            finally:
                connection.close()

        do_HEAD = do_GET = do_PUT = do_POST = do_DELETE = forward

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://10.0.2.2:" + str(server.server_port), requested, release, ranges
        finally:
            release.set()
            server.shutdown()
            thread.join()


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    song = root / "music/清晨/潮声.wav"
    song.parent.mkdir(parents=True)
    song.write_bytes(sample(390))
    with windows_host(root, args.host, setup=True) as (guest, code), gate(guest.base) as relay:
        origin, requested, release, ranges = relay
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/music/scan", "POST")
        data = client.call(ROUTE)
        rows = [dict(kind=i["kind"], id=i["id"]) for i in data["files"]]
        change(client, ROUTE, data, op="create", category="folder", name="出门", files=rows)
        enter_room(adb, origin)
        sign_in(adb, login)
        wait_for(lambda: bounds(adb, "我的书架"), "sign in")
        enter_room(adb, origin, offline=True)
        tap("空间管理")
        tap("下载上限 ·")
        wait_for(lambda: any("设备可用约" in (n.get("text") or "") for n in controls(adb)), "native space")
        tap("上限单位")
        tap("MiB")
        tap("保存上限")
        wait_for(lambda: bounds(adb, "已保存下载上限"), "saved cap")
        enter_room(adb, origin)
        wait_for(lambda: bounds(adb, "我的书架"), "restored account")
        for label in ("我的", "我的文件", "虚拟文件夹", "出门", "下载本组", "开始下载"):
            tap(label)
        wait_for(lambda: bounds(adb, "超出下载上限"), "preflight")
        assert not ranges
        tap("空间管理")
        tap("下载上限 ·")
        tap("取消上限")
        tap("关闭")
        tap("重试未完成项")
        assert requested.wait(25), ranges
        adb("shell", "am", "force-stop", "dev.readerrs.app")
        release.set()
        print("PASS Android storage channel, per-account cap, no payload until limit cleared, forced stop after 2 MiB")
        enter_room(adb, origin, offline=True)
        wait_for(lambda: bounds(adb, "管理本批"), "restored queue")
        tap("管理本批")
        def restored():
            details = " ".join(n.get("text") or "" for n in controls(adb))
            return "已存 2.0 MiB" in details and "上次超出下载上限" in details

        wait_for(restored, "partial and previous reason")
        tap("完成")
        tap("重试未完成项" if bounds(adb, "重试未完成项") else "继续本批")
        wait_for(lambda: bounds(adb, "分组下载完成"), "complete")
        assert ranges == ["bytes=0-2097151", "bytes=2097152-4194303",
                          "bytes=2097152-4194303", "bytes=4194304-6240043"], ranges
        print("PASS persisted prefix after cold start and exact remaining ranges")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
