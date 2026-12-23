"use strict";

let vaultPromise;
function vault() {
  if (!vaultPromise)
    vaultPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open("reader-rs-downloads", 2);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        db.createObjectStore("assets", {
          keyPath: ["owner", "id", "gen", "index"],
        });
        if (event.oldVersion >= 1) return;
        for (const name of ["books", "jobs", "positions"])
          db.createObjectStore(name, { keyPath: ["owner", "id"] });
        db.createObjectStore("pages", {
          keyPath: ["owner", "id", "gen", "number"],
        });
        db.createObjectStore("notes", { keyPath: ["owner", "id", "key"] });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => {
        vaultPromise = null;
        reject(request.error);
      };
    });
  return vaultPromise;
}
function read(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transaction(names, mode, work, database = vault()) {
  const db = await database,
    tx = db.transaction(names, mode);
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error("设备存储操作已取消"));
  });
  finished.catch(() => {});
  try {
    const stores = Object.fromEntries(names.map((n) => [n, tx.objectStore(n)]));
    const result = await work(stores);
    await finished;
    return result;
  } catch (e) {
    try {
      tx.abort();
    } catch {}
    throw e;
  }
}
const prefix = (...keys) => IDBKeyRange.bound(keys, [...keys, []]);
const one = (store, ...key) =>
  transaction([store], "readonly", (s) => read(s[store].get(key)));
const list = (store, ...keys) =>
  transaction([store], "readonly", (s) =>
    read(s[store].getAll(prefix(...keys))),
  );
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

function numberAt(plan, index) {
  return plan.numbers ? plan.numbers[index] : plan.first + index;
}
function indexOfPage(plan, page) {
  return plan.numbers ? plan.numbers.indexOf(page) : page - plan.first;
}
function includesPage(plan, page) {
  const i = indexOfPage(plan, page);
  return i >= 0 && i < plan.count;
}
async function beginJob(
  owner,
  id,
  book,
  detail,
  first,
  last,
  publication,
  pdfSource,
  series,
  change,
) {
  const plan = { first: first - 1, count: last - first + 1 };
  if(detail.imagePublication) plan.numbers=detail.pageOrder;
  if(change?.anchor)plan.anchor=change.anchor;
  const toc = downloadedToc(detail,plan);
  const job = {
    owner,
    id,
    gen: uid(),
    title: book.title,
    format: book.format,
    imagePublication: Boolean(detail.imagePublication),
    toc,
    plan,
    cursor: 0,
    bytes: 0,
    series,
  };
  if (pdfSource) {
    job.pdfSource = pdfSource;
    job.pdf = detail.pdf;
  }
  if(comicFormat(book.format)){job.assetCount=plan.count;job.assetCursor=0;job.assetBytes=0;}
  if (publication || pdfSource) {
    job.assetCount = publication
      ? publication.files.length
      : Math.ceil(pdfSource.length / pdfSource.chunk);
    job.assetCursor = 0;
    job.assetBytes = 0;
  }
  await transaction(["jobs", "assets", "books"], "readwrite", async (s) => {
    if(change){
      const stored=await read(s.books.get([owner,id]));
      if(stored?.gen!==change.previous)throw Error("本机副本刚刚变化，请返回并重新选择范围。");
      if(stored)job.previous=stored.gen;
    }
    if (await read(s.jobs.get([owner, id])))
      throw Error("这本书已有下载任务，可继续或放弃该任务。");
    await read(s.jobs.add(job));
    if (publication)
      await read(
        s.assets.put({ owner, id, gen: job.gen, index: -1, publication }),
      );
  });
  return job;
}
async function stagePages(job, pages) {
  return transaction(["jobs", "pages"], "readwrite", async (s) => {
    const live = await read(s.jobs.get([job.owner, job.id]));
    if (!live || live.gen !== job.gen || live.cursor !== job.cursor)
      return false;
    for (const page of pages) {
      await read(
        s.pages.put({
          owner: job.owner,
          id: job.id,
          gen: job.gen,
          number: page.page,
          text: page.text,
          sha256: page.sha256,
        }),
      );
      live.bytes += page.bytes;
    }
    live.cursor += pages.length;
    await read(s.jobs.put(live));
    return true;
  });
}
function noteFromServer(owner, id, item) {
  return {
    owner,
    id,
    key: "s" + item.id,
    serverId: item.id,
    revision: item.revision,
    page: item.page,
    offset: item.offset,
    endOffset: item.endOffset,
    parts: item.parts,
    quote: item.quote,
    color: item.color,
    note: item.note,
    tags: item.tags,
    anchor: item.anchor,
  };
}
async function mergeNotes(store, owner, id, items) {
  const locals = await read(store.getAll(prefix(owner, id)));
  const dirtyIds = new Set(
    locals.filter((n) => n.dirty && n.serverId != null).map((n) => n.serverId),
  );
  for (const n of locals)
    if (!n.dirty && !n.localOnly) await read(store.delete([owner, id, n.key]));
  const newDrafts = locals.filter((n) => n.dirty && n.serverId == null);
  for (const item of items)
    if (!dirtyIds.has(item.id) && !newDrafts.some((n) => sameRange(n, item)))
      await read(store.put(noteFromServer(owner, id, item)));
}
function cleanPosition(owner, id, remote) {
  return {
    owner,
    id,
    page: remote.page,
    offset: remote.offset,
    imageY: remote.imageY ?? null,
    revision: remote.revision,
  };
}
// A response that started before another tab edited, deleted or acknowledged a note
// cannot replace that tab's newer snapshot.
async function advanceNotes(books, owner, id) {
  const book = await read(books.get([owner, id]));
  if (book) await read(books.put({ ...book, notesEpoch: uid() }));
}
function coverUpdate(stored, remote, fetched) {
  if (!remote || (stored?.coverRevision ?? -1) > remote.revision) return {};
  if (fetched === undefined && (remote.pending || remote.image !== (stored?.cover?.id ?? null))) return {};
  return {cover: fetched === undefined ? stored?.cover : fetched, coverRevision: remote.revision};
}
// Hold shared access for as long as a reader or player needs its copy.
// A destructive action must never wait for another window to close.
const downloadLocks=(()=>{
  function enter(keys,mode,action){
    if(!navigator.locks?.request)return action();
    const next=i=>i===keys.length?action():
      navigator.locks.request(keys[i],{mode,ifAvailable:true},lock=>lock?next(i+1):false);
    return next(0);
  }
  function hold(keys){
    return new Promise((ready,reject)=>{
      enter(keys,"shared",()=>new Promise(release=>ready(release))).then(acquired=>{
        if(acquired===false)reject(Error("其他窗口正在管理这份下载，请稍后重试。"));
      },reject);
    });
  }
  return {hold,exclusive:(keys,action)=>enter(keys,"exclusive",action)};
})();

