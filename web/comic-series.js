"use strict";
const stripSource = {
  account:()=>token,
  supports:book=>book.format==="pdf" || comicFormat(book.format),
  adjacent:()=>true,
  tail:()=>"已读到最后一页",
  position:(book,signal)=>api("/books/"+book.id,"GET",undefined,signal),
  pdf:doc=>openOnlinePdf(doc),
  async picture(book,page,signal,account){
    const response=await fetch(root+"/books/"+book.id+"/comic/"+page,{
      signal,headers:{Authorization:"Bearer "+account},cache:"no-store"
    });
    if (!response.ok) throw Error("图页不可用，请检查连接或重新扫描书库");
    return response.blob();
  },
  save:(at,detail,keepalive)=>api("/books/"+at.book.id+"/progress","PUT",{
    revision:detail.revision,page:at.page,offset:0,imageY:at.imageY
  },undefined,keepalive),
  opened:(book,detail)=>detail.shelf && api("/books/"+book.id+"/opened","POST",{at:Date.now()}),
  start(){ stopSpeech();closePdf();nowPlaying.inStrip(true); },
  close(){ nowPlaying.inStrip(false);issueBrowser.close(); },
  label:(control,label)=>control.replaceChildren(room.icon("grid"),element("span",label)),
  issues:options=>issueBrowser.show(options),
  async fromPage(){
    await reading.progressWrite;
    await comicStrip.open(reading.book,reading.issue,reading,{page:reading.page,imageY:0});
  },
  paged:(at,s)=>openBook(at.book,{
    issue:s.group ? {group:s.group,index:at.index} : null,page:at.page,
    paged:true,expectedRevision:s.details.get(at.book.id).revision
  }),
  shelf:()=>loadCollection(),
  error:text=>notice(text,true),
  run:fn=>action(fn)
};

