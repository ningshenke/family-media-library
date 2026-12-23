"use strict";
const $ = (id) => document.getElementById(id);
const root = "/api/v1";
let token = localStorage.getItem("reader.session");
let user,
  needsSetup,
  collection = "shelf",
  library = [],
  reading,
  busy = false;

const bookNavigator=mountBookNavigator($("bookNavigator"),action,(...args)=>turn(...args),async(page,offset,keepalive)=>{
  const state=reading;
  if(!state || state.page!==page)return;
  await saveReadingPosition(state,page,offset,keepalive);
  if(reading===state && state.page===page){state.offset=offset;state.bookmarkOffset=offset;previewBookmark();}
},async(page,signal)=>{
  const state=reading;
  const result=await api("/books/"+state.book.id+"/pages/"+page,"GET",undefined,signal);
  if(reading!==state || result.page!==page)throw Error("阅读页已改变。");
  return {raw:result.text,projection:textProjection(result.text,state.corrections?.items,page)};
},async(pages,signal,previewNotes)=>{
  const state=reading;
  const result=await api("/books/"+state.book.id+"/offline/pages","POST",{pages,previewNotes},signal);
  if(reading!==state || signal?.aborted || result.pages.length!==pages.length)throw Error("阅读页已改变。");
  return result.pages.map(({page,text},i)=>{
    if(page!==pages[i] || typeof text!=="string")throw Error("接读页不完整。");
    const notes=result.notes?.filter(n=>n.anchor==="matched" && notePart(n,page));
    return {page,raw:text,projection:textProjection(text,state.corrections?.items,page),notes};
  });
});

readingGestures.init({run:action,turn:turnAdjacent,checkpoint:bookNavigator.checkpoint});

