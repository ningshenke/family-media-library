"""Restore an actual export offline and check reconnected records under both accounts."""
import argparse
import json
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from notebook_groups import prepare, setup
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, serve, host):
    prepare(root)
    with (root / "books" / "秋日.txt").open("a", encoding="utf8") as f:
        f.write("\n第二章 晚风\n" + "灯影🌙，晚风拂过水面。" * 160)
    account = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        source, ids, _ = setup(guest, code, dict(name="origin", password=secrets.token_hex(12)))
        source.call("/users", "POST", account)
        target = Client(guest.base, guest.call("/auth/login", "POST", account)["token"])
        path = "/books/" + ids[0]
        page = lambda n: source.call(path + "/pages/" + str(n))["text"]
        first, second = page(0), page(1)
        start = len(first) - 4
        quote = first[start:] + second[:18]
        parts = [dict(page=0, offset=start, endOffset=len(first), quote=first[start:]),
                 dict(page=1, offset=0, endOffset=len(second[:18]), quote=second[:18])]
        source.call(path + "/annotations", "POST", dict(page=0, offset=start, endOffset=start+len(quote),
                    quote=quote, parts=parts, note="接页🌙", tags=["景物"], color="green"))
        # The supplementary character counts as one position, even though
        # JavaScript strings address it using two UTF-16 code units.
        number = next(i for i in range(1, 5) if "🌙" in page(i))
        offset = page(number).index("🌙")
        source.call(path + "/annotations", "POST", dict(page=number, offset=offset,
                    endOffset=offset+1, quote="🌙", note="", tags=[], color="amber"))
        source.call(path + "/review", "PUT", dict(body="原书评🌙", revision=1))
        export = "/me/notebook/export?book="
        doc = source.call(export + ids[0])
        assert len(doc["items"]) == 3 and len(doc["bookmarks"]) == 42
        local = next(n for n in doc["items"] if n["note"] == "秋日批注")
        target.call(path+"/annotations", "POST", dict(page=local["page"], offset=local["offset"],
                    endOffset=local["endOffset"], quote=local["quote"], color="pink", tags=[], note="旧批注"))
        target.call(path+"/review", "PUT", dict(body="旧书评", revision=0))
        ref = lambda i: dict(kind="books", id=ids[i])
        before = change(target, ROUTE, target.call(ROUTE), op="create", category="folder",
                        name="山水", files=[ref(0), ref(2)])
        change(target, ROUTE, before, op="create", category="tag", name="封存", files=[ref(2)])

        def archive(name, data):
            (root / name).write_text(json.dumps(data, ensure_ascii=False), "utf-8-sig")

        archive("race.json", dict(doc, items=[], bookmarks=doc["bookmarks"][:1]))
        # Never trust fragments, IDs or server revisions supplied by a backup.
        for item in doc["items"]:
            item.update(parts=[dict(page=99, quote="错误片段")], id=999999, revision=88888)
        archive("all.json", dict(doc, books=doc["books"] + source.call(export+ids[1])["books"] +
                                  source.call(export+ids[2])["books"]))
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("offline_restore_browser.cjs"))
            assert "localRestoreOK" in result
        saved = target.call(export + ids[0])
        for key, fields in [("items", "page offset endOffset quote color note tags"),
                            ("bookmarks", "page offset quote")]:
            def values(data):
                return sorted(tuple(r[k] for k in fields.split()) for r in data[key])
            assert values(saved) == values(doc)
        assert saved["books"][0]["review"]["body"] == "原书评🌙"
        assert next(n for n in saved["items"] if n["note"] == "接页🌙")["parts"] == parts
        assert not target.call(export+ids[1])["books"] and not target.call(export+ids[2])["books"]
        assert source.call(path+"/review")["revision"] == 2
        assert target.call(path+"/review")["revision"] == 2
        assert len(source.call(export+ids[0])["bookmarks"]) == 42
        print("PASS archive, two-window stale preview, scope, 46 records, rebuilt cross-page anchor and reconnect")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--host", type=Path)
    source.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), windows_host if args.host else docker_host, args.host or args.image)