const bookUse=(()=>{
  // Use the file identity, not the current generation. A refill swaps generations.
  const prefix="offline-reader/",key=b=>prefix+sha256(JSON.stringify([b.owner,b.id]));
  const local=new Map();
  async function hold(book){
    const name=key(book),release=await downloadLocks.hold([name]);
    const readers=local.get(name) || new Set();
    readers.add(release);
    local.set(name,readers);
    return ()=>{
      if(readers.delete(release) && !readers.size)local.delete(name);
      release();
    };
  }
  async function reasons(account,books){
    const result=await downloadSpeech.protectedBooks(account,books);
    const active=new Set(local.keys());
    if(navigator.locks?.query){
      for(const lock of (await navigator.locks.query()).held)
        if(lock.mode==="shared" && lock.name.startsWith(prefix))active.add(lock.name);
    }
    if(active.size)for(const b of books){
      if(b.owner===account && active.has(key(b)))result.set(b.id,"阅读中，请先关闭阅读页");
    }
    return result;
  }
  function exclusive(book,action){
    const name=key(book);
    return downloadLocks.exclusive([name],async()=>{
      const busy=await downloadSpeech.protectedBooks(book.owner,[book]);
      if(busy.has(book.id) || local.has(name) || book.owner!==owner || !sameLogin())return false;
      return action();
    });
  }
  return {hold,reasons,exclusive};
})();

