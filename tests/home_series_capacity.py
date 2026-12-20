"""Compare Home latency and JSON for the same synthetic database across releases."""
import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
from statistics import median
import tempfile

from home_comic_summary import SHORT, directory
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_history import expand
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import fixture, request


def populate(root, host, series, issues, texts):
    password = secrets.token_hex(12)
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST",
                                               dict(name="sample", password=password, code=code))["token"])
        client.call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    books = fixture(root, texts)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)",
                       ((uid, k, 200000+i) for i, (k, _) in enumerate(books)))
        for s in range(series):
            entries = [(sha256(f"comic/{s}/{i}".encode()).hexdigest(), f"第{i:04}话", 16+i % 11)
                       for i in range(1, issues+1)]
            db.executemany("INSERT INTO books(id,title,format,pages) VALUES(?,?,'cbz',?)", entries)
            db.executemany("INSERT INTO locations VALUES(?,?)",
                           ((f"合成连载/远山{s:02}/{title}.cbz", key) for key, title, _ in entries))
            fields = json.dumps(dict(author="甲乙", series=f"远山{s:02}", tags=["彩色", "分话"],
                                     description="这是用于目录测试的普通简介。" * 16), ensure_ascii=False)
            db.executemany("INSERT INTO book_embedded VALUES(?,?)", ((key, fields) for key, _, _ in entries))
            db.executemany("INSERT INTO progress(user_id,book,page,offset,revision,updated_at) VALUES(?,?,?,0,1,?)",
                           ((uid, key, 1+i % 11, 100000+(i+s)//2) for i, (key, _, _) in enumerate(entries)
                            if i % 7 and i < issues-20))
            db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)",
                           ((uid, key, 50000+i) for i, (key, _, _) in enumerate(entries) if i % 5 or s % 2))
            db.executemany("INSERT INTO shelf_marks VALUES(?,?,'finished',1)",
                           ((uid, key) for i, (key, _, _) in enumerate(entries) if i % 13 == 2))
    return client


def measure(root, host, client, args, expected):
    series, issues = args.series, args.issues
    samples = {}
    with windows_host(root, host) as (guest, _):
        client.base = guest.base
        print(guest.call("/instance")["version"])
        for suffix in ("", "&shelfMode=list&order=added", "&shelfMode=covers&order=title",
                       "&shelfMode=list&order=read", "&shelfMode=covers&order=author"):
            path = SHORT + suffix
            # Warm up SQLite and the filesystem independently for each case.
            initial, length, _ = request(client, path)
            assert len(initial["series"]) == series
            assert all(g["summary"]["count"] == issues for g in initial["series"])
            assert initial["shelfWindow"]["total"] == series+args.texts
            assert initial == expected.setdefault(path, initial), suffix
            durations = []
            for _ in range(args.repeat):
                data, _, ms = request(client, path)
                assert data == initial
                durations.append(ms)
            samples[suffix or "default"] = durations
            print(suffix or "default", length, "bytes", round(median(durations)), "ms median",
                  [round(n) for n in durations])
        if args.memory:
            # Measure only the isolated server, before fetching the full directory.
            peak = subprocess.check_output(["powershell.exe", "-NonInteractive", "-Command",
                                            f"(Get-Process -Id {guest.server_pid}).PeakWorkingSet64"])
            print("Peak working set through Home", round(int(peak)/2**20, 1), "MiB")
        sample = expand(data)["series"][0]
        full = expand(client.call(directory(sample)))
        assert len(full["series"]) == 1 and len(full["books"]) == issues
        assert full == expected.setdefault("full", full)
    return samples


def edited(root, client, args):
    # Check the preselection against both releases after visible membership,
    # preferred artwork, title tie-breaking and last-open times all change.
    def key(i):
        return sha256(f"comic/0/{i}".encode()).hexdigest()

    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO book_last_opened VALUES(?,?,?)",
                       ((uid, key(i), 10_000_000) for i in (17, 18)))
        db.execute("INSERT INTO book_overrides(book,owner,fields,revision,editor) VALUES(?,NULL,?,1,?)",
                   (key(18), json.dumps(dict(title="A. 远山", author="新作者")), uid))
    expected = {}
    for host in (args.previous, args.host):
        with windows_host(root, host) as (guest, _):
            client.base = guest.base
            if not expected:
                state = client.call(ROUTE)
                change(client, ROUTE, state, op="hide", hidden=True, files=[dict(kind="books", id=key(9))])
                choice = expand(client.call(SHORT))["series"][0]
                client.call("/me/comic-jacket", "PUT", dict(choice["jacket"], folder=choice["folder"], book=key(42)))
            for suffix in ("", "&shelfMode=list&order=read", "&shelfMode=covers&order=author"):
                data = expand(client.call(SHORT+suffix))
                series = data["series"][0]
                records = {b["id"]: b for b in data["books"]}
                assert series["summary"]["count"] == args.issues-1
                assert records[key(18)]["title"] == "A. 远山"
                assert records[key(18)]["shelf"]["lastReadAt"] == 10_000_000
                assert key(9) not in records and key(42) in records and series["jacket"]["book"] == key(42)
                assert data == expected.setdefault(suffix, data)
            full = expand(client.call(directory(series)))
            assert full == expected.setdefault("directory", full)
            assert len(full["books"]) == args.issues-1 and all(b["id"] != key(9) for b in full["books"])
    print("PASS edited metadata, time ties, hidden issue, jacket, ranks and directory across releases")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--balanced", action="store_true", help="Repeat with reversed release order and pool samples")
    parser.add_argument("--series", type=int, default=12)
    parser.add_argument("--texts", type=int, default=320)
    parser.add_argument("--memory", action="store_true", help="Report server peak working set with Windows PowerShell")
    parser.add_argument("--issues", type=int, default=1000)
    parser.add_argument("--repeat", type=int, default=5)
    args = parser.parse_args()
    assert 100 <= args.texts <= 50000 and 1 <= args.series <= 100 and 100 <= args.issues <= 5000 and 1 <= args.repeat <= 50
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        client = populate(root, args.previous or args.host, args.series, args.issues, args.texts)
        expected = {}
        order = [args.previous, args.host] if args.previous else [args.host]
        samples = {}
        for host in order+order[::-1] if args.balanced else order:
            timings = measure(root, host, client, args, expected)
            for name, durations in timings.items():
                samples.setdefault(name, {}).setdefault(host, []).extend(durations)
        if args.balanced:
            for name, results in samples.items():
                print(name, "pooled medians (ms)", [round(median(results[h])) for h in order])
        if args.previous:
            print("PASS identical Home and selected series across releases")
            edited(root, client, args)
