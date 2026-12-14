"""Test grouped covers, reading positions, book management and mixed-format chapters in isolation."""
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


def prepare(root, count=40):
    books = root / "books"
    folder = books / "云海行舟"
    folder.mkdir(parents=True)
    with ZipFile(folder / "封面.cbz", "w") as archive:
        archive.write(Path(__file__).resolve().parents[1] / "web/reading-room.webp", "01.webp")
    for number in range(1, count+1):
        if number == 2:
            (folder / "第002话.pdf").write_bytes(pdf(.62))
        else:
            with ZipFile(folder / f"第{number:03}话.cbz", "w") as archive:
                for page in range(3):
                    archive.writestr(f"{page}.png", picture((number * 3 + page) % 256))
    mixed = books / "林间漫步"
    (mixed / "第002话 秋景.下").mkdir(parents=True)
    (mixed / "第001话.pdf").write_bytes(pdf(.76))
    for page in range(4):
        (mixed / "第002话 秋景.下" / f"{page}.png").write_bytes(picture(145 + page))
    for i, name in enumerate(["第一卷", "第二卷"]):
        child = books / "双城游记" / name
        child.mkdir(parents=True)
        for page in range(3):
            (child / f"{page}.png").write_bytes(picture(152 + 3*i + page))
    (books / "风物志.pdf").write_bytes(pdf(.35))
    archives = books / "远山"
    archives.mkdir()
    for n in (1, 2):
        with ZipFile(archives / f"第{n:03}话.cbz", "w") as archive:
            for page in range(3):
                archive.writestr(f"{page}.png", picture(181+3*n+page))
    for title in ["渡口", "晚山集", "星河长明", "青鸟", "冬日来信", "夜航手札"]:
        (books / (title + ".txt")).write_text(title+"\n第一章 初见\n"+"小船驶过了渡口。\n"*120, encoding="utf8")


def seed(root, guest, code, login, count=40):
    admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    result = admin.call("/books/scan", "POST", timeout=60)
    assert not result["failed"], result
    groups = {g["folder"]: g["chapters"] for g in admin.call("/comic-series?offline=1")}
    group = groups["云海行舟"]
    assert len(group) == count+1 and group[0]["number"] is None
    mixed = groups["林间漫步"]
    assert len(mixed) == 2 and mixed[1]["label"] == "第002话 秋景.下"
    assert mixed[1]["format"] == "comic-dir" and mixed[1]["originalBytes"] is None
    ids = {b["title"]: b["id"] for b in admin.call("/books")}
    gallery = {g["folder"]: g for g in admin.call("/comic-series?gallery=1")}
    assert gallery["远山"]["preview"] == ids["远山"] and "preview" not in gallery["云海行舟"]
    assert all("preview" not in g for g in admin.call("/comic-series"))
    route = lambda i: "/books/" + group[i]["book"]
    for i in (4, 5, 6):
        admin.call(route(i)+"/shelf", "PUT", dict(on=True), 204)
    admin.call(route(4)+"/reading-status", "PUT", dict(mark="finished", revision=0))
    admin.call(route(5)+"/progress", "PUT", dict(page=1, imageY=3750, revision=0))
    admin.call("/books/"+ids["晚山集"]+"/shelf", "PUT", dict(on=True), 204)
    return admin, ids, group, mixed


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin, ids, group, mixed = seed(root, guest, code, login)
        member = dict(name="家人", password=secrets.token_hex(16))
        admin.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        with browser_session(guest.base, root, login["password"]) as run:
            assert "shelvesOK" in run(Path(__file__).with_name("books_browser.cjs")).split("### Ran Playwright code")[0]
        catalog = {b["id"]: b for b in admin.call("/books")}
        assert catalog[group[5]["book"]]["imageY"] == 3750
        assert catalog[group[4]["book"]]["shelf"]["mark"] == "finished"
        assert all(catalog[c["book"]]["onShelf"] for c in group if c["number"] != 7)
        assert not catalog[group[7]["book"]]["onShelf"]
        assert catalog[ids["双城游记"]]["page"] == 3
        assert not any(b["onShelf"] or b["page"] is not None or b["imageY"] is not None for b in other.call("/books"))
    with windows_host(root, host) as (guest, _):
        admin.base = guest.base
        assert admin.call("/books/"+group[5]["book"])["imageY"] == 3750
        assert admin.call("/books/"+ids["双城游记"])["page"] == 3
        assert admin.call("/books/"+mixed[1]["book"])["revision"] == 0
    print("PASS mixed issues, shelf filters, work actions, directory volumes, restart and member isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