async function publish(job, remote, notes, epoch, cover, corrections, bookmarkStamp, reviewedSeries, old, signal) {
  const commit=async()=>{
    if(signal.aborted || job.owner!==owner || !sameLogin())throw Error("下载已暂停。");
    await publishUnlocked(job,remote,notes,epoch,cover,corrections,bookmarkStamp,reviewedSeries,old?.gen);
    return true;
  };
  // New downloads have no copy in use. Only replacement needs a reader check.
  const done=old ? await bookUse.exclusive(old,commit) : await commit();
  if(!done)throw Error("已保留旧副本和下载任务。请关闭阅读页或结束后台朗读，再点「继续下载」。");
}
async function publishUnlocked(job, remote, notes, epoch, cover, corrections, bookmarkStamp, reviewedSeries, expected) {
  await transaction(
    ["jobs", "books", "pages", "assets", "notes", "positions"],
    "readwrite",
    async (s) => {
      const key = [job.owner, job.id],
        live = await read(s.jobs.get(key));
      if (
        !live ||
        live.gen !== job.gen ||
        live.cursor !== live.plan.count ||
        live.assetCursor !== live.assetCount
      )
        throw Error("下载尚未完成或已被替换");
      const previous = await read(s.books.get(key)),
        pos = await read(s.positions.get(key));
      if(previous?.gen!==expected)throw Error("下载已变化，请重新确认。");
      if (remote.txtLayout && (previous?.layoutRevision ?? -1) > remote.txtLayout.revision)
        throw Error("个人目录刚在另一端更新，请继续下载以读取最新目录。");
      if (previous) {
        await read(s.pages.delete(prefix(...key, previous.gen)));
        await read(s.assets.delete(prefix(...key, previous.gen)));
      }
      // A confirmed standalone file must not inherit the interrupted job's directory.
      const series=reviewedSeries===undefined ? live.series ?? previous?.series : reviewedSeries;
      await read(
        s.books.put({
          ...live, series,
          navigation:bookNavigation(remote), title: remote.title || live.title, notesEpoch: uid(), downloaded: Date.now(),
          openedAt:previous?.openedAt,
          reviewState:copyReviews.refresh(previous?.reviewState,notes.reviewState),
          bookmarkState:localBookmarks.refreshed(previous,notes.bookmarks,bookmarkStamp),
          ...(remote.txtLayout ? {toc:downloadedToc(remote,live.plan),layoutRevision:remote.txtLayout.revision} : {}),
          corrections:(previous?.corrections?.revision ?? -1) > (corrections?.revision ?? -1) ? previous.corrections : corrections,
          cover:previous?.cover, coverRevision:previous?.coverRevision,
          ...coverUpdate(previous,remote.cover,cover),
          shelfState: previous?.shelfDraft || (previous?.shelfState?.revision ?? -1) > (remote.shelf?.revision ?? -1)
            ? previous.shelfState : remote.shelf,
          shelfDraft: previous?.shelfDraft, shelfStamp: uid(), pendingOpen: previous?.pendingOpen
        }),
      );
      if(previous?.series && previous.series.key!==series?.key)
        await offlineJackets.prune(s,job.owner,previous.series.key);
      if (!pos?.dirty && (!pos || pos.revision <= remote.revision))
        await read(
          s.positions.put({
            ...cleanPosition(...key, remote),
            kept: pos?.kept,
          }),
        );
      if (previous?.notesEpoch === epoch)
        await mergeNotes(s.notes, ...key, notes.items);
      await read(s.jobs.delete(key));
    },
  );
}
async function discardJob(account, id, gen, snapshot=null) {
  return transaction(["jobs", "pages", "assets", "books"], "readwrite", async (s) => {
    const key=[account,id];
    const [job,book]=await Promise.all([read(s.jobs.get(key)),read(s.books.get(key))]);
    if (account!==owner || !sameLogin() || job?.gen!==gen || book?.gen===gen) return false;
    // A range change may have both a complete copy and a staged generation.
    // Never remove the old copy or a task which advanced during confirmation.
    if (snapshot && (transfers.has(id) || job.bytes!==snapshot.bytes ||
        job.cursor!==snapshot.cursor || job.assetCursor!==snapshot.assetCursor))return false;
    await read(s.assets.delete(prefix(account, id, gen)));
    await read(s.pages.delete(prefix(account, id, gen)));
    await read(s.jobs.delete(key));
    return true;
  });
}
function bookProtection(book,pos,notes,job) {
  if (job) return "有下载任务";
  if (pos?.conflict || book.reviewState?.conflict || book.shelfDraft?.conflict || notes.some(n=>n.conflict)) return "有冲突";
  if (pos?.dirty || book.pendingOpen || book.reviewState?.dirty || localBookmarks.pending(book).length || book.shelfDraft || notes.some(n=>n.dirty)) return "待同步";
  if (pos?.kept || notes.some(n=>n.localOnly)) return "有本机保留记录";
  return "";
}
function eraseBook(snapshot,discardLocal=false,verify=null) {
  return bookUse.exclusive(snapshot,()=>eraseUnlocked(snapshot,discardLocal,verify));
}
async function eraseUnlocked(snapshot,discardLocal,verify) {
  const {owner:account,id,gen}=snapshot;
  return transaction(
    ["books", "pages", "assets", "positions", "jobs", "notes"],
    "readwrite",
    async (s) => {
      // Recheck after confirmation, in the same transaction as the deletion.
      // A new generation or a draft from another window always wins.
      const key=[account,id];
      const [live,pos,notes,job]=await Promise.all([
        read(s.books.get(key)),read(s.positions.get(key)),
        read(s.notes.getAll(prefix(...key))),read(s.jobs.get(key))
      ]);
      if (account!==owner || !sameLogin() || live?.gen!==gen) return false;
      if(verify && !verify(live,pos))return false;
      const reason=bookProtection(live,pos,notes,job);
      if (reason && !(discardLocal && reason==="有本机保留记录" && live.notesEpoch===snapshot.notesEpoch &&
          JSON.stringify(pos?.kept)===JSON.stringify(discardLocal.kept))) return false;
      for (const name of ["books", "positions"])
        await read(s[name].delete(key));
      for (const name of ["pages", "assets", "notes"])
        await read(s[name].delete(prefix(...key)));
      if(live.series)await offlineJackets.prune(s,account,live.series.key);
      return true;
    },
  );
}
async function saveLocalPosition(owner, id, page, offset, {imageY=null, gen, expected, visit=false, entryNote}={}) {
  const stores=["positions","books"];
  if(entryNote)stores.push("notes");
  return transaction(stores, "readwrite", async (s) => {
    const book=await read(s.books.get([owner, id]));
    if (!book) throw Error("此下载已被移除");
    if (gen && book.gen!==gen) throw Error("下载已更新，请返回书房重新打开。");
    const pos = await read(s.positions.get([owner, id]));
    // A sync acknowledgement may advance the revision while we scroll. A
    // different, newly pulled position must not be silently overwritten.
    if (expected && !samePos(pos,expected) && !samePos(pos,{page,offset,imageY}))
      throw Error("另一端已更新阅读位置，请返回书房查看。");
    if(entryNote)await localNotebook.verify(entryNote,book,s.notes);
    if (visit) await read(s.books.put(visited(book)));
    if (samePos(pos,{page,offset,imageY}) && (!book.series || pos.revision || pos.dirty)) return pos;
    const next = { ...pos, page, offset, imageY, dirty: true, stamp: uid() };
    await read(s.positions.put(next));
    return next;
  });
}
async function saveLocalNote(owner, id, item, change) {
  return transaction(["notes", "books"], "readwrite", async (s) => {
    if (!(await read(s.books.get([owner, id])))) throw Error("此下载已被移除");
    await advanceNotes(s.books, owner, id);
    const key = [owner, id, item.key],
      existing = await read(s.notes.get(key));
    if (
      existing
        ? existing.stamp !== item.stamp || existing.revision !== item.revision
        : item.stamp || item.serverId != null
    )
      throw Error("笔记已由其他窗口修改，请重新打开。");
    if (change === "delete" && item.localOnly) {
      await read(s.notes.delete(key));
      return;
    }
    await read(
      s.notes.put({
        ...item,
        owner,
        id,
        dirty: item.localOnly ? null : change,
        stamp: uid(),
      }),
    );
  });
}