function notice(message = "", error = false) {
  // The reader already announces both success and errors. Inserting a
  // second banner shifts the text and can skip a line when a retry clears it.
  $("status").hidden = textTools.active();
  $("status").textContent = message;
  textTools.notify(message,error);
  $("status").classList.toggle("error", error);
}
async function action(fn) {
  if (busy) return;
  busy = true;
  notice();
  document.body.setAttribute("aria-busy", "true");
  try {
    await fn();
  } catch (e) {
    const message=e.message || String(e);
    if ($("songDialog").open) $("songError").textContent=message;
    else if ($("soundWork").open && !$("trackMetadata").open) $("trackNotice").textContent=message;
    else notice(message, e.name !== "AbortError");
  } finally {
    busy = false;
    document.body.removeAttribute("aria-busy");
  }
}
async function api(path, method = "GET", body, signal, keepalive = false) {
  const headers = {};
  const requestToken = token;
  if (requestToken) headers.Authorization = "Bearer " + requestToken;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(root + path, {
    method,
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
    keepalive,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const wrongCurrentPassword = path === "/auth/password" && data.error?.code === "BAD_CREDENTIALS";
    if (response.status === 401 && !wrongCurrentPassword && requestToken && token === requestToken && !signal?.aborted) {
      await resetSession();
      await showAccount();
    }
    throw Object.assign(
      Error(data.error?.message || "请求失败 · HTTP " + response.status),
      { status: response.status, code: data.error?.code },
    );
  }
  return response.status === 204 ? null : response.json();
}
async function resetSession() {
  comicStrip.reset();
  stripRecovery.disconnect();
  activityMeter.reset();
  readingAssist.reset();mediaClasses.reset();
  statistics.close();
  familySearch.reset();
  initialShelfSession=null;
  window.fileOrganizer?.forget();
  $("orgEdit")?.close();
  $("organizer")?.close();
  passwords.close();
  readingPresets.disconnect();
  cinema.setViewer(null);
  await readerDeviceSession.signOut(token);
  resetPdfControls();
  discardEdition();
  clearPrivateNotes();notebookRestore.close();
  resetSpeechSession();
  listening.reset();
  homeShelf.clear(true);
  clearWatchHistory();
  filmLibrary.reset();
  videoVersions.reset();
  clearVideoUploads();
  videoCatalog = [];
  clearBookTransfers();
  bookReplacements.reset();
  missingMedia.reset();
  originalManager.reset();
  libraryFolders.reset();
  personalShelf.reset();
  bookGallery.reset();
  externalReaders.reset();
  backupPanel.close();
  registration.close();
  opdsInput.reset();
  nasLibrary.reset();
  batchMetadata.close();
  bookMetadata.close();
  bookCovers.clearCards(true);
  discardPlayer();
  videoCatalog=[];
  clearTimeout(scanTimer);
  $("videoList").replaceChildren();
  $("videoScanErrors").replaceChildren();
  token = null;
  user = null;
  reading = null;
  library = [];
  shelfPreview.reset();
  comicSeries.reset();
  $("books").replaceChildren();
  room.recent([]);
  $("home").hidden = true;
  $("text").textContent = "";
  delete $("text").readerProjection;
  correctionEditor.page();
  clearReadingTools();
  $("member").reset();
  $("uploads").replaceChildren();
  $("files").value = "";
  $("scanErrors").replaceChildren();
  $("uploadInfo").textContent = $("scanInfo").textContent = "";
}
function panel(name) {
  if(name!=="reader" && name!=="watch")window.fileOrganizer?.forget();
  if(name!=="collection" && document.body.dataset.panel==="collection")bookGallery.rememberShelf();
  listening.minimize();
  room.panel(name);
  activityMeter.setBook(name==="reader" ? reading?.book.id : null);
  familySearch.panelChanged(name);
  if (name!=="collection") {bookGallery.cancelPage();bookGallery.close();shelfSelection.reset();}
  if (name!=="audioBooks") soundLibrary.leave();
  if (name!=="statistics") statistics.close();
  if (name !== "manage") {backupPanel.close(); registration.close();}
  if (name !== "sources") externalReaders.close();
  leaveHistoryPanels(name);
  if (name !== "videos") {videoMetadata.close(); directoryRules.close(); videoVersions.close(); filmLibrary.leave();}
  if (name !== "nasLibrary") nasLibrary.leave();
  if (name !== "sources") opdsInput.close();
  if (name !== "reader") {comicPage.set("");chapterSummary.close();readingAssist.close();readingGestures.close();bookNavigator.close();txtRules.clear();onlineFinder?.reset();stopSpeech();resetPdfControls();comicReader.close();}
  document.title = name === "reader" ? $("readBook").textContent + " · 家庭书房" : "家庭影视音乐小说库";
  for (const id of [
    "account",
    "collection",
    "statistics",
    "familyResults",
    "noteLibrary",
    "manage",
    "reader",
    "sources",
    "nasLibrary",
    "videos",
    "audioBooks",
    "watch",
  ])
    $(id).hidden = id !== name;
  $("navigation").hidden = $("logout").hidden = !user;
  $("manageTab").hidden = !user?.admin;
  if (name !== "collection")
    highlightView(name === "audioBooks" ? $("audioBooks").dataset.view : name === "watch" ? "videos" : name);
}
function highlightView(view) {
  for (const btn of $("navigation").querySelectorAll("[data-view]")) {
    btn.setAttribute("aria-current",btn.dataset.view === view ? "page" : "false");
  }
}
async function showAccount() {
  $("enter").disabled = true;
  panel("account");
  const status = await api("/auth/status");
  needsSetup = status.needsSetup;
  registration.entry(status);
  $("enter").disabled = false;
}
// A preview contains complete works and runs of skipped independent books.
// Keep runs compressed until a row is actually requested. A numeric slot
// identifies a missing book's position, never an ID or a progress record.
const shelfPreview=(()=>{
  let gaps=[],focus=0,historyPartial=false,ordered=null,summarized=false;
  function reset(data={}){
    const batch=data.shelfWindow;
    summarized=!!data.summarized;
    ordered=batch && (summarized || batch.total>batch.rows.length) ? batch : null;
    gaps=ordered?.gaps || data.shelfGaps || [];
    historyPartial=!!data.historyPartial;
    focus=ordered?.mode==="list" ? ordered.page : data.focus || 0;
  }
  function enabled(returning=false){
    return (returning || (!familySearch.scoped() && !$("search").value && !personalShelf.filtered())) &&
      (returning || !shelfSelection.active) && !bookGallery.expanded();
  }
  function merge(works){
    if(!gaps.length)return works;
    const rows=[];
    let next=0;
    for(const work of works){
      while(gaps[next]?.before<=work.position)rows.push(gaps[next++]);
      rows.push(work);
    }
    return rows.concat(gaps.slice(next));
  }
  // The series and shortcut filters operate on the runs as units. A phone
  // only needs individual offsets for the few covers in the requested row.
  function index(rows){
    if(!gaps.length)return rows;
    const real=rows.filter(r=>r.book);
    const length=rows.reduce((n,r)=>n+(r.book?1:r.count),0);
    function findIndex(test){
      let i=0;
      for(const row of rows){
        if(row.book && test(row))return i;
        i+=row.book?1:row.count;
      }
      return -1;
    }
    function slice(from,to){
      const page=[];
      let i=0;
      for(const row of rows){
        if(i>=to)break;
        if(row.book){
          if(i>=from)page.push(row);
          i++;
        }else{
          const end=Math.min(to,i+row.count);
          for(let j=Math.max(from,i);j<end;j++)page.push(row.offset+j-i);
          i+=row.count;
        }
      }
      return page;
    }
    return {length,slice,findIndex,find:test=>real.find(test),indexOf:work=>findIndex(w=>w===work)};
  }
  const partial=()=>summarized || !!ordered || !!gaps.length;
  async function complete(){
    if(partial())await loadCollection("shelf",{full:true});
  }
  // Avoid rebuilding the rest of Home or losing the active shortcut on a
  // page turn. Keep the previous batch mounted until the new one arrives.
  async function reload(at,first=false){
    const account=token, before=library, selected=$("lastReading").dataset.book;
    const section=$("collection");
    section.inert=true;
    try{
      const data=await collectionData("shelf",{focus:at});
      if(account!==token || section.hidden || collection!=="shelf" || before!==library)return;
      if(data.layoutRevision!=null && data.layoutRevision!==homeLayout.revision())
        return loadCollection("shelf",{focus:at,seek:first?0:undefined});
      if(first)bookGallery.fold();
      bookGallery.adopt(data);
      homeLayout.bindGroups();
      drawBooks(library.find(book=>book.id===selected));
    }finally{section.inert=false;}
  }
  return {reset,index,merge,complete,enabled,partial,reload,batch:()=>ordered,
    historyPartial:()=>historyPartial,
    focus:()=>focus,first(){focus=0;},
    total:works=>ordered?.total ?? gaps.reduce((n,g)=>n+g.count,works.length)};
})();

// Unpack before any consumer sees the catalogue. A series index is local to
// the response. The rest of the app (including offline storage) uses book IDs.
function unpackGallery(data){
  if(!data.columns)return;
  const expand=(fields,row)=>{
    if(!Array.isArray(row))return row;
    const value={};
    for(let i=0;i<fields.length;i++)value[fields[i]]=row[i];
    return value;
  };
  const {book,shelf,cover}=data.columns;
  const books=data.books;
  for(let i=0;i<books.length;i++){
    const item=books[i]=expand(book,books[i]);
    item.shelf=expand(shelf,item.shelf);
    item.cover=expand(cover,item.cover);
  }
  for(const group of data.series)for(const issue of group.chapters){
    if(Number.isInteger(issue.book))issue.book=books[issue.book].id;
  }
  delete data.columns;
}
async function collectionData(view,{full=false,focus=shelfPreview.focus(),standalone=familySearch.scoped(),returning=false,signal,picking=false}={}) {
  if (view === "shelf") {
    if(!full && standalone && !returning)return bookGallery.request(false,undefined,signal,true);
    // A local checkpoint may exist before the first progress write succeeds.
    // Never expose its book, device identity or position in this request.
    const recovery = stripRecovery.hasPending() ? "&recovery=1" : "";
    const windowed=!full && shelfPreview.enabled(returning);
    const params=new URLSearchParams();
    let mode;
    if(windowed){
      const {order,direction}=personalShelf.options();
      params.set("preview",focus);
      params.set("compact",1);
      if(!recovery)params.set("summaries",1);
      if($("shelfDensity").value==="compact")mode="list";
      else if(order!=="added" || direction==="asc")mode="covers";
      if(mode){
        params.set("shelfMode",mode);
        params.set("order",order);
        params.set("direction",direction);
        const anchor=bookGallery.homeAnchor();
        if(mode==="list" && anchor)params.set("anchor",anchor);
      }
    }
    const data=await api("/books?view=home"+recovery+(windowed?"&"+params:""),"GET",undefined,signal);
    // Older servers may ignore shelfMode and send gaps in added order.
    // Never display that partial result in a differently sorted view.
    if(mode && data.shelfGaps?.length && !("shelfWindow" in data))
      return collectionData(view,{full:true,signal});
    unpackGallery(data);
    if (!Array.isArray(data)) return {...data,focus:windowed?focus:0};
    // A previous server simply ignores the new query parameters.
    return {books:data, series:await api("/comic-series?gallery=1")};
  }
  return bookGallery.request(full,undefined,signal,false,picking);
}
async function visibleBook(id) {
  const books = await api("/books?only=" + encodeURIComponent(id));
  return books.find(b=>b.id===id);
}
async function loadCollection(view = collection, {switchSpace=false,returning=false,full=false,focus,seek,picking=false} = {}) {
  const section = $("collection");
  bookGallery.cancelPage();
  if(view===collection)bookGallery.rememberShelf();
  section.inert = true;
  try {
    const account=token;
    const selected=seek!=null ? $("lastReading").dataset.book : null;
    let [data, home] = await Promise.all([collectionData(view,{full,standalone:switchSpace || familySearch.scoped(),returning,focus,picking}),
      view==="shelf"?homeLayout.request():null,updateBookTasks()]);
    if (account!==token) return;
    // Another device may have pinned an older book between these two reads.
    if(data.layoutRevision!=null && data.layoutRevision!==home?.revision){
      data=await collectionData(view,{full:true});
      if(account!==token)return;
    }
    bookGallery.close();
    shelfSelection.reset();
    homeShelf.clear();
    bookGallery.adopt(data);
    stripRecovery.show();
    homeLayout.reset(home);
    collection = view;
    if (returning) {
      familySearch.leaveShelf();
      personalShelf.clearFilters();
      $("search").value=$("familyQuery").value="";
    } else if (switchSpace) familySearch.enterSpace(view);
    reading = null;
    $("search").placeholder = view === "shelf" ? "在书架中查找" : "在书库中查找";
    $("search").title="可输入书名、作者、系列或标签";
    $("batchBooksOpen").hidden = !user.admin || view !== "library";
    drawBooks(selected ? library.find(b=>b.id===selected) : null,seek);
    await libraryFolders.display(view);
    panel("collection");
    const alignAfterHistory=bookGallery.restoreShelf();
    if (view === "shelf") {
      const history=loadWatchHistory(true);
      homeLayout.loading(history);
      if(alignAfterHistory)history.then(alignAfterHistory);
      homeShelf.load();
    }
    else $("watchShelf").hidden = true;
  } finally {
    section.inert = false;
  }
}
function element(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(text, handler, cls) {
  const el = element("button", text, cls);
  el.onclick = () => action(handler);
  return el;
}
function drawBooks(selected,seek) {
  if(bookGallery.needsPage())return;
  bookCovers.clearCards();
  const grid = $("books");
  grid.replaceChildren();
  const query = $("search").value.trim().toLocaleLowerCase();
  $("home").hidden = shelfSelection.active || collection !== "shelf" || !!query ||
    familySearch.scoped() || personalShelf.filtered();
  const recent=$("home").hidden ? room.recent([]) : homeShelf.books(library,selected);
  $("catalogBar").hidden = collection === "shelf" && !library.some(b => b.onShelf) && !query && !personalShelf.filtered();
  const eligible = personalShelf.arrange(library.filter(b => collection === "library" || b.onShelf));
  bookGallery.draw(grid,bookGallery.works(eligible,query),recent,seek);
  if (!grid.childElementCount) {
    bookGallery.noResults(grid,collection==="shelf",eligible,query);
    if(!grid.childElementCount)room.empty(grid,collection==="shelf",recent);
  }
}
async function openBook(book, target = null) {
  const issue=target?.organized || readingList.current(book) ? null : comicSeries.context(book,target);
  const resolved=issue?.group.summary ? await comicSeries.resolve(issue) : issue;
  const path = "/books/" + book.id;
  const detail = await api(path);
  if (target?.paged && detail.revision !== target.expectedRevision) {
    await loadCollection();
    throw Error("另一客户端已保存新位置，请重新打开书籍以接续阅读");
  }
  const state = {
    book,
    ...detail,
    issue: resolved,
    defaultToc: detail.toc,
    toc: readingToc(detail),
    returnToSearch: Boolean(target?.fromSearch),
    returnToNotes: Boolean(target?.fromNotes),
  };
  if (Number.isInteger(detail.correctionRevision)) {
    state.corrections = detail.correctionRevision ? await api(path+"/corrections") : {revision:0,canUndo:false,items:[]};
  }
  const page = target?.page ?? state.page;
  const paged=target?.paged || target?.stayPaged;
  if (!paged && target?.page == null && state.imageY != null && comicStrip.supports(book)) {
    if(target?.activate && !await target.activate())return;
    return comicStrip.open(book, state.issue, state);
  }
  const offset = target?.offset ?? (page === state.page ? state.offset ?? 0 : 0);
  state.showPdfQuote = Boolean(state.pdf?.reflow && target?.quote);
  const result = await readAnnotatedPage(state, page);
  checkBookmarkQuote(result.text, target);
  if (!state.imagePublication && (state.revision === 0 || page !== state.page || offset !== state.offset ||
      (paged && state.imageY != null))) {
    const saved = await api(path + "/progress", "PUT", {
      page,
      offset,
      revision: state.revision,
    });
    state.revision = saved.revision;
  }
  if(target?.activate && !await target.activate())return;
  stopSpeech();
  if(detail.pages!=null) book.pages=detail.pages;
  if (paged && page===detail.page) comicTravel.remember(state,detail);
  state.savedPage = state.imagePublication ? (state.revision ? state.page : null) : page;
  if (state.issue) state.book.page = state.savedPage;
  state.savedOffset = state.imagePublication ? state.offset : offset;
  reading = state;
  readingAssist.refresh();
  if (["txt","epub","kindle"].includes(book.format) && !state.imagePublication) bookNavigator.open(bookNavigation(state),state.toc);
  else bookNavigator.close();
  clearReadingTools();
  txtRules.openBook(state);
  state.selectChapter = chapterPicker(state.toc, $("toc"), $("tocGroup"), page, false);
  $("readBook").textContent = book.title;
  comicSeries.show(state);
  $("back").textContent = window.fileOrganizer?.returning("books") ? "← 返回我的文件" : state.returnToSearch ? "← 返回搜索结果" : state.returnToNotes ? "← 返回笔记" : familySearch.fullShelf() ? "← 返回书架" : "← 返回书房";
  panel("reader");
  const resume=target?.page==null && offset>0 && document.documentElement.dataset.readingTheme;
  await drawPage(result, offset, resume ? {...target,resume:true} : target);
  if(reading===state)bookNavigator.startReading(target?.page==null);
  if(state.imagePublication) await openEdition({page,offset});
  if (state.shelf) {
    // The page is already interactive. A slow recent-history update must not
    // discard Back, or let the returning shelf race the new open timestamp.
    state.recordingOpen=true;
    try {
      await api(path + "/opened", "POST", {at: Date.now()});
    } finally {
      state.recordingOpen=false;
      if (state.backRequested && reading===state && !$("reader").hidden) await leaveReader();
    }
  }
}
async function drawPage(result, offset, target) {
  textTools.close();
  activityMeter.touch();
  $("findText").open = false;
  $("bookMarks").open = false;
  $("history").open = false;
  $("visits").replaceChildren();
  const { book } = reading;
  $("pdfJump").hidden = !reading.pdf;
  $("readStrip").hidden = !comicStrip.supports(book);
  $("downloadBook").href="/offline/?book="+encodeURIComponent(book.id);
  $("openEdition").textContent=reading.imagePublication ? "打开图册" : "出版排版";
  $("openEdition").hidden = !publicationFormat(book.format);
  const current = currentChapter(reading,result.page,offset);
  const index = reading.imagePublication ? reading.pageOrder.indexOf(result.page) : result.page;
  const count = book.pages;
  $("findText").querySelector("summary").textContent = "搜索正文";
  reading.page = result.page;
  reading.offset = offset;
  reading.text = result.text;
  bookNavigator.update(result.page,offset,result.text);
  reading.projection = textProjection(result.text,reading.corrections?.items,result.page);
  correctionEditor.page();
  reading.bookmarkOffset = offset;
  reading.selectionOffset = null;
  reading.noteSelection = null;
  reading.annotations = result.annotations || [];
  $("newNote").disabled = true;
  readingAssist.buttons();
  $("pageNotes").open = false;
  showPageNotes();
  $("speechSelection").disabled = true;
  $("chapter").textContent = current?.title || book.title;
  reading.selectChapter(current?.page ?? result.page, current?.offset);
  $("position").textContent = index < 0 ? "未找到此页" : (index + 1) + " / " + count;
  for(const dir of [-1,1]){
    const key=$(dir<0?"prev":"next"), edge=dir<0?index<=0:index+1>=count;
    const across=edge && readingList.current(book) && readingList.neighbor(dir);
    key.disabled=index<0 || (edge && !across && !comicSeries.neighbor(reading,dir));
    key.textContent=across ? (dir<0?"上一项":"下一项") :
      edge && comicSeries.blocked(reading,dir) ? "选话" : dir<0?"上一页":"下一页";
  }
  // The previous title may have left the article hidden (PDF or comics).
  // Restore the saved text line only after switching to its actual surface.
  const prose=!!document.documentElement.dataset.readingTheme;
  renderPassage(result, offset, target, !prose);
  await displayPdf(reading,target);
  if (result.picture) comicSeries.position(reading);
  if(prose)positionPassage(target);
  comicPage.fold();
  if(reading.imagePublication && !result.text) {
    $("text").hidden=$("findText").hidden=$("speechTools").hidden=$("textCorrections").hidden=$("pageNotes").hidden=$("size").closest("label").hidden=true;
  }
  if(result.picture){
    $("reader").classList.add("graphic");
    $("text").hidden=$("textCorrections").hidden=$("findText").hidden=$("speechTools").hidden=$("pageNotes").hidden=$("size").closest("label").hidden=true;
    comicReader.show(result.picture,result.page,book.title);
  }else comicReader.close();
}
let historyRequest = 0;
$("history").ontoggle = async () => {
  const number = ++historyRequest;
  if (!$("history").open || !reading) return;
  const state = reading;
  $("visits").textContent = "正在读取…";
  try {
    const visits = await api("/books/" + state.book.id + "/progress/history");
    if (number !== historyRequest || state !== reading || !$("history").open)
      return;
    $("visits").replaceChildren();
    for (const visit of visits) {
      const chapter = currentChapter(state, visit.page, visit.offset);
      const when =
        visit.savedAt == null
          ? "升级前的位置"
          : new Date(visit.savedAt * 1000).toLocaleString();
      const label =
        "第 " +
        (displayPageIndex(visit.page,state.pageOrder) + 1) +
        " 页 · " +
        (chapter?.title || state.book.title) +
        (visit.imageY != null ? " · 图页 " + Math.floor(visit.imageY / 100) + "%" :
          visit.offset ? " · 第 " + (visit.offset + 1) + " 字" : "");
      const restore = button(label, async () => {
        if (visit.imageY != null) return comicStrip.open(state.book,state.issue,state,visit);
        await turn(visit.page, visit.offset ?? 0);
        notice("已恢复到第 " + (displayPageIndex(visit.page,state.pageOrder) + 1) + " 页。");
      });
      restore.disabled =
        visit.imageY == null && visit.page === state.page && visit.offset === state.offset;
      const row = element("div", "", "visit");
      row.append(restore, element("small", when));
      $("visits").append(row);
    }
    if (!visits.length) $("visits").textContent = "暂无已保存的位置。";
  } catch (e) {
    if (number === historyRequest && state === reading)
      $("visits").textContent = e.message;
  }
};
// Manual navigation and the current sentence share one optimistic revision sequence.
function saveReadingPosition(state, page, offset, keepalive=false, signal) {
  const account = token;
  const write = async () => {
    // A timed turn can be stopped while waiting for a prior scroll save.
    if (signal?.aborted) return false;
    if (reading !== state || token !== account) return;
    if (state.savedPage === page && state.savedOffset === offset) return;
    const saved = await api("/books/" + state.book.id + "/progress", "PUT", {
      page, offset, revision:state.revision,
    },undefined,keepalive);
    state.revision = saved.revision;
    state.savedPage = page;
    if (state.issue) state.book.page = page;
    state.savedOffset = offset;
  };
  state.progressWrite = (state.progressWrite || Promise.resolve()).catch(() => {}).then(write);
  return state.progressWrite;
}

async function turn(page, offset = 0, target = null, narration = null, signal) {
  if (!narration) stopSpeech();
  const state = reading;
  if (!state || !Number.isInteger(page) || page < 0 || page >= state.book.pages) return;
  try {
    if(state.imagePublication) return await openEdition({page,offset});
    const result = await readAnnotatedPage(state, page, signal);
    if(signal?.aborted)return;
    if (target?.pageFraction != null) offset=Math.round(Math.max(0,Array.from(result.text).length-1)*target.pageFraction);
    checkBookmarkQuote(result.text, target);
    if (reading !== state || (narration && !speechActive(narration))) return;
    if(target?.flowAnchor){
      offset=target.flowAnchor(result.text);
      if(offset==null)return;
    }
    bookNavigator.stopGesture();
    if(await saveReadingPosition(state, page, offset, false, signal)===false)return;
    if (reading !== state || (narration && !speechActive(narration))) return;
    await drawPage(result, offset, target);
  } catch (e) {
    if(signal?.aborted && e.name==="AbortError")return;
    const ch = currentChapter(state,state.page,state.offset);
    state.selectChapter(ch?.page ?? state.page, ch?.offset);
    throw e;
  }
}
$("credentials").onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    const signup = registration.isSignup();
    const credentials = {name: $("name").value.trim(), password: $("password").value};
    if (needsSetup) credentials.code = $("code").value.trim();
    if (signup) credentials.inviteCode = $("inviteCode").value.trim();
    const route = needsSetup ? "/auth/setup" : signup ? "/auth/register" : "/auth/login";
    let res;
    try {
      res = await api(route, "POST", credentials);
    } catch (error) {
      if (signup && [400,403].includes(error.status)) await registration.recheck();
      throw error;
    }
    await readerDeviceSession.signIn(res.token);
    token = res.token;
    $("credentials").reset();
    user = await api("/me");
    connectActivity();
    await loadCollection("shelf");
    listening.signedIn();
  });
};
$("logout").onclick = () =>
  action(async () => {
    await bookNavigator.finish();
    await nasLibrary.finish();
    await leaveVideo();
    await listening.leave().catch(() => {});
    activityMeter.sample(true); await activityMeter.flush(true);
    await api("/auth/logout", "POST");
    await resetSession();
    await showAccount();
  });
