"use strict";
const comicSeries = (() => {
  let groups = [], byId = new Map();
  const title = group => group.folder.split("/").at(-1);
  function reset() {
    groups = [];
    byId = new Map();
    $("comicIssue").replaceChildren();
    $("comicIssueBar").hidden = true;
  }
  function load(rows, books) {
    reset();
    const catalog = new Map(books.map(book => [book.id, book]));
    for (const row of rows) {
      const chapters = row.chapters.filter(c => catalog.has(c.book)).map(c => ({...c, book:catalog.get(c.book)}));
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
      const recent = narrowed.reduce((a,b) => (b.book.shelf?.lastReadAt ?? -1) > (a.book.shelf?.lastReadAt ?? -1) ? b : a);
      const card = element("div", "", "book seriesVolume");
      const count = chapters.filter(c => c.number !== null).length;
      const pages = chapters.reduce((sum,c) => sum + c.book.pages, 0);
      card.append(element("h2", title(group), "bookTitle"),
        element("p", "漫画合集 · "+count+" 话 · "+pages+" 页", "meta"));
      if (recent.book.page != null) card.append(element("p", "读到"+recent.label+" · 第 "+(recent.book.page+1)+" 页","meta"));
      const select = element("select","");
      const label = element("label","","issuePicker");
      label.append(element("span","选话","visuallyHidden"));
      for (const c of narrowed) select.add(new Option(c.label+" · "+c.book.pages+" 页",chapters.indexOf(c)));
      select.value = String(chapters.indexOf(recent));
      label.append(select);
      const foot = element("div","","bookFoot");
      const read = button(recent.book.page == null ? "阅读" : "继续阅读",()=>open(group,Number(select.value)),"primary");
      select.onchange = () => {read.textContent = chapters[Number(select.value)].book.page == null ? "阅读" : "继续阅读";};
      foot.append(read);
      foot.append(button("连续阅读", () => {
        const index = Number(select.value);
        return comicStrip.open(chapters[index].book, {group, index});
      }));
      const countOutside = outside(group).length;
      if (countOutside && countOutside <= 500) foot.append(button("加入整套到书架", () => addToShelf(group)));
      const details = element("details","","issueList");
      details.append(element("summary","逐话查看和整理"));
      details.ontoggle = () => {
        if (!details.open || details.childElementCount>1) return;
        for (const c of narrowed) {
          const entry=element("div","","bookFoot");
          entry.append(button(c.label,()=>open(group,chapters.indexOf(c))),button(c.book.onShelf?"移出书架":"加入书架",async()=>{
            await api("/books/"+c.book.id+"/shelf","PUT",{on:!c.book.onShelf});
            await loadCollection();
          }));
          if(c.book.metadata)entry.append(button("书籍资料",()=>bookMetadata.open(c.book)));
          if(c.book.onShelf && c.book.shelf)entry.append(personalShelf.control(c.book));
          details.append(entry);
        }
      };
      card.append(label,foot,details);
      grid.append(card);
      const cover = chapters.find(c => c.number === null) || chapters[0];
      bookCovers.mount(card, cover.book, title(group), read, cover.number === null);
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
    for(const [i,c] of issue.group.chapters.entries()) picker.add(new Option(c.label, i));
    picker.value=String(issue.index);
    picker.onchange=()=>action(async()=>{
      const i=Number(picker.value);
      try { await open(issue.group,i); }
      catch(e){picker.value=String(issue.index);throw e;}
    });
  }
  function neighbor(state, step) {
    const issue=state?.issue;
    return issue?.group.chapters[issue.index+step];
  }
  function cross(state, step) {
    const next=neighbor(state,step);
    if(next)return open(state.issue.group,state.issue.index+step,step>0 ? 0 : next.book.pages-1);
  }
  return {reset,load,context,cards,show,neighbor,cross,outside,addToShelf};
})();
