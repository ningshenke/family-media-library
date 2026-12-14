"use strict";

const noteColors = {amber:"琥珀黄", green:"草绿", blue:"浅蓝", pink:"粉红"};
let editingNote, exportData, exportUrl, libraryRequest = 0;

async function pageAnnotations(book, page) {
  const params = new URLSearchParams({book, page});
  const items = [];
  let batch;
  do {
    batch = await api("/me/annotations?" + params);
    items.push(...batch.items);
    if (batch.next) params.set("before", batch.next);
  } while (batch.next);
  return items;
}

async function readAnnotatedPage(state, page) {
  if(comicFormat(state.book.format)){
    const account=token;
    const response=await fetch(root+"/books/"+state.book.id+"/comic/"+page,{headers:{Authorization:"Bearer "+account},cache:"no-store"});
    if(!response.ok)throw Error((await response.json().catch(()=>({}))).error?.message || "无法读取漫画图页");
    const picture=await comicPicture(await response.blob());
    if(token!==account)throw Error("当前账号已切换。");
    return {page,text:"",annotations:[],picture};
  }
  const fetchPage = signal => api("/books/" + state.book.id + "/pages/" + page, "GET", undefined, signal);
  const result = state.page === page && typeof state.text === "string" ? {page, text:state.text}
    : await fetchPage();
  result.annotations = await pageAnnotations(state.book.id, page);
  return result;
}

// Split existing text nodes so search and speech retain their enclosing focus mark.
function paintNotes(article) {
  if (!reading.annotations.length) return;
  const body = Array.from(reading.text);
  const notes = reading.annotations.filter(item => item.anchor === "matched" &&
    body.slice(item.offset,item.endOffset).join("") === item.quote);
  if (!notes.length) return;
  const changes = new Map();
  function boundary(at) {
    if (!changes.has(at)) changes.set(at, {add:[], remove:[]});
    return changes.get(at);
  }
  for (const note of notes) {
    const start = reading.projection.view(note.offset);
    const end = reading.projection.view(note.endOffset,true);
    if (end <= start) continue;
    boundary(start).add.push(note);
    boundary(end).remove.push(note);
  }
  const positions = Array.from(changes.keys()).sort((a,b) => a-b);
  const active = new Map();
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let index = 0, base = 0;
  for (const node of nodes) {
    const chars = Array.from(node.data);
    const end = base + chars.length;
    const pieces = document.createDocumentFragment();
    let at = base;
    while (at < end) {
      if (positions[index] === at) {
        const event = changes.get(at);
        for (const item of event.remove) active.delete(item.id);
        for (const item of event.add) active.set(item.id, item);
        index++;
      }
      const next = Math.min(end, positions[index] ?? end);
      const text = chars.slice(at-base, next-base).join("");
      if (active.size) {
        const item = active.values().next().value;
        const span=element("span",text,"ink ink-"+item.color);
        textTools.linkNote(span,()=>editNote(item));
        pieces.append(span);
      } else pieces.append(document.createTextNode(text));
      at = next;
    }
    node.replaceWith(pieces);
    base = end;
  }
}

function noteRow(item, personal) {
  const row = element("div", "", "noteRow");
  const location = positionLabel(item.page,item.offset,item.displayPage ?? item.page);
  const open = button("", async () => {
    if (!personal && reading?.book.id === item.book) return turn(item.page,item.offset,item);
    const books = await api("/books");
    const book = books.find(b => b.id === item.book);
    if (!book) throw Error("原书暂不可用。");
    await openBook(book,{...item,fromNotes:true});
  }, "resultButton");
  open.append(element("span",(personal ? item.title + " · " : "") + location + " · " + noteColors[item.color], "meta"),
    element("span",item.quote,"ink ink-"+item.color));
  if (item.note) open.append(element("span",item.note));
  if (item.tags.length) open.append(element("small",item.tags.map(tag => "#" + tag).join("　")));
  if (item.anchor !== "matched") {
    open.disabled = true;
    open.append(element("small",item.anchor === "changed" ? "此处正文已变化" : "原书暂不可用"));
  }
  const actions = element("div", "", "noteActions");
  actions.append(button("编辑", () => editNote(item), "quiet"),
    button("删除", async () => {
      if (!window.confirm("删除这条笔记和高亮？")) return;
      await api("/me/annotations/" + item.id + "?revision=" + item.revision, "DELETE");
      await refreshNotes();
      notice("笔记已删除。");
    }, "quiet"));
  row.append(open,actions);
  return row;
}

