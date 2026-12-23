"use strict";

const $ = (id) => document.getElementById(id);
const bookPicker=createBookPicker();
let current,
  viewName = "shelf",
  activePage,
  selection,
  editing;
let busy = false,
  shelfRequest = 0;
const transfers = new Map();
let offlineHit = null, offlineOffset = 0;
const bookNavigator=mountBookNavigator($("bookNavigator"),run,
  (page,offset,options,_,signal)=>turnPage(page,offset,{...options,position:activePage?.scrollPosition},false,signal),async(page,offset)=>{
  const book=current, rendered=activePage;
  if(!book || page!==rendered?.number)return;
  rendered.scrollPosition=await saveLocalPosition(owner,book.id,page,offset,{
    gen:book.gen,expected:rendered.scrollPosition,
  });
  if(current===book && activePage===rendered)offlineOffset=offset;
},async number=>{
  const book=current;
  const page=await one("pages",book.owner,book.id,book.gen,number);
  if(!page || current!==book || owner!==book.owner || !sameLogin() || sha256(page.text)!==page.sha256)
    throw Error("本机阅读页已改变。");
  return {raw:page.text,projection:textProjection(page.text,book.corrections?.items,number)};
});

readingGestures.init({run:run,turn:move,checkpoint:bookNavigator.checkpoint});

function tell(text = "", error = false) {
  const mark=text.startsWith("已记住") || text.includes("笔记") || text.includes("高亮") || text.includes("书签");
  // Notices mirrored by the reader must not move the current page.
  $("message").hidden = textTools.active() && (mark || error);
  $("message").textContent = text;
  if(error || mark)textTools.notify(text,error);
  $("message").classList.toggle("error", error);
}
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(label, fn) {
  const el = node("button", label);
  el.onclick = () => run(fn);
  return el;
}
async function run(fn) {
  if (busy) return;
  busy = true;
  $("books").inert = true;
  document.body.setAttribute("aria-busy", "true");
  try {
    await fn();
  } catch (e) {
    tell(e.name==="QuotaExceededError" ? "本机空间不足，请在离线书房打开空间管理，腾出空间后重试。" : e.message || String(e), true);
  } finally {
    busy = false;
    $("books").inert = false;
    document.body.removeAttribute("aria-busy");
    if(groupsPending)followGroups();
  }
}
const shelfCoverUrls = new Set();
function clearShelfCovers() {
  offlineSeries.clearQuick();
  for (const url of shelfCoverUrls) URL.revokeObjectURL(url);
  shelfCoverUrls.clear();
}
let releaseReading=null;
function panel(name) {
  if (name !== "shelf") clearShelfCovers();
  if(viewName==="choose" && name!=="choose")bookPicker.reset();
  viewName = name;
  activityMeter.setBook(name==="reader" ? current?.id : null);
  if (name !== "reader") {
    readingList.reset();
    releaseReading?.();
    releaseReading=null;
    comicPage.set("");
    readingGestures.close();
    bookNavigator.close();
    offlineFinder.reset();
    offlineHit = null;
    comicReader.close();
  }
  for (const id of ["shelf", "choose", "reader", "resolve","media","localNotebook"])
    $(id).hidden = id !== name;
  document.title =
    name === "localNotebook" ? "离线笔记" : name === "reader" ? "离线阅读" : name === "media" ? "离线影音" : "离线书房";
}
function lockShelf() {
  reconnect.reset();
  $("savedRun").replaceChildren();
  $("savedRun").hidden=true;
  ++shelfRequest;
  downloadShelf.reset();
  localNotebook.reset();
  copyReviews.reset();
  $("localNotes").disabled=true;
  comicStrip.reset();
  seriesQueue.reset();
  groupDownloads.reset();
  offlineSeries.reset();
  offlineMedia.reset();
  $("media").hidden=true;$("mediaOpen").disabled=true;
  if(typeof downloadSpeech!=="undefined")downloadSpeech.logout();
  activityMeter.reset();
  clearShelfCovers();
  comicReader.close();
  resetOfflinePdf();
  if (editionView) discardEdition();
  readingPresets.disconnect();
  owner = null;
  for (const task of transfers.values()) task.abort();
  current = null;
  editing = null;
  selection = null;
  bookPicker.reset();
  for (const id of [
    "text",
    "books",
    "notes",
    "marks",
    "bookmarkPreview",
    "downloads",
    "conflicts",
    "catalogBook",
    "toc",
    "account",
    "quote",
    "title",
    "disk",
    "extent",
  ])
    $(id).replaceChildren();
  $("note").value = $("tags").value = "";
  if ($("editor").open) $("editor").close();
  panel("shelf");
  $("signOut").hidden = true;
  $("catalog").disabled = $("sync").disabled = true;
  tell("请先登录在线书房，再打开此账号的离线下载。", true);
}
function size(bytes) {
  if (bytes < 1024) return bytes+" B";
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(2)+" GiB";
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + " MiB"
    : Math.ceil(bytes / 1024) + " KiB";
}
const labelPos = (p, book = current) =>
  "第 " + (displayPageIndex(p.page, book?.imagePublication ? book.plan.numbers : null) + 1) + " 页 · " +
  (p.imageY==null ? "第 " + (p.offset + 1) + " 字" : "图内 " + p.imageY/100 + "%");
function card(title) {
  const el = node("div", null, "card");
  el.append(node("h2", title));
  return el;
}
function actions(el, ...buttons) {
  const row = node("div", null, "actions");
  row.append(...buttons);
  el.append(row);
}

