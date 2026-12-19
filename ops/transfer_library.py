"""Transfer a Windows desktop or Compose household library to a new host (Python 3.10+, standard library)."""
import argparse
from contextlib import closing, nullcontext
from dataclasses import dataclass
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import unicodedata
import uuid
from xml.etree import ElementTree as ET
from urllib.parse import urlsplit

from backup_database import snapshot
from restore_database import numeric_owner


ROOTS = ("data", "books", "videos", "music", "audiobooks", "backups")
DATABASE = "data/reader.sqlite3"
MANIFEST = "library-manifest.json"
PENDING = ".transfer-incomplete"
FORMAT = "family-media-library.transfer.v1"
BLOCK = 1024 * 1024
MAX_MANIFEST = 256 * 1024 * 1024
SETTINGS = frozenset(("READING_AI_PROXY", "NAS_PROXY", "WEBDAV_PROXY", "SOURCE_PROXY",
                      "OPDS_PUBLIC_URL", "VIDEO_CACHE_MIB", "VIDEO_TRANSCODE_SECONDS",
                      "TTS_URL", "TTS_MODEL", "TTS_VOICES", "TTS_FORMAT", "TTS_API_KEY", "TTS_PROXY"))
MOUNT_SETTINGS = dict(DATA_DIR="/data", BOOKS_DIR="/books", VIDEOS_DIR="/videos",
                      MUSIC_DIR="/music", AUDIOBOOKS_DIR="/audiobooks", BACKUP_DIR="/backups",
                      VIDEO_CACHE_DIR="/cache", KINDLE_CACHE_DIR="/cache/kindle-v1", OPDS_TEMP_DIR="/cache/opds")


def fail(message):
    raise ValueError(message)


def private_file(path):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    return os.fdopen(fd, "wb")


def write_private(path, data):
    with private_file(path) as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf8")


def safe_name(name):
    # A portable backup must survive both a case-insensitive Windows bind and a Linux volume.
    if (not name or name in (".", "..") or name.endswith((" ", ".")) or
        any(ord(c) < 32 or c in '<>:"/\\|?*' for c in name) or
        re.fullmatch(r"(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])", name.split(".")[0].rstrip(), re.I)):
        fail("Name cannot be restored portably: " + repr(name))
    name.encode("utf8")


def checked_stat(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        fail("A link or reparse point needs separate handling: " + str(path))
    if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        fail("Unexpected non-regular file: " + str(path))
    return info


@dataclass(frozen=True)
class FileState:
    directory: bool
    size: int
    mtime: int
    change: int
    device: int
    inode: int

    @classmethod
    def of(cls, info):
        return cls(stat.S_ISDIR(info.st_mode), info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_dev, info.st_ino)


def scan(roots, *, live=False):
    files = {}
    def visit(folder, prefix):
        names = set()
        for child in sorted(folder.iterdir(), key=lambda p: p.name):
            safe_name(child.name)
            key = unicodedata.normalize("NFC", child.name).casefold()
            if key in names:
                fail("Names collide on the target filesystem in " + str(folder))
            names.add(key)
            rel = prefix + "/" + child.name
            info = checked_stat(child)
            if live and rel in (DATABASE+"-shm", DATABASE+"-wal", DATABASE+"-journal"):
                continue
            files[rel] = FileState.of(info)
            if files[rel].directory:
                visit(child, rel)
    for root, folder in roots.items():
        if not stat.S_ISDIR(checked_stat(folder).st_mode):
            fail("Expected directory for " + root)
        visit(folder, root)
    return files


def require_local_engine():
    # Bind sources refer to the daemon's filesystem, which a remote context need not share.
    endpoint = os.environ.get("DOCKER_HOST") if not os.environ.get("DOCKER_CONTEXT") else None
    if not endpoint:
        endpoint = subprocess.check_output(
            ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], text=True
        ).strip()
    if endpoint.startswith(("unix:///", "npipe:////./pipe/")):
        return
    url = urlsplit(endpoint)
    if url.scheme in ("tcp", "http", "https") and url.hostname:
        if url.hostname.lower() == "localhost":
            return
        try:
            address = ipaddress.ip_address(url.hostname)
        except ValueError:
            pass
        else:
            if address.is_loopback:
                return
    fail("Run this command on the Docker host using its local engine connection")