function showPageNotes() {
  const list = $("pageNoteList");
  list.replaceChildren(...reading.annotations.map(item => noteRow(item,false)));
  if (!list.childElementCount) list.textContent = "还没有笔记。选中一段正文即可添加。";
}

async function refreshNotes() {
  if (editionView) await paintEditionNotes(editionView);
  if (!reading) return loadPersonalNotes();
  const state = reading, page = state.page;
  const entries = await pageAnnotations(state.book.id,page);
  if (state !== reading || page !== state.page) return;
  state.annotations = entries;
  showPageNotes();
  const {result,offset,target} = state.passage;
  renderPassage(result,offset,target,false);
}

let noteFilter={q:"",tag:"",kind:"",book:""}, selectedReview=null;

async function openNoteLibrary() {
  const account=user;
  reading=null;
  panel("noteLibrary");
  const books=await api("/me/notebook/books");
  if(user!==account || $("noteLibrary").hidden)return;
  $("noteBook").replaceChildren(new Option("全部书籍",""));
  for(const book of books){
    const option=new Option(book.title+(book.hasReview?" · 有书评":""),book.id);
    option.dataset.title=book.title;
    $("noteBook").add(option);
  }
  $("noteBook").value=noteFilter.book;
  if (!$("noteBook").value) noteFilter.book="";
  $("noteTerm").value=noteFilter.q;
  $("noteTag").value=noteFilter.tag;
  $("noteKind").value=noteFilter.kind;
  await loadPersonalNotes();
}

function showReview(review) {
  selectedReview=review;
  $("bookReview").hidden=!review;
  $("reviewExcerpt").textContent=review?.body || "";
  $("editReview").textContent=review?.body ? "编辑书评" : "写书评";
}

function bookmarkNote(item) {
  const row=element("div","","noteRow");
  const open=button("",()=>visitBookmark({...item,fromNotes:true},false),"resultButton");
  open.append(element("span",item.title+" · 书签 · "+positionLabel(item.page,item.offset,item.displayPage ?? item.page),"meta"),
    element("span",item.quote));
  if(item.anchor!=="matched"){
    open.disabled=true;
    open.append(element("small",item.anchor==="changed"?"此处正文已变化":"原书暂不可用"));
  }
  row.append(open,button("删除",async()=>{
    if(!window.confirm("删除这条书签？"))return;
    await api("/me/bookmarks/"+item.id,"DELETE");
    await loadPersonalNotes();
  },"quiet"));
  return row;
}

async function loadPersonalNotes(before=null) {
  const request=++libraryRequest,book=noteFilter.book;
  const params=new URLSearchParams(noteFilter);
  if(before)params.set("before",before);
  if(!before)showReview(null);
  const [batch,review]=await Promise.all([api("/me/notebook?"+params),
    !before && book ? api("/books/"+book+"/review") : null]);
  if(request!==libraryRequest || $("noteLibrary").hidden)return;
  const list=$("personalNotes");
  if(!before){
    list.replaceChildren();
    showReview(review);
  }
  list.querySelector(".loadMore")?.remove();
  for(const item of batch.items)list.append(item.kind==="bookmark"?bookmarkNote(item):noteRow(item,true));
  if(!list.childElementCount)list.textContent="当前筛选下没有笔记或书签。";
  if(batch.next)list.append(button("更多笔记",()=>loadPersonalNotes(batch.next),"loadMore"));
}

function editReview() {
  if(!selectedReview)return;
  $("reviewHeading").textContent=$("noteBook").selectedOptions[0].dataset.title+" · 我的书评";
  $("reviewBody").value=selectedReview.body;
  $("reviewError").textContent="";
  $("reloadReview").hidden=true;
  $("reviewDialog").showModal();
}

