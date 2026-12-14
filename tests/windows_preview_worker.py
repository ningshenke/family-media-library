"""Check bounded worker reuse, exact output and recovery with a packaged server."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import secrets
import subprocess
import tempfile
import time
from urllib.request import Request

from comic_series import pdf
from notebook import Client, HTTP
from windows_comic_upgrade import windows_host
from windows_issue_art import volumes


def observe(runtime):
    # Instrument only the disposable copy, leaving the packaged runtime intact.
    path = runtime / "extract.mjs"
    text = path.read_text("utf8")
    marker = "header.writeUInt32BE(jpeg.length, 4);"
    assert text.count(marker) == 1
    probe = r'''
        const mode = readFileSync("mode", "utf8");
        appendFileSync("jobs", process.pid + " " + job + "\n");
        if (mode === "timeout") await new Promise(r => setTimeout(r, 22000));
        if (mode === "hold") {
          while (readFileSync("mode", "utf8") === "hold")
            await new Promise(r => setTimeout(r, 50));
        }
        if (mode === "wrong") header.writeUInt32BE(job + 1, 0);
        header.writeUInt32BE(mode === "large" ? 262145 : jpeg.length, 4);'''
    path.write_text('import { appendFileSync } from "node:fs";\n' +
                    text.replace(marker, probe), encoding="utf8")


def expect_exit(pid, limit):
    if os.name != "nt":
        raise RuntimeError("This check requires Windows process handles")
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    process = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE only
    if not process:
        assert ctypes.get_last_error() == 87, "cannot observe worker"
        return
    try:
        assert kernel.WaitForSingleObject(process, limit * 1000) == 0, "worker still running"
    finally:
        kernel.CloseHandle(process)


def exercise(root, host):
    folder = volumes(root).parent
    for n in range(12, 26):
        (folder / f"第{n:03}话.pdf").write_bytes(pdf(n / 32))
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        (script,) = root.glob("*/extract.mjs")
        runtime = script.parent
        observe(runtime)
        mode = runtime / "mode"
        mode.write_text("normal")
        log = runtime / "jobs"

        def jobs():
            return [tuple(map(int, row.split())) for row in log.read_text().splitlines()]

        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=150)["failed"]
        chapters = admin.call("/comic-series")[0]["chapters"]
        assert len(chapters) == 25
        member = dict(login, name="家人")
        admin.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])

        def url(n):
            return "/books/" + chapters[n-1]["book"] + "/preview"

        def jpeg(client, n):
            req = Request(guest.base + "/api/v1" + url(n),
                          headers={"Authorization": "Bearer " + client.token})
            with HTTP.open(req, timeout=20) as reply:
                data = reply.read()
                assert data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9")
                return data

        def original(n):
            data = (folder / f"第{n:03}话.pdf").read_bytes()
            return subprocess.run([host.resolve() / "node.exe", "extract.mjs", "--preview"],
                                  cwd=runtime, input=data, capture_output=True,
                                  timeout=15, check=True).stdout

        guest.call(url(1), status=401)
        assert not log.exists()
        expected = {n: original(n) for n in (1, 2, 6)}
        for n, image in expected.items():
            assert jpeg(admin, n) == image
        first = jobs()[0][0]
        assert jobs() == [(first, i) for i in (1, 2, 3)]
        assert jpeg(other, 1) == expected[1] and len(jobs()) == 3
        jpeg(other, 3)
        second, job = jobs()[-1]
        assert first != second and job == 1
        for n in range(7, 23):
            jpeg(other, n)
        assert jobs()[3:19] == [(second, i) for i in range(1, 17)]
        assert jobs()[19][0] != second and jobs()[19][1] == 1
        print("PASS exact JPEGs, cache hits, account switch and 16-document limit", flush=True)

        for n, fault in [(4, "wrong"), (5, "large"), (23, "timeout")]:
            mode.write_text(fault)
            start = time.monotonic()
            other.call(url(n), status=400, timeout=19)
            if fault == "timeout":
                assert 11 < time.monotonic() - start < 18
            failed = jobs()[-1][0]
            mode.write_text("normal")
            assert jpeg(other, n) == original(n)
            assert jobs()[-1][0] != failed and jobs()[-1][1] == 1
        print("PASS bad sequence, excessive reply and timeout each recover on retry", flush=True)

        for n, status in ((24, 404), (25, 401)):
            mode.write_text("hold")
            count = len(jobs())
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(other.call, url(n), status=status)
                deadline = time.monotonic() + 8
                while len(jobs()) == count:
                    assert time.monotonic() < deadline
                    time.sleep(.05)
                try:
                    if n == 24:
                        (folder / "第024话.pdf").write_bytes(pdf(.01))
                        assert admin.call("/comic-series", timeout=3)
                    else:
                        other.call("/auth/logout", "POST", status=204, timeout=3)
                finally:
                    mode.write_text("normal")
                pending.result(timeout=6)
        previous = jobs()[-1][0]
        expect_exit(previous, 19)
        jpeg(admin, 25)
        assert len(jobs()) == count + 2
        assert jobs()[-1][0] != previous and jobs()[-1][1] == 1
        last = jobs()[-1][0]
        assert all(admin.call(url(n).removesuffix("/preview"))["revision"] == 0
                   for n in (1, 6, 23, 25))
    expect_exit(last, 5)
    print("PASS changed source, logout, idle and parent exit, unchanged reading positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args().host)