def inspect_container(name, *, stopped=True):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", name):
        fail("Invalid local container name or ID")
    require_local_engine()
    result = subprocess.run(["docker", "inspect", "--type", "container", name],
                            stdout=subprocess.PIPE, check=True)
    config, = json.loads(result.stdout)
    if stopped and config["State"]["Status"] != "exited":
        fail("Stop the source service with docker compose stop server before packing")
    env = dict(v.split("=", 1) for v in config["Config"]["Env"] if "=" in v)
    if any(env.get(key) != value for key, value in MOUNT_SETTINGS.items()):
        fail("Expected the standard Compose data, media, backup and cache locations")
    mounts = {m["Destination"]: m for m in config["Mounts"]}
    expected = {"/"+r for r in (*ROOTS, "cache")} | {"/music/.family-inbox", "/audiobooks/.family-inbox"}
    if set(mounts) != expected or any(m["Type"] != "bind" for m in mounts.values()):
        fail("Expected the seven Compose bind roots and two upload inbox binds")
    paths = {}
    for dest, mount in mounts.items():
        source = Path(mount["Source"])
        if not source.is_absolute() or not stat.S_ISDIR(checked_stat(source).st_mode):
            fail("Run the transfer on the host that owns the local Docker bind directories")
        paths[dest] = source.resolve(strict=True)
    for kind in ("music","audiobooks"):
        if paths["/"+kind+"/.family-inbox"] != paths["/"+kind]/".family-inbox":
            fail("A separately mounted inbox must be mapped to the matching media subdirectory")
    whole = [paths["/"+r] for r in (*ROOTS,"cache")]
    if any(a.is_relative_to(b) for i,a in enumerate(whole) for j,b in enumerate(whole) if i!=j):
        fail("Mount roots overlap; a portable copy needs independent source roots")
    state = (config["Id"], config["State"]["StartedAt"], config["State"]["FinishedAt"], config["RestartCount"])
    return ({r: paths["/"+r] for r in ROOTS}, paths["/cache"], state,
            {k:env[k] for k in sorted(SETTINGS) if k in env}, config["Image"])


DESKTOP_DIRS = {"books":"书籍", "videos":"影片", "music":"音乐", "audiobooks":"有声书"}
VOLUME_ID = ".family-library-id"


def require_windows():
    if os.name != "nt":
        fail("Run the desktop part of the transfer on the Windows host")


def desktop_path(path):
    if not path.is_absolute() or len(path.drive) != 2 or path == path.parent:
        fail("Use an absolute local drive path for the Windows library")
    # Resolving a junction before checking it would silently include files
    # from another volume. Check each component starting at the drive.
    for parent in reversed(path.parents):
        checked_stat(parent)
    checked_stat(path)
    return path.resolve(strict=True)