async function saveReview(){
  if(!selectedReview)return;
  const body=$("reviewBody").value, book=noteFilter.book;
  if(!body.trim() && selectedReview.body && !window.confirm("删除这本书的个人书评？"))return;
  try{
    const saved=await api("/books/"+book+"/review","PUT",{body,revision:selectedReview.revision});
    if(book!==noteFilter.book || !$("reviewDialog").open)return;
    showReview(saved);
    const opt=$("noteBook").selectedOptions[0];
    opt.textContent=opt.dataset.title+(saved.body?" · 有书评":"");
    $("reviewDialog").close();
    notice(saved.body?"书评已保存。":"书评已清除。");
  }catch(error){
    $("reviewError").textContent=error.message;
    $("reloadReview").hidden=error.status!==409;
  }
}

function editNote(item) {
  if (!item) return;
  editingNote = {...item, book:item.book || reading.book.id};
  $("noteHeading").textContent = item.id ? "编辑笔记" : "写笔记";
  $("noteQuote").textContent = item.quote;
  $("noteBody").value = item.note || "";
  $("noteColor").value = item.color || "amber";
  $("noteTags").value = (item.tags || []).join("，");
  $("noteError").textContent = "";
  textTools.styleEditor();
  $("noteEditor").showModal();
}

function matchingSelection(item){
  return reading.annotations.find(n=>n.anchor==="matched" && n.page===item.page &&
    n.offset===item.offset && n.endOffset===item.endOffset && n.quote===item.quote);
}

async function quickHighlight(item){
  const state=reading;
  if(!state || state.page!==item.page)return;
  const existing=matchingSelection(item);
  if(existing)return editNote(existing);
  try{
    await api("/books/"+state.book.id+"/annotations","POST",{...item,note:"",color:"amber",tags:[]});
  }catch(e){
    if(e.status===409 && state===reading)await refreshNotes();
    throw e;
  }
  if(state!==reading || state.page!==item.page)return;
  await refreshNotes();
  notice("已高亮，点标记可写批注。");
}

async function saveNote() {
  const item = editingNote;
  const style = {note:$("noteBody").value, color:$("noteColor").value,
    tags:$("noteTags").value.split(/[,，]/u).map(t => t.trim()).filter(Boolean)};
  try {
    if (item.id) await api("/me/annotations/" + item.id, "PUT", {...style,revision:item.revision});
    else await api("/books/" + item.book + "/annotations", "POST", {
      ...style,page:item.page,offset:item.offset,endOffset:item.endOffset,quote:item.quote});
  } catch (e) {
    $("noteError").textContent = e.message;
    if (e.status === 409 || e.status === 404) await refreshNotes();
    return;
  }
  $("noteEditor").close();
  await refreshNotes();
  notice("笔记已保存。");
}

function freeExport() {
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = null;
  exportData = null;
  $("downloadNotes").removeAttribute("href");
  $("exportText").value = "";
  $("exportStatus").textContent = "";
}