function stageAsset(job, i, bytes, checksum, type) {
  return downloadBudget.store(job.owner,bytes.length,()=>saveAsset(job,i,bytes,checksum,type));
}
async function saveAsset(job, i, bytes, checksum, type) {
  const key = [job.owner, job.id, job.gen];
  return transaction(["jobs", "assets"], "readwrite", async (s) => {
    const live = await read(s.jobs.get(key.slice(0, 2)));
    if (live?.gen !== job.gen || live.assetCursor !== i) return false;
    if (live.assetBytes + bytes.length > 256 * 1024 * 1024)
      throw Error("下载资源超过 256 MiB。");
    await read(
      s.assets.put({
        owner: job.owner,
        id: job.id,
        gen: job.gen,
        index: i,
        checksum,
        blob: new Blob([bytes], { type }),
      }),
    );
    live.assetCursor++;
    live.assetBytes += bytes.length;
    live.bytes += bytes.length;
    await read(s.jobs.put(live));
    return true;
  });
}

async function editShelfMark(book, edit) {
  return transaction(["books"], "readwrite", async ({books}) => {
    const key = [book.owner, book.id];
    const live = await read(books.get(key));
    if (!live || live.gen !== book.gen || live.shelfStamp !== book.shelfStamp)
      throw Error("这本书的标记已变化，请刷新后再试。");
    const changes = edit(live);
    await read(books.put({...live,...changes,shelfStamp:uid()}));
  });
}
async function saveLocalMark(book, mark) {
  await editShelfMark(book, live => {
    if (!live.shelfState?.onShelf || live.shelfDraft?.conflict)
      throw Error("请先核对这本书的书架状态。");
    return {shelfDraft:{mark,revision:live.shelfDraft?.revision ?? live.shelfState.revision}};
  });
}
async function resolveShelfMark(book, local) {
  await editShelfMark(book, live => {
    const remote = live.shelfDraft?.conflict;
    if (!remote || (local && !remote.onShelf)) throw Error("请重新查看标记冲突。");
    return {
      shelfState: remote,
      shelfDraft: local ? {mark:live.shelfDraft.mark,revision:remote.revision} : null
    };
  });
}

function visited(book) {
  const openedAt=Math.max(book.pendingOpen || 0,Date.now());
  return {...book,openedAt,pendingOpen:book.shelfState ? openedAt : book.pendingOpen};
}
async function rememberOpen(book) {
  await transaction(["books"], "readwrite", async ({books}) => {
    const live = await read(books.get([book.owner, book.id]));
    if (live?.gen === book.gen) await read(books.put(visited(live)));
  });
}
