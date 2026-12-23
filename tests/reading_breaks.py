"""Paginate mixed-height lines in both directions after cold starts."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host


def prepare(guest, code, login):
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    client = Client(guest.base, token)
    paragraph = "晨光越过书架🌕，吹皱了湖水。沿岸种着水杉，回廊尽头的灯亮着。Hello，World！不远处，他说：“那是星空。”"
    body = "\n".join(paragraph[:n] for n in [16, 42, 4, 52, 30, 24, 7, 45, 19, 31, 32, 11])
    text = "\n".join(f"第{i}章 重走春风渡口的山间小路，天边还有一轮月亮\n{body}" for i in range(1, 35))
    name = urlencode({"name": "春光.txt"})
    path = "/books/" + client.call("/books?" + name, "POST", text.encode())["id"]
    client.call(path + "/shelf", "PUT", dict(on=True), 204)
    client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
    return client, path


def exercise(root, args):
    login = dict(name="馆员", password=secrets.token_hex(14))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "breaksOK" in report, report[:400]
            print(report[:200])
        assert client.call(path)["revision"] > 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