def inspect_desktop(profile):
    require_windows()
    profile = desktop_path(profile.absolute())
    if not profile.is_file() or profile.stat().st_size > 65536:
        fail("Expected the Windows host.xml configuration file")
    raw = profile.read_bytes()
    text = raw.decode("utf-8-sig")
    if "<!" in text or "\x00" in text:
        fail("Unexpected declaration in host.xml")
    try:
        xml = ET.fromstring(text)
    except ET.ParseError as error:
        raise ValueError("Invalid Windows host.xml") from error
    if (xml.tag != "host" or sorted(e.tag for e in xml) != ["backups","cache","content","data","id"]
            or any(len(e) or not e.text for e in xml)):
        fail("Unexpected Windows host.xml layout")
    instance = str(uuid.UUID(xml.findtext("id")))
    dirs = {name:desktop_path(Path(xml.findtext(name))) for name in ("data","content","backups","cache")}
    if any(not folder.is_dir() for folder in dirs.values()):
        fail("Expected the Windows data, content, cache and backup folders")
    if any(a.is_relative_to(b) for i,a in dirs.items() for j,b in dirs.items() if i != j):
        fail("The desktop library directories overlap")
    volume = dirs["content"]
    marker = volume/VOLUME_ID
    if (checked_stat(marker).st_size != len(instance) or not marker.is_file()
            or marker.read_bytes() != instance.encode("ascii")):
        fail("The Windows profile and content volume do not match")
    if (volume/PENDING).exists() or (dirs["data"].parent/PENDING).exists():
        fail("Cannot use a partially restored desktop library")
    roots = {"data":dirs["data"], "backups":dirs["backups"]}
    roots.update({name:desktop_path(volume/subdir) for name,subdir in DESKTOP_DIRS.items()})
    for name in ("music","audiobooks"):
        if not stat.S_ISDIR(checked_stat(roots[name]/".family-inbox").st_mode):
            fail("Missing desktop upload inbox")
    if not stat.S_ISREG(checked_stat(roots["data"]/"reader.sqlite3").st_mode):
        fail("Missing desktop library database")
    # Recheck the profile and volume as well as individual files. A drive
    # letter can be re-used while the copy is running.
    state = (raw, FileState.of(checked_stat(profile)), FileState.of(checked_stat(marker)),
             [(name,folder,info.st_dev,info.st_ino) for name,folder in (dirs | roots).items()
              for info in (checked_stat(folder),)])
    return roots, list(dirs.values()), state


def pack_desktop(profile, destination):
    roots, exclusions, state = inspect_desktop(profile)
    # Desktop has no Compose stop state. Keep one read-only connection
    # open across both inventory walks. data_version catches even an edit
    # reverted before the second walk, including commits made via the WAL.
    source = roots["data"]/"reader.sqlite3"
    with closing(sqlite3.connect(source.as_uri()+"?mode=ro", uri=True)) as watch:
        def revision():
            return watch.execute("PRAGMA data_version").fetchone()[0]
        initial = revision()

        def unchanged():
            return inspect_desktop(profile)[2] == state and revision() == initial

        return pack_roots(roots, destination, exclusions, {}, "windows-desktop", unchanged)


def fresh_path(destination, exclusions):
    dest = destination.parent.resolve(strict=True) / destination.name
    if any(dest.is_relative_to(p) or p.is_relative_to(dest) for p in exclusions):
        fail("Choose a new destination outside all source directories")
    if os.path.lexists(dest):
        fail("Destination already exists; choose a new directory")
    return dest


def new_root(destination, exclusions):
    dest = fresh_path(destination, exclusions)
    try:
        dest.mkdir(mode=0o700, exist_ok=False)
    except FileExistsError:
        fail("Destination already exists; choose a new directory")
    write_private(dest/PENDING, b"Incomplete transfer. Do not start a library here.\n")
    return dest


def tree(base):
    return {r:base/r for r in ROOTS}


def source_path(roots, rel):
    root, tail = rel.split("/", 1)
    return roots[root] / tail


def transfer_file(source, state, dest=None):
    digest = hashlib.sha256()
    fd = os.open(source, os.O_RDONLY | getattr(os,"O_BINARY",0) | getattr(os,"O_NOFOLLOW",0))
    with os.fdopen(fd, "rb") as original:
        opened = FileState.of(os.fstat(original.fileno()))
        # On Windows a pathname stat and a handle stat can report different ctime semantics.
        # Compare the file identity, length and write time across APIs, and ctime within each API.
        if (FileState.of(checked_stat(source))!=state or opened.directory or
            (opened.device,opened.inode,opened.size,opened.mtime)!=(state.device,state.inode,state.size,state.mtime)):
            fail("Source changed before copying: " + str(source))
        with (private_file(dest) if dest is not None else nullcontext(None)) as out:
            while chunk := original.read(BLOCK):
                digest.update(chunk)
                if out is not None:
                    out.write(chunk)
            if out is not None:
                out.flush()
                os.fsync(out.fileno())
        if FileState.of(os.fstat(original.fileno()))!=opened or FileState.of(checked_stat(source))!=state:
            fail("Source changed while copying: " + str(source))
    return digest.hexdigest()


