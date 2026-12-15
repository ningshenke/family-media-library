"use strict";

// The entry point chooses a scope. Reader Back restores the same query and
// loaded pages, even when a bookmark and a highlight share a numeric ID.
const emptyNoteFilter=()=>({q:"",tag:"",kind:"",book:""});
let noteFilter=emptyNoteFilter(), selectedReview=null;
let noteOrigin="shelf", notePages=1, noteAnchor=null, nextNotes=null;
const noteSidebar=matchMedia("(min-width:1101px) and (min-height:540px)");
const noteLabels={bookmark:"书签",highlight:"高亮",note:"批注"};
const noteKey=item=>(item.kind==="bookmark"?"b":"n")+item.id;

function showNoteFields(open){
  $("noteFields").hidden=!open && !noteSidebar.matches;
  $("noteScope").setAttribute("aria-expanded",String(open));
}
function resetNotebook(){
  noteFilter=emptyNoteFilter();
  noteOrigin="shelf";
  noteAnchor=nextNotes=null;
  notePages=1;
  $("noteCriteria").replaceChildren();
  $("noteCount").textContent="";
  $("noteFiles").open=false;
  showNoteFields(false);
}
function renderNoteScope(){
  const {q,kind,book,tag}=noteFilter;
  $("noteBook").value=book;
  $("noteTag").value=tag;
  $("noteTerm").value=q;
  $("noteTag").parentElement.hidden=kind==="bookmark";
  $("noteTerm").placeholder=kind==="bookmark"?"搜书名或摘录":"搜书名、摘录、批注";
  for(const btn of $("noteKind").children)btn.setAttribute("aria-pressed",String(btn.dataset.kind===kind));
  highlightView(kind==="bookmark"?"bookmarkLibrary":"noteLibrary");
  const criteria=$("noteCriteria");
  criteria.replaceChildren();
  function chip(field,title){
    const clear=button("",()=>applyNoteScope({...noteFilter,[field]:""}));
    clear.type="button";
    clear.title="移除筛选 · "+title;
    clear.setAttribute("aria-label",clear.title);
    clear.append(element("span",title),room.icon("close"));
    criteria.append(clear);
  }
  if(book)chip("book",$("noteBook").selectedOptions[0]?.dataset.title || "此书");
  if(tag)chip("tag","#"+tag);
  if(q)chip("q","“"+q+"”");
  criteria.hidden=!criteria.childElementCount;
}
async function openNoteLibrary(scope){
  const fresh=!!scope;
  if(fresh){
    noteOrigin=document.body.dataset.panel==="collection"?collection:"shelf";
    noteFilter={...emptyNoteFilter(),...scope};
    noteAnchor=null;
    notePages=1;
    showNoteFields(false);
  }
  const account=user,request=++libraryRequest;
  reading=null;
  panel("noteLibrary");
  const back=noteOrigin==="library"?"返回书库":"返回书架";
  $("notesBack").setAttribute("aria-label",back);
  $("notesBack").title=back;
  $("notebookTitle").focus({preventScroll:true});
  $("personalNotes").replaceChildren();
  $("noteCount").textContent="正在读取…";
  $("nextNotes").hidden=true;
  showReview(null);
  $("noteFilter").inert=true;
  $("noteFiles").inert=true;
  $("noteKind").inert=true;
  try{
    const books=await api("/me/notebook/books");
    if(user!==account || request!==libraryRequest || $("noteLibrary").hidden)return;
    const options=[new Option("全部书籍","")];
    for(const book of books){
      const option=new Option(book.title+(book.hasReview?" · 有书评":""),book.id);
      option.dataset.title=book.title;
      options.push(option);
    }
    $("noteBook").replaceChildren(...options);
    if(noteFilter.book && !books.some(b=>b.id===noteFilter.book)){
      // A removed or revoked book must not silently widen a search/export.
      $("noteBook").add(new Option("原书暂不可用",noteFilter.book));
    }
    renderNoteScope();
    $("noteFilter").inert=false;
    $("noteKind").inert=false;
  }catch(error){
    if(user===account && request===libraryRequest)failedNotes(()=>openNoteLibrary());
    throw error;
  }
  await refreshNotebook(!fresh);
}

