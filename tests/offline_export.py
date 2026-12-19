"""Save downloaded notes without a connection, then restore the actual file to a fresh account."""
import argparse
import json
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from notebook_groups import prepare, setup
from notebook_restore import apply, choice, preview
from windows_comic_upgrade import windows_host


def exercise(root, serve, host):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        client, ids, _ = setup(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            assert "offlineExportOK" in run(Path(__file__).with_name("offline_export_browser.cjs"))
        raw = (root / "offline.json").read_text("utf8")
        doc = json.loads(raw)
        md = (root / "offline.md").read_text("utf8")
        for private in ["冬雪", "夜渡", "秋日书评", "owner", "token", "remote", "conflict", "http:", "serverId",
                        "revision", login["password"], client.token]:
            assert private not in raw and private not in md
        assert "离线手记 🌙 &lt;本机&gt;" in md and "秋日批注" in md and md.count(" · 书签")==42
        assert doc["books"] == [dict(id=ids[0], title="秋日", review=dict(body="离线手记 🌙 <本机>"))]
        print("PASS disconnected JSON + Markdown, mobile layout, scope, unsaved criteria and deletion")
        other = dict(name="peer", password=secrets.token_hex(12))
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        saved = 0
        for i in range(0, len(doc["bookmarks"]), 20):
            batch = dict(doc, bookmarks=doc["bookmarks"][i:i+20],
                         items=[] if i else doc["items"], books=[] if i else doc["books"])
            rows = preview(member, batch)
            assert all(row["status"] == "new" for row in rows)
            saved += apply(member, batch, [choice(rows, j) for j in range(len(rows))])["saved"]
        assert saved == 44
        restored = member.call("/me/notebook/export")
        assert restored["books"][0]["review"]["body"] == doc["books"][0]["review"]["body"]
        assert len(restored["items"]) == 1 and len(restored["bookmarks"]) == 42
        for name, keys in [("items", "endOffset color note tags"), ("bookmarks", "")]:
            fields = ["book", "page", "offset", "quote"] + keys.split()
            def values(data):
                return sorted(tuple(r[field] for field in fields) for r in data[name])
            assert values(restored) == values(doc)
        assert client.call("/books/" + ids[0] + "/review")["body"] == "秋日书评"
        print("PASS 44 saved records reopened in a second account with original positions and text")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--host", type=Path)
    source.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), windows_host if args.host else docker_host, args.host or args.image)