function renderExport() {
  const kind = $("exportKind").value;
  const plain = s => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replace(/[\\`*_\[\]#!|]/g, char => "\\" + char);
  const quote = s => plain(s).split(/\r?\n/).map(line => "> " + line).join("\n");
  const books=new Map(exportData.books.map(b=>[b.id,{...b,notes:[],latest:b.review?.updatedAt||0}]));
  for(const i of exportData.items){
    const book=books.get(i.book);
    book.notes.push(i);
    book.latest=Math.max(book.latest,i.updatedAt);
  }
  const lines=["# 阅读笔记"];
  const date=t=>new Date(t*1000).toLocaleDateString("sv-SE");
  for(const book of [...books.values()].sort((a,b)=>b.latest-a.latest || a.title.localeCompare(b.title))){
    if(!book.review && !book.notes.length)continue;
    lines.push("## "+plain(book.title));
    if(book.author)lines.push(plain(book.author));
    if(book.review)lines.push("### 书评",plain(book.review.body));
    const chapters=new Map();
    for(const i of book.notes.sort((a,b)=>a.createdAt-b.createdAt || a.id-b.id)){
      const chapter=i.chapter||"";
      if(!chapters.has(chapter))chapters.set(chapter,[]);
      chapters.get(chapter).push(i);
    }
    for(const [chapter,entries] of chapters){
      if(chapter)lines.push("### "+plain(chapter));
      for(const i of entries){
        lines.push(date(i.createdAt)+" · "+positionLabel(i.page,i.offset,i.displayPage ?? i.page)+" · "+noteColors[i.color],quote(i.quote));
        if(i.note)lines.push(plain(i.note));
        if(i.tags.length)lines.push(i.tags.map(t=>"#"+plain(t)).join("　"));
      }
    }
  }
  const data=kind==="json"?JSON.stringify(exportData,null,2):lines.join("\n\n");
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = URL.createObjectURL(new Blob([data], {type:kind === "json" ? "application/json" : "text/markdown;charset=utf-8"}));
  $("exportText").value = data;
  $("downloadNotes").href = exportUrl;
  $("downloadNotes").download = "Reader-RS-笔记." + kind;
  $("exportStatus").textContent = exportData.items.length+" 条笔记 · "+exportData.books.filter(b=>b.review).length+" 篇书评 · "+(kind==="json"?exportData.bookmarks.length+" 条书签":"书签位置可选择 JSON 导出");
}

function clearPrivateNotes() {
  libraryRequest++;
  noteFilter={q:"",book:"",tag:"",kind:""};
  showReview(null);
  $("noteBook").replaceChildren();
  $("reviewBody").value=$("noteTag").value=$("reviewHeading").textContent=$("reviewError").textContent="";
  editingNote = null;
  for (const id of ["noteEditor","noteExport","reviewDialog"]) if ($(id).open) $(id).close();
  freeExport();
  $("personalNotes").replaceChildren();
  $("pageNoteList").replaceChildren();
  $("noteQuote").textContent = $("noteBody").value = $("noteTags").value = $("noteTerm").value = "";
}

function initNotes() {
  $("showNotes").onclick = () => action(openNoteLibrary);
  $("notesBack").onclick = () => action(() => loadCollection("shelf"));
  textTools.bindSelection(rememberSelection,item=>action(()=>quickHighlight(item)));
  $("newNote").onclick=()=>{
    const item=reading?.noteSelection;
    if(item)editNote(matchingSelection(item) || item);
  };
  $("noteForm").onsubmit = e => {e.preventDefault(); action(saveNote);};
  $("cancelNote").onclick = () => $("noteEditor").close();
  function applyFilters(){
    noteFilter={q:$("noteTerm").value.trim(),tag:$("noteTag").value.trim(),kind:$("noteKind").value,book:$("noteBook").value};
    return loadPersonalNotes();
  }
  $("noteFilter").onsubmit=e=>{e.preventDefault();action(applyFilters);};
  for(const id of ["noteKind","noteBook"])$(id).onchange=()=>action(applyFilters);
  $("editReview").onclick=editReview;
  $("reviewForm").onsubmit=e=>{e.preventDefault();action(saveReview);};
  $("cancelReview").onclick=()=>$("reviewDialog").close();
  $("reloadReview").onclick=()=>action(async()=>{
    if(!window.confirm("用服务器上的最新书评替换编辑框内的草稿？"))return;
    const review=await api("/books/"+noteFilter.book+"/review");
    showReview(review);
    $("reviewBody").value=review.body;
    $("reviewError").textContent="";
    $("reloadReview").hidden=true;
  });
  $("exportNotes").onclick = () => action(async () => {
    exportData = await api("/me/notebook/export?" + new URLSearchParams(noteFilter));
    renderExport(); $("noteExport").showModal();
  });
  $("exportKind").onchange = renderExport;
  $("closeExport").onclick = () => $("noteExport").close();
  $("noteExport").onclose = freeExport;
  $("copyNotes").onclick = async () => {
    const field = $("exportText");
    field.focus(); field.select();
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(field.value);
      else if (!document.execCommand("copy")) throw Error();
      $("exportStatus").textContent = "已复制导出内容。";
    } catch { $("exportStatus").textContent = "已选中内容，可使用系统复制。"; }
  };
}