async function shelf() {
  resetOfflinePdf();
  current = null;
  selection = null;
  panel("shelf");
  await renderShelf();
}
async function renderShelf() {
  if (!owner || viewName !== "shelf") return;
  const request = ++shelfRequest;
  const account=owner;
  const prior=await localGroups.snapshot(account);
  const [data,groupPlan,runState,drafts]=await Promise.all([
    downloadShelf.load(account),groupDownloads.current(account),readingList.shelfState(account),
    seriesQueue.selections(account).catch(()=>new Map())
  ]);
  const {books,jobs,media,batch,positions,notes,info,queued}=data;
  if (request !== shelfRequest || owner!==account || !sameLogin() || viewName !== "shelf") return;
  await localGroups.prepare(account,prior,books,media,jobs);
  if (request !== shelfRequest || owner!==account || !sameLogin() || viewName !== "shelf") return;
  downloadShelf.beforeRefresh();
  clearShelfCovers();
  $("downloads").replaceChildren();
  $("books").replaceChildren();
  seriesQueue.render(batch);
  groupDownloads.render(groupPlan);
  readingList.render(runState,books);
  const cards=new Map();
  for (const job of jobs) {
    if (queued.has(job.id) || !localGroups.visible(job)) continue;
    const hidden=localGroups.hidden(job);
    const el = card(job.title),
      running = transfers.has(job.id);
    el.append(
      node(
        "p",
        (running ? "下载中" : hidden ? "已隐藏，恢复显示后可继续" : job.failed ? "下载失败" : "等待继续") +
          " · " +
          job.cursor +
          " / " +
          job.plan.count +
          " · " +
          size(job.bytes) +
          (job.assetCount
            ? (comicFormat(job.format) ? " · 漫画图页 " : job.pdfSource ? " · 原件分段 " : " · 出版资源 ") + job.assetCursor + " / " + job.assetCount
            : ""),
      ),
    );
    if(!hidden && !running && job.failed && job.failure)el.append(node("p",job.failure));
    const meter=node("progress");
    meter.max=job.plan.count+(job.assetCount || 0);
    meter.value=job.cursor+(job.assetCursor || 0);
    meter.setAttribute("aria-label",job.title+" 下载进度");
    el.append(meter);
    const control = button(running ? "暂停" : "继续下载", () =>
      running ? transfers.get(job.id)?.abort() : launchDownload(job),
    );
    control.disabled=hidden && !running;
    actions(
      el,
      control,
      button("放弃任务", async () => {
        if (!confirm("放弃这次下载？之前完成的版本会保留。")) return;
        transfers.get(job.id)?.abort();
        await discardJob(owner, job.id, job.gen);
        await renderShelf();
      }),
    );
    $("downloads").append(el);
  }
  const seriesContainers = offlineSeries.shelf(books,positions,notes,drafts);
  for (const book of books) {
    const el=card(book.title);
    const {pos,ns,protection}=info.get(book.id);
    if (book.cover?.blob) {
      const url=URL.createObjectURL(book.cover.blob);
      shelfCoverUrls.add(url);
      const img=document.createElement("img");
      img.className="offlineCover";
      img.loading="lazy";
      img.alt="";
      img.src=url;
      el.prepend(img);
    }
    const conflicts =
      (pos?.conflict ? 1 : 0) + ns.filter((n) => n.conflict).length + (book.shelfDraft?.conflict ? 1 : 0) + Number(!!book.reviewState?.conflict);
    const pending = (pos?.dirty ? 1 : 0) + ns.filter((n) => n.dirty).length + (book.shelfDraft ? 1 : 0) + localBookmarks.pending(book).length + Number(!!book.reviewState?.dirty);
    el.dataset.sync=conflicts?"conflict":pending || book.pendingOpen?"pending":"";
    el.append(
      node(
        "p",
        book.plan.count +
          " 页" +
          " · " +
          size(book.bytes + (book.cover?.blob?.size || 0)) +
          (comicFormat(book.format) ? " · 含漫画图页" : book.pdfSource ? " · 含 PDF 原件" : book.assetCount ? " · 含出版排版" : "") +
          (pending ? " · " + pending + " 项待同步" : book.pendingOpen ? " · 待同步" : ""),
      ),
    );
    const controls = [button("离线阅读", () => openBook(book))];
    if (stripSource.supports(book)) {
      if (pos?.imageY!=null && includesPage(book.plan,pos.page)) {
        el.append(node("p",labelPos(pos,book)));
        controls.push(button("单页阅读",()=>openBook(book,null,true)));
      } else controls.push(button("连续阅读", () => offlineSeries.strip(book)));
    }
    if (book.shelfState?.onShelf && !book.shelfDraft?.conflict) {
      const mark = book.shelfDraft ? book.shelfDraft.mark : book.shelfState.mark;
      controls.push(readingMarkControl(book.title,mark, value => run(async () => {
        try { await saveLocalMark(book,value); }
        finally { await renderShelf(); }
      })));
    }
    controls.push(button(book.reviewState?.conflict?"核对书评":book.reviewState?.body?"查看书评":"写书评",
      ()=>copyReviews.open(book,renderShelf)));
    if (conflicts)
      controls.push(
        button("处理冲突（" + conflicts + "）", () => showConflicts(book)),
      );
    if (pos?.kept && includesPage(book.plan, pos.kept.page))
      controls.push(
        button("恢复保留的本机位置", async () => {
          await saveLocalPosition(
            owner,
            book.id,
            pos.kept.page,
            pos.kept.offset,
            {imageY:pos.kept.imageY,gen:book.gen},
          );
          await openBook(book);
        }),
      );
    controls.push(
      button("更改下载范围", () => bookPicker.choose(book.id)),
      button("移除下载", async () => {
        const kept=protection==="有本机保留记录";
        if(protection && !kept)throw Error(protection+"，请先处理再移除。");
        if(!confirm("从本机移除《"+book.title+"》的下载？服务器原件会保留。"+
          (kept?"本机保留的位置或私人批注会一起删除，无法恢复。":"")))return;
        const removed=await eraseBook(book,kept ? {kept:pos?.kept} : false);
        await renderShelf();
        tell(removed?"已移除本机下载。":"下载正在使用或记录已变化，本次没有移除。",!removed);
      }),
    );
    actions(el, ...controls);
    const container=seriesContainers.get(book.id);
    if(localGroups.visible(book))(container ?? $("books")).append(el);
    cards.set(book.id,{el:container?.parentElement || el,part:el,pos,sync:el.dataset.sync});
  }
  downloadShelf.render(data,cards);
}

class HiddenDownload extends Error {
  constructor(){super("此文件已隐藏。请在「我的文件」恢复显示，同步后继续。");}
}

function launchDownload(job) {
  if (transfers.has(job.id)) return;
  const ctrl = new AbortController();
  transfers.set(job.id, ctrl);
  renderShelf().catch((e) => tell(e.message, true));
  download(job, ctrl.signal)
    .then(() => {if(owner===job.owner && sameLogin())tell("已下载《" + job.title + "》。");})
    .catch(async(e) =>{
      if(!ctrl.signal.aborted)await transaction(["jobs"],"readwrite",async({jobs})=>{
        const live=await read(jobs.get([job.owner,job.id]));
        if(live?.gen===job.gen){
          const failed=!(e instanceof HiddenDownload);
          await read(jobs.put({...live,failed,failure:failed?downloadShelf.failure(e):""}));
        }
      }).catch(()=>{});
      if(owner!==job.owner || !sameLogin())return;
      tell(
        ctrl.signal.aborted ? "下载已暂停。" : e instanceof HiddenDownload ? e.message :
          e.issue?e.message:e.name==="QuotaExceededError" ? "本机空间不足，请打开空间管理，腾出空间后继续下载。" : "下载未完成：" + e.message,
        !ctrl.signal.aborted && !(e instanceof HiddenDownload),
      );
    })
    .finally(() => {
      if(transfers.get(job.id)===ctrl)transfers.delete(job.id);
      renderShelf().catch((e) => tell(e.message, true));
    });
}
async function verifiedPages(job, numbers, cached, signal) {
  const known=cached.size?numbers.map(n=>cached.get(n)?.sha256 ?? null):undefined;
  const { pages } = await call(
    route(job.id) + "/offline/pages",
    "POST",
    { pages: numbers, known, comicImages:comicFormat(job.format), publicationImages: Boolean(job.imagePublication && job.assetCount) },
    signal,
  );
  if (pages.length !== numbers.length) throw Error("服务返回的页数不符。");
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (p.text===undefined && cached.get(p.page)?.sha256===p.sha256) p.text=cached.get(p.page).text;
    if (
      p.page !== numbers[i] ||
      typeof p.text !== "string" ||
      sha256(p.text) !== p.sha256
    )
      throw Error("正文校验失败，已保留上个完整批次。");
    p.bytes = new TextEncoder().encode(p.text).length;
  }
  return pages;
}