def check_db(path):
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+"?mode=ro&immutable=1",uri=True)) as db:
        # This private SQLite connection registers no application functions or extensions.
        # Debian's SQLite 3.40 needs its default schema trust for the library's json_valid
        # CHECK constraints to participate in a full integrity_check.
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            fail("SQLite integrity or foreign-key check failed")
        required = {"users","books","shelf","progress","videos","audio_books"}
        names = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        if not required.issubset(names):
            fail("Not a household library database")
        return db.execute("PRAGMA user_version").fetchone()[0]


def sqlite_journals(data):
    result = {}
    for suffix in ("-wal", "-journal"):
        path = data / ("reader.sqlite3"+suffix)
        try:
            result[suffix] = FileState.of(checked_stat(path))
        except FileNotFoundError:
            pass
    return result


def sizes(files):
    totals = {name:0 for name in ROOTS}
    for path,state in files.items():
        if not state.directory:
            totals[path.split("/",1)[0]] += state.size
    return totals


def check_space(destination, size):
    free = shutil.disk_usage(destination.parent.resolve(strict=True)).free
    if size > free:
        fail(f"Destination reports {free} bytes free; estimated file contents require {size} bytes")


def estimate(container, parent):
    roots, _, _, _, _ = inspect_container(container, stopped=False)
    return estimate_roots(roots, parent)


def estimate_roots(roots, parent):
    if not parent.is_dir():
        fail("Choose an existing destination parent directory")
    files = scan(roots, live=True)
    totals = sizes(files)
    wal = sqlite_journals(roots["data"]).get("-wal")
    return {"bytesByRoot":totals, "estimatedBytes":sum(totals.values())+(wal.size if wal else 0),
            "destinationFreeBytes":shutil.disk_usage(parent.resolve(strict=True)).free}


def pack(container, destination):
    roots, cache, state, settings, image = inspect_container(container)
    return pack_roots(roots, destination, [*roots.values(),cache], settings, image,
                      lambda: inspect_container(container)[2] == state)


def pack_roots(roots, destination, exclusions, settings, image, unchanged):
    journals = sqlite_journals(roots["data"])
    before = scan(roots,live=True)
    if DATABASE not in before or before[DATABASE].directory:
        fail("Missing reader.sqlite3 in the data bind")
    wal = journals.get("-wal")
    check_space(destination, sum(sizes(before).values())+(wal.size if wal else 0))
    dest = new_root(destination, exclusions)
    version, db_hash = snapshot(roots["data"]/"reader.sqlite3", dest/"data")
    if check_db(dest/DATABASE)!=version:
        fail("Unexpected database snapshot")
    for name in ROOTS:
        if name!="data":
            (dest/name).mkdir(mode=0o700)
    entries = []
    for rel, item in sorted(before.items()):
        target = dest/rel
        if item.directory:
            target.mkdir(mode=0o700)
            entries.append({"path":rel,"directory":True})
            continue
        if rel==DATABASE:
            checksum = db_hash
        else:
            checksum = transfer_file(source_path(roots,rel),item,target)
            os.utime(target,ns=(item.mtime,item.mtime))
        entries.append({"path":rel,"size":target.stat().st_size,"mtimeNs":item.mtime,"sha256":checksum})
    if (scan(roots,live=True)!=before or sqlite_journals(roots["data"])!=journals
            or not unchanged()):
        fail("The source was restarted or its contents changed; the copy has not been finalized")
    manifest = encoded(dict(format=FORMAT,schema=version,sourceImage=image,settings=settings,entries=entries))
    if len(manifest)>MAX_MANIFEST:
        fail("The file inventory exceeds the supported manifest size")
    write_private(dest/MANIFEST,manifest)
    (dest/PENDING).unlink()
    return hashlib.sha256(manifest).hexdigest()


