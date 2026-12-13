"""Use two accounts and an isolated on-disk library. No production content."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from notebook import Client
from windows_comic_upgrade import windows_host


def prepare(root, count=56):
    folder = root / "books" / "云海行舟"
    folder.mkdir(parents=True)
    with ZipFile(folder / "封面.cbz", "w") as archive:
        archive.write(Path(__file__).resolve().parents[1] / "web/reading-room.webp", "01.webp")
    for number in range(1, count+1):
        with ZipFile(folder / f"第{number:03}话.cbz", "w") as archive:
            for page in range(2):
                archive.writestr(f"{page}.png", picture(2*number + page))


def shelved(client):
    return {b["id"] for b in client.call("/books") if b["onShelf"]}


def exercise(root, host):
    login = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(
            name="馆员", password=secrets.token_hex(14), code=code))["token"])
        admin.call("/users", "POST", login)
        admin.call("/settings/book-uploads", "PUT", dict(memberUpload=False))
        member = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        script = Path(__file__).with_name("shelf_selection_browser.cjs")
        with browser_session(guest.base, root, login["password"]) as run:
            assert "emptyOK" in run(script).split("### Ran Playwright code")[0]
            prepare(root)
            assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
            series, = member.call("/comic-series")
            issue = {c["number"]: c["book"] for c in series["chapters"]}
            selected = "/books/"+issue[52]
            assert "firstOK" in run(script).split("### Ran Playwright code")[0]
            assert not any(b["onShelf"] or b["page"] is not None for b in member.call("/books"))
            member.call(selected+"/progress", "PUT", dict(page=1, imageY=3200, revision=0))
            assert "issuesOK" in run(script).split("### Ran Playwright code")[0]
            assert shelved(member) == {issue[52], issue[3], issue[50]}, [i for i, bid in issue.items() if bid in shelved(member)]
            assert not shelved(admin)
            for title in ["青鸟", "星河", "渡口", "晚山集", "纸上云烟", "雨归山门", "夜航手札", "林间小道"]:
                (root / "books" / (title+".txt")).write_text(title+"\n第一章 秋天\n"+"山风吹过稻田。\n"*40, encoding="utf8")
            assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
            ids = {b["title"]: b["id"] for b in member.call("/books")}
            admin.call(selected+"/shelf", "PUT", dict(on=True), 204)
            assert "selectionOK" in run(script).split("### Ran Playwright code")[0]
        expected = {issue[3], issue[50], issue[7], ids["青鸟"], ids["星河"]}
        assert shelved(member) == expected
        assert member.call("/books/"+issue[7])["page"] == 0
        assert shelved(admin) == {issue[52]}
        assert member.call(selected)["imageY"] == 3200
    with windows_host(root, host) as (guest, _):
        admin.base = member.base = guest.base
        assert shelved(member) == expected and shelved(admin) == {issue[52]}
        assert member.call(selected)["imageY"] == 3200
    print("PASS empty shelf, issue picker, scoped selection, isolation, restart and retained progress")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