function markQuery(host,value){
  const q=noteFilter.q;
  if(!q){host.textContent=value;return;}
  // Match the server's ASCII case folding without changing original offsets.
  const fold=s=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
  const text=fold(value),needle=fold(q);
  let at=0,start;
  while((start=text.indexOf(needle,at))!==-1){
    host.append(value.slice(at,start),element("mark",value.slice(start,start+q.length)));
    at=start+q.length;
  }
  host.append(value.slice(at));
}
function notebookEntry(item){
  const row=element("article","","entry");
  row.dataset.key=noteKey(item);
  row.dataset.kind=item.kind;
  const head=element("div","","entryHead");
  const label=noteLabels[item.kind];
  const badge=element("span",label,"entryKind");
  badge.prepend(room.icon(item.kind==="bookmark"?"bookmark":item.kind==="note"?"note":"highlight"));
  const scope=button("",()=>applyNoteScope({...noteFilter,book:item.book}),"entryBook");
  scope.title="查看《"+item.title+"》的笔记";
  markQuery(scope,item.title);
  const menu=element("details","","flyout entryMenu");
  menu.ontoggle=()=>{
    if(menu.open)menu.toggleAttribute("data-above",menu.getBoundingClientRect().bottom>innerHeight-230);
  };
  const summary=element("summary","");
  summary.setAttribute("aria-label",label+"操作 · "+item.title);
  summary.append(room.icon("dots"));
  const actions=element("div","");
  if(item.kind!=="bookmark")actions.append(button("编辑笔记",()=>editNote(item)));
  actions.append(button("删除"+label,async()=>{
    if(!window.confirm(item.kind==="bookmark"?"删除这条书签？":"删除这条笔记和高亮？"))return;
    const path=item.kind==="bookmark"?"/me/bookmarks/"+item.id:"/me/annotations/"+item.id+"?revision="+item.revision;
    try{await api(path,"DELETE");}
    catch(error){
      if(error.status===404 || error.status===409)await refreshNotebook();
      throw error;
    }
    await refreshNotebook();
    notice(label+"已删除。");
  }));
  menu.append(summary,actions);
  head.append(badge,scope,menu);
  const open=button("",async()=>{
    const book=(await api("/books")).find(b=>b.id===item.book);
    if(!book)throw Error("原书暂不可用。");
    noteAnchor={key:row.dataset.key,top:row.getBoundingClientRect().top};
    try{await openBook(book,{...item,fromNotes:true});}
    catch(error){noteAnchor=null;throw error;}
  },"resultButton");
  const quote=element("span","","entryQuote");
  quote.dataset.color=item.color || "";
  markQuery(quote,item.quote);
  open.append(quote);
  if(item.note){
    const thought=element("span","","entryThought");
    markQuery(thought,item.note);
    open.append(thought);
  }
  const place=element("span","","entryLocation");
  const location=positionLabel(item.page,item.offset,item.displayPage ?? item.page);
  if(item.anchor==="matched"){
    place.textContent=[item.chapter,location].filter(Boolean).join(" · ");
    place.append(room.icon("right"));
  }else{
    open.disabled=true;
    place.textContent=location+" · "+(item.anchor==="changed"?"此处正文已变化":"原书暂不可用");
  }
  open.append(place);
  row.append(head,open);
  if(item.tags.length){
    const tags=element("div","","entryTags");
    for(const tag of item.tags){
      const chip=button("",()=>applyNoteScope({...noteFilter,tag}));
      markQuery(chip,"#"+tag);
      tags.append(chip);
    }
    row.append(tags);
  }
  return row;
}

