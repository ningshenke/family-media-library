"use strict";

const $ = (id) => document.getElementById(id);
let library = [],
  selectedBook,
  selectedDetail,
  current,
  viewName = "shelf",
  activePage,
  selection,
  editing;
let busy = false,
  shelfRequest = 0;
const transfers = new Map();
let offlineHit = null, offlineOffset = 0;
const bookNavigator=mountBookNavigator($("bookNavigator"),run,(...args)=>turnPage(...args),async(page,offset)=>{
  const book=current;
  if(!book || page!==activePage?.number)return;
  await saveLocalPosition(owner,book.id,page,offset);
  if(current===book && activePage?.number===page)offlineOffset=offset;
});

readingGestures.init({run:run,turn:move,checkpoint:bookNavigator.checkpoint});

function tell(text = "", error = false) {
  $("message").textContent = text;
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
    tell(e.message || String(e), true);
  } finally {
    busy = false;
    $("books").inert = false;
    document.body.removeAttribute("aria-busy");
  }
}
const shelfCoverUrls = new Set();
function clearShelfCovers() {
  for (const url of shelfCoverUrls) URL.revokeObjectURL(url);
  shelfCoverUrls.clear();
}
function panel(name) {
  if (name !== "shelf") clearShelfCovers();
  viewName = name;
  activityMeter.setBook(name==="reader" ? current?.id : null);
  if (name !== "reader") {
    comicPage.set("");
    readingGestures.close();
    bookNavigator.close();
    offlineFinder.reset();
    offlineHit = null;
    comicReader.close();
  }
  for (const id of ["shelf", "choose", "reader", "resolve","media"])
    $(id).hidden = id !== name;
  document.title =
    name === "reader" ? "阅读 · Reader RS" : "离线书房 · Reader RS";
}
function lockShelf() {
  reconnect.reset();
  ++shelfRequest;
  downloadShelf.reset();
  comicStrip.reset();
  seriesQueue.reset();
  offlineSeries.reset();
  offlineMedia.reset();
  $("media").hidden=true;$("mediaOpen").disabled=true;
  if(typeof downloadSpeech!=="undefined")downloadSpeech.logout();
  activityMeter.reset();
  clearShelfCovers();
  comicReader.close();
  resetOfflinePdf();
  if (editionView) discardEdition();
  owner = null;
  for (const task of transfers.values()) task.abort();
  current = null;
  editing = null;
  selection = null;
  library = [];
  for (const id of [
    "text",
    "books",
    "notes",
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
  const [books, jobs, positions, notes, estimate, batch, media] = await Promise.all([
    ...["books", "jobs", "positions", "notes"].map((n) => list(n, owner)),
    navigator.storage?.estimate?.().catch(() => null),
    seriesQueue.current(owner),
    downloadShelf.mediaSnapshot(account),
  ]);
  if (request !== shelfRequest || owner!==account || !sameLogin() || viewName !== "shelf") return;
  clearShelfCovers();
  $("downloads").replaceChildren();
  $("books").replaceChildren();
  seriesQueue.render(batch);
  const noteMap=new Map();
  for(const n of notes){
    if(!noteMap.has(n.id))noteMap.set(n.id,[]);
    noteMap.get(n.id).push(n);
  }
  const at=new Map(positions.map(p=>[p.id,p]));
  const work=new Map(jobs.map(j=>[j.id,j]));
  const cards=new Map();
  for (const job of jobs) {
    if (seriesQueue.owns(batch,job.id)) continue;
    const el = card(job.title),
      running = transfers.has(job.id);
    el.append(
      node(
        "p",
        (running ? "下载中" : job.failed ? "下载失败" : "等待继续") +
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
    if(!running && job.failed && job.failure)el.append(node("p",job.failure));
    const meter=node("progress");
    meter.max=job.plan.count+(job.assetCount || 0);
    meter.value=job.cursor+(job.assetCursor || 0);
    meter.setAttribute("aria-label",job.title+" 下载进度");
    el.append(meter);
    const control = button(running ? "暂停" : "继续下载", () =>
      running ? transfers.get(job.id)?.abort() : launchDownload(job),
    );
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
  const seriesContainers = offlineSeries.shelf(books,positions,notes);
  for (const book of books) {
    const el = card(book.title),
      pos = at.get(book.id),
      ns = noteMap.get(book.id) || [];
    const protection=bookProtection(book,pos,ns,work.get(book.id));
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
      (pos?.conflict ? 1 : 0) + ns.filter((n) => n.conflict).length + (book.shelfDraft?.conflict ? 1 : 0);
    const pending = (pos?.dirty ? 1 : 0) + ns.filter((n) => n.dirty).length + (book.shelfDraft ? 1 : 0);
    el.dataset.sync=conflicts?"conflict":pending || book.pendingOpen?"pending":"";
    el.append(
      node(
        "p",
        book.plan.count +
          (book.format === "network" ? " 章" : " 页") +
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
      button("更改下载范围", () => choose(book.id)),
      button("移除下载", async () => {
        const kept=protection==="有本机保留记录";
        if(protection && !kept)throw Error(protection+"，请先处理再移除。");
        if(!confirm("从本机移除《"+book.title+"》的下载？服务器原件会保留。"+
          (kept?"本机保留的位置或私人批注会一起删除，无法恢复。":"")))return;
        const removed=await eraseBook(book,kept ? {kept:pos?.kept} : false);
        await renderShelf();
        tell(removed?"已移除本机下载。":"记录已变化，本次没有移除。",!removed);
      }),
    );
    actions(el, ...controls);
    const container=seriesContainers.get(book.id);
    (container ?? $("books")).append(el);
    cards.set(book.id,{el:container?.parentElement || el,part:el,pos,protection,cover:el.querySelector(".offlineCover"),sync:el.dataset.sync});
  }
  downloadShelf.render({books,jobs,cards,media,estimate,batch,account});
}

async function choose(id) {
  await identify();
  library = await call("/books");
  if (!library.length) throw Error("书库还没有书籍。");
  $("catalogBook").replaceChildren(
    ...library.map((b) => new Option(b.title, b.id)),
  );
  if (id && library.some((b) => b.id === id)) $("catalogBook").value = id;
  await selectBook();
  panel("choose");
  tell();
}
async function selectBook() {
  selectedBook = library.find((b) => b.id === $("catalogBook").value);
  selectedDetail = await call(route(selectedBook.id));
  if(selectedDetail.pages!=null) selectedBook.pages=selectedDetail.pages;
  const count =
    selectedBook.format === "network"
      ? selectedDetail.toc.length
      : selectedBook.pages;
  const imageOnlyPdf = selectedBook.format === "pdf" && !selectedDetail.pdf?.reflow;
  $("pdfOption").hidden = selectedBook.format !== "pdf";
  $("withPdf").checked = selectedBook.format === "pdf";
  $("withPdf").disabled = imageOnlyPdf;
  $("download").disabled = imageOnlyPdf && !$("withPdf").checked;
  $("layoutOption").hidden = !publicationFormat(selectedBook.format);
  $("withLayout").disabled=$("withLayout").checked=Boolean(selectedDetail.imagePublication);
  $("first").disabled = $("last").disabled = $("withPdf").checked || $("withLayout").checked;
  $("first").max = $("last").max = count;
  $("first").value = 1;
  $("last").value =
    selectedBook.format === "network" ? Math.min(20, count) : count;
  $("extent").textContent =
    selectedBook.format === "network"
      ? "全书 " + count + " 章，按目录顺序下载。"
      : "全书 " + count + " 个文字页。";
  if(selectedDetail.imagePublication)$("extent").textContent="全书 "+count+" 页，整本下载后可离线翻阅。";
  if(comicFormat(selectedBook.format))$("extent").textContent="全书 "+count+" 张图页，可整本或按范围下载。";
  if (selectedBook.format === "pdf") {
    $("extent").textContent = "全书 " + count + " 页。" +
      (imageOnlyPdf ? "这本扫描件可整本下载，断网后可翻页、缩放。" : "原件包含插图和版面。取消勾选可只下载指定范围的文字。") +
      (tabOnlyPdf() ? "普通 HTTP 断网阅读时请保留本页。" : "");
  }
}
async function startDownload() {
  const first = Number($("first").value),
    last = Number($("last").value);
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last < first ||
    last > Number($("last").max)
  )
    throw Error("请输入有效的下载范围。");
  const publication = $("withLayout").checked
    ? (await editionManifest(selectedBook.id)).manifest
    : null;
  const pdfSource = $("withPdf").checked ? await pdfDownloadInfo(selectedBook.id) : null;
  const job = await beginJob(
    owner,
    selectedBook.id,
    selectedBook,
    selectedDetail,
    first,
    last,
    publication,
    pdfSource,
  );
  await shelf();
  launchDownload(job);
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
        if(live?.gen===job.gen)await read(jobs.put({...live,failed:true,failure:downloadShelf.failure(e)}));
      }).catch(()=>{});
      if(owner!==job.owner || !sameLogin())return;
      tell(
        ctrl.signal.aborted ? "下载已暂停。" : "下载未完成：" + e.message,
        !ctrl.signal.aborted,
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

async function download(initial, signal) {
  const who = await identify();
  if (who.owner !== initial.owner) throw Error("当前账号与下载任务不符。");
  if (initial.movedDownload && initial.cursor) await bookTransfer.verifyDestination(initial,signal);
  if (initial.pdfSource) await preparePdfRuntime(signal);
  for (;;) {
    if (signal.aborted || !sameLogin() || owner !== initial.owner)
      throw Error("下载已暂停。");
    const job = await one("jobs", initial.owner, initial.id);
    if (!job || job.gen !== initial.gen) throw Error("下载任务已更新。");
    if (job.cursor === job.plan.count) {
      if (job.assetCursor < job.assetCount) {
        if(comicFormat(job.format)){
          const n=numberAt(job.plan,job.assetCursor);
          const path=route(job.id)+"/comic/"+n;
          const {bytes,checksum,type}=await bookTransfer.asset(job,job.assetCursor,path,null,signal)
            ?? await call(path,"GET",undefined,signal,true);
          if(signal.aborted || owner!==job.owner || !sameLogin())throw Error("下载已暂停。");
          if(!await stageAsset(job,job.assetCursor,bytes,checksum,type))return;
          await seriesQueue.progress(job,job.assetCursor+1);
        }else if (job.pdfSource) await downloadPdfChunks(job, signal);
        else await downloadEdition(job, signal);
        continue;
      }
      if (job.pdfSource) await verifyPdfDownload(job, signal);
      const epoch = (await one("books", job.owner, job.id))?.notesEpoch;
      const [detail, notes] = await Promise.all([
        call(route(job.id), "GET", undefined, signal),
        call(noteExport(job.id), "GET", undefined, signal),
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
      await publish(job, detail, notes.items, epoch, cover, corrections);
      return;
    }
    const count = Math.min(
      job.format === "network" ? 1 : 64,
      job.plan.count - job.cursor,
    );
    const numbers = Array.from({ length: count }, (_, i) =>
      numberAt(job.plan, job.cursor + i),
    );
    const cached=await bookTransfer.pages(job,numbers,signal);
    const pages=await verifiedPages(job,numbers,cached,signal);
    if (signal.aborted) throw Error("下载已暂停。");
    await stagePages(job, pages);
    await seriesQueue.progress(job,job.assetCursor);
  }
}

async function openBook(book, edge, paged=false) {
  offlineFinder.reset();
  current = await one("books", owner, book.id);
  if (!current) throw Error("下载已移除。");
  const pos = await one("positions", owner, book.id),
    inside = includesPage(current.plan, pos.page);
  if (!paged && !edge && inside && pos.imageY != null && stripSource.supports(current))
    return offlineSeries.strip(current);
  $("readStrip").hidden=!stripSource.supports(current);
  resetOfflinePdf();
  $("write").parentElement.hidden=$("notes").hidden=$("text").hidden=false;
  $("openEdition").textContent=current.imagePublication ? "打开图册" : "出版排版";
  $("openEdition").hidden = !publicationFormat(current.format) || !current.assetCount;
  if (current.pdfSource) setOfflinePdf(current);
  $("findText").hidden = comicFormat(current.format);
  $("title").textContent = current.series ? current.series.label+" · "+current.series.title : book.title;
  offlineSeries.reader(current);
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
  panel("reader");
  downloadSpeech.show();
  if(["txt","epub","kindle","network"].includes(current.format) && !current.imagePublication){
    bookNavigator.open(current.navigation || {partial:true,count:current.plan.count,order:Array.from({length:current.plan.count},(_,i)=>numberAt(current.plan,i)),chapters:current.toc.map(c=>[c.page,c.offset||0]),units:[]},
      current.toc.map(ch=>includesPage(current.plan,ch.page)?ch:{...ch,page:numberAt(current.plan,0),offset:0}),
      page=>includesPage(current.plan,page));
  } else bookNavigator.close();
  // Opening a partial text download is a preview if the saved page is
  // absent. Only an explicit move should replace that reading position.
  const preview=!edge && !inside && (pos.revision || pos.dirty) && document.documentElement.dataset.readingTheme;
  tell(preview?"上次位置不在下载范围内。翻屏或跳转后才会更新进度。":"");
  await turnPage(
    edge ? numberAt(current.plan,edge>0 ? 0 : current.plan.count-1) : inside ? pos.page : numberAt(current.plan, 0),
    !edge && inside ? pos.offset : 0,
    preview ? {previewRange:true} : !edge && inside && pos.offset && document.documentElement.dataset.readingTheme ? {resume:true} : null,
  );
  await rememberOpen(book);
}
async function turnPage(number, offset = 0, target, toolsOnly=false) {
  const book = current;
  activityMeter.touch();
  const page = await one("pages", book.owner, book.id, book.gen, number);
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
  if(target?.pageFraction != null)offset=Math.round(Math.max(0,Array.from(page.text).length-1)*target.pageFraction);
  activePage = page;
  offlineOffset = offset;
  bookNavigator.update(number,offset,Array.from(page.text).length);
  offlineHit = target?.start ? target : null;
  $("findText").open = false;
  selection = null;
  $("write").disabled = $("pin").disabled = true;
  const i = indexOfPage(current.plan, number);
  $("position").textContent =
    i +
    1 +
    " / " +
    current.plan.count +
    (current.format === "network" ? " 章" : " 页") +
    (current.format === "pdf" && !current.pdfSource && !page.text ? " · 此页仅有图像，请联网查看原页。" : "");
  offlineSeries.turnControls(current,i);
  comicPage.fold();
  const chapter = chapterAt(current.toc,current.format==="network",number,offset,current.imagePublication);
  if (chapter) $("toc").value = includesPage(current.plan,chapter.page) ?
    chapterValue(chapter.page,chapter.offset) : String(numberAt(current.plan,0));
  if (!book.imagePublication && !target?.previewRange) await saveLocalPosition(owner, current.id, number, offset);
  if (current !== book || activePage !== page) return;
  await paintPage(offset,target?.resume);
  if(picture){
    $("text").hidden=$("write").parentElement.hidden=$("notes").hidden=true;
    comicReader.show(picture,number,current.plan.first+1,current.plan.first+current.plan.count,current.title);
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
  }
}
function move(step) {
  const i = indexOfPage(current.plan, activePage.number) + step;
  if (i < 0 || i >= current.plan.count) return offlineSeries.cross(current,step);
  const page = numberAt(current.plan, i);
  if (offlineHit && page >= offlineHit.start.page && page <= offlineHit.end.page) {
    return turnPage(page, page === offlineHit.start.page ? offlineHit.start.offset : 0, offlineHit);
  }
  return turnPage(page);
}
async function paintPage(offset = null, resume = false) {
  const book = current,
    page = activePage;
  const notes = (await list("notes", owner, book.id)).filter(
    (n) => n.page === page.number && n.dirty !== "delete",
  );
  if (current !== book || activePage !== page) return;
  const projection = textProjection(page.text,book.corrections?.items,page.number);
  $("text").readerProjection = projection;
  const chars = Array.from(projection.text);
  const raw = Array.from(page.text);
  const matched = notes.filter(
    (n) => raw.slice(n.offset, n.endOffset).join("") === n.quote,
  );
  const events = new Map();
  function point(n) {
    if (!events.has(n)) events.set(n, { add: [], remove: [] });
    return events.get(n);
  }
  point(0);
  point(chars.length);
  for (const n of matched) {
    const from = projection.view(n.offset), to = projection.view(n.endOffset,true);
    if (to <= from) continue;
    point(from).add.push(n);
    point(to).remove.push(n);
  }
  const hit = offlineHit;
  const start = hit ? (page.number === hit.start.page ? hit.displayStart?.offset ?? projection.view(hit.start.offset) : 0)
    : projection.view(offset ?? 0);
  const end = hit ? (page.number === hit.end.page ? hit.displayEnd?.offset ?? projection.view(hit.end.offset,true) : chars.length)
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
    actions(
      el,
      button("编辑", () => edit(n)),
      button("删除", async () => {
        if (!confirm("删除这条笔记？")) return;
        await saveLocalNote(owner, book.id, n, "delete");
        await paintPage();
      }),
    );
    $("notes").append(el);
  }
  if (offset != null) {
    if (offset > 0 || hit)
      $("text").querySelector(".focus")?.scrollIntoView({ block: resume?"start":"center" });
    else positionReadingStart();
  }
}
function capture() {
  if (!current || !activePage) return;
  const selected = originalSelection($("text"),activePage.text,activePage.number);
  if (!selected) return;
  selection = selected;
  const n = selected.endOffset-selected.offset;
  $("write").disabled = !n || n > 4096;
  $("pin").disabled = !n;
}
function edit(item) {
  editing = { ...item };
  $("quote").textContent = item.quote;
  $("note").value = item.note || "";
  $("tags").value = (item.tags || []).join("，");
  $("color").value = item.color || "amber";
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
  await paintPage();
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
  await comicStrip.checkpoint();
  activityMeter.sample(true);await activityMeter.flush(true);
  try {
    await syncAll();
  } catch(e) {
    if(owner===account && temporaryConnectionError(e))reconnect.request();
    throw e;
  }
  if (!sameLogin() || owner!==account) return;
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
  const count = positions.concat(notes,points).filter((n) => n.conflict).length +
    books.filter(b=>b.shelfDraft?.conflict).length;
  const pending = media.error || points.some(p=>p.dirty) || positions.some(p=>p.dirty) || notes.some(n=>n.dirty && !n.localOnly) ||
    books.some(b=>b.shelfDraft || b.pendingOpen);
  tell(count ? "有 " + count + " 项在另一端也发生了变化，请处理冲突。" :
    pending ? "本机仍有变更等待同步。" : "已与服务器同步。");
}
async function start() {
  sessionToken = await readerDeviceSession.restore();
  if (!sameLogin()) {
    lockShelf();
    return;
  }
  const id = await identify(true);
  owner = id.owner;
  if(!id.online)reconnect.request();
  $("seriesCatalog").disabled=false;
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
  await shelf();
  if (id.online && tabOnlyPdf() && (await list("books",owner)).some(b=>b.pdfSource)) {
    try { await preparePdfRuntime(); } catch(e) { boot = e.message; }
  }
  const wanted = new URLSearchParams(location.search).get("book");
  const mediaKind=new URLSearchParams(location.search).get("media");
  if(new URLSearchParams(location.search).get("recoverBook")==="1"){
    if(!id.online)throw Error("请连上新书房后再接续下载。");
    await bookTransfer.start();
    return;
  }
  if(mediaKind!==null){
    if(["video","music","audiobook","nas"].includes(mediaKind))$("mediaKind").value=mediaKind;
    await offlineMedia.open(id.online);
    const resume=new URLSearchParams(location.search).get("resume");
    if(resume && id.online)offlineMedia.resumeMoved(resume).catch(e=>{$("mediaStatus").textContent=e.message;});
    if(id.online && mediaKind==="nas"){
      const params=new URLSearchParams(location.search);
      const target=params.has("subtitle")?{file:params.get("file"),subtitle:params.get("subtitle")}:null;
      if(target && ![target.file,target.subtitle].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error("字幕下载链接无效。");
      await offlineMedia.search(false,target).catch(e=>{$("mediaStatus").textContent=e.message;});
    }
  }
  else if (id.online && new URLSearchParams(location.search).get("series")==="1") {
    history.replaceState(null,"","/offline/");
    await offlineSeries.choose(wanted);
  }
  else if (id.online && wanted) await choose(wanted);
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
$("sync").onclick = () => run(synchronize);
$("catalog").onclick = () => run(() => choose());
$("catalogBook").onchange = () => run(selectBook);
$("download").onclick = () => run(startDownload);
for (const id of ["chooseBack", "back", "resolveBack"])
  $(id).onclick = () => run(editionView ? editionBack : shelf);
$("withPdf").onchange = $("withLayout").onchange = () => {
  const checked = $("withLayout").checked || $("withPdf").checked;
  $("first").disabled = $("last").disabled = checked;
  if (checked) {
    $("first").value = 1;
    $("last").value = $("last").max;
  }
};
const offlineFinder = createTextFinder({
  scan: searchDownload,
  position: () => current && activePage && ({locator: {page: activePage.number, offset: offlineOffset},
    scope: "仅查本机已下载正文"}),
  describe: at => {
    const chapter = chapterAt(current.toc,current.format==="network",at.page,at.offset,current.imagePublication);
    return [chapter?.title, labelPos(at)].filter(Boolean).join(" · ");
  },
  navigate: (at, hit, done) => run(async () => { await turnPage(at.page, at.offset, hit); done(); }),
});
initEdition(openDownloadedEdition);
comicReader.init({go:n=>run(()=>turnPage(n)),step:n=>run(()=>move(n)),error:m=>tell(m,true)});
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
      await saveLocalPosition(
        owner,
        current.id,
        selection.page,
        selection.offset,
      );
      offlineOffset = selection.offset;
      bookNavigator.update(selection.page,selection.offset,Array.from(activePage.text).length);
      tell("已记住 " + labelPos(selection));
    }
  });
$("write").onclick = () =>
  run(async () => {
    if (!selection) return;
    const match = (await list("notes", owner, current.id)).find(
      (n) => !n.localOnly && n.dirty !== "delete" && sameRange(n, selection),
    );
    edit(
      match || { ...selection, key: "n-" + uid(), serverId: null, revision: 0 },
    );
  });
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
    if(busy || syncing){schedule(500);return;}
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
const offlineNotice="已离线，可阅读已下载的内容。重新连接后会自动同步。";
window.addEventListener("storage", (event) => {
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
    (e.target.closest("button") && !e.target.closest("#readingDock,#exitReadingFocus"))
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
