"use strict";

// All entry points use the original chapter indices. Ranges and order are
// presentation choices and never change the order used by the reader.
const issueBrowser = (() => {
  const size = 24;
  let releaseCover;
  function close() {
    const dialog = $("issueBrowser");
    if (dialog.open) dialog.close();
    releaseCover?.();
    releaseCover = null;
    dialog.replaceChildren();
  }

  function description(book,page) {
    if (book.shelf?.mark==="finished" || book.shelf?.effective==="finished") return "已读";
    if (page!=null) return page>0 && page===book.pages-1 ? "到末页" : "第 "+(page+1)+" 页";
    if (book.shelf?.mark==="reading") return "在读";
    if (book.shelf?.mark==="want") return "想读";
    return "";
  }

  function show({group,index,subset=group.chapters,page,select}) {
    close();
    const dialog = $("issueBrowser");
    const inReader = page!==undefined;
    const chapters = group.chapters;
    const current = chapters[index];
    const at = inReader ? page : current.book.page;
    const title = group.folder.split("/").at(-1);
    const numbered = chapters.filter(c=>c.number!==null);
    const cover = chapters.find(c=>c.number===null);
    const continuing = element("input","");
    continuing.type = "checkbox";
    const open = i => {
      close();
      return select(i,continuing.checked);
    };
    const top = element("div","","issueHero");
    const info = element("div","","issueInfo");
    const heading = element("h2",title);
    heading.id="issueTitle";
    const count = numbered.length+" 话 · "+numbered.reduce((sum,c)=>sum+c.book.pages,0)+" 页";
    const where = at==null ? current.label : current.label+" · 第 "+(at+1)+" 页";
    const resume = button(inReader ? "返回阅读" : at==null ? "开始阅读" : "继续阅读",
      ()=>inReader ? close() : open(index),"primary");
    const caption = element("span",where);
    const line = element("div","","issueStart");
    line.append(resume,caption);
    info.append(heading,element("p",count),line);
    const exit = button("",close,"quiet");
    exit.setAttribute("aria-label","关闭选话");
    exit.append(room.icon("close"));
    top.append(info,exit);
    const art = cover ?? current;
    const artAction = cover ? button("",()=>open(cover.index)) : resume;
    releaseCover = bookCovers.mount(top,art.book,title,artAction,Boolean(cover));
    if (cover) top.querySelector(".jacket").setAttribute("aria-label","查看封面");

    const controls = element("div","","issueActions");
    const headingLabel = element("h3","全部章节");
    const all = button("查看全套",()=>{ subset=chapters; arrange(index); },"quiet");
    const locate = button(inReader ? "定位本话" : at==null ? "定位首话" : "定位上次",()=>go(index),"quiet");
    const order = button("正序 ↑",()=>{
      reverse = !reverse;
      order.textContent = reverse ? "倒序 ↓" : "正序 ↑";
      arrange();
    },"quiet");
    order.setAttribute("title","切换正序和倒序");
    controls.append(headingLabel,all,locate,order);
    const tabs = element("div","","issueTabs");
    tabs.setAttribute("role","group");
    tabs.setAttribute("aria-label","章节范围");
    const grid = element("div","","issueTiles");
    grid.setAttribute("role","group");
    const bottom = element("form","","issueFind");
    const input = element("input","");
    input.type="text";
    input.inputMode="numeric";
    input.autocomplete="off";
    input.placeholder="输入话数";
    input.setAttribute("aria-label","输入话数");
    input.maxLength=10;
    const find = element("button","查找");
    find.type="submit";
    const message = element("span","");
    message.setAttribute("role","status");
    const mode = element("label","");
    mode.append(continuing,"连续阅读");
    mode.hidden = inReader;
    const save = element("a","下载");
    save.href = "/offline/?series=1&book="+encodeURIComponent(current.book.id);
    save.setAttribute("aria-label","下载漫画分话");
    save.hidden = inReader;
    bottom.append(input,find,message,mode,save);
    bottom.onsubmit = event => {
      event.preventDefault();
      const value = input.value.trim().normalize("NFKC");
      if (!/^\d+$/.test(value)) {
        message.textContent = "请输入数字";
        return;
      }
      const exact = subset.find(c=>c.number===Number(value));
      if (!exact) {
        message.textContent = chapters.some(c=>c.number===Number(value)) ? "不在筛选内" : "无此话";
        return;
      }
      go(exact.index);
    };
    input.oninput = ()=>{message.textContent="";};
    dialog.append(top,controls,tabs,grid,bottom);
    dialog.onclose = ()=>{ if (!dialog.open) close(); };
    dialog.showModal();

    let reverse = false;
    let ranges;
    function arrange(target) {
      const partial = subset.length!==chapters.length;
      all.hidden = !partial;
      headingLabel.textContent = partial ? "筛选结果" : "全部章节";
      ranges = [];
      // The jacket opens the cover. Keep a cover-only result selectable too.
      const items = subset.filter(c=>c!==cover || subset.length===1);
      for (let i=0;i<items.length;i+=size) ranges.push(items.slice(i,i+size));
      if (reverse) ranges.reverse().forEach(range=>range.reverse());
      tabs.hidden = ranges.length<2;
      tabs.replaceChildren(...ranges.map((range,n)=>{
        const first = range[0].number ?? range[0].label;
        const last = range.at(-1).number ?? range.at(-1).label;
        const text = first===last ? String(first) : first+"–"+last;
        return button(text,()=>render(n));
      }));
      if (target===undefined) render(0);
      else go(target);
    }
    function go(target) {
      const n = ranges.findIndex(range=>range.some(c=>c.index===target));
      render(Math.max(0,n),target);
    }
    function render(n,target) {
      message.textContent="";
      for (const [i,tab] of [...tabs.children].entries()) tab.setAttribute("aria-pressed",String(i===n));
      const tab = tabs.children[n];
      tabs.scrollLeft = tab.offsetLeft-(tabs.clientWidth-tab.offsetWidth)/2;
      grid.setAttribute("aria-label",tabs.hidden ? "章节" : "第 "+tab.textContent+" 话");
      grid.replaceChildren(...ranges[n].map(c=>{
        const here = c.index===index && (at!=null || inReader);
        const position = here ? at : c.book.page;
        const state = description(c.book,position);
        const status = here ? (inReader ? "本话" : "上次") : state;
        const tile = button("",()=>open(c.index));
        tile.dataset.index = c.index;
        tile.dataset.number = c.number ?? "";
        const name = c.label.replace(/^第\s*0*(\d+)\s*[話话回]/,"第 $1 话");
        tile.append(element("span",name));
        if (status) tile.append(element("small",status));
        if (here) tile.setAttribute("aria-current","step");
        if (state==="已读") tile.dataset.finished = "true";
        tile.setAttribute("aria-label",[c.label,c.book.pages+" 页",here && status,state || "未读"].filter(Boolean).join("，"));
        return tile;
      }));
      grid.scrollTop=0;
      if (target===undefined) return;
      const selected = grid.querySelector('[data-index="'+target+'"]') ?? top.querySelector(".jacket");
      selected.focus({preventScroll:true});
      if (grid.contains(selected)) grid.scrollTop = selected.offsetTop-(grid.clientHeight-selected.offsetHeight)/2;
    }
    arrange(index);
  }
  return {show,close};
})();