function download(initial, signal, review) {
  return downloadShelf.duringTransfer(initial.owner,"book/"+initial.id,()=>downloadBook(initial,signal,review));
}
async function downloadBook(initial, signal, review) {
  const who = await identify();
  if (who.owner !== initial.owner) throw Error("当前账号与下载任务不符。");
  if(!review && initial.series)review=await seriesQueue.reviewSingle(initial,who,signal);
  // A series manages its own bindings and held issues. For an individual
  // excerpt, retain all verified bytes when the owner hides the file.
  let checkpoint;
  if(!review && who.organizerVersion>=1){
    let next=0;
    const check=async()=>{
      const state=await copyGroups.checkFile(who.owner,call,{id:initial.id},signal,localGroups.stamp());
      if(signal.aborted || owner!==who.owner || !sameLogin())throw Error("下载已暂停。");
      if(state.revision!==localGroups.revision() || state.hidden!==localGroups.hidden(initial))localGroups.recheck();
      if(state.hidden)throw new HiddenDownload();
      next=performance.now()+5000;
    };
    await check();
    checkpoint=async force=>{
      if(force || performance.now()>=next)await check();
    };
    review=check;
  }
  if (initial.movedDownload && initial.cursor) await bookTransfer.verifyDestination(initial,signal);
  if (initial.pdfSource) {
    await downloadBudget.check(initial.owner,Math.max(0,initial.pdfSource.length-(initial.assetBytes||0)));
    await preparePdfRuntime(signal);
  }
  for (;;) {
    if (signal.aborted || !sameLogin() || owner !== initial.owner)
      throw Error("下载已暂停。");
    const job = await one("jobs", initial.owner, initial.id);
    if (!job || job.gen !== initial.gen) throw Error("下载任务已更新。");
    if (job.cursor === job.plan.count) {
      if (job.assetCursor < job.assetCount) {
        if(comicFormat(job.format)){
          await checkpoint?.();
          const n=numberAt(job.plan,job.assetCursor);
          const path=route(job.id)+"/comic/"+n;
          const {bytes,checksum,type}=await bookTransfer.asset(job,job.assetCursor,path,null,signal)
            ?? await call(path,"GET",undefined,signal,true);
          if(signal.aborted || owner!==job.owner || !sameLogin())throw Error("下载已暂停。");
          if(!await stageAsset(job,job.assetCursor,bytes,checksum,type))return;
          await seriesQueue.progress(job,job.assetCursor+1);
        }else if (job.pdfSource) await downloadPdfChunks(job, signal, checkpoint);
        else await downloadEdition(job, signal, checkpoint);
        continue;
      }
      if (job.pdfSource) await verifyPdfDownload(job, signal);
      const snapshot = await one("books", job.owner, job.id);
      const [detail, notes] = await Promise.all([
        call(route(job.id), "GET", undefined, signal),
        noteExport(job.id,signal),
      ]);
      if (signal.aborted) throw Error("下载已暂停。");
      const old = await one("books", job.owner, job.id);
      let cover;
      try {cover=await downloadCover(job.id,detail.cover,old?.cover,signal);}
      catch (error) {
        if (signal?.aborted || !sameLogin() || error.status===401) throw error;
        // A failed optional thumbnail can be fetched on the next sync.
      }
      const corrections = await downloadCorrections(job.id,detail,old?.corrections,signal);
      if (signal.aborted || !sameLogin()) throw Error("下载已暂停。");
      const series=await review?.();
      if(signal.aborted || !sameLogin() || owner!==job.owner)throw Error("下载已暂停。");
      await publish(job, detail, notes, snapshot?.notesEpoch, cover, corrections, snapshot?.bookmarkState?.stamp, series, old, signal);
      return;
    }
    const count = Math.min(
      64,
      job.plan.count - job.cursor,
    );
    const numbers = Array.from({ length: count }, (_, i) =>
      numberAt(job.plan, job.cursor + i),
    );
    const cached=await bookTransfer.pages(job,numbers,signal);
    if(job.previous){
      const prior=await transaction(["pages"],"readonly",({pages})=>
        Promise.all(numbers.map(n=>read(pages.get([job.owner,job.id,job.previous,n])))));
      // The server compares these hashes with its current copy before reusing any text.
      for(const p of prior)if(p && sha256(p.text)===p.sha256)cached.set(p.number,p);
    }
    const pages=await verifiedPages(job,numbers,cached,signal);
    if (signal.aborted) throw Error("下载已暂停。");
    const received=pages.reduce((total,page)=>total+page.bytes,0);
    if(!await downloadBudget.store(job.owner,received,()=>{
      if(signal.aborted)throw Error("下载已暂停。");
      return stagePages(job,pages);
    }))throw Error("下载任务已变化，请重新打开。");
    if(job.cursor+count<job.plan.count || job.assetCount)await checkpoint?.(true);
    await seriesQueue.progress(job,job.assetCursor);
  }
}