const comicSeries = (() => {
  let groups = [], byId = new Map();
  const title = group => group.folder.split("/").at(-1);
  function reset() {
    issueBrowser.close();
    groups = [];
    byId = new Map();
    $("comicIssue").replaceChildren();
    $("comicIssue").onclick = null;
    $("comicIssueBar").hidden = true;
  }
  function load(rows, books) {
    reset();
    const catalog = new Map(books.map(book => [book.id, book]));
    for (const row of rows) {
      const chapters = row.chapters.filter(c => catalog.has(c.book)).map((c,index) => ({...c, index, book:catalog.get(c.book)}));
      if (!chapters.length) continue;
      const group = {folder:row.folder, chapters};
      groups.push(group);
      for (const [index, chapter] of chapters.entries()) {
        const id = chapter.book.id;
        // A duplicate physical copy may belong to more than one series. A
        // direct book link should only select a series when it is unambiguous.
        byId.set(id, byId.has(id) ? null : {group, index});
      }
    }
  }
  function open(group, index, page) {
    const chapter = group.chapters[index];
    return openBook(chapter.book, {issue:{group, index}, page});
  }
  function context(book, target) {
    return target?.issue ?? byId.get(book.id) ?? null;
  }
  function outside(group) {
    return [...new Set(group.chapters.filter(c => !c.book.onShelf).map(c => c.book.id))];
  }
  async function addToShelf(group) {
    await api("/library/browse/shelf","POST",{action:"add",paths:[],bookIds:outside(group)});
    await loadCollection();
  }
  function picker(group,index,subset=group.chapters) {
    const count = subset.filter(c=>c.number!==null).length;
    const label = subset.length === group.chapters.length ? "全部 "+count+" 话" : "选话";
    const trigger = button(label,() => issueBrowser.show({
      group,index,subset,
      select:(i,continuous) => continuous
        ? comicStrip.open(group.chapters[i].book,{group,index:i})
        : open(group,i)
    }),"issuePicker");
    trigger.prepend(room.icon("grid"));
    trigger.setAttribute("aria-haspopup","dialog");
    return trigger;
  }
  function cards(grid, query, view, filtered) {
    const hidden = new Set();
    const matches = new Set(filtered.map(book => book.id));
    for (const group of groups) {
      const chapters = group.chapters;
      const visible = chapters.filter(c => view !== "shelf" || c.book.onShelf);
      if (!visible.length) continue;
      const folderMatch = group.folder.toLocaleLowerCase().includes(query);
      const narrowed = visible.filter(c => matches.has(c.book.id) || (query && folderMatch) ||
        (query && c.label.toLocaleLowerCase().includes(query)));
      if (!narrowed.length) continue;
      if (view === "shelf" && !narrowed.some(c=>matches.has(c.book.id))) continue;
      const start = narrowed.find(c => c.number !== null) ?? narrowed[0];
      const recent = narrowed.reduce((a,b) => (b.book.shelf?.lastReadAt ?? -1) > (a.book.shelf?.lastReadAt ?? -1) ? b : a,start);
      const card = element("div", "", "book seriesVolume");
      const count = chapters.filter(c => c.number !== null).length;
      const pages = chapters.reduce((sum,c) => sum + c.book.pages, 0);
      card.append(element("h2", title(group), "bookTitle"),
        element("p", "漫画合集 · "+count+" 话 · "+pages+" 页", "meta"));
      if (recent.book.page != null) card.append(element("p", "读到"+recent.label+" · 第 "+(recent.book.page+1)+" 页","meta"));
      const choose = picker(group,recent.index,narrowed);
      const foot = element("div","","bookFoot");
      const read = button(recent.book.page == null ? "阅读" : "继续阅读",()=>open(group,recent.index),"primary");
      foot.append(read);
      foot.append(button("连续阅读", () => {
        return comicStrip.open(recent.book, {group, index:recent.index});
      }));
      const countOutside = outside(group).length;
      if (countOutside && countOutside <= 500) foot.append(button("加入整套到书架", () => addToShelf(group)));
      const details = element("details","","issueList");
      details.append(element("summary","逐话查看和整理"));
      details.ontoggle = () => {
        if (!details.open || details.childElementCount>1) return;
        for (const c of narrowed) {
          const entry=element("div","","bookFoot");
          entry.append(button(c.label,()=>open(group,c.index)),button(c.book.onShelf?"移出书架":"加入书架",async()=>{
            await api("/books/"+c.book.id+"/shelf","PUT",{on:!c.book.onShelf});
            await loadCollection();
          }));
          if(c.book.metadata)entry.append(button("书籍资料",()=>bookMetadata.open(c.book)));
          if(c.book.onShelf && c.book.shelf)entry.append(personalShelf.control(c.book));
          details.append(entry);
        }
      };
      card.append(choose,foot,details);
      grid.append(card);
      const cover = chapters.find(c => c.number === null) || chapters[0];
      bookCovers.mount(card, cover.book, title(group), choose, cover.number === null);
      for(const c of narrowed)hidden.add(c.book.id);
    }
    return hidden;
  }
  function show(state) {
    const issue = state.issue, picker = $("comicIssue");
    $("comicIssueBar").hidden = !issue;
    picker.replaceChildren();
    if (!issue) return;
    $("readBook").textContent = title(issue.group)+" · "+issue.group.chapters[issue.index].label;
    picker.append(room.icon("grid"),element("span",issue.group.chapters[issue.index].label));
    picker.value=String(issue.index);
    picker.onclick=()=>action(()=>issueBrowser.show({
      ...issue, page:state.page,
      select:async i=>{
        if (i===issue.index) return;
        await state.progressWrite;
        if (state === reading) await open(issue.group,i);
      }
    }));
  }
  function neighbor(state, step) {
    const issue=state?.issue;
    return issue?.group.chapters[issue.index+step];
  }
  function cross(state, step) {
    const next=neighbor(state,step);
    if(next)return open(state.issue.group,state.issue.index+step,step>0 ? 0 : next.book.pages-1);
  }
  return {reset,load,context,cards,show,neighbor,cross,outside,addToShelf,picker};
})();
