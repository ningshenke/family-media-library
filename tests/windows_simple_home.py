"""Exercise the phone shelf and its account-local display preference."""
import argparse
from pathlib import Path
import secrets
import tempfile

from windows_books import browser_session, prepare, seed, windows_host


def exercise(root, host):
    prepare(root)
    extra = ["一封寄往夏天的长信", "听雪落下的声音", "渡口续集", "穿过四季的风", "江南旧事"]
    for title in extra:
        (root / "books" / (title + ".txt")).write_text(title + "\n第一章\n" + "渡船靠岸。\n" * 180, encoding="utf8")
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client, ids, group, _ = seed(root, guest, code, login)
        client.call("/users", "POST", dict(login, name="家人"))
        for title in ["青鸟", "冬日来信", "星河长明", "渡口", "夜航手札", *extra]:
            client.call("/books/" + ids[title] + "/shelf", "PUT", dict(on=True), 204)
        # Sort the comic first. A simple preview skips just this featured group.
        for i in (7, 8, 9):
            client.call("/books/" + group[i]["book"] + "/shelf", "PUT", dict(on=True), 204)
        client.call("/books/" + group[7]["book"] + "/progress", "PUT", dict(page=1, imageY=3400, revision=0))

        def state():
            return {b["id"]: (b["onShelf"], b["page"], b.get("offset"), b.get("imageY"), b.get("revision"))
                    for b in client.call("/books")}

        before = state()
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("simple_home_browser.cjs"))
            assert "simpleOK" in result.split("### Ran Playwright code")[0]
        assert state() == before
        print("PASS two rows, rotation, upload menu, folded shortcuts, style persistence and member isolation", flush=True)

        for title in ("青鸟", "星河长明", "夜航手札", "冬日来信"):
            client.call("/books/" + ids[title] + "/progress", "PUT", dict(page=1, offset=3, revision=0))
        layout = client.call("/me/home-layout")
        layout["layout"]["pinned"] = ["books/" + group[7]["book"], "books/" + ids["青鸟"]]
        layout["layout"]["hidden"] = ["books/" + ids["冬日来信"]]
        client.call("/me/home-layout", "PUT", layout)
        before = state()
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("home_companions.cjs"))
            assert "companionsOK" in result.split("### Ran Playwright code")[0]
        assert state() == before
        print("PASS pinned and hidden reading shortcuts, ordered full shelf and original member positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