function failedNotes(retry){
  $("noteCount").textContent="笔记暂时无法读取。";
  $("personalNotes").replaceChildren(button("重新读取",retry));
}
async function refreshNotebook(restore=false,more=false){
  const request=++libraryRequest,account=user,book=noteFilter.book;
  const current=()=>user===account && request===libraryRequest && !$("noteLibrary").hidden;
  const list=$("personalNotes");
  const anchor=restore && noteAnchor;
  const params=new URLSearchParams(noteFilter);
  const getBatch=cursor=>{
    if(cursor)params.set("before",cursor);
    return api("/me/notebook?"+params);
  };
  if(!more){
    $("noteFiles").inert=true;
    $("nextNotes").hidden=true;
    $("noteCount").textContent="正在读取…";
    if(!restore)list.replaceChildren();
    showReview(null);
  }
  try{
    const [batch,review]=await Promise.all([getBatch(more?nextNotes:null),
      !more && book && $("noteBook").selectedOptions[0]?.dataset.title!=null ? api("/books/"+book+"/review") : null]);
    if(!current())return;
    const items=batch.items;
    let cursor=batch.next, pages=more?notePages+1:1;
    while(restore && cursor && pages<notePages){
      const next=await getBatch(cursor);
      if(!current())return;
      items.push(...next.items);
      cursor=next.next;
      pages++;
    }
    if(!more){
      list.replaceChildren();
      showReview(review);
    }
    const seen=new Set(Array.from(list.children,row=>row.dataset.key));
    let first;
    for(const item of items){
      if(seen.has(noteKey(item)))continue;
      const row=notebookEntry(item);
      list.append(row);
      first??=row;
    }
    notePages=pages;
    nextNotes=cursor;
    $("nextNotes").hidden=!cursor;
    $("noteFiles").inert=false;
    const count=list.childElementCount;
    $("noteCount").textContent=count?(cursor?"已显示 ":"共 ")+count+" 条":"";
    if(!count){
      const empty=element("div","","emptyNotes");
      const filtered=Object.values(noteFilter).some(Boolean);
      empty.append(room.icon("bookmark"),element("strong",filtered?"没有符合条件的记录":"还没有阅读笔记"));
      if(filtered)empty.append(button("查看全部笔记",()=>applyNoteScope(emptyNoteFilter())));
      else empty.append(element("p","阅读时选中文字添加高亮或批注，也可以在「工具」中添加书签。"));
      list.append(empty);
    }
    if(more)first?.querySelector(".entryBook").focus();
    if(anchor){
      const row=Array.from(list.children).find(node=>node.dataset.key===anchor.key);
      if(row){
        const open=row.querySelector(".resultButton");
        (open.disabled?row.querySelector(".entryBook"):open).focus({preventScroll:true});
        window.scrollBy(0,row.getBoundingClientRect().top-Math.max(0,Math.min(anchor.top,innerHeight/2)));
      }else notice("原记录已变动，已刷新当前筛选结果。");
      noteAnchor=null;
    }
  }catch(error){
    if(current() && !more)failedNotes(()=>refreshNotebook(restore));
    throw error;
  }
}
async function applyNoteScope(scope){
  noteFilter=scope;
  if(scope.kind==="bookmark")noteFilter.tag="";
  noteAnchor=null;
  notePages=1;
  renderNoteScope();
  showNoteFields(false);
  if(scrollY>0)window.scrollTo(0,0);
  await refreshNotebook();
}
function initNotebook(){
  noteSidebar.addEventListener("change",()=>showNoteFields(false));
  $("showNotes").onclick=()=>action(()=>openNoteLibrary({}));
  $("showBookmarks").onclick=()=>action(()=>openNoteLibrary({kind:"bookmark"}));
  $("notesBack").onclick=()=>action(()=>loadCollection(noteOrigin));
  $("noteScope").onclick=()=>{
    const show=$("noteFields").hidden;
    showNoteFields(show);
    if(show)$("noteBook").focus({preventScroll:true});
    else renderNoteScope();
  };
  const apply=(kind=noteFilter.kind)=>applyNoteScope({q:$("noteTerm").value.trim(),
    tag:$("noteTag").value.trim(),kind,book:$("noteBook").value});
  $("noteFilter").onsubmit=e=>{e.preventDefault();action(()=>apply());};
  $("noteBook").onchange=()=>action(()=>apply());
  for(const btn of $("noteKind").children)btn.onclick=()=>action(()=>apply(btn.dataset.kind));
  $("nextNotes").onclick=()=>action(()=>refreshNotebook(false,true));
}
