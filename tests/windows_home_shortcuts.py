"""Exercise first use and the shortcuts for other recent works on an isolated host."""
import argparse
from pathlib import Path
import secrets
import tempfile
import time

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])

        def check(expected):
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_name("home_shortcuts.cjs"))
                assert expected in output.split("### Ran Playwright code")[0], output[:120]
            print("PASS", expected, flush=True)

        check("emptyRoutesOK")
        prepare(root, 6)
        titles = ["风起" + "江畔" * 26, "在架", "归航"]
        for i, name in enumerate(titles, 1):
            (root / "books" / (name + ".txt")).write_text(
                f"第一章 雨后 {i}\n" + "晚风缓缓穿过山林，轻轻吹向远方。\n" * 220, encoding="utf8")
        assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
        books = {b["title"]: b["id"] for b in admin.call("/books")}
        group, = admin.call("/comic-series")
        issues = {c["number"]: c["book"] for c in group["chapters"]}
        admin.call("/books/" + books["在架"] + "/shelf", "PUT", dict(on=True), 204)
        for id_ in (books[titles[0]], issues[1], issues[3], books["在架"], books["归航"]):
            offset = 57 if id_ == books[titles[0]] else 0
            admin.call("/books/" + id_ + "/progress", "PUT", dict(page=0, offset=offset, revision=0))
            time.sleep(.02)
        check("otherReadingOK")
        assert admin.call("/books/" + books[titles[0]])["offset"] == 57
        for i in (1, 3):
            assert admin.call("/books/" + issues[i])["revision"] == 1

        admin.call("/books/" + books["在架"] + "/shelf", "PUT", dict(on=False), 204)
        check("discoverOK")
        assert [b["id"] for b in admin.call("/books") if b["onShelf"]] == [issues[3]]
        assert admin.call("/books/" + books[titles[0]])["offset"] == 57
        assert all(admin.call("/books/" + issues[i])["revision"] == 1 for i in (1, 3))

        # An unused standalone jacket should not count as an unshelved chapter.
        for id_ in [books[t] for t in titles] + [book for number, book in issues.items() if number]:
            admin.call("/books/" + id_ + "/shelf", "PUT", dict(on=True), 204)
        before = {b["id"]: (b["onShelf"], b["page"]) for b in admin.call("/books")}
        check("shelvedArrivalsOK")
        assert before == {b["id"]: (b["onShelf"], b["page"]) for b in admin.call("/books")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args().host)