$("navigation").onclick = (event) => {
  const view = event.target.closest("button")?.dataset.view;
  if (view && user && (view!=="manage" || user.admin))
    action(async () => {
      await bookNavigator.finish();
      await leaveVideo();
      clearTimeout(scanTimer);
      // A new navigation starts a fresh global lookup. Media tabs restore
      // their own filters when they open.
      $("familyQuery").value="";
      if (view === "audioBooks" || view === "music") {
        $("audioScanInfo").textContent = "";
        return listening.show(view === "music");
      }
      if (view === "noteLibrary") return openNoteLibrary({});
      if (view === "bookmarkLibrary") return openNoteLibrary({kind:"bookmark"});
      if (view === "statistics") { reading=null; panel("statistics"); return statistics.open(); }
      if (view === "sources") { reading = null; return panel("sources"); }
      if (view === "videos") return showVideos();
      $("search").value = "";
      familySearch.leaveShelf();
      bookGallery.fold();
      if (view === "shelf") {
        personalShelf.clearFilters();
        window.scrollTo(0,0);
      }
      if (view === "manage") {
        reading = null;
        placeUploader(false);
        const [, , pdf, media] = await Promise.all([updateBookTasks(), libraryFolders.loadSettings(), api("/settings/pdf"), api("/settings/media")]);
        $("readEmbeddedSubtitles").checked = media.readEmbeddedSubtitles;
        $("pdfDefault").value = pdf.mode;
        panel("manage");
      } else await loadCollection(view);
    });
};
$("search").oninput = () => {
  drawBooks();
  if(familySearch.fullShelf() || collection==="library")window.scrollTo(0,0);
};
async function leaveReader() {
  await bookNavigator.finish();
  if (editionView) return editionBack();
  if (window.fileOrganizer?.returning("books")) return window.fileOrganizer.back();
  if (reading?.returnToSearch) return familySearch.back();
  if (reading?.returnToNotes) return openNoteLibrary();
  return loadCollection();
}
$("back").onclick = () => {
  if (reading?.recordingOpen) {
    reading.backRequested=true;
    return;
  }
  return action(leaveReader);
};
$("refresh").onclick = () => action(() => loadCollection());
$("prev").onclick = () => action(() => turnAdjacent(-1));
$("next").onclick = () => action(() => turnAdjacent(1));
$("toc").onchange = () => action(() => {
  const at = chapterPosition($("toc").value);
  return turn(at.page, at.offset);
});
$("size").value =
  localStorage.getItem("reader.size") === "large" ? "large" : "normal";
