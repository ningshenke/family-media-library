"use strict";

const room = (() => {
  const paths = {
    left: "m15 5-7 7 7 7",
    right: "m9 5 7 7-7 7",
    list: "M4 6h.1M4 12h.1M4 18h.1M9 6h11M9 12h11M9 18h11",
    home: "M3 10l9-7 9 7v10H15v-7H9v7H3Z",
    play: "M8 5v14l11-7Z",
    pause: "M8 5v14M16 5v14",
    previous: "M6 5v14M19 5v14L9 12Z",
    next: "M18 5v14M5 5v14l10-7Z",
    close: "M6 6l12 12M18 6 6 18",
    collapse: "M5 9l7 7 7-7",
    shelf: "M4 4v16M9 4v16M14 5l5 15M2 20h20",
    library: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
    videos: "M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3ZM10 9l5 3-5 3Z",
    music: "M9 17V6l12-3v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0ZM21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Z",
    headset: "M3 13v-1a9 9 0 0 1 18 0v1M3 13h5v7H6q-3 0-3-3Zm18 0h-5v7h2q3 0 3-3Z",
    globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z",
    chart: "M4 4v16h17M9 15V9m5 6V4m5 11v-4",
    settings: "M12 2l3 1 1 3 3 0 2 4-2 2 2 3-2 3-3 0-1 3-3 1-3-1-1-3H5l-2-3 2-3-2-2 2-4h3l1-3ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
    grid: "M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 0h6v6h-6Z",
    search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
    sliders: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
    upload: "M12 16V3m-5 5 5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
    download: "M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
    film: "M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4",
    note: "M16 4H5v16h14v-8M10 14l1-4 8-8 3 3-8 8Z",
    shelfAdd: "M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5ZM9 10h6m-3-3v6",
    swap: "M3 8h17l-4-4m5 12H4l4 4",
    bookmark: "M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5Z",
    key: "M14 12a6 6 0 1 1-3-3L18 2h4v5h-3v3h-3Z",
    refresh: "M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5",
    exit: "M11 4H4v16h7m-1-8h11m-5-5 5 5-5 5",
    dots: "M5 12h.1m6.9 0h.1m6.9 0h.1",
    folder: "M2 7V5a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Zm0 2h20",
    order: "M7 4v16m-4-4 4 4 4-4M12 5h9m-9 5h6m-4 5h2",
    plus: "M12 5v14M5 12h14",
    up: "M12 20V4m-7 7 7-7 7 7",
    down: "M12 4v16m-7-7 7 7 7-7",
    addSong: "M3 6h16M3 11h10M3 16h6m4 1h8m-4-4v8",
    locate: "M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 2v4m0 12v4M2 12h4m12 0h4m-11-2v4l3-2Z",
    rewind15: "M6 6a9 9 0 1 1-3 7M6 1v5h5",
    heart: "M12 21 3 12a5.7 5.7 0 0 1 8-8l1 1 1-1a5.7 5.7 0 0 1 8 8Z",
    minus: "M5 12h14",
    check: "m5 12 4 4L19 6",
    focus: "M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5",
  };
  const ns = "http://www.w3.org/2000/svg";
  function icon(name) {
    const svg = document.createElementNS(ns,"svg");
    const path = document.createElementNS(ns,"path");
    svg.setAttribute("aria-hidden","true");
    svg.setAttribute("viewBox","0 0 24 24");
    path.setAttribute("d",paths[name]);
    svg.append(path);
    return svg;
  }
  for (const node of document.querySelectorAll("[data-icon]")) {
    node.prepend(icon(node.dataset.icon));
  }

  function more(open) {
    $("moreViews").setAttribute("aria-expanded", String(open));
  }
  function tools(open) {
    if(textTools.active()){textTools.toggle(open);return;}
    if(open && $("reader").classList.contains("comicPage"))$("readingOptions").scrollTop=0;
    $("toggleTools").setAttribute("aria-expanded", String(open));
    $("readingOptions").hidden = !open;
  }
  function dismiss(except) {
    for (const menu of document.querySelectorAll(".flyout[open]")) {
      if (menu !== except) menu.open = false;
    }
  }
  function panel(name) {
    const browsing = name !== "account" && name !== "reader" && name !== "watch";
    if (document.body.dataset.panel !== name) window.scrollTo(0,0);
    document.body.dataset.panel = name;
    $("rail").hidden = $("roomBar").hidden = !browsing;
    const account = user?.name || "";
    $("owner").textContent = account;
    $("avatar").textContent = Array.from(account)[0]?.toUpperCase() || "";
    dismiss();
    more(false);
    tools(false);
  }
  function init() {
    $("speechTools").addEventListener("toggle", () => {
      if ($("speechTools").open) tools(true);
    });
    $("moreViews").onclick = () => more($("moreViews").getAttribute("aria-expanded") !== "true");
    $("toggleTools").onclick = () => tools($("toggleTools").getAttribute("aria-expanded")!=="true");
    $("closeUploader").onclick = () => {
      placeUploader(false);
      $("bookUploadEntry").focus();
    };
    document.addEventListener("click", event => {
      const target = event.target;
      if (!target.closest("#moreViews,#extraViews")) more(false);
      const menu = target.closest(".flyout");
      dismiss(target.closest("a,button") && menu !== $("shelfOptions") ? null : menu);
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]") || document.documentElement.dataset.readingFocus) return;
      const menu = document.querySelector(".flyout[open]");
      if (menu) {
        dismiss();
        menu.querySelector("summary").focus();
      } else if ($("moreViews").getAttribute("aria-expanded") === "true") {
        more(false);
        $("moreViews").focus();
      } else if (!$("readingOptions").hidden) {
        tools(false);
        $("toggleTools").focus();
      }
    });
  }
  // The home dialog has the same lifetime as the signed-in collection.
  // Opening it or choosing a range does not change progress or membership.
  function readingMenu(title,caption){
    const menu=$("readingMenu");
    const head=element("div","","readingMenuHead");
    const name=element("h2",title);
    name.id="readingMenuTitle";
    const close=button("",()=>menu.close(),"quiet");
    close.setAttribute("aria-label","关闭");
    close.append(icon("close"));
    head.append(name,close);
    menu.replaceChildren(head,element("p",caption));
    menu.onclose=()=>{if(!menu.open)menu.replaceChildren();};
    return menu;
  }

  function jumpIssue(group,numbered,index){
    const title=group.folder.split("/").at(-1);
    const menu=readingMenu("跳到指定话",title+" · 共 "+numbered.length+" 话");
    const form=element("form","","jumpIssue");
    const input=element("input","");
    input.type="text";
    input.inputMode="numeric";
    input.autocomplete="off";
    input.autofocus=true;
    input.maxLength=18;
    input.placeholder="输入话号";
    input.setAttribute("aria-label","话号");
    const submit=element("button","打开","primary");
    submit.type="submit";
    form.append(input,submit);
    const message=element("p","");
    message.setAttribute("role","status");
    const list=element("div","","issueMatches");
    const open=chapter=>{
      menu.close();
      return openBook(chapter.book,{issue:{group,index:chapter.index}});
    };
    const offer=(c,rank)=>{
      const book=c.book;
      const item=button("",()=>open(c));
      const number=rank ? "第 "+c.number+" 话 · "+rank : "第 "+c.number+" 话";
      const name=c.label===book.title ? c.label : c.label+" · "+book.title;
      const place=book.page==null?"未读":"第 "+((book.displayPage??book.page)+1)+" 页";
      item.append(element("strong",number),element("span",name),
        element("small",[book.format.toUpperCase(),book.pages+" 页",c.index===index && book.page!=null?"上次阅读":place].join(" · ")));
      list.append(item);
    };
    function clear(){
      list.replaceChildren();
      message.textContent="";
    }
    input.oninput=clear;
    form.onsubmit=event=>{
      event.preventDefault();
      clear();
      const n=comicIssueNumber(input.value);
      if(!Number.isSafeInteger(n)){
        message.textContent="请输入数字话号，例如 38。";
        input.focus();
        return;
      }
      const matches=numbered.filter(c=>c.number===n);
      if(matches.length===1)return action(()=>open(matches[0]));
      if(matches.length) {
        message.textContent="第 "+n+" 话有 "+matches.length+" 份，请选择要打开的文件。";
        matches.forEach((c,i)=>offer(c,i+1));
      } else {
        message.textContent="没有第 "+n+" 话，可以打开相邻话。";
        const before=[...numbered].reverse().find(c=>c.number<n);
        const after=numbered.find(c=>c.number>n);
        for(const num of [before?.number,after?.number]){
          if(num==null)continue;
          const nearby=numbered.filter(c=>c.number===num);
          nearby.forEach((c,i)=>offer(c,nearby.length>1?i+1:null));
        }
      }
      list.querySelector("button")?.focus();
    };
    menu.append(form,message,list);
    menu.showModal();
    input.focus();
  }

  function shelfChoices(group,current,first,menu){
    const choices=element("div","","seriesSave");
    const remaining=group.chapters.filter(c=>!c.book.onShelf);
    const close=()=>menu?.close();
    const whole=button(remaining.length===group.chapters.length?"整套入架":"补齐整套",()=>{
      close();
      return comicSeries.addToShelf(group);
    },"primary");
    whole.prepend(icon("shelfAdd"));
    const one=button(current.book.onShelf?"本话已在架":current.number===null?"只收封面":first?"收藏第 "+current.number+" 话":"只收本话",()=>{
      close();
      return bookGallery.batch([current.book.id],"add");
    });
    one.disabled=current.book.onShelf;
    const pick=button("挑选分话",()=>{
      close();
      shelfSelection.issues(group.folder.split("/").at(-1),remaining,current);
    });
    pick.setAttribute("aria-haspopup","dialog");
    choices.append(whole,one,pick);
    return choices;
  }

  function saveSeries(group,current){
    const left=group.chapters.filter(c=>!c.book.onShelf && c.number!=null).length;
    const caption=group.folder.split("/").at(-1)+" · "+(left?"还有 "+left+" 话未入架":"仅封面未入架");
    const menu=readingMenu("加入我的书架",caption);
    menu.append(shelfChoices(group,current,false,menu));
    menu.showModal();
  }
  function jumpControl(group,numbered,index){
    const jump=button("跳话",()=>jumpIssue(group,numbered,index),"jumpToIssue");
    jump.setAttribute("aria-haspopup","dialog");
    return jump;
  }
  function issuePages(host,group,numbered,index,all) {
    // Keep the actual chapter index. Numbers may be duplicated or missing.
    const size=8;
    const current=numbered.findIndex(c=>c.index===index);
    // Mark both copies even if a repeated number straddles the page break.
    const ranks=new Map(),first=new Map();
    for(const c of numbered){
      const previous=first.get(c.number);
      if(!previous)first.set(c.number,{chapter:c,count:1});
      else{
        ranks.set(previous.chapter,1);
        ranks.set(c,++previous.count);
      }
    }
    const start=Math.max(0,Math.floor(current/size));
    let page=start;
    const bar=element("div","","issuePageBar");
    const heading=element("h2","选话");
    const locate=button("回到本话",()=>{page=start;render();row.querySelector("[aria-current]")?.focus();});
    locate.className="returnIssue";
    const row=element("div","","issuePageList");
    const change=(step,name,key)=>{
      const control=button("",()=>{page+=step;render();});
      control.setAttribute("aria-label",name);
      control.title=name;
      control.append(icon(key));
      return control;
    };
    const prev=change(-1,"上一组选话","left"), next=change(1,"下一组选话","right");
    function render(){
      prev.disabled=page===0;
      next.disabled=(page+1)*size>=numbered.length;
      locate.hidden=page===start || current<0;
      row.replaceChildren();
      for(const c of numbered.slice(page*size,(page+1)*size)){
        const rank=ranks.get(c);
        const b=c.book;
        const open=button("",()=>openBook(b,{issue:{group,index:c.index}}));
        const state=comicReadingState(b.shelf,b.page);
        const label=state==="finished" ? "已读" : b.page!=null ? "第 "+((b.displayPage??b.page)+1)+" 页" :
          state==="reading" ? "在读" : b.onShelf ? "已在架" : "";
        open.dataset.state=state;
        open.title=rank ? c.label+" · "+b.title : c.label;
        open.setAttribute("aria-label",rank ? c.label+"，第 "+rank+" 项，"+b.title : c.label);
        open.append(element("span",c.number+" 话"+(rank?" · "+rank:"")));
        if(label){
          open.append(element("small",label));
          open.setAttribute("aria-description",label);
        }
        if(c.index===index)open.setAttribute("aria-current","step");
        if(b.page!=null && b.pages>0){
          const position=(b.page+(b.imageY||0)/10000)/b.pages;
          open.style.setProperty("--at",Math.max(0,Math.min(100,position*100))+"%");
          open.classList.add("hasPosition");
        }
        row.append(open);
      }
    }
    row.setAttribute("aria-live","polite");
    bar.append(heading,locate,jumpControl(group,numbered,index));
    if(numbered.length>size)bar.append(prev,next);
    bar.append(all);
    host.append(bar,row);
    render();
  }
  function issues({group,index},single) {
    const host = $("homeIssues");
    const chapters = group.chapters;
    const jump = i => openBook(chapters[i].book,{issue:{group,index:i}});
    const all = comicSeries.picker(group,index);
    const row = element("div","","issueShortcuts");
    const numbered=chapters.filter(c=>c.number!==null);
    host.classList.toggle("issuePages",single && numbered.length>4);
    if(host.classList.contains("issuePages")){
      issuePages(host,group,numbered,index,all);
      host.hidden=false;
      return all;
    }
    const at=numbered.findIndex(c=>c.index===index);
    const start=Math.max(0,Math.min(at-1,numbered.length-4));
    for (const chapter of numbered.slice(start,start+4)) {
      const i=chapter.index;
      const go = button(chapter.label,()=>jump(i));
      go.setAttribute("aria-label",chapter.label);
      go.title=chapter.label;
      go.replaceChildren(element("span",chapter.label,"fullIssue"),element("span",chapter.number+"话","shortIssue"));
      if (i===index) go.setAttribute("aria-current","step");
      row.append(go);
    }
    host.append(element("h2","选话"),row);
    if(numbered.length>4){
      host.append(jumpControl(group,numbered,index));
      requestAnimationFrame(()=>{
        const here=row.querySelector("[aria-current]");
        if(here && row.isConnected && row.scrollWidth>row.clientWidth)
          row.scrollLeft=here.offsetLeft-row.offsetLeft-(row.clientWidth-here.offsetWidth)/2;
      });
    }
    host.append(all);
    host.hidden = false;
    return all;
  }
  function recent(books, selected, first, single) {
    const host = $("lastReading");
    $("homeIssues").hidden = true;
    $("homeIssues").replaceChildren();
    delete host.dataset.book;
    host.hidden = true;
    host.replaceChildren();
    const distinct=new Map();
    const updated=book=>book.shelf?.lastReadAt??0;
    for(const book of books) {
      if(book.page==null || book.shelf?.mark==="finished")continue;
      const key=comicSeries.context(book)?.group || book.id;
      if(!distinct.has(key) || updated(book)>updated(distinct.get(key)))distinct.set(key,book);
    }
    const recent=[...distinct.values()].sort((a,b)=>updated(b)-updated(a)).slice(0,8);
    if(!recent.length && !first)return;
    const current=Math.max(0,recent.indexOf(selected));
    const last=first?.book ?? recent[current];
    host.dataset.book=last.id;
    const issue = first ? {group:first.group,index:first.recent.index} : comicSeries.context(last);
    const group = issue?.group;
    const cover = group?.chapters.find(c => c.number === null);
    const title = group ? group.folder.split("/").at(-1) : last.title;
    const page = (last.displayPage ?? last.page) + 1;
    const detail = (issue ? group.chapters[issue.index].label + " · " : "") + "第 " + page + " / " + last.pages + " 页";
    host.classList.toggle("readingSeries",!!group);
    const resume = button(first?"开始阅读":"继续阅读", () => openBook(last,{issue}), "primary");
    const inlineShelf=group && !books.some(book=>book.onShelf);
    const add = button(group ? "入架" : "加入书架", async () => {
      if (group) saveSeries(group,group.chapters[issue.index]);
      else {
        await api("/books/" + last.id + "/shelf", "PUT", {on:true});
        await loadCollection();
      }
    });
    const actions = element("div", "", "bookFoot");
    actions.append(resume);
    const alternate=comicSeries.alternate(last,issue);
    if (alternate) actions.append(alternate);
    const count = group ? comicSeries.outside(group).length : (last.onShelf ? 0 : 1);
    if (count && !inlineShelf) {
      if(group)add.setAttribute("aria-haspopup","dialog");
      add.title=group?"选择入架范围":"加入书架";
      add.setAttribute("aria-label",add.title);
      add.classList.add("homeAdd");
      add.replaceChildren(icon("shelfAdd"),element("span",add.textContent));
      actions.append(add);
    }
    const position = element("div","","readingPosition");
    const meter = element("progress","");
    meter.value = last.imageY==null ? (last.shelf?.progress ?? (page-1)/last.pages)
      : (page-1+last.imageY/10000)/last.pages;
    meter.setAttribute("aria-label",issue ? "本话进度" : "全书进度");
    if(!issue && ["txt","epub","kindle"].includes(last.format)){
      const chapter=element("span","","currentChapter");
      chapter.book=last;
      chapter.hidden=true;
      position.append(chapter);
    }
    position.append(element("p",detail));
    if (issue) {
      const overall=comicSeries.location(group,issue.index);
      if (overall.at!=null) {
        meter.value=overall.fraction;
        meter.setAttribute("aria-label","全套位置");
        position.append(element("small","全套第 "+(overall.at+1)+" / "+overall.total+" 页"));
      }
    }
    const top=element("div","","recentHead");
    const caption=first?"漫画合集":"最近阅读";
    host.setAttribute("aria-label",caption);
    const label=element("span",caption);
    label.prepend(icon("bookmark"));
    top.append(label);
    if(recent.length>1) {
      const nav=element("div","","readingSwitch");
      for(const [step,name,key] of [[-1,"上一本","left"],[1,"下一本","right"]]) {
        const dest=recent[(current+step+recent.length)%recent.length];
        const control=button("",()=>{
          drawBooks(dest);
          host.querySelector('[data-direction="'+key+'"]').focus({preventScroll:true});
        });
        control.dataset.direction=key;
        control.title=name+" · "+dest.title;
        control.setAttribute("aria-label",name);
        control.append(icon(key));
        if(step>0)nav.append(element("span",(current+1)+" / "+recent.length));
        nav.append(control);
      }
      top.append(nav);
    }
    const summary=element("div","","homeProgress");
    summary.append(meter,element("span",Math.round(meter.value*100)+"%"));
    if (first) {
      const count=group.chapters.filter(c=>c.number!=null).length;
      position.replaceChildren(element("p","共 "+count+" 话 · 从"+first.recent.label+"开始"));
    } else position.insertBefore(summary,position.querySelector("small"));
    resume.prepend(icon("library"));
    const heading=element("h2",title);
    heading.title=title;
    host.append(top,heading,position,actions);
    const details=issue ? issues(issue,single) : null;
    bookCovers.mount(host,cover?.book || last,title,details || resume,Boolean(cover));
    host.hidden=false;
    if(details){
      const jacket=host.querySelector(".jacket");
      jacket.title="查看漫画详情与选话";
      jacket.setAttribute("aria-haspopup","dialog");
      jacket.setAttribute("aria-label","查看《"+title+"》详情与选话");
    }
    const titleLink=element("button",title,"homeSeriesTitle");
    titleLink.append(icon("right"));
    titleLink.setAttribute("aria-haspopup","dialog");
    titleLink.onclick=()=>details ? details.click() :
      bookGallery.details({book:last,cover:last,title});
    heading.replaceChildren(titleLink);
    return {id:last.id,group,issue,first};
  }
  function empty(grid, query, onShelf, recent) {
    const box=element("div","","empty");
    if (query || onShelf && personalShelf.filtered()) {
      box.classList.add("noWorks");
      box.append(element("p",query ? "没有匹配的书籍。" : "当前筛选条件下没有书。"),
        button("清除筛选",()=>{
          $("search").value="";
          if (onShelf) personalShelf.clearFilters();
          else bookGallery.allKinds();
          drawBooks();
        }));
      if(query && !shelfSelection.active){
        const wider=element("button","搜全库","primary");
        wider.onclick=()=>familySearch.widen();
        box.append(wider);
      }
    } else if (onShelf && library.length) {
      box.classList.add("startShelf");
      const mark=element("div","","shelfMark");
      mark.append(icon("bookmark"));
      const copy=element("div","","shelfCopy");
      const actions=element("div","","firstPicks");
      if (recent?.group) {
        const current=recent.group.chapters[recent.issue.index];
        box.classList.add("seriesShelf");
        box.append(shelfChoices(recent.group,current,recent.first));
        if(homeShelf.multipleBooks())box.append(button("选书入架",shelfSelection.browse,"quiet"));
      } else {
        copy.append(element("h2","挑几本喜欢的书"),element("p","在这里收好想读的书，只有你能看到。"));
        actions.append(button("选书入架",shelfSelection.browse,"primary"));
        box.append(mark,copy,actions);
      }
    } else {
      box.classList.add("emptyShelf");
      box.append(element("h2","书库暂无书籍"));
      if (!$("bookUploadInputs").hidden) {
        box.append(element("p",user.admin ? "上传第一本书，或在管理页扫描书籍目录。" : "上传第一本书，开始阅读。"));
        const upload=element("button","上传书籍","primary");
        upload.onclick=()=>$("bookUploadEntry").click();
        box.append(upload);
      } else {
        box.append(element("p","请管理员上传书籍或扫描书籍目录。"));
      }
    }
    grid.append(box);
  }
  return { init, panel, empty, recent, icon };
})();