async function openBook(book, edge, paged=false, entry=null) {
  if(book.owner!==owner || !sameLogin())return;
  const release=await bookUse.hold(book);
  try{
    await showDownloadedBook(book,edge,paged,entry,release);
  }finally{
    if(releaseReading!==release)release();
  }
}
async function showDownloadedBook(book,edge,paged,entry,release) {
  const chapter=entry?.kind==="chapter" ? entry : null;
  const direct=entry?.kind==="copy";
  const entryNote=chapter || direct ? null : entry;
  if(book.owner!==owner || !sameLogin())return;
  offlineFinder.reset();
  const account=owner;
  const [download,pos]=await Promise.all([one("books",account,book.id),one("positions",account,book.id)]);
  if(owner!==account || !sameLogin())return;
  if(!download || !pos)throw Error("下载已移除。");
  if(entry && (entry.gen!==download.gen || (!direct && !includesPage(download.plan,entry.raw.page))))
    throw Error("下载范围已变化，请重新选择。");
  if(chapter){
    const ch=download.toc[chapter.index],old=book.toc[chapter.index];
    if(!ch || ch.page!==old.page || ch.offset!==old.offset || ch.title!==old.title ||
        !chapter.pos || !samePos(pos,chapter.pos) || Boolean(pos.conflict)!==Boolean(chapter.pos.conflict)){
      await renderShelf();
      throw Error("目录或阅读位置已变化，请重新选章。");
    }
  }
  if(!entry?.run)readingList.reset();
  current=download;
  const inside = includesPage(current.plan, pos.page);
  if (!entryNote && !paged && !edge && inside && pos.imageY != null && stripSource.supports(current))
    return offlineSeries.strip(current);
  $("readStrip").hidden=!stripSource.supports(current);
  resetOfflinePdf();
  $("write").parentElement.hidden=$("notes").hidden=$("text").hidden=false;
  $("openEdition").textContent=current.imagePublication ? "打开图册" : "出版排版";
  $("openEdition").hidden = !publicationFormat(current.format) || !current.assetCount;
  if (current.pdfSource) setOfflinePdf(current);
  $("findText").hidden = comicFormat(current.format);
  $("title").textContent = current.series ? current.series.label+" · "+current.series.title : book.title;
  if (paged && inside) comicTravel.remember(current,pos);
  await offlineSeries.reader(current);
  if(current!==download || owner!==account || !sameLogin())return;
  if(entryNote)$("back").textContent="← 返回离线笔记";
  comicPage.set(comicFormat(current.format) ? "image" : "");
  $("toc").replaceChildren(
    ...current.toc.map(
      (c) =>
        new Option(
          c.title,
          includesPage(current.plan, c.page) ? chapterValue(c.page,c.offset) : String(numberAt(current.plan, 0)),
        ),
    ),
  );
  releaseReading?.();
  releaseReading=release;
  panel("reader");
  downloadSpeech.show();
  if(["txt","epub","kindle"].includes(current.format) && !current.imagePublication){
    bookNavigator.open(current.navigation || {partial:true,count:current.plan.count,order:Array.from({length:current.plan.count},(_,i)=>numberAt(current.plan,i)),chapters:current.toc.map(c=>[c.page,c.offset||0]),units:[]},
      current.toc.map(ch=>includesPage(current.plan,ch.page)?ch:{...ch,page:numberAt(current.plan,0),offset:0}),
      page=>includesPage(current.plan,page));
  } else bookNavigator.close();
  readingList.bind();
  if(entryNote){
    const item=entryNote.raw;
    if(offlinePdf?.pdf?.reflow)offlinePdf.showPdfQuote=true;
    const target=entryNote.kind==="bookmark"?{bookmark:item}:{noteJump:item};
    await turnPage(item.page,item.offset,{...target,position:pos,entryNote});
    if(current===download && owner===account && sameLogin()){
      bookNavigator.startReading(true);
      await rememberOpen(download);
    }
    return;
  }
  const saved=pos.revision || pos.dirty;
  const initial=current.plan.anchor;
  const anchor=chapter?.raw ?? (!edge && (!inside || !saved) && initial && includesPage(current.plan,initial.page) ? initial : null);
  const offset=anchor?.offset ?? (!edge && inside ? pos.offset : 0);
  const preview=!edge && !inside && saved && !chapter && (document.documentElement.dataset.readingTheme ||
    comicFormat(current.format) || current.format==="pdf");
  tell(preview?"上次位置不在下载范围内。翻屏或跳转后才会更新进度。":"");
  await turnPage(
    anchor?.page ?? (edge ? numberAt(current.plan,edge>0 ? 0 : current.plan.count-1) : inside ? pos.page : numberAt(current.plan,0)),
    offset,{previewRange:preview,position:pos,resume:!!offset && !!document.documentElement.dataset.readingTheme},
  );
  if(current?.id===book.id && sameLogin())bookNavigator.startReading(!preview);
  await rememberOpen(book);
}
async function turnPage(number, offset = 0, target, toolsOnly=false, signal) {
  const book = current;
  activityMeter.touch();
  const page = await one("pages", book.owner, book.id, book.gen, number);
  if (signal?.aborted)return;
  if (current !== book || owner !== book.owner || !sameLogin()) return;
  if (!page) throw Error("此页未下载，可更改下载范围。");
  if (sha256(page.text) !== page.sha256)
    throw Error("本机这一页的内容校验失败，请联网重新下载。");
  let picture;
  if(comicFormat(current.format)){
    const book=current;
    const asset=await one("assets",owner,book.id,book.gen,indexOfPage(book.plan,number));
    if(!asset || sha256(await asset.blob.arrayBuffer())!==asset.checksum)throw Error("本机漫画图页缺失或损坏，请重新下载。");
    picture=await comicPicture(asset.blob);
    if(current!==book || !sameLogin() || owner!==book.owner)return;
  }
  if(target?.bookmark && (target.bookmark.page!==number || target.bookmark.offset!==offset ||
      localBookmarks.quoted(page.text,offset)!==target.bookmark.quote))
    throw Error("书签附近的正文已变化，请核对下载。");
  const note=target?.noteJump;
  const startPart=note && notePart(note,number);
  if(note && (note.page!==number || offset!==note.offset || !startPart ||
      Array.from(page.text).slice(offset,startPart.endOffset).join("")!==startPart.quote))
    throw Error("原文已变化，无法定位这条笔记。");
  if(target?.pageFraction != null)offset=Math.round(Math.max(0,Array.from(page.text).length-1)*target.pageFraction);
  if(target?.flowAnchor){
    offset=target.flowAnchor(page.text);
    if(offset==null)return;
  }
  // A second tab may have saved a different position. Keep the current
  // article and its in-memory anchor intact if the write is rejected.
  if (!book.imagePublication) {
    page.scrollPosition=target?.previewRange ? target.position :
      await saveLocalPosition(owner, book.id, number, offset,{gen:book.gen,expected:target?.position,entryNote:target?.entryNote});
  }
  if (current !== book || owner !== book.owner || !sameLogin()) return;
  textTools.close();
  activePage = page;
  offlineOffset = offset;
  bookNavigator.update(number,offset,page.text);
  offlineHit = target?.start ? target : null;
  $("findText").open = $("bookMarks").open = false;
  $("marks").replaceChildren();
  $("bookmarkPreview").textContent="";
  selection = null;
  $("write").disabled = $("pin").disabled = true;
  const i = indexOfPage(current.plan, number);
  $("position").textContent =
    i +
    1 +
    " / " +
    current.plan.count +
    " 页" +
    (current.format === "pdf" && !current.pdfSource && !page.text ? " · 此页仅有图像，请联网查看原页。" : "");
  offlineSeries.turnControls(current,i);
  if(comicFormat(current.format)) offlineSeries.position(current,number);
  comicPage.fold();
  const chapter = chapterAt(current.toc,number,offset,current.imagePublication);
  if (chapter) $("toc").value = includesPage(current.plan,chapter.page) ?
    chapterValue(chapter.page,chapter.offset) : String(numberAt(current.plan,0));
  const excerpt=target?.entryNote && target?.bookmark?.quote;
  await paintPage(offset,target?.resume,excerpt?{endOffset:offset+Array.from(excerpt).length}:startPart);
  if(picture){
    $("text").hidden=$("write").parentElement.hidden=$("notes").hidden=true;
    comicReader.show(picture,number,current.title);
  }else comicReader.close();
  if (book.imagePublication) {
    $("text").hidden=$("findText").hidden=$("write").parentElement.hidden=$("notes").hidden=!page.text;
    $("openEdition").textContent="打开图册";
    if(!toolsOnly) await openDownloadedEdition({page:number,offset});
  }
  if (offlinePdf) {
    offlinePdf.page = number;
    offlinePdf.text = page.text;
    await displayPdf(offlinePdf,target);
    if(current.series) offlineSeries.position(current,number);
  }
}
function move(step,signal) {
  const i = indexOfPage(current.plan, activePage.number) + step;
  if (i < 0 || i >= current.plan.count) {
    if(readingList.attached())return !signal && readingList.turn(step);
    return offlineSeries.cross(current,step);
  }
  const page = numberAt(current.plan, i);
  if(signal)return turnPage(page,0,null,false,signal);
  if (offlineHit && page >= offlineHit.start.page && page <= offlineHit.end.page) {
    return turnPage(page, page===offlineHit.start.page ? offlineHit.start.offset : 0,
      {...offlineHit,position:activePage.scrollPosition});
  }
  return turnPage(page);
}
async function paintPage(offset = null, resume = false, noteJump) {
  const book = current,
    page = activePage;
  const notes = (await list("notes", owner, book.id)).filter(
    (n) => notePart(n,page.number) && n.dirty !== "delete",
  );
  if (current !== book || activePage !== page) return;
  const projection = textProjection(page.text,book.corrections?.items,page.number);
  $("text").readerProjection = projection;
  const chars = Array.from(projection.text);
  const raw = Array.from(page.text);
  const matched = notes.filter(n=>{
    const part=notePart(n,page.number);
    return raw.slice(part.offset,part.endOffset).join("")===part.quote;
  });
  const events = new Map();
  function point(n) {
    if (!events.has(n)) events.set(n, { add: [], remove: [] });
    return events.get(n);
  }
  point(0);
  point(chars.length);
  for (const n of matched) {
    const part=notePart(n,page.number);
    const from = projection.view(part.offset), to = projection.view(part.endOffset,true);
    if (to <= from) continue;
    point(from).add.push(n);
    point(to).remove.push(n);
  }
  const hit = offlineHit;
  const start = hit ? (page.number === hit.start.page ? hit.displayStart?.offset ?? projection.view(hit.start.offset) : 0)
    : projection.view(offset ?? 0);
  const end = hit ? (page.number === hit.end.page ? hit.displayEnd?.offset ?? projection.view(hit.end.offset,true) : chars.length)
    : noteJump ? projection.view(noteJump.endOffset,true)
    : offset > 0 ? projection.view(Math.min(raw.length,offset+1),true) : start;
  point(start);
  point(end);
  const bounds = Array.from(events.keys()).sort((a, b) => a - b),
    active = new Map(),
    frag = document.createDocumentFragment();
  for (let i = 0; i < bounds.length - 1; i++) {
    const at = bounds[i],
      event = events.get(at);
    for (const n of event.remove) active.delete(n.key);
    for (const n of event.add) active.set(n.key, n);
    const note = active.values().next().value,
      text = chars.slice(at, bounds[i + 1]).join("");
    const focused = at >= start && at < end;
    const part =
      note || focused
        ? node("mark", text, note?.color || "focus")
        : document.createTextNode(text);
    if(note)textTools.linkNote(part,()=>edit(note));
    if (focused) part.classList.add("focus");
    if (focused && resume && !note) part.classList.add("resumePoint");
    frag.append(part);
  }
  $("text").replaceChildren(frag);
  bookNavigator.decorate(page.number);
  restorePdfFigures();
  $("notes").replaceChildren();
  for (const n of notes) {
    const el = card(
      n.localOnly
        ? "保留的本机草稿"
        : n.tags.map((t) => "#" + t).join(" ") || "批注",
    );
    el.append(node("blockquote", n.quote), node("p", n.note));
    const jump=button("回到原文",()=>turnPage(n.page,n.offset,{noteJump:n}));
    jump.hidden=!textTools.active();
    if(!matched.includes(n)){
      jump.disabled=true;
      jump.textContent="原文已变化";
    }
    actions(
      el,
      jump,
      button("编辑", () => edit(n)),
      button("删除", async () => {
        if (!confirm("删除这条笔记？")) return;
        await saveLocalNote(owner, book.id, n, "delete");
        await repaintNote(n);
      }),
    );
    $("notes").append(el);
  }
  if (offset != null) {
    if (offset > 0 || hit || noteJump) {
      const active=$("text").querySelector(".focus");
      if(active)positionReadingMatch(active,resume);
    } else positionReadingStart();
  }
}
// A selection is independent of the resume position. Only navigating to a
// bookmark changes the current page. Render quoted text using textContent.
const bookmarkSheet=(()=>{
  let request=0;
  const visible=(book,page)=>current===book && activePage===page &&
    sameLogin() && book.owner===owner && $("bookMarks").open;
  async function jump(book,item){
    await bookNavigator.finish();
    if(book!==current || !activePage || !sameLogin())return;
    await turnPage(item.page,item.offset,{bookmark:item,position:activePage.scrollPosition});
  }
  function row(book,item){
    const inside=includesPage(book.plan,item.page);
    const title=[chapterAt(book.toc,item.page,item.offset,book.imagePublication)?.title,
      labelPos(item,book)].filter(Boolean).join(" · ");
    const group=node("div","","bookmarkRow");
    const open=button("",()=>jump(book,item));
    open.className="resultButton";
    open.disabled=!inside;
    open.append(node("span",title,"meta"),node("span",item.quote || "空白页"));
    if(!inside)open.append(node("small","此页未下载，请调整下载范围"));
    if(item.change)open.append(node("small",item.sending?"等待服务器确认":"待同步"));
    if(item.localOnly)open.append(node("small","旧下载的本机副本"));
    const remove=button(item.change?"撤销":item.localOnly?"移除副本":"移除",async()=>{
      if(current!==book || !sameLogin())return;
      if(!item.change && !confirm(item.localOnly?"仅移除旧下载中的副本？新书房的书签会保留。":"移除这条书签？同步后其他设备也会移除。"))return;
      await localBookmarks.remove(book,item);
      await refresh();
      tell(item.change?"已撤销本机书签。":item.localOnly?"已移除本机副本。":"已移除书签，等待同步。");
      reconnect.request();
    });
    remove.disabled=!!item.sending;
    remove.setAttribute("aria-label",remove.textContent+"书签，"+title);
    group.append(open,remove);
    return group;
  }
  async function refresh(){
    const book=current,page=activePage,seq=++request;
    if(!book || !page || !visible(book,page))return;
    const latest=await one("books",owner,book.id);
    if(seq!==request || !visible(book,page))return;
    if(latest?.gen!==book.gen)throw Error("下载范围已更新，请重新打开这本书。");
    const items=localBookmarks.rows(latest);
    const changes=items.filter(item=>item.change==="remove").length;
    const list=$("marks");
    list.replaceChildren();
    if(changes)list.append(node("p",changes+" 条书签待同步移除"));
    const entries=items.filter(item=>item.change!=="remove");
    if(!entries.length)list.append(node("p",latest.bookmarkState?"这本书还没有书签。":"联网同步后可查看其他设备的书签。"));
    let cursor=0;
    function more(){
      for(const item of entries.slice(cursor,cursor+40))list.append(row(book,item));
      cursor+=40;
      if(cursor<entries.length){
        const next=button("更多书签",()=>{next.remove();more();});
        list.append(next);
      }
    }
    more();
  }
  async function save(selected){
    const book=current,page=activePage;
    if(!book || !page || !sameLogin())return;
    if(!selected)await bookNavigator.finish();
    if(current!==book || activePage!==page)return;
    const number=selected?.page ?? page.number;
    const raw=number===page.number ? page.text : bookNavigator.previewPage(number)?.raw;
    if(raw==null)return;
    const offset=selected?.offset ?? offlineOffset;
    const added=await localBookmarks.add(book,{page:number,offset,
      quote:localBookmarks.quoted(raw,offset)});
    if(current!==book || activePage!==page || !sameLogin())return;
    await refresh();
    tell(added?"书签已保存在本机，联网后同步。":"此处已有书签。");
    if(added)reconnect.request();
  }
  $("bookMarks").ontoggle=async()=>{
    const book=current,page=activePage;
    if(!book || !page || !visible(book,page))return;
    $("marks").replaceChildren();
    $("bookmarkPreview").textContent="";
    $("saveBookmark").disabled=true;
    try{
      await bookNavigator.finish();
      if(!visible(book,page))return;
      $("bookmarkPreview").textContent=labelPos({page:page.number,offset:offlineOffset})+
        "　"+localBookmarks.quoted(page.text,offlineOffset);
      $("saveBookmark").disabled=false;
      await refresh();
    }catch(error){if(visible(book,page))tell(error.message,true);}
  };
  $("saveBookmark").onclick=()=>run(()=>save());
  return {save,refresh};
})();