function setSize() {
  $("text").classList.toggle("large", $("size").value === "large");
}
setSize();
$("size").onchange = () => {
  localStorage.setItem("reader.size", $("size").value);
  setSize();
};
document.addEventListener("keydown", (e) => {
  if (
    !reading ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    document.querySelector('dialog[open]') ||
    e.target.closest("select,input,textarea,[contenteditable]") ||
    (e.target.closest("button") && !e.target.closest("#readingDock,#exitReadingFocus,#comicSurface,#comicIssue,#comicDock"))
  )
    return;
  const step = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
  if (step) {
    e.preventDefault();
    if (readingGestures.textStep(step)) return;
    action(() => turnAdjacent(comicReader.keyboard(step,e.key)));
  }
});
$("member").onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    await api("/users", "POST", {
      name: $("memberName").value.trim(),
      password: $("memberPass").value,
    });
    $("member").reset();
    if ($("memberAccess").open) await externalReaders.members();
    notice("成员账号已创建。");
  });
};
$("scan").onclick = () =>
  action(async () => {
    $("scanInfo").textContent = "正在扫描…";
    $("scanErrors").replaceChildren();
    try {
      const r = await api("/books/scan", "POST");
      $("scanInfo").textContent =
        "已索引 " + r.indexed + " 个文件，失败 " + r.failed + " 个。";
      for (const item of r.errors)
        $("scanErrors").append(element("li", item.path + " · " + item.reason));
    } catch (e) {
      $("scanInfo").textContent = "扫描未完成，可重试。";
      throw e;
    }
  });
