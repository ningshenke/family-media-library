"""Check the same saved book on a full shelf, in the library and in the reader."""
import argparse
import json
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    folder = root / "books"
    folder.mkdir()
    title = "海上行记：" + "潮汐与季风" * 8 + "（第二卷）"
    author = "江河与远山" * 9
    (folder / "海上行记.txt").write_text("".join(
        f"第{i}章  海雾与长风\n" + "".join(
            (f"行程{i}号第{n}站，岛上的灯火亮了起来。" * 28) + "\n" for n in range(5))
        for i in range(1, 171)), encoding="utf8")
    for name in ["山间来信", "早春", "候鸟"]:
        (folder / (name + ".txt")).write_text("第一章 " + name + "\n" + "林间传来鸟鸣。\n" * 800, encoding="utf8")
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        assert not admin.call("/books/scan","POST")["failed"]
        paths = {b["title"]: "/books/"+b["id"] for b in admin.call("/books")}
        for path in paths.values():
            admin.call(path+"/shelf","PUT",dict(on=True),204)
        work = paths["海上行记"]
        admin.call(work+"/metadata","PATCH",dict(revision=0,changes=dict(title=title,author=author)))
        for name, mark in [("早春","want"),("海上行记","finished")]:
            admin.call(paths[name]+"/reading-status","PUT",dict(mark=mark,revision=0))
        for name, page, offset in [("海上行记",1023,0),("山间来信",0,8)]:
            admin.call(paths[name]+"/progress","PUT",dict(page=page,revision=0,offset=offset))
        saved = admin.call(work)
        row = next(b for b in admin.call("/books") if b["title"]==title)
        assert row["shelf"]["effective"] == "finished"
        sample = admin.call(work+"/pages/1023")["text"].strip().splitlines()[0][:40]
        assert len(sample) >= 6
        expected = dict(title=title,author=author,sample=sample,pages=row["pages"],
                        percent=str(int(row["shelf"]["progress"] * 100 + 0.5))+"%")
        scenario = root / "cards.cjs"
        scenario.write_text(Path(__file__).with_name("book_cards_browser.cjs").read_text("utf8")
                            .replace("FIXTURE_BOOK",json.dumps(expected)),encoding="utf8")
        with browser_session(guest.base, root, login["password"]) as run:
            assert "cardsOK" in run(scenario).split("### Ran Playwright code")[0]
        after = admin.call(work)
        assert after["page"] == saved["page"] == 1023 and after["offset"] == saved["offset"] == 0
        assert admin.call(paths["早春"])["revision"] == 0
        assert admin.call(paths["山间来信"])["offset"] == 8
        print("PASS long title, missing author, independent status and page 1024 of",row["pages"],
              "with",expected["percent"],"in both grids and reader")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