def read_manifest(package, expected):
    if not re.fullmatch(r"[a-fA-F0-9]{64}",expected):
        fail("Use the SHA-256 receipt printed by pack")
    if (package/PENDING).exists():
        fail("This transfer is incomplete")
    if {p.name for p in package.iterdir()} != set(ROOTS) | {MANIFEST}:
        fail("The package root has missing or unexpected entries")
    file = package/MANIFEST
    info = checked_stat(file)
    if not stat.S_ISREG(info.st_mode) or info.st_size>MAX_MANIFEST:
        fail("Invalid transfer manifest")
    raw = file.read_bytes()
    if hashlib.sha256(raw).hexdigest()!=expected.lower():
        fail("Manifest digest differs from the receipt")
    doc = json.loads(raw)
    if (doc["format"]!=FORMAT or not isinstance(doc["entries"],list) or not isinstance(doc["settings"],dict)
        or set(doc["settings"])-SETTINGS or any(not isinstance(v,str) or "\x00" in v for v in doc["settings"].values())):
        fail("Unsupported transfer format or service settings")
    return doc


def owned(path, owner):
    if owner is not None:
        os.chown(path,*owner)


def compose_settings(dest, settings, port):
    # The public compose file supplies the server's image, entrypoint, health check and isolation.
    # Only known settings and the new host's bind paths can enter the private override.
    def literal(text):
        return text.replace("$","$$")
    volumes = []
    for name in (*ROOTS,"cache","music/.family-inbox","audiobooks/.family-inbox"):
        volumes.append(dict(type="bind",source=literal((dest/name).as_posix()),
                            target="/"+name,read_only=name in ("music","audiobooks")))
    override = {"services":{"server":{"volumes":volumes,"environment":{k:literal(v) for k,v in settings.items()}}}}
    write_private(dest/"recovery.env",f"READER_RS_BIND=127.0.0.1\nREADER_RS_PORT={port}\n".encode("ascii"))
    write_private(dest/"compose.restore.json",encoded(override))


def desktop_targets(destination, content, package, totals):
    require_windows()
    dest = fresh_path(destination, [package])
    volume = fresh_path(content, [package,dest])
    for folder in (dest,volume):
        safe_name(folder.name)
        if len(folder.drive) != 2:
            fail("Use local drives for the desktop restore")
    data_size = totals["data"] + totals["backups"]
    if dest.parent.stat().st_dev == volume.parent.stat().st_dev:
        check_space(dest, sum(totals.values()))
    else:
        check_space(dest, data_size)
        check_space(volume, sum(totals.values()) - data_size)
    new_root(dest, [package])
    new_root(volume, [package,dest])
    targets = {"data":dest/"data", "backups":dest/"backups"}
    targets.update({name:volume/subdir for name,subdir in DESKTOP_DIRS.items()})
    return dest, volume, targets


def desktop_xml(dest, volume, instance):
    host = ET.Element("host")
    for name, value in (("id",instance), ("data",dest/"data"), ("content",volume),
                        ("cache",dest/"cache"), ("backups",dest/"backups")):
        ET.SubElement(host,name).text = str(value)
    return ET.tostring(host, encoding="utf-8", xml_declaration=True)


def desktop_settings(dest, volume, settings):
    # Give this copy its own volume binding. Keep activation separate.
    instance = str(uuid.uuid4())
    if settings:
        write_private(dest/"compose-environment.json",encoded(settings))
    write_private(volume/VOLUME_ID,instance.encode("ascii"))
    write_private(dest/"host.restore.xml", desktop_xml(dest,volume,instance))
    (volume/PENDING).unlink()


