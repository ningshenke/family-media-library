"use strict";

let owner = null,
  sessionToken = localStorage.getItem("reader.session"),
  syncing = null;
const identityKey = "reader.offline.identity.v1";
function sameLogin() {
  return (
    !!sessionToken && localStorage.getItem("reader.session") === sessionToken
  );
}
async function call(path, method = "GET", body, signal, binary = false, extraHeaders = {}) {
  if (!sameLogin()) throw Error("请在在线书房重新登录。");
  const headers = { ...extraHeaders, Authorization: "Bearer " + sessionToken };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const timerControl = new AbortController();
  const abort = () => timerControl.abort();
  // Preparing a NAS download can include fetching and encoding an entire film.
  const rendering = method === "POST" && path.startsWith("/nas/") && (path.endsWith("/download") || path.endsWith("/embedded-subtitles"));
  const timeout = setTimeout(abort, rendering ? 3 * 60 * 60 * 1000 : 45000);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  try {
    const res = await fetch("/api/v1" + path, {
      method,
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: timerControl.signal,
    });
    if (!sameLogin()) throw Error("当前账号已切换。");
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (res.status === 401) {
        await readerDeviceSession.signOut(sessionToken);
        lockShelf();
      }
      throw Object.assign(
        Error(err.error?.message || "服务返回 HTTP " + res.status),
        { status: res.status },
      );
    }
    if (typeof binary === "function") return await binary(res);
    if (binary) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!sameLogin()) throw Error("当前账号已切换。");
      const checksum = res.headers.get("x-reader-sha256");
      if (sha256(bytes) !== checksum)
        throw Error("出版资源校验失败，可继续下载。");
      return { bytes, checksum, type: res.headers.get("content-type") };
    }
    return res.status === 204 ? null : await res.json();
  } catch (error) {
    if (timerControl.signal.aborted && !signal?.aborted) throw Object.assign(Error("等待书房超时，请检查连接后继续。"),{temporary:true});
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
function temporaryConnectionError(e) {
  return e.temporary===true || e.name==="TypeError" || e.name==="AbortError" ||
    [408,429,500,502,503,504].includes(e.status);
}
async function identify(offlineAllowed = false) {
  if (!sameLogin()) throw Error("请先登录在线书房，再下载到这台设备。");
  const tag = sha256(sessionToken);
  let cached;
  try {
    cached = JSON.parse(localStorage.getItem(identityKey));
  } catch {}
  try {
    const control = new AbortController(),
      timer = setTimeout(() => control.abort(), 4500);
    let identity;
    try {
      identity = await call(
        "/offline/identity",
        "GET",
        undefined,
        control.signal,
      );
    } finally {
      clearTimeout(timer);
    }
    if (
      identity.version !== 1 ||
      !/^[0-9a-f]{32}$/.test(identity.instance) ||
      !Number.isInteger(identity.account)
    )
      throw Error("此服务的离线接口版本不兼容。");
    const value = {
      owner: identity.instance + "/" + identity.account,
      name: identity.name,
      tag, activityVersion:identity.activityVersion || 0,nasActivityVersion:identity.nasActivityVersion || 0,
    };
    if (owner && owner !== value.owner) {
      lockShelf();
      throw Error("服务实例或账号已变更，请重新打开离线书房。");
    }
    await readerDeviceSession.rememberProfile(sessionToken, value);
    return { ...value, online: true };
  } catch (e) {
    if (!offlineAllowed || !temporaryConnectionError(e) || cached?.tag !== tag || !sameLogin()) {
      if (e.status === 404)
        throw Error("下载和同步需要 Reader RS 0.12.0 或更新的服务端。");
      throw e;
    }
    return { ...cached, online: false };
  }
}

const route = (id) => "/books/" + encodeURIComponent(id);
const noteExport = (id) =>
  "/me/annotations/export?" + new URLSearchParams({ book: id });
const samePos = (a, b) => a.page === b.page && a.offset === b.offset &&
  (a.imageY ?? null) === (b.imageY ?? null);
const sameRange = (a, b) =>
  a.page === b.page &&
  a.offset === b.offset &&
  a.endOffset === b.endOffset &&
  a.quote === b.quote;
const sameStyle = (a, b) =>
  a.note === b.note &&
  a.color === b.color &&
  JSON.stringify(a.tags) === JSON.stringify(b.tags);
async function finishPosition(pos, remote, conflict = false, wrote = false) {
  await transaction(["positions"], "readwrite", async (s) => {
    const key = [pos.owner, pos.id],
      live = await read(s.positions.get(key));
    if (!live) return;
    if (live.stamp !== pos.stamp) {
      if (wrote && live.dirty && live.revision === pos.revision)
        await read(s.positions.put({ ...live, revision: remote.revision }));
      return;
    }
    const next = conflict
      ? { ...live, conflict: remote }
      : { ...cleanPosition(...key, remote), kept: live.kept };
    await read(s.positions.put(next));
  });
}
async function syncPosition(owner, id, remote) {
  const pos = await one("positions", owner, id);
  if (!pos) return;
  const at = {
    page: remote.page,
    offset: remote.offset,
    imageY: remote.imageY ?? null,
    revision: remote.revision,
  };
  if (!pos.dirty && pos.revision > at.revision) return;
  if (!pos.dirty || (samePos(pos, at) && at.revision)) return finishPosition(pos, at);
  if (pos.revision !== at.revision) return finishPosition(pos, at, true);
  try {
    const saved = await call(route(id) + "/progress", "PUT", {
      page: pos.page,
      offset: pos.offset,
      imageY: pos.imageY ?? undefined,
      revision: pos.revision,
    });
    await finishPosition(
      pos,
      { page: pos.page, offset: pos.offset, imageY:pos.imageY, revision: saved.revision },
      false,
      true,
    );
  } catch (e) {
    if (e.status !== 409) throw e;
    const now = await call(route(id));
    await finishPosition(
      pos,
      { page: now.page, offset: now.offset, imageY:now.imageY, revision: now.revision },
      !samePos(pos, now),
    );
  }
}

async function finishNote(draft, remote, conflict = false) {
  await transaction(["notes", "books"], "readwrite", async (s) => {
    await advanceNotes(s.books, draft.owner, draft.id);
    const key = [draft.owner, draft.id, draft.key],
      live = await read(s.notes.get(key));
    if (!live) return;
    if (live.stamp !== draft.stamp) {
      if (!conflict && live.dirty && live.revision === draft.revision)
        await read(
          s.notes.put({
            ...live,
            serverId: remote?.id ?? null,
            revision: remote?.revision ?? 0,
          }),
        );
      return;
    }
    if (conflict) {
      await read(
        s.notes.put({ ...live, conflict: { remote: remote || null } }),
      );
      return;
    }
    await read(s.notes.delete(key));
    if (remote)
      await read(s.notes.put(noteFromServer(draft.owner, draft.id, remote)));
  });
}
function matching(items, draft) {
  return draft.serverId != null
    ? items.find((n) => n.id === draft.serverId)
    : items.find((n) => sameRange(n, draft));
}
async function pushNote(draft, items) {
  const remote = matching(items, draft);
  if (draft.dirty === "delete") {
    if (!remote) return finishNote(draft, null);
    if (remote.revision !== draft.revision || remote.id !== draft.serverId)
      return finishNote(draft, remote, true);
    await call(
      "/me/annotations/" + remote.id + "?revision=" + draft.revision,
      "DELETE",
    );
    return finishNote(draft, null);
  }
  if (remote && sameStyle(remote, draft)) return finishNote(draft, remote);
  if (
    remote
      ? remote.id !== draft.serverId || remote.revision !== draft.revision
      : draft.serverId != null
  )
    return finishNote(draft, remote, true);
  const style = { note: draft.note, color: draft.color, tags: draft.tags };
  const saved = remote
    ? await call("/me/annotations/" + remote.id, "PUT", {
        ...style,
        revision: draft.revision,
      })
    : await call(route(draft.id) + "/annotations", "POST", {
        ...style,
        page: draft.page,
        offset: draft.offset,
        endOffset: draft.endOffset,
        quote: draft.quote,
      });
  await finishNote(draft, {
    ...draft,
    id: saved.id,
    revision: saved.revision,
    anchor: "matched",
  });
}
async function downloadCover(id, remote, cached, signal) {
  if (!remote || (!remote.pending && remote.image === (cached?.id ?? null))) return undefined;
  if (!remote.pending && !remote.image) return null;
  const version = remote.image ? "?version=" + encodeURIComponent(remote.image) : "";
  return call(route(id) + "/cover" + version, "GET", undefined, signal, async response => {
    if (response.status === 204) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const id = response.headers.get("x-reader-cover");
    if (!id || (remote.image && id !== remote.image) || sha256(bytes) !== response.headers.get("x-reader-sha256"))
      throw Error("封面校验失败，请重新同步。");
    return { id, blob: new Blob([bytes], {type: response.headers.get("content-type")}) };
  });
}
async function downloadCorrections(id, detail, cached, signal) {
  const revision = detail.correctionRevision;
  if (!Number.isInteger(revision) || (cached?.revision ?? -1) >= revision) return cached;
  return revision ? call(route(id)+"/corrections","GET",undefined,signal) : {revision:0,items:[]};
}
async function syncChapterExtensions(book, extensions) {
  if (book.format !== "network" || !extensions?.length) return;
  const numbers = new Set(book.plan.numbers);
  const selected = extensions.filter(ch => numbers.has(ch.page));
  if (!selected.length) return;
  const manifest = sha256(JSON.stringify(selected));
  if (book.extensionManifest === manifest) return;
  const key = [book.owner, book.id], encoder = new TextEncoder();
  for (const {page, sha256: expected} of selected) {
    const pageKey = [...key, book.gen, page];
    const cached = await one("pages", ...pageKey);
    if (!cached) throw Error("本机缺少已下载的章节，请重新下载对应范围。");
    if (sha256(cached.text) !== cached.sha256) throw Error("本机章节校验失败，请重新下载对应范围。");
    if (cached.sha256 === expected) continue;
    const response = await call(route(book.id) + "/offline/pages", "POST", {pages:[page]});
    const part = response.pages[0];
    if (part?.page !== page || typeof part.text !== "string" || part.sha256 !== expected ||
        sha256(part.text) !== expected || !part.text.startsWith(cached.text))
      throw Error("章节版本有变化，已保留本机正文，请重新同步。");
    const added = encoder.encode(part.text.slice(cached.text.length)).length;
    await transaction(["books","pages"], "readwrite", async ({books, pages}) => {
      const live = await read(books.get(key));
      if (!sameLogin() || owner !== book.owner || live?.gen !== book.gen) throw Error("下载或账号已切换。");
      const prior = await read(pages.get(pageKey));
      if (prior?.sha256 === expected) return;
      if (prior?.sha256 !== cached.sha256) throw Error("章节刚在另一窗口更新，请重新同步。");
      await read(pages.put({...prior, text:part.text, sha256:expected}));
      await read(books.put({...live, bytes:live.bytes + added}));
    });
  }
  await transaction(["books"], "readwrite", async ({books}) => {
    const live = await read(books.get(key));
    if (sameLogin() && owner === book.owner && live?.gen === book.gen &&
        live.extensionManifest === book.extensionManifest)
      await read(books.put({...live, extensionManifest:manifest}));
  });
}
async function syncBook(book) {
  const beforePosition = await one("positions", book.owner, book.id);
  const detail = await call(route(book.id));
  const navigation=bookNavigation(book.format,detail);
  if(JSON.stringify(navigation)!==JSON.stringify(book.navigation)){
    await transaction(["books"],"readwrite",async ({books})=>{
      const live=await read(books.get([book.owner,book.id]));
      if(live?.gen===book.gen)await read(books.put({...live,navigation}));
    });
  }
  const corrections = await downloadCorrections(book.id,detail,book.corrections);
  if (corrections && corrections !== book.corrections) {
    await transaction(["books"],"readwrite",async ({books}) => {
      const live = await read(books.get([book.owner,book.id]));
      if (live?.gen === book.gen && corrections.revision > (live.corrections?.revision ?? -1))
        await read(books.put({...live,corrections}));
    });
  }
  if (detail.title && detail.title !== book.title) {
    await transaction(["books"], "readwrite", async ({books}) => {
      const live = await read(books.get([book.owner,book.id]));
      if (live?.gen === book.gen && live.title === book.title)
        await read(books.put({...live,title:detail.title}));
    });
  }
  if (detail.txtLayout && (book.layoutRevision ?? -1) < detail.txtLayout.revision) {
    await transaction(["books"], "readwrite", async ({books}) => {
      const live = await read(books.get([book.owner,book.id]));
      if (live?.gen === book.gen && (live.layoutRevision ?? -1) < detail.txtLayout.revision)
        await read(books.put({...live,toc:downloadedToc(detail,live.plan),layoutRevision:detail.txtLayout.revision}));
    });
  }
  if(detail.publicationToc?.length && !book.imagePublication){
    const toc=downloadedToc(detail,book.plan);
    if(JSON.stringify(toc)!==JSON.stringify(book.toc)){
      await transaction(["books"],"readwrite",async({books})=>{
        const live=await read(books.get([book.owner,book.id]));
        if(live?.gen===book.gen)await read(books.put({...live,toc}));
      });
    }
  }
  await syncChapterExtensions(book,detail.chapterExtensions);
  await syncPosition(book.owner, book.id, detail);
  const drafts = (await list("notes", book.owner, book.id)).filter(
    (n) => n.dirty && !n.localOnly,
  );
  let epoch = (await one("books", book.owner, book.id))?.notesEpoch;
  let { items } = await call(noteExport(book.id));
  for (const draft of drafts) {
    try {
      await pushNote(draft, items);
    } catch (e) {
      if (e.status !== 409 && e.status !== 404) throw e;
      items = (await call(noteExport(book.id))).items;
      const now = matching(items, draft);
      if (draft.dirty === "delete" && !now) await finishNote(draft, null);
      else await finishNote(draft, now, true);
    }
  }
  if (drafts.length) {
    epoch = (await one("books", book.owner, book.id))?.notesEpoch;
    items = (await call(noteExport(book.id))).items;
  }
  await transaction(["notes", "books"], "readwrite", async (s) => {
    const latest = await read(s.books.get([book.owner, book.id]));
    if (latest && latest.notesEpoch === epoch) {
      await mergeNotes(s.notes, book.owner, book.id, items);
      await read(s.books.put({ ...latest, notesEpoch: uid() }));
    }
  });
  if (detail.shelf) {
    if (book.pendingOpen) {
      await call(route(book.id) + "/opened", "POST", {at:book.pendingOpen});
      await transaction(["books"], "readwrite", async ({books}) => {
        const live=await read(books.get([book.owner,book.id]));
        if (live?.gen===book.gen && live.pendingOpen===book.pendingOpen)
          await read(books.put({...live,pendingOpen:null}));
      });
    }
    const fresh = beforePosition?.dirty || book.pendingOpen
      ? await call(route(book.id) + "/reading-status") : detail.shelf;
    await syncShelfMark(book, fresh);
  } else if (book.shelfDraft) {
    throw Error("阅读标记保存在本机，需要支持阅读状态的服务端才能同步。");
  }
  const cover = await downloadCover(book.id,detail.cover,book.cover);
  if (cover !== undefined || (detail.cover?.revision ?? -1) > (book.coverRevision ?? -1)) {
    await transaction(["books"],"readwrite",async ({books}) => {
      const live=await read(books.get([book.owner,book.id]));
      if (live?.gen !== book.gen) return;
      const update=coverUpdate(live,detail.cover,cover);
      if (Object.keys(update).length) await read(books.put({...live,...update}));
    });
  }
  await refreshCachedEdition(book);
}
async function syncShelfMark(book, remote) {
  const current = await one("books",book.owner,book.id);
  if (!current || current.gen !== book.gen || current.shelfStamp !== book.shelfStamp) return;
  const draft = book.shelfDraft;
  let acknowledged = false;
  if (draft && remote.onShelf && remote.mark !== draft.mark &&
      draft.revision === remote.revision && !draft.conflict) {
    try {
      remote = await call(route(book.id) + "/reading-status", "PUT",
        {mark:draft.mark,revision:draft.revision});
      acknowledged = true;
    } catch (error) {
      if (error.status !== 409 && error.status !== 404) throw error;
      remote = await call(route(book.id) + "/reading-status");
    }
  }
  await transaction(["books"],"readwrite",async ({books}) => {
    const live = await read(books.get([book.owner,book.id]));
    if (!live || live.gen !== book.gen) return;
    if (live.shelfStamp !== book.shelfStamp) {
      // A newer local choice made while the previous write was acknowledged
      // can build on that revision without replacing the choice.
      if (acknowledged && live.shelfDraft && !live.shelfDraft.conflict &&
          live.shelfDraft.revision === draft.revision) {
        await read(books.put({...live,shelfState:remote,shelfStamp:uid(),
          shelfDraft:{...live.shelfDraft,revision:remote.revision}}));
      }
      return;
    }
    if (live.shelfState && live.shelfState.revision > remote.revision) return;
    if (!draft && live.shelfState && Object.keys(remote).every(k => live.shelfState[k] === remote[k])) return;
    const conflict = draft && (!remote.onShelf || draft.mark !== remote.mark);
    await read(books.put({...live,shelfState:remote,shelfStamp:uid(),
      shelfDraft:conflict ? {...draft,conflict:remote} : null}));
  });
}
function syncAll() {
  if (syncing) return syncing;
  syncing = (async () => {
    const identity = await identify();
    if (identity.owner !== owner) throw Error("请重新打开当前账号的离线书房。");
    const errors = [];
    let temporary=false;
    const downloaded = await list("books", owner);
    // Replay pending visits in reading order, not content-hash order.
    downloaded.sort((a,b)=>(a.pendingOpen||0)-(b.pendingOpen||0));
    if (downloaded.some(b=>b.format==="pdf" || b.format==="cbz")) {
      try { await offlineSeries.refresh(downloaded); }
      catch(e) { if (!sameLogin() || e.status===401) throw e; }
    }
    for (const book of downloaded) {
      if (book.owner!==owner || !sameLogin()) return;
      try {
        await syncBook(book);
      } catch (e) {
        if (e.status === 401 || !sameLogin()) throw e;
        if(temporaryConnectionError(e))temporary=true;
        errors.push(book.title + " · " + e.message);
      }
    }
    if (errors.length) throw Object.assign(Error(errors.join("；")),{temporary});
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}
async function resolvePosition(pos, local) {
  await transaction(["positions"], "readwrite", async (s) => {
    const live = await read(s.positions.get([pos.owner, pos.id]));
    if (
      !live?.conflict ||
      live.stamp !== pos.stamp ||
      live.conflict.revision !== pos.conflict.revision
    )
      throw Error("位置已变化，请重新查看。");
    const saved = local
      ? {
          ...live,
          revision: live.conflict.revision,
          dirty: true,
          conflict: null,
          stamp: uid(),
        }
      : {
          ...cleanPosition(live.owner, live.id, live.conflict),
          kept: { page: live.page, offset: live.offset, imageY:live.imageY },
        };
    await read(s.positions.put(saved));
  });
}
async function resolveNote(draft, local) {
  await transaction(["notes", "books"], "readwrite", async (s) => {
    await advanceNotes(s.books, draft.owner, draft.id);
    const key = [draft.owner, draft.id, draft.key],
      live = await read(s.notes.get(key));
    if (
      !live?.conflict ||
      live.stamp !== draft.stamp ||
      live.conflict.remote?.revision !== draft.conflict.remote?.revision
    )
      throw Error("批注已变化，请重新查看。");
    const remote = live.conflict.remote;
    if (local) {
      await read(
        s.notes.put({
          ...live,
          revision: remote?.revision ?? 0,
          serverId: remote?.id ?? null,
          stamp: uid(),
          conflict: null,
        }),
      );
    } else {
      await read(s.notes.delete(key));
      if (live.dirty !== "delete")
        await read(
          s.notes.put({
            ...live,
            key: "copy-" + uid(),
            localOnly: true,
            serverId: null,
            revision: 0,
            conflict: null,
            dirty: null,
            stamp: uid(),
          }),
        );
      if (remote)
        await read(s.notes.put(noteFromServer(live.owner, live.id, remote)));
    }
  });
}
