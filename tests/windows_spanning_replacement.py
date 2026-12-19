"""Check full excerpts across storage boundaries using two disposable readers."""
import argparse
import hashlib
import json
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from book_replacements import server


def anchor(text, start, end):
    parts = []
    pos = start
    while pos < end:
        page, offset = divmod(pos, 500)
        until = min((page + 1) * 500, end)
        parts.append(dict(page=page, offset=offset, endOffset=offset+until-pos, quote=text[pos:until]))
        pos = until
    head = parts[0]
    result = dict(page=head["page"], offset=head["offset"], endOffset=head["offset"]+end-start,
                  quote=text[start:end])
    if len(parts) > 1:
        result["parts"] = parts
    return result


def exercise(root, args):
    books = root / "books"
    books.mkdir()
    source = "".join(f"{i:03}渡𠮷山河🌙" for i in range(337))
    intro = "校订本新增前言一段"
    target = intro + source

    def write(name, text):
        path = books / name
        path.write_bytes(text.encode())
        return dict(id=hashlib.sha256(path.read_bytes()).hexdigest(), path=name)

    old = write("渡口初版.txt", source)
    new = write("渡口修订.txt", target)
    cut = write("渡口节选.txt", source[:500] + "下文已删去")
    repeated = write("渡口重排.txt", source + source)
    before, after = ["/books/" + book["id"] for book in (old, new)]
    api = "/book-replacements/"
    login = dict(name="馆员", password=secrets.token_hex(15))
    member = dict(name="读者", password=secrets.token_hex(14))
    ranges = [(486, 507), (987, 998), (1494, 1516), (1994, 2510)]
    with server(args, root, initial=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", member)
        reader = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        admin.call("/books/scan", "POST")
        for route, text in [(before, source), (after, target)]:
            assert admin.call(route)["pageUnits"] == [500] * 5 + [len(text) - 2500]
        style = dict(color="green", tags=["渡船🌙"])
        notes = []
        for i, (a, b) in enumerate(ranges):
            payload = dict(anchor(source, a, b), **style, note=f"私密摘录{i}")
            notes.append(reader.call(before + "/annotations", "POST", payload))
        a, b = ranges[0]
        admin.call(before + "/annotations", "POST", dict(anchor(source, a, b), **style, note="旧笔记"))
        admin.call(after + "/annotations", "POST", dict(anchor(target, a+len(intro), b+len(intro)),
                                                         **style, note="已有修订笔记"))
        reader.call(before + "/shelf", "PUT", dict(on=True), 204)
        reader.call(before + "/bookmarks", "POST", dict(page=0, offset=495))
        reader.call(before + "/progress", "PUT", dict(page=0, offset=489, revision=0))
        reader.call(before + "/progress", "PUT", dict(page=0, offset=495, revision=1))
        selection = dict(old=old, new=new)
        reader.call(api+"preview", "POST", selection, 403)
        for edition, why in [(cut, "missing"), (repeated, "ambiguous")]:
            preview = admin.call(api+"preview", "POST", dict(old=old, new=edition))
            counts = preview["counts"]["annotation"]
            assert counts[why] == 5 and counts["copy"] == 0, counts
        preview = admin.call(api+"preview", "POST", selection)
        assert "私密" not in json.dumps(preview, ensure_ascii=False)
        counts = preview["counts"]["annotation"]
        assert counts["copy"] == 4 and counts["existing"] == 1, counts
        reader.call("/me/annotations/" + str(notes[0]["id"]), "PUT",
                    dict(style, note="私密修订", revision=1))
        admin.call(api+"apply", "POST", dict(selection, token=preview["token"]), 409)
        assert not reader.call("/me/annotations?book=" + new["id"])["items"]
        approved = admin.call(api+"preview", "POST", selection)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("spanning_replacement_browser.cjs"))
            assert "migratedOK" in result.split("### Ran Playwright code")[0]
        receipt = admin.call(api+"apply", "POST", dict(selection, token=approved["token"]))
        assert receipt["applied"] and receipt["counts"]["annotation"] == counts
        print("PASS no guessed matches, administrator preview, privacy, stale confirmation and retry")

    with server(args, root) as (guest, _):
        admin.base = reader.base = guest.base
        assert admin.call(api+"apply", "POST", dict(selection, token=approved["token"])) == receipt
        assert admin.call(api+"preview", "POST", selection)["counts"]["annotation"]["handled"] == 5
        assert len(reader.call("/me/annotations?book=" + old["id"])["items"]) == 4
        original, = admin.call("/me/annotations?book=" + new["id"])["items"]
        assert original["note"] == "已有修订笔记"
        migrated = reader.call("/me/notebook/export?book=" + new["id"])
        assert len(migrated["items"]) == 4
        for i, (a, b) in enumerate(ranges):
            item, = [m for m in migrated["items"] if m["quote"] == source[a:b]]
            expected = anchor(target, a + len(intro), b + len(intro))
            assert all(item[k] == v for k, v in expected.items())
            assert item.get("parts") == expected.get("parts") and item["anchor"] == "matched"
            assert item["color"] == "green" and item["tags"] == style["tags"]
            assert item["note"] == ("私密修订" if not i else f"私密摘录{i}")
        mark, = migrated["bookmarks"]
        assert (mark["page"], mark["offset"], mark["quote"]) == (1, 4, target[504:544])
        visits = reader.call(after + "/progress/history")
        assert [(p["page"], p["offset"]) for p in visits] == [(1, 4), (0, 498)]
        assert reader.call(after)["offset"] == 4
        for file in old, new, cut, repeated:
            assert hashlib.sha256((books / file["path"]).read_bytes()).hexdigest() == file["id"]
        print("PASS changed split, merged and newly split notes, Unicode, bookmark, history and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--host", type=Path)
    selection.add_argument("--image")
    parser.set_defaults(old_image=None)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