def activate_desktop(destination, content):
    """Install a verified restore for a new Windows user. Never switch a configured client."""
    require_windows()
    dest = desktop_path(destination.absolute())
    volume = desktop_path(content.absolute())
    profile = dest/"host.restore.xml"
    marker = volume/VOLUME_ID
    if not stat.S_ISREG(checked_stat(marker).st_mode) or marker.stat().st_size != 36:
        fail("Expected the new content volume marker")
    instance = str(uuid.UUID(marker.read_text("ascii")))
    # Only accept paths supplied by the operator. Do not follow arbitrary
    # paths from the XML file during first-time activation.
    expected = desktop_xml(dest,volume,instance)
    if (not stat.S_ISREG(checked_stat(profile).st_mode) or profile.stat().st_size != len(expected)
            or profile.read_bytes() != expected):
        fail("The chosen data and content folders do not match the restored profile")
    roots, _, state = inspect_desktop(profile)
    if sqlite_journals(roots["data"]):
        fail("Use a fresh restore that has not been opened by a server")
    check_db(dest/DATABASE)
    home = desktop_path(Path(os.environ["LOCALAPPDATA"]))/"FamilyMediaLibrary"
    target = home/"Profile"
    if os.path.lexists(home):
        desktop_path(home)
    if os.path.lexists(target):
        desktop_path(target)
        if any(target.iterdir()):
            fail("A Windows profile already exists; it was not replaced")
    if os.path.lexists(home/"Data"/"reader.sqlite3"):
        fail("A Windows library already exists; it was not replaced")
    if any(target.is_relative_to(folder) or folder.is_relative_to(target) for folder in (dest,volume)):
        fail("Use data and content folders separate from the launcher profile")
    if inspect_desktop(profile)[2] != state:
        fail("The restored profile or content volume changed during activation")
    target.mkdir(parents=True,exist_ok=True)
    desktop_path(target)
    staging = target/("host-"+uuid.uuid4().hex+".tmp")
    write_private(staging,expected)
    # On Windows rename is atomic and fails if another process created
    # host.xml in the meantime. Never use replace for the user's profile.
    staging.rename(target/"host.xml")