function capture() {
  if (!current || !activePage) return;
  const selected = originalSelection($("text"),activePage.text,activePage.number);
  if (!selected) return;
  selection = selected;
  const n = selected.endOffset-selected.offset;
  $("write").disabled = !n || n > 4096;
  $("pin").disabled = !n;
  return selected;
}
function edit(item) {
  editing = { ...item };
  $("quote").textContent = item.quote;
  $("note").value = item.note || "";
  $("tags").value = (item.tags || []).join("，");
  $("color").value = item.color || "amber";
  textTools.styleEditor();
  $("editor").showModal();
}
async function storeNote() {
  const tags = Array.from(
    new Set(
      $("tags")
        .value.split(/[,，]/u)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  if (
    Array.from($("note").value).length > 4096 ||
    tags.length > 12 ||
    tags.some((t) => Array.from(t).length > 32)
  )
    throw Error("批注最多 4096 字，最多 12 个标签，每个标签最多 32 字。");
  await saveLocalNote(
    owner,
    current.id,
    { ...editing, note: $("note").value, tags, color: $("color").value },
    "save",
  );
  $("editor").close();
  await repaintNote(editing);
  if (editionView) await paintEditionNotes(editionView);
  tell("笔记已保存在本机。");
}
async function showConflicts(book) {
  book = await one("books", owner, book.id);
  if (!book) return renderShelf();
  const pos = await one("positions", owner, book.id),
    notes = await list("notes", owner, book.id);
  const box = $("conflicts");
  box.replaceChildren();
  panel("resolve");
  async function done(fn) {
    await fn();
    try { await syncAll(); }
    finally { await showConflicts(book); }
  }
  if (book.reviewState?.conflict) {
    const row=card("书评");
    row.append(node("p","这本书的书评在其他设备也有改动。"),
      button("核对两份书评",()=>copyReviews.open(book,()=>showConflicts(book))));
    box.append(row);
  }
  if (book.shelfDraft?.conflict) {
    const draft=book.shelfDraft, remote=draft.conflict;
    const label = m => readingMarkLabels[m] || "按进度判断";
    const row=card("阅读标记");
    row.append(node("p","本机 · "+label(draft.mark)+"　服务器 · "+(remote.onShelf ? label(remote.mark) : "已移出书架")));
    if (remote.onShelf) row.append(button("采用本机标记",()=>done(()=>resolveShelfMark(book,true))));
    row.append(button("采用服务器标记",()=>done(()=>resolveShelfMark(book,false))));
    box.append(row);
  }
  if (pos?.conflict) {
    const row = card("阅读位置");
    row.append(
      node("p", "本机：" + labelPos(pos,book)),
      node("p", "服务器：" + labelPos(pos.conflict,book)),
    );
    actions(
      row,
      button("使用本机位置", () => done(() => resolvePosition(pos, true))),
      button("使用服务器位置", () => done(() => resolvePosition(pos, false))),
    );
    box.append(row);
  }
  for (const n of notes.filter((n) => n.conflict)) {
    const row = card("批注 · " + labelPos(n,book)),
      remote = n.conflict.remote;
    row.append(
      node("blockquote", n.quote),
      node("p", "本机：" + (n.dirty === "delete" ? "待删除" : n.note)),
      node("p", "服务器：" + (remote ? remote.note : "已移除")),
    );
    actions(
      row,
      button("使用本机修改", () => done(() => resolveNote(n, true))),
      button("采用服务器并保留本机草稿", () =>
        done(() => resolveNote(n, false)),
      ),
    );
    box.append(row);
  }
  if (!box.childElementCount) box.textContent = "这本书的冲突已处理。";
}
async function synchronize(report="always") {
  const account=owner;
  await bookNavigator.finish();
  await comicStrip.checkpoint();
  activityMeter.sample(true);await activityMeter.flush(true);
  let runState;
  try {
    // A failed book must not leave a superseded list visible, and an
    // optional list endpoint must never prevent ordinary progress sync.
    let runError;
    try{runState=await readingList.sync(account);}catch(e){runError=e;}
    if(!sameLogin() || owner!==account)return;
    await syncAll();
    if(runError)throw runError;
  } catch(e) {
    if(owner===account && temporaryConnectionError(e))reconnect.request();
    if(sameLogin() && owner===account && viewName==="shelf")await renderShelf();
    throw e;
  }
  if (!sameLogin() || owner!==account) return;
  if($("bookMarks").open)await bookmarkSheet.refresh();
  await localNotebook.synchronized();
  await offlineMedia.sync();
  if (!sameLogin() || owner!==account) return;
  await renderShelf();
  if (report==="silent" || (report==="shelf" && viewName!=="shelf")) return;
  const [positions, notes] = await Promise.all([
    list("positions", owner),
    list("notes", owner),
  ]);
  const books = await list("books", owner);
  const media=await downloadShelf.mediaSnapshot(account);
  if(!sameLogin() || account!==owner)return;
  const points=Array.from(media.points.values());
  if(account!==owner || !sameLogin() || (report==="shelf" && viewName!=="shelf"))return;
  const count = (runState?.conflicts || 0) + positions.concat(notes,points).filter((n) => n.conflict).length +
    books.filter(b=>b.shelfDraft?.conflict).length+books.filter(b=>b.reviewState?.conflict).length;
  const pending = runState?.dirty || copyVisibility.pending() || media.error || points.some(p=>p.dirty) || positions.some(p=>p.dirty) || notes.some(n=>n.dirty && !n.localOnly) ||
    books.some(b=>b.shelfDraft || b.reviewState?.dirty || b.pendingOpen || localBookmarks.pending(b).length);
  tell(count ? "有 " + count + " 项在另一端也发生了变化，请处理冲突。" :
    pending ? "本机仍有变更等待同步。" : "已与服务器同步。");
}
function requestedCopy(){
  if(location.hash!=="#read-copy")return null;
  history.replaceState(null,"","/offline/");
  try{
    const item=sessionStorage.getItem("reader.localIssue");
    sessionStorage.removeItem("reader.localIssue");
    return JSON.parse(item) || {};
  }catch{return {};}
}

async function readHomeCopy(target,identity){
  const account=identity.owner,age=Date.now()-target.time;
  const changed=()=>Error("本话的下载或可见范围已变化，请从离线书房重新选择。");
  if(!(age>=0 && age<=120000) || typeof target.id!=="string" || !sameLogin())throw changed();
  const book=await one("books",account,target.id);
  if(!book || !localGroups.visible(book) || owner!==account || !sameLogin() ||
    !comicCopyComplete(book,{format:book.format,pages:book.plan.count}) ||
    comicCopyKey(sessionToken,account,book.id,book.gen,book.format,book.plan.count)!==target.key)throw changed();

  // Pull only this position. Never send an unsynced edit or replace a
  // concurrent local turn when opening the device copy from the home page.
  if(identity.online){
    let remote;
    try{remote=await call(route(book.id),"GET",undefined,AbortSignal.timeout(3000));}
    catch(e){
      if(!temporaryConnectionError(e) && e.status!==404)throw e;
      if(e.status!==404)reconnect.request();
    }
    if(remote)await transaction(["positions","books"],"readwrite",async stores=>{
      const key=[account,book.id];
      const pos=await read(stores.positions.get(key));
      const live=await read(stores.books.get(key));
      if(live?.gen!==book.gen || !sameLogin() || account!==owner)throw changed();
      if(pos && !pos.dirty && !pos.conflict && pos.revision<remote.revision &&
        includesPage(book.plan,remote.page))
        await read(stores.positions.put({...cleanPosition(account,book.id,remote),kept:pos.kept}));
    });
  }
  if(owner!==account || !sameLogin() || !localGroups.visible(book))throw changed();
  await openBook(book,null,false,{kind:"copy",gen:book.gen});
}

async function start() {
  const requested=requestedCopy();
  sessionToken = await readerDeviceSession.restore();
  if (!sameLogin()) {
    lockShelf();
    return;
  }
  const id = await identify(true);
  owner = id.owner;
  localGroups.connect(id);
  await downloadShelf.connect(owner);
  if(owner!==id.owner || !sameLogin())return;
  // Older servers can only verify an excerpt across thirteen storage pages.
  textNotePages=Number.isInteger(id.notePages) && id.notePages>=13 ? Math.min(id.notePages,textScreenPages) : 13;
  readingPresets.connect(owner,sessionToken,call);
  if(!id.online)reconnect.request();
  $("seriesCatalog").disabled=false;
  $("localNotes").disabled=false;
  $("mediaOpen").disabled=false;
  if (id.activityVersion>=1) activityMeter.connect(owner,sessionToken,id.nasActivityVersion);
  $("account").textContent = id.name;
  $("signOut").hidden = false;
  $("sync").disabled = $("catalog").disabled = false;
  let boot = "";
  if (!/; wv\)/.test(navigator.userAgent)) {
    if (navigator.serviceWorker && isSecureContext) {
      try {
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (!registration?.active) {
          await navigator.serviceWorker.register("/reader-offline-worker.js");
          let timeout;
          try {
            await Promise.race([
              navigator.serviceWorker.ready,
              new Promise((_, reject) => {
                timeout = setTimeout(
                  () => reject(Error("离线入口安装超时")),
                  10000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timeout);
          }
        } else if (id.online) registration.update().catch(() => {});
      } catch {
        boot = "浏览器未能保存离线入口。";
      }
    } else
      boot =
        "此 HTTP 地址须保持标签页打开。断网重开可使用 Android 离线书房，或通过 HTTPS、电脑 localhost 打开。";
  }
  // Deep links (including a group download) skip the full shelf sync.
  if(id.online && (requested || location.search)) {
    try{await readingList.sync(id.owner);}
    catch(e){if(!sameLogin() || owner!==id.owner)throw e;reconnect.request();}
  }
  await shelf();
  if (id.online && tabOnlyPdf() && (await list("books",owner)).some(b=>b.pdfSource)) {
    try { await preparePdfRuntime(); } catch(e) { boot = e.message; }
  }
  if(requested){
    $("entryHint").hidden=!boot;
    $("entryHint").textContent=boot;
    await readHomeCopy(requested,id);
    return;
  }
  const selection=new URLSearchParams(location.search).get("selection");
  if(selection){
    history.replaceState(null,"","/offline/");
    $("entryHint").hidden=!boot;
    $("entryHint").textContent=boot;
    await groupDownloads.preview(selection,id.online);
    return;
  }
  const wanted = new URLSearchParams(location.search).get("book");
  const mediaKind=new URLSearchParams(location.search).get("media");
  if(new URLSearchParams(location.search).get("recoverBook")==="1"){
    if(!id.online)throw Error("请连上新书房后再接续下载。");
    await bookTransfer.start();
    return;
  }
  if(mediaKind!==null){
    const download=["video","music","audiobook","nas"].includes(mediaKind);
    if(download)$("mediaKind").value=mediaKind;
    const params=new URLSearchParams(location.search),resume=params.get("resume");
    await offlineMedia.open(id.online,id.online && download && !params.has("film") && !resume);
    if(mediaKind==="video" && params.has("film")){
      history.replaceState(null,"","/offline/");
      if(id.online)await filmPicker.open(params.get("film"),params.get("family"));
      else $("mediaStatus").textContent="选择影片需要连接家庭库。已下载的影片可以离线观看。";
    }else if(resume && id.online){
      offlineMedia.resumeMoved(resume).catch(e=>{$("mediaStatus").textContent=e.message;});
    }
    if(id.online && mediaKind==="nas"){
      const target=params.has("subtitle")?{file:params.get("file"),subtitle:params.get("subtitle")}:null;
      if(target && ![target.file,target.subtitle].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error("字幕下载链接无效。");
      await offlineMedia.search(false,target).catch(e=>{$("mediaStatus").textContent=e.message;});
    }
  }
  else if (id.online && new URLSearchParams(location.search).get("series")==="1") {
    const params=new URLSearchParams(location.search);
    history.replaceState(null,"","/offline/");
    await offlineSeries.choose(wanted,params.get("group"),params.get("ahead"));
  }
  else if (id.online && wanted) await bookPicker.choose(wanted);
  else if (id.online && (!$("seriesTask").hidden || $("books").querySelector(".seriesCard"))) {
    // A large series needs hundreds of metadata requests. Let readers use
    // verified local files while the normal optimistic sync runs.
    if (!$("seriesTask").hidden) tell("有未完成的漫画下载，点「继续下载」可接着传输。");
    synchronize("silent").catch(e=>{ if (sameLogin() && viewName==="shelf") tell(e.message,true); });
  }
  else if (id.online) await synchronize();
  $("entryHint").hidden = !boot;
  $("entryHint").textContent = boot;
  if (boot) tell(boot);
  else if (!id.online) tell(offlineNotice);
}
downloadShelf.init();
const localNotebook=createLocalNotebook();
offlineMedia.init();
$("signOut").onclick = () =>
  run(async () => {
    const old = sessionToken;
    await readerDeviceSession.signOut(old);
    sessionToken = null;
    lockShelf();
    if (old)
      fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + old },
        keepalive: true,
      }).catch(() => {});
    tell("已退出本机。同一账号重新登录后可继续使用已有下载和待同步记录。");
  });
$("sync").onclick = () => run(async()=>{
  const account=owner;
  try{await synchronize();}
  catch(e){
    if(account!==owner || !sameLogin())return;
    if(e.name==="TypeError" && (!navigator.onLine || /fetch|network/i.test(e.message)))tell(offlineNotice);
    else throw e;
  }
});
$("catalog").onclick = () => run(() => bookPicker.choose());
for (const id of ["chooseBack", "back", "resolveBack"])
  $(id).onclick = () => run(async()=>{
    await bookNavigator.finish();
    if(editionView)return editionBack();
    if(id==="back" && localNotebook.returning())return localNotebook.resume();
    return shelf();
  });
const offlineFinder = createTextFinder({
  scan: searchDownload,
  scope: () => current && activePage && "仅查已下载正文",
  describe: at => {
    const chapter = chapterAt(current.toc,at.page,at.offset,current.imagePublication);
    return [chapter?.title, labelPos(at)].filter(Boolean).join(" · ");
  },
  navigate: (at, hit, done) => run(async () => {
    const book=current;
    await bookNavigator.finish();
    if(!book || current!==book || !activePage)return;
    const from={page:activePage.number,offset:offlineOffset};
    await turnPage(at.page,at.offset,{...hit,resume:!hit,position:activePage.scrollPosition});
    if(current===book && activePage?.number===at.page)done(from);
  }),
});
initEdition(openDownloadedEdition);
comicReader.init({step:n=>run(()=>move(n))});
comicStrip.init();
initOfflinePdf();
$("prev").onclick = () => run(() => (editionView ? moveEdition(-1) : move(-1)));
$("next").onclick = () => run(() => (editionView ? moveEdition(1) : move(1)));
$("toc").onchange = () => run(() => {
  const at=chapterPosition($("toc").value);
  return turnPage(at.page,at.offset);
});
document.addEventListener("selectionchange", capture);
$("pin").onclick = () =>
  run(async () => {
    if (selection) {
      activePage.scrollPosition=await saveLocalPosition(
        owner,
        current.id,
        selection.page,
        selection.offset,
        {gen:current.gen},
      );
      offlineOffset = selection.offset;
      bookNavigator.update(selection.page,selection.offset,activePage.text);
      tell("已记住 " + labelPos(selection));
    }
  });
async function repaintNote(item){
  await refreshNotePages(item,activePage?.number,()=>paintPage());
}
async function selectedNote(item,highlight=false){
  if(!item || !current || !activePage)return;
  const book=current,page=activePage;
  const part=item.page===page.number ? null : bookNavigator.previewPage(item.page);
  if(page.number!==item.page && !part)return;
  const match=(await list("notes",owner,book.id)).find(
    n=>!n.localOnly && n.dirty!=="delete" && sameRange(n,item));
  if(current!==book || activePage!==page || !sameLogin())return;
  if(part && part!==bookNavigator.previewPage(item.page))return;
  if(match)return edit(match);
  const draft={...item,key:"n-"+uid(),serverId:null,revision:0};
  if(!highlight)return edit(draft);
  await saveLocalNote(owner,book.id,{...draft,note:"",tags:[],color:"amber"},"save");
  if(current!==book || activePage!==page || !sameLogin())return;
  await repaintNote(item);
  tell("高亮已保存在本机，点标记可写批注。");
}
textTools.bindSelection({
  capture,
  highlight:item=>run(()=>selectedNote(item,true)),
  write:item=>run(()=>selectedNote(item)),
  bookmark:item=>run(()=>bookmarkSheet.save(item)),
  notes:async page=>(await list("notes",owner,current.id)).filter(n=>notePart(n,page) && n.dirty!=="delete"),
  marker(item,text){
    const mark=node("mark",text,item.color);
    textTools.linkNote(mark,()=>edit(item));
    return mark;
  }
});
$("write").onclick=()=>run(()=>selectedNote(selection));
$("noteForm").onsubmit = (e) => {
  e.preventDefault();
  run(storeNote);
};
$("cancelNote").onclick = () => $("editor").close();
// A cached reload can be unreachable even if the system reports "online".
// Wait only after an observed outage. Never block local turns while reconnecting.
const reconnect = (() => {
  let pending=false, running=false, timer=null, delay=3000;
  function reset(){
    clearTimeout(timer);
    timer=null;
    pending=false;
    delay=3000;
  }
  function schedule(ms){
    clearTimeout(timer);
    timer=null;
    if(pending && !running && !document.hidden && owner && sameLogin())
      timer=setTimeout(retry,ms);
  }
  function request(now=false){
    if(!owner || !sameLogin())return;
    pending=true;
    if(now || !timer)schedule(now?0:delay);
  }
  async function retry(){
    timer=null;
    if(!pending || running || document.hidden || !owner || !sameLogin())return;
    if(busy || syncing || $("seriesDialog").matches("[open].orderEditor") || $("localRunEdit")?.open || $("memberDialog").open || $("visibilityDialog").open || $("copyCoverDialog").open){schedule(500);return;}
    const account=owner;
    pending=false;
    running=true;
    try {
      await synchronize("shelf");
      delay=3000;
    } catch(e) {
      if(account!==owner || !sameLogin())return;
      if(temporaryConnectionError(e)){
        pending=true;
        delay=e.status===429?60000:Math.min(60000,delay*2);
      } else if(viewName==="shelf")tell(e.message,true);
    } finally {
      running=false;
      schedule(delay);
    }
  }
  window.addEventListener("offline",()=>request());
  window.addEventListener("online",()=>request(true));
  document.addEventListener("visibilitychange",()=>schedule(0));
  return {request,reset};
})();
const offlineNotice="已离线，重连后自动同步进度。";
// Refresh the current list in place, leaving open books, playback and
// transfers alone. Recheck on return in case storage events were missed.
let groupsPending=false;
async function followGroups(){
  const account=owner;
  if(!account || !sameLogin() || !["shelf","media"].includes(viewName))return;
  if(busy){groupsPending=true;return;}
  groupsPending=false;
  const data=await localGroups.snapshot(account);
  if(account!==owner || !sameLogin() || data===undefined || data?.stamp===localGroups.stamp())return;
  if(busy){groupsPending=true;return;}
  try{
    if(viewName==="media")await offlineMedia.render();
    else if(viewName==="shelf")await renderShelf();
  }catch(e){
    if(account===owner && sameLogin())tell(e.message,true);
  }
}
window.addEventListener("pageshow",e=>{if(e.persisted)followGroups();});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)followGroups();});
window.addEventListener("storage", (event) => {
  if(event.key===copyGroups.notification){readingList.close();followGroups();}
  if (
    event.key === "reader.session" ||
    (event.key === identityKey && !event.newValue)
  ) {
    lockShelf();
    location.reload();
  }
});
document.addEventListener("keydown", (e) => {
  if (
    viewName !== "reader" ||
    e.altKey || e.ctrlKey || e.metaKey ||
    document.querySelector("dialog[open]") ||
    e.target.closest("textarea,input,select,[contenteditable]") ||
    (e.target.closest("button") && !e.target.closest("#readingDock,#exitReadingFocus,#comicSurface"))
  )
    return;
  const n = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 }[e.key];
  if (n) {
    e.preventDefault();
    if (readingGestures.textStep(n)) return;
    run(() => (editionView ? moveEdition(n) : move(comicReader.keyboard(n,e.key))));
  }
});
$("sync").disabled = $("catalog").disabled = true;
run(start);
