"""Exercise durable, per-account comic downloads against the Windows release."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from comic_series import pdf
from notebook import Client
from windows_comic_upgrade import windows_host


def prepare(root, count=26, *, with_directory=False):
    group = root / "books" / "云海行舟"
    group.mkdir(parents=True)
    (group / "封面.pdf").write_bytes(pdf(.14))
    for n in range(1, count+1):
        if with_directory and n == 3:
            issue = group / "第003话"
            issue.mkdir()
            for i in range(3):
                (issue / f"{i}.png").write_bytes(picture(20+n+i))
            continue
        if n in (2, 25):
            (group / f"第{n:03}话.pdf").write_bytes(pdf(.21 + n/100))
            continue
        with ZipFile(group / f"第{n:03}话.cbz", "w") as cbz:
            for i in range(3):
                cbz.writestr(f"{i}.png", picture(20+n+i))
    return group


def exercise(root, host):
    group = prepare(root, with_directory=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(login, name="读者"))
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        guest.call("/comic-series?offline=1", status=401)
        legacy, = client.call("/comic-series")
        result, = client.call("/comic-series?offline=1")
        chapters = result["chapters"]
        assert len(chapters) == 27
        for i, item in enumerate(chapters):
            assert set(legacy["chapters"][i]) == {"label", "number", "book"}
            if i == 3:
                assert item["format"] == "comic-dir" and item["originalBytes"] is None
                continue
            assert item["originalBytes"] == (group / (item["label"]+"."+item["format"])).stat().st_size
        with browser_session(guest.base, root, login["password"]) as run:
            assert "offlineSeries" in run(Path(__file__).with_name("offline_series_browser.cjs"))

        def saved(n):
            return client.call("/books/" + chapters[n]["book"])

        assert saved(1)["page"] == 1
        assert saved(2)["page"] == 1
        assert saved(3)["page"] == 2
        assert saved(25)["revision"] == saved(0)["revision"] == 0
        print("PASS authenticated sizes, interruption, resumption, full set, offline cold start, conflict and account switch")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
