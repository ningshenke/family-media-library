"""Long and discontinuous chapter lists on a disposable packaged Windows server."""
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


def exercise(root, host):
    folder = root / "books" / "云海行舟"
    folder.mkdir(parents=True)
    (folder / "封面.pdf").write_bytes(pdf(.17))
    for number in range(1, 137):
        if number == 71:
            continue
        with ZipFile(folder / f"第{number:03}话.cbz", "w") as archive:
            for page in range(3):
                archive.writestr(f"{page}.png", picture(number + page))
    (folder / "第072话 下篇.pdf").write_bytes(pdf(.37))
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=90)["failed"]
        group, = admin.call("/comic-series")
        chapters = group["chapters"]
        assert len(chapters) == 137 and chapters[0]["number"] is None
        assert [c["number"] for c in chapters[70:74]] == [70, 72, 72, 73]
        path = lambda i: "/books/" + chapters[i]["book"]
        for i in (37, 39):
            admin.call(path(i)+"/shelf", "PUT", dict(on=True), 204)
        admin.call(path(37)+"/reading-status", "PUT", dict(mark="finished", revision=0))
        admin.call(path(39)+"/progress", "PUT", dict(page=2, revision=0))
        admin.call(path(38)+"/progress", "PUT", dict(page=1, revision=0, imageY=3250))
        admin.call("/users", "POST", dict(login, name="新成员"))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("directory_art.cjs"))
            assert "directoryArtOK" in result.split("### Ran Playwright code")[0]
        assert [admin.call(path(i))["revision"] for i in (25, 38, 48, 71, 72)] == [0, 1, 0, 0, 0]
        print("PASS responsive directory, manual scroll, copy labels and isolated preferences", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("comic_home_browser.cjs"))
            assert "comicHomeOK" in result.split("### Ran Playwright code")[0]
        print("PASS compact controls, position details, folded directory per account and direct jump")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("issue_browser.cjs"))
            assert "longSeries" in result
        assert admin.call(path(37))["shelf"]["mark"] == "finished"
        assert admin.call(path(39))["revision"] == 1
        assert admin.call(path(136))["revision"] > 0
        assert admin.call(path(38))["imageY"] == 3250
        for index in (0, 70, 71, 72, 75, 134):
            assert admin.call(path(index))["revision"] == 0
        print("PASS direct lookup, range order, filtered shelf, reader changes and retained anchors")
        account = dict(name="家人", password=secrets.token_hex(16))
        admin.call("/users", "POST", account)
        member = Client(guest.base, guest.call("/auth/login", "POST", account)["token"])
        for i in (2, 4):
            member.call(path(i)+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("home_issue_jump.cjs"))
            assert "secondCopyOK" in result.split("### Ran Playwright code")[0]
        assert member.call(path(71))["revision"] == 0
        assert member.call(path(2))["page"] == 1 and member.call(path(4))["page"] == 1
        assert admin.call(path(2))["revision"] == admin.call(path(4))["revision"] == 0
        assert member.call(path(72))["revision"] > 0
        assert admin.call(path(72))["revision"] == 0
        print("PASS second duplicate rendered, saved to the correct book and isolated by member")
        for i in (1, 6, 12, 22, 38):
            member.call(path(i)+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("home_nearby.cjs"))
            assert "nearbyOK" in result.split("### Ran Playwright code")[0]
        for i in (1, 6, 12, 22, 38):
            saved = member.call(path(i))
            assert saved["revision"] == 1 and saved["page"] == 1
        print("PASS nearby preview, paging, rotation, shortcuts and unchanged saved positions")

        other = dict(name="读者", password=secrets.token_hex(16))
        admin.call("/users", "POST", other)
        reader = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        with browser_session(guest.base, root, other["password"]) as run:
            result = run(Path(__file__).with_name("home_reading_menu.cjs"))
            assert "jumpMenuOK" in result.split("### Ran Playwright code")[0]
        assert reader.call(path(71))["revision"] == reader.call(path(70))["revision"] == 0
        assert reader.call(path(72))["revision"] > 0 and reader.call(path(136))["revision"] > 0
        assert {b["id"] for b in reader.call("/books") if b["onShelf"]} == {c["book"] for c in chapters}
        assert not any(b["onShelf"] for b in member.call("/books"))
        assert admin.call(path(38))["imageY"] == 3250
        print("PASS home number entry, gaps, duplicates, complete shelf, other accounts unchanged")
        account = dict(name="漫读", password=secrets.token_hex(16))
        admin.call("/users", "POST", account)
        device = Client(guest.base, guest.call("/auth/login", "POST", account)["token"])
        device.call(path(38)+"/progress", "PUT", dict(page=1, revision=0, imageY=2200))
        with browser_session(guest.base, root, account["password"]) as run:
            def step(expected):
                result = run(Path(__file__).with_name("issue_modes_browser.cjs"))
                assert expected in result.split("### Ran Playwright code")[0], expected

            step("staleChoiceReady")
            device.call(path(38)+"/progress", "PUT", dict(page=2, revision=1, imageY=4200))
            step("conflictOK")
            saved = device.call(path(38))
            assert saved["revision"] == 2 and saved["page"] == 2 and saved["imageY"] == 4200
            step("neighborsOK")
        saved = device.call(path(38))
        assert saved["page"] == 2 and saved.get("imageY") is None
        assert all(device.call(path(i))["revision"] > 0 for i in (39, 70, 73, 136))
        assert all(device.call(path(i))["revision"] == 0 for i in (71, 72))
        assert admin.call(path(38))["imageY"] == 3250
        print("PASS explicit modes, stale-client conflict, neighbors, missing number and duplicate safety")

        # The old 24-file limit should no longer displace the earlier novel.
        (root/"books"/"归航.txt").write_text("第一章 归航\n" + "山林间的风。\n"*120, encoding="utf8")
        assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
        book = next(b for b in admin.call("/books") if b["title"] == "归航")
        login = dict(name="追漫", password=secrets.token_hex(16))
        admin.call("/users", "POST", login)
        reader = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        novel = "/books/" + book["id"]
        reader.call(novel+"/progress", "PUT", dict(page=0, offset=18, revision=0))
        for i in [*range(1, 28), 71, 72, 90]:
            reader.call(path(i)+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("comic_history.cjs"))
            assert "longHistoryOK" in result.split("### Ran Playwright code")[0]
        assert reader.call(novel)["offset"] == 18
        for i in (27, 71, 72, 90):
            assert reader.call(path(i))["revision"] == 1
        assert reader.call(path(1))["page"] == 1 and admin.call(path(1))["revision"] == 0
        print("PASS 30 issues in one work, older novel, duplicate copies, paging and saved position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