comicReader.init({step:n=>action(()=>turnAdjacent(n))});
initPdf({
  state: () => reading, open: openOnlinePdf, run: action, turn, notice,
  controls(original) {
  const grouped=reading && (reading.issue || readingList.current(reading.book));
  comicPage.set(original && grouped ? "pdf" : comicFormat(reading?.book.format) ? "image" : "");
  if (original && grouped) comicSeries.position(reading);
  $("reader").classList.toggle("graphic", original);
  $("textCorrections").hidden = original || !reading?.corrections;
  $("findText").hidden =
    $("speechTools").hidden =
    $("pageNotes").hidden =
      original;
  $("size").closest("label").hidden = original;
  },
  async mode(state, mode) {
    state.pdf=await api("/books/"+state.book.id+"/pdf/mode","PUT",{mode});
  }
});
$("readEmbeddedSubtitles").onchange = async event => {
  const input = event.currentTarget;
  const requested = input.checked;
  input.disabled = true;
  try {
    await api("/settings/media", "PUT", {readEmbeddedSubtitles:requested});
    notice(requested ? "已允许读取影片内嵌字幕" : "已关闭影片内嵌字幕");
  } catch (e) {
    input.checked = !requested;
    notice(e.message, true);
  } finally {
    input.disabled = false;
  }
};
$("pdfDefault").onchange = () =>
    action(async () => {
      await api("/settings/pdf", "PUT", { mode: $("pdfDefault").value });
      notice("已保存 PDF 默认阅读方式。");
    });
