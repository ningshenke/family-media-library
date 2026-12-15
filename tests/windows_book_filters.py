"""Check displayed work counts against the exact files changed by filtered shelving."""
import argparse
from pathlib import Path
from zipfile import ZipFile
import secrets
import tempfile
from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_shelf_selection import prepare as series
from notebook import Client
from comic_series import pdf
from windows_embedded_art import artwork


def prepare(root):
    series(root, count=29)
    folder = root / "books"
    for n, title in enumerate(["白云深处", "长风万里", "初夏的信", "海上明月", "林中回响", "雾都来客", "远山拾遗", "云中城", "雪落长安", "星海漫游"]):
        (folder / (title+".txt")).write_text("".join(
            f"第{i}章  {title} · 山谷回声\n" + ("河畔传来悠扬的笛声，晚霞映红了远山。" * 28 + "\n") * 4
            for i in range(1, 18+n)), encoding="utf8")
    for n, title in enumerate(["城市图册","山野植物手册"]):
        (folder / (title+".pdf")).write_bytes(pdf(0.63+n/10))
    for n, title in enumerate(["海风与小岛","八月的云","暮色飞鸟"]):
        with ZipFile(folder/(title+".cbz"),"w") as book:
            for i in range(5):
                book.writestr(f"{i}.png",artwork(n+i))


def seed(guest,code,login):
    admin=Client(guest.base, guest.call("/auth/setup","POST",dict(login,code=code))["token"])
    assert not admin.call("/books/scan","POST",timeout=70)["failed"]
    books={b["title"]: b for b in admin.call("/books")}
    chapters={c["number"]: c["book"] for c in admin.call("/comic-series")[0]["chapters"]}
    for title,book in books.items():
        if title not in ("雪落长安","远山拾遗","海风与小岛"):
            admin.call("/books/"+book["id"]+"/shelf","PUT",dict(on=True),204)
    for title,page in [("八月的云",1),("白云深处",4),("星海漫游",2),("初夏的信",8)]:
        admin.call("/books/"+books[title]["id"]+"/progress","PUT",dict(page=page,revision=0,offset=0))
    admin.call("/books/"+chapters[18]+"/progress","PUT",dict(page=0,revision=0,offset=0,imageY=3400))
    for n in (2,9,28):
        admin.call("/books/"+chapters[n]+"/shelf","PUT",dict(on=False),204)
    for title in ("初夏的信","白云深处","远山拾遗"):
        admin.call("/books/"+books[title]["id"]+"/metadata","PATCH",
                   dict(revision=0,changes=dict(author="沈云",tags=["山水"])))
    admin.call("/books/"+books["林中回响"]["id"]+"/metadata","PATCH",
               dict(revision=0,changes=dict(author="明月与远山"*18,series="群山深处的日记"*12)))
    for title,mark in [("长风万里","want"),("雾都来客","finished")]:
        admin.call("/books/"+books[title]["id"]+"/reading-status","PUT",dict(mark=mark,revision=0))
    admin.call("/users","POST",dict(login,name="家人"))
    return admin,books,chapters


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        admin, books, chapters = seed(guest, code, login)
        def shelved():
            return {book["id"] for book in admin.call("/books") if book["onShelf"]}

        before = shelved()
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("book_filters_browser.cjs"))
            assert "filtersOK" in report.split("### Ran Playwright code")[0]
        assert shelved() == before | {chapters[i] for i in (2, 9, 28)}
        saved = admin.call("/books/"+chapters[18])
        assert saved["imageY"] == 3400 and saved["revision"] == 1
        assert admin.call("/books/"+chapters[3])["revision"] == 1
        assert {b["id"] for b in admin.call("/books") if b["page"] is not None} & set(chapters.values()) == {
            chapters[3], chapters[18]
        }
        assert admin.call("/books/"+books["海风与小岛"]["id"])["revision"] == 0
        member = Client(guest.base, guest.call("/auth/login","POST",dict(login, name="家人"))["token"])
        assert not any(book["onShelf"] or book["page"] is not None for book in member.call("/books"))
    print("PASS combined filters, whole-series position, exact partial selection, author and account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
