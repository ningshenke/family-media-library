"use strict";

const noteColors = {amber:"琥珀黄", green:"草绿", blue:"浅蓝", pink:"粉红"};
let editingNote, exportData, exportUrl, libraryRequest = 0;

async function pageAnnotations(book, page, signal) {
  const params = new URLSearchParams({book, page});
  const items = [];
  let batch;
  do {
    batch = await api("/me/annotations?" + params,"GET",undefined,signal);
    items.push(...batch.items);
    if (batch.next) params.set("before", batch.next);
  } while (batch.next);
  return items;
}

async function readAnnotatedPage(state, page, signal) {
  if(comicFormat(state.book.format)){
    const account=token;
    const response=await fetch(root+"/books/"+state.book.id+"/comic/"+page,{headers:{Authorization:"Bearer "+account},cache:"no-store"});
    if(!response.ok)throw Error((await response.json().catch(()=>({}))).error?.message || "无法读取漫画图页");
    const picture=await comicPicture(await response.blob());
    if(token!==account)throw Error("当前账号已切换。");
    return {page,text:"",annotations:[],picture};
  }
  const result = state.page === page && typeof state.text === "string" ? {page, text:state.text}
    : await api("/books/" + state.book.id + "/pages/" + page, "GET", undefined, signal);
  result.annotations = await pageAnnotations(state.book.id, page);
  return result;
}

function onlineMark(item,text) {
  const span=element("span",text,"ink ink-"+item.color);
  textTools.linkNote(span,()=>editNote(item));
  return span;
}

function paintNotes(article) {
  paintTextNotes(article,reading.text,reading.projection,
    reading.annotations.filter(item=>item.anchor==="matched"),onlineMark,reading.page);
}

function noteRow(item) {
  const row = element("div", "", "noteRow");
  const location = positionLabel(item.page,item.offset,item.displayPage ?? item.page);
  const open = button("", () => turn(item.page,item.offset,item), "resultButton");
  open.append(element("span",location + " · " + noteColors[item.color], "meta"),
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
      await refreshNotes(item);
      notice("笔记已删除。");
    }, "quiet"));
  row.append(open,actions);
  return row;
}

function showPageNotes() {
  const list = $("pageNoteList");
  list.replaceChildren(...reading.annotations.map(item => noteRow(item)));
  if (!list.childElementCount) list.textContent = "还没有笔记。选中一段正文即可添加。";
}

async function refreshNotes(item) {
  if (editionView) await paintEditionNotes(editionView);
  if (!reading) return refreshNotebook();
  return refreshNotePages(item,reading.page,refreshCurrentNotes);
}

async function refreshCurrentNotes() {
  const state = reading, page = state.page;
  const entries = await pageAnnotations(state.book.id,page);
  if (state !== reading || page !== state.page) return;
  state.annotations = entries;
  showPageNotes();
  const {result,offset,target} = state.passage;
  renderPassage(result,offset,target,false);
}

function showReview(review) {
  selectedReview=review;
  $("bookReview").hidden=!review;
  $("reviewExcerpt").textContent=review?.body || "";
  $("editReview").textContent=review?.body ? "编辑书评" : "写书评";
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

function matchingSelection(item,notes=reading.annotations){
  return notes.find(n=>n.anchor==="matched" && n.page===item.page &&
    n.offset===item.offset && n.endOffset===item.endOffset && n.quote===item.quote);
}

async function markSelection(item,highlight){
  const state=reading;
  if(!state)return;
  const part=state.page===item.page ? null : bookNavigator.previewPage(item.page);
  if(state.page!==item.page && !part)return;
  if(part && !part.notes){
    await bookNavigator.refreshPreview(item.page);
    if(state!==reading || part!==bookNavigator.previewPage(item.page) || !part.notes)return;
  }
  const existing=matchingSelection(item,part?.notes);
  if(existing || !highlight)return editNote(existing || item);
  try{
    await api("/books/"+state.book.id+"/annotations","POST",{...item,note:"",color:"amber",tags:[]});
  }catch(e){
    if(e.status===409 && state===reading)await refreshNotes(item);
    throw e;
  }
  if(state!==reading)return;
  await refreshNotes(item);
  notice("已高亮，点标记可写批注。");
}

async function saveNote() {
  const item = editingNote;
  const style = {note:$("noteBody").value, color:$("noteColor").value,
    tags:$("noteTags").value.split(/[,，]/u).map(t => t.trim()).filter(Boolean)};
  try {
    if (item.id) await api("/me/annotations/" + item.id, "PUT", {...style,revision:item.revision});
    else await api("/books/" + item.book + "/annotations", "POST", {
      ...style,page:item.page,offset:item.offset,endOffset:item.endOffset,quote:item.quote,parts:item.parts});
  } catch (e) {
    $("noteError").textContent = e.message;
    if (e.status === 409 || e.status === 404) await refreshNotes(item);
    return;
  }
  $("noteEditor").close();
  await refreshNotes(item);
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
  resetNotebook();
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
  initNotebook();
  textTools.bindSelection({
    capture:rememberSelection,
    highlight:item=>action(()=>markSelection(item,true)),
    write:item=>action(()=>markSelection(item,false)),
    bookmark:item=>action(()=>saveTextBookmark(item)),
    notes:async(page,signal)=>(await pageAnnotations(reading.book.id,page,signal))
      .filter(note=>note.anchor==="matched"),
    marker:onlineMark
  });
  $("newNote").onclick=()=>{
    const item=reading?.noteSelection;
    if(item)editNote(matchingSelection(item) || item);
  };
  $("noteForm").onsubmit = e => {e.preventDefault(); action(saveNote);};
  $("cancelNote").onclick = () => $("noteEditor").close();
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
    const account=user,ticket=libraryRequest;
    let data;
    try{data=await api("/me/notebook/export?"+noteParams());}
    catch(error){
      if(error.status===409 && user===account && ticket===libraryRequest && !$("noteLibrary").hidden)
        await openNoteLibrary();
      throw error;
    }
    if(user!==account || ticket!==libraryRequest || $("noteLibrary").hidden)return;
    exportData=data;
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