uploadDirectories.init();
familySearch.init();
bookReplacements.init();
missingMedia.init();
originalManager.init();
initVideoUploads();
initBookUploads();
libraryFolders.init();
personalShelf.init();
bookGallery.init();
externalReaders.init();
passwords.init();
registration.init();
backupPanel.init();
opdsInput.init();
nasLibrary.init();
bookMetadata.init();
batchMetadata.init();
bookCovers.init();
initVideos();
initReadingTools();
correctionEditor.init();
txtRules.init();
initNotes();
initEdition();
initSpeech();
activityMeter.speaking(()=>!!narration && speechActive(narration));
let activityRetry;
async function connectActivity() {
  const key=token;
  clearTimeout(activityRetry);
  if (!key) return;
  try {
    const identity=await stripRecovery.connect(key,api("/offline/identity", "GET", undefined, AbortSignal.timeout(10000)));
    if (key!==token) return;
    cinema.setViewer(identity.instance+"/"+identity.account);
    readingPresets.connect(identity.instance+"/"+identity.account,key,api);
    bindSpeechAccount(identity);
    if (identity.activityVersion>=1) activityMeter.connect(identity.instance+"/"+identity.account,key,identity.nasActivityVersion);
  } catch (error) {
    if (key===token && (!error.status || error.status>=500)) {
      activityRetry=setTimeout(connectActivity,15000);
    }
  }
}
let initialShelfSession=null;
room.init();
comicStrip.init();
notebookRestore.init();readingAssist.init();chapterSummary.init();mediaClasses.init();
action(async () => {
  token = await readerDeviceSession.restore();
  if (!token) return showAccount();
  user = await api("/me");
  connectActivity();
  await loadCollection("shelf");
  listening.signedIn();
  initialShelfSession=token;
  window.fileOrganizer?.resumePlace?.();
});

listening.init();
