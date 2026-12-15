"""Exercise two series, a novel and media on a temporary Windows library."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home import prepare, seed
from windows_offline_strip import landscape


def add_second(root, client, count=32, current=12):
    folder = root / "books" / "渡过群山"
    folder.mkdir()
    for n in range(1, count+1):
        with ZipFile(folder / f"第{n:03}话.cbz", "w") as cbz:
            cbz.comment = str(n).encode()
            for page in range(3):
                cbz.writestr(f"{page}.png", landscape(n*3+page))
    assert not client.call("/books/scan", "POST", timeout=60)["failed"]
    second = next(g for g in client.call("/comic-series") if g["folder"].endswith("渡过群山"))
    paths = {c["number"]: "/books/" + c["book"] for c in second["chapters"]}
    client.call(paths[current]+"/progress", "PUT", dict(page=1, revision=0))
    return paths


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        film = prepare(root, args.ffmpeg.resolve(), illustrated=True)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
            seed(client, film)
            paths = add_second(root, client)
            media = client.call("/home?extended=true&works=true")
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("mixed_shortcuts.cjs"))
                assert "mixedShortcutsOK" in result.split("### Ran Playwright code")[0]
            assert client.call(paths[12])["revision"] == 1
            assert client.call(paths[28])["revision"] > 0
            assert all(client.call(paths[i])["revision"] == 0 for i in (13, 14, 15, 16, 27, 29))
            after = client.call("/home?extended=true&works=true")
            assert after["audio"] == media["audio"] and after["videoWorks"] == media["videoWorks"]
            print("PASS mixed downloads, account-local state, direct jump, no unrelated progress writes")