def verify_or_restore(package, expected, destination=None, owner=None, port=5890, *, desktop_content=None):
    if desktop_content is not None and (destination is None or owner is not None or port != 5890):
        fail("Desktop restore uses a new data directory, the current Windows user and port 5890")
    if not 1<=port<=65535:
        fail("Choose a port from 1 through 65535")
    if owner is not None and not hasattr(os,"chown"):
        fail("Numeric ownership applies to Linux/NAS filesystems")
    package = package.resolve(strict=True)
    manifest = read_manifest(package,expected)
    roots = tree(package)
    actual = scan(roots)
    described = {entry["path"]:entry for entry in manifest["entries"]}
    # Destination paths come from the checked filesystem walk, never by extracting manifest names.
    if len(described)!=len(manifest["entries"]) or described.keys()!=actual.keys() or DATABASE not in actual or actual[DATABASE].directory:
        fail("The transfer has missing, unexpected or duplicate entries")
    if any(DATABASE+suffix in actual for suffix in ("-wal","-journal","-shm")):
        fail("The package must contain a standalone SQLite snapshot")
    for inbox in ("music/.family-inbox","audiobooks/.family-inbox"):
        if inbox not in actual or not actual[inbox].directory:
            fail("The package is missing its mounted upload inbox")
    dest = volume = targets = None
    if destination is not None:
        totals = sizes(actual)
        if desktop_content is not None:
            dest, volume, targets = desktop_targets(destination, desktop_content, package, totals)
        else:
            check_space(destination, sum(totals.values()))
            dest = new_root(destination,[package])
            targets = tree(dest)
        for folder in (*targets.values(),dest/"cache"):
            folder.mkdir(mode=0o700)
    for rel,item in sorted(actual.items()):
        entry = described[rel]
        target = source_path(targets,rel) if targets is not None else None
        if item.directory:
            if entry.get("directory") is not True:
                fail("Expected a file: "+repr(rel))
            if target is not None:
                target.mkdir(mode=0o700)
            continue
        if entry.get("size")!=item.size or entry.get("directory") or not isinstance(entry.get("mtimeNs"),int):
            fail("File metadata differs: "+repr(rel))
        if transfer_file(source_path(roots,rel),item,target)!=entry["sha256"]:
            fail("File checksum differs: "+repr(rel))
        if target is not None:
            os.utime(target,ns=(entry["mtimeNs"],entry["mtimeNs"]))
            owned(target,owner)
    if check_db((dest if dest is not None else package)/DATABASE)!=manifest["schema"]:
        fail("Database schema differs")
    if scan(roots)!=actual:
        fail("The transfer changed during verification")
    if dest is not None:
        # Keep the generated configuration private to the restoring operator. Grant the server
        # ownership only of its mounted data and content trees after the copy is complete.
        if owner is not None:
            for rel,item in sorted(actual.items(),reverse=True):
                if item.directory:
                    owned(dest/rel,owner)
            for name in (*ROOTS,"cache"):
                owned(dest/name,owner)
        if volume is not None:
            desktop_settings(dest,volume,manifest["settings"])
        else:
            compose_settings(dest,manifest["settings"],port)
        (dest/PENDING).unlink()
    return manifest["schema"],sum(not f.directory for f in actual.values()),sum(f.size for f in actual.values() if not f.directory)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="command",required=True)
    space=sub.add_parser("estimate",help="Estimate transfer size while the service is still available")
    space.add_argument("destination_parent",type=Path)
    backup=sub.add_parser("pack",help="Copy an idle desktop or stopped Compose library to a new private directory")
    for cmd in (space,backup):
        source=cmd.add_mutually_exclusive_group(required=True)
        source.add_argument("--container",help="Local Compose container name or ID")
        source.add_argument("--desktop-profile",type=Path,help="Windows desktop host.xml on this computer")
    backup.add_argument("new_directory",type=Path)
    for name in ("verify","restore"):
        cmd=sub.add_parser(name)
        cmd.add_argument("package",type=Path)
        cmd.add_argument("--sha256",required=True)
        if name=="restore":
            cmd.add_argument("new_directory",type=Path)
            cmd.add_argument("--port",type=int,default=5890)
            cmd.add_argument("--owner",type=numeric_owner,help="Restored tree UID:GID on Linux")
            cmd.add_argument("--desktop-content",type=Path,
                             help="Restore for Windows desktop, putting the four content folders in this new directory")
    activate=sub.add_parser("activate-desktop",help="Install a new Windows user profile for restored folders")
    activate.add_argument("restored_directory",type=Path)
    activate.add_argument("--desktop-content",required=True,type=Path)
    args=parser.parse_args()
    if args.command=="activate-desktop":
        activate_desktop(args.restored_directory,args.desktop_content)
        print("Created a new Windows desktop profile. Start the desktop app and sign in with the original account.")
    elif args.command=="estimate":
        totals = (estimate_roots(inspect_desktop(args.desktop_profile)[0],args.destination_parent)
                  if args.desktop_profile else estimate(args.container,args.destination_parent))
        print(json.dumps(totals,indent=2))
    elif args.command=="pack":
        receipt = (pack_desktop(args.desktop_profile,args.new_directory)
                   if args.desktop_profile else pack(args.container,args.new_directory))
        print("manifest_sha256="+receipt)
    else:
        version,count,total=verify_or_restore(args.package,args.sha256,getattr(args,"new_directory",None),
                                              getattr(args,"owner",None),getattr(args,"port",5890),
                                              desktop_content=getattr(args,"desktop_content",None))
        if getattr(args,"desktop_content",None):
            print("Windows restore ready. Review host.restore.xml before activating the new library.")
            if (args.new_directory/"compose-environment.json").exists():
                print("Reconfigure any needed Compose environment settings separately; they were not activated.")
        print(f"schema={version} files={count} bytes={total}")


if __name__=="__main__":
    try:
        main()
    except (OSError,ValueError,KeyError,TypeError,sqlite3.Error,subprocess.CalledProcessError) as error:
        sys.exit(f"Transfer failed: {error}")
