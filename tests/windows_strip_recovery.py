"""Exercise interrupted online reading with a disposable packaged service."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape
from windows_text_reading import prepare


def seed(root):
    folder = root / "books" / "溪山游记"
    folder.mkdir(parents=True, exist_ok=True)
    for i in range(2):
        with ZipFile(folder / f"第{i+1:03}话.cbz", "w") as package:
            for index in range(4):
                package.writestr(f"{index}.png", landscape(index+i*4))


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client, _ = prepare(guest, code, login)
        seed(root)
        assert not client.call("/books/scan", "POST")["failed"]
        first, second = client.call("/comic-series")[0]["chapters"]
        paths = ["/books/" + item["book"] for item in (first, second)]
        client.call(paths[0]+"/progress", "PUT", dict(page=0, imageY=2000, revision=0))
        client.call("/users", "POST", dict(name="家人", password=login["password"]))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("strip_recovery.cjs"))
            assert "recovered" in result.split("### Ran Playwright code")[0]
        a, b = map(client.call, paths)
        assert a["page"] == 3 and abs(a["imageY"] - 5400) < 15, a["imageY"]
        assert b["page"] == 0 and abs(b["imageY"] - 2900) < 15, b["imageY"]
        print("PASS recovery, account boundary, stale decisions, lost response, immediate exit across chapters")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args().host)
