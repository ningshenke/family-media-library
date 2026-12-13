"use strict";

// WebView can be killed before localStorage reaches disk. Restore presentation choices
// from the same origin's strict IndexedDB transactions used for the device login.
function rememberReadingTheme(key,value) {
  localStorage.setItem(key,value);
  readerDeviceSession.writePreference?.(key,value).catch(()=>{});
}
async function restoreReadingTheme(key,apply) {
  const before=localStorage.getItem(key);
  const saved=await readerDeviceSession.readPreference?.(key).catch(()=>null);
  if(saved && localStorage.getItem(key)===before && saved!==before) {
    localStorage.setItem(key,saved);
    apply();
  }
}

function bookNavigation(format, detail) {
  const toc = readingToc(detail);
  const network = format === "network";
  return {count:network ? toc.length : detail.pages, order:network ? toc.map(c => c.page) : null,
    chapters:toc.map(c => [c.page, c.offset || 0]), units:detail.pageUnits || [], network};
}

function mountBookNavigator(host, run, go, saveScroll) {
  host.innerHTML = `<div class="journeyLine"><label>全书进度 <output class="journeyValue"></output>
    <input class="journeyRange" aria-label="全书进度" type="range" min="0" max="100" step="0.1"></label></div>
    <form class="journeyForm"><label>跳转到<select class="journeyMode"><option value="page">页码</option><option value="chapter">章节序号</option><option value="percent">全书百分比</option></select></label>
    <label><span class="journeyUnit">页码</span><input class="journeyNumber" type="number" min="1" step="1" required></label>
    <button>跳转</button><label>阅读主题<select class="journeyTheme"><option value="paper">纸白</option><option value="warm">暖纸</option><option value="green">豆绿</option><option value="night">夜读</option></select></label></form>`;
  const find = name => host.querySelector(".journey"+name);
  const mode=find("Mode"), number=find("Number"), range=find("Range"), value=find("Value"), theme=find("Theme");
  let map=null, prefix=[], position=null, scrollTimer, gestureUntil=0;
  const menu=readingMenu(host,run,go,theme);
  let paperPort=null;
  const strip=document.getElementById("strip");
  function syncPaper(){
    const paper=strip?.open || document.body.dataset.panel==="watch" ? "night" : document.documentElement.dataset.readingTheme;
    try{paperPort?.postMessage(paper || "default");}
    catch{paperPort=null;}
  }
  window.addEventListener("message",event=>{
    if(event.source || event.data!=="family-paper-v1" || !event.ports[0])return;
    paperPort?.close();paperPort=event.ports[0];syncPaper();
  });
  new MutationObserver(syncPaper).observe(document.body,{attributes:true,attributeFilter:["data-panel"]});
  if(strip)new MutationObserver(syncPaper).observe(strip,{attributes:true,attributeFilter:["open"]});
  const gesture=()=>{if(!menu.isOpen())gestureUntil=performance.now()+1600;};
  window.addEventListener("wheel",gesture,{passive:true});
  window.addEventListener("touchmove",gesture,{passive:true});
  window.addEventListener("keydown",event=>{
    if(["PageUp","PageDown","ArrowDown","ArrowUp","Home","End"," "].includes(event.key) && !event.target.closest("input,select,button,textarea"))gesture();
  });
  window.addEventListener("scroll",()=>{
    if(!map || !position || menu.isOpen() || performance.now()>gestureUntil)return;
    clearTimeout(scrollTimer);
    const expected=position;
    scrollTimer=setTimeout(()=>{
      if(position===expected && !document.body.hasAttribute("aria-busy") && !document.querySelector("dialog[open]:not(#readingSheet)"))
        run(checkpoint);
    },220);
  },{passive:true});
  async function checkpoint(){
    if(!map || !position)return;
    const expected=position;
    const article=document.getElementById("text"),rect=article.getBoundingClientRect();
    if(rect.bottom<10 || rect.top>=window.innerHeight || !article.readerProjection)return;
    const [page,old,length]=expected;
    let offset=0;
    if(rect.top < -1){
      const caret=firstReadingLine(article);
      if(!caret)return;
      const span=document.createRange();
      span.selectNodeContents(article);
      span.setEnd(caret.startContainer,caret.startOffset);
      offset=Math.max(0,Math.min(length-1,article.readerProjection.source(Array.from(span.toString()).length)));
    }
    if(old!==offset){
      await saveScroll(page,offset);
      if(position===expected)update(page,offset,length);
    }
  }
  function applyTheme() {
    const saved=localStorage.getItem("reader.text.theme") || "paper";
    theme.value=Array.from(theme.options).some(o=>o.value===saved) ? saved : "paper";
    document.documentElement.dataset.readingTheme=theme.value;
    menu.swatches();
    syncPaper();
  }
  theme.onchange=()=>{rememberReadingTheme("reader.text.theme",theme.value);applyTheme();};
  restoreReadingTheme("reader.text.theme",()=>{if(map)applyTheme();});
  window.addEventListener("storage",e=>{if(e.key==="reader.text.theme" && map) applyTheme();});
  function configure() {
    const percent=mode.value==="percent", chapter=mode.value==="chapter";
    find("Unit").textContent=percent ? "百分比 (%)" : chapter ? "章节序号" : "页码";
    number.min=percent?"0":"1";
    number.max=String(percent ? 100 : chapter ? map?.chapters.length || 0 : map?.count || 0);
    number.step=percent?"any":"1";
    number.value="";
    number.placeholder=percent?"0–100":"1–"+number.max;
  }
  mode.onchange=configure;
  function show(fraction) {
    const percent=Math.max(0,Math.min(100,100*fraction));
    value.textContent=Number(percent.toFixed(1))+"%";
    range.value=String(percent);
    range.setAttribute("aria-valuetext",value.textContent);
  }
  function target(fraction) {
    if (!map?.count) return;
    const n=map.count, at=i=>map.order?.[i] ?? i;
    if (prefix.length) {
      const target=Math.round(Math.max(0,prefix[n]-1)*fraction);
      let lo=0, hi=n-1;
      while(lo<hi){const mid=Math.floor((lo+hi)/2);if(prefix[mid+1]<=target)lo=mid+1;else hi=mid;}
      return {page:at(lo), offset:target-prefix[lo]};
    }
    const scaled=n*fraction, i=Math.min(n-1,Math.floor(scaled));
    return {page:at(i), offset:0, pageFraction:scaled-i};
  }
  function jump(fraction) {
    const at=target(fraction);
    if(at) return go(at.page,at.offset,{pageFraction:at.pageFraction});
  }
  range.oninput=()=>{value.textContent=Number(range.value)+"%";};
  const restore=()=>{if(position) update(...position);};
  range.onchange=()=>{const fraction=Number(range.value)/100;restore();menu.dismiss();run(()=>jump(fraction));};
  host.querySelector("form").onsubmit=e=>{
    e.preventDefault();
    if(!map || !number.reportValidity())return;
    const n=Number(number.value);
    menu.dismiss();
    run(()=>{
      if(mode.value==="percent")return jump(n/100);
      if(mode.value==="chapter")return go(...map.chapters[n-1]);
      return go(map.order?.[n-1] ?? n-1,0);
    });
  };
  function update(page,offset,length) {
    if(!map)return;
    clearTimeout(scrollTimer);gestureUntil=0;
    position=[page,offset,length];
    const fraction=fractionAt(page,offset,length);
    menu.progress(page,offset,fraction,map.partial);
    range.disabled=fraction==null;
    if(range.disabled){value.textContent="当前页不在目录中";return;}
    show(fraction);
  }
  function fractionAt(page,offset,length) {
    if(!map?.count) return null;
    const i=map.order ? map.order.indexOf(page) : page;
    if(i<0 || i>=map.count) return null;
    return prefix.length ? (prefix[i]+offset)/Math.max(1,prefix[map.count]-1) :
      (i+offset/Math.max(1,length-1))/map.count;
  }
  function close(){
    menu.reset();
    clearTimeout(scrollTimer);
    map=null;position=null;host.hidden=true;delete document.documentElement.dataset.readingTheme;
    syncPaper();
  }
  function open(data,toc){
    map=data;prefix=[];position=null;
    if(!map?.count){close();return;}
    if(map.units.length===map.count){
      prefix=[0];for(const length of map.units)prefix.push(prefix[prefix.length-1]+Math.max(1,length));
    }
    mode.querySelector('[value="chapter"]').disabled=!map.chapters.length;
    if(mode.value==="chapter" && !map.chapters.length)mode.value="page";
    host.querySelector(".journeyLine label").firstChild.textContent=map.partial ? "下载范围进度 " : "全书进度 ";
    range.setAttribute("aria-label",map.partial?"下载范围进度":"全书进度");
    mode.querySelector('[value="percent"]').textContent=map.partial?"下载范围百分比":"全书百分比";
    host.hidden=false;configure();applyTheme();menu.mount(toc);
  }
  return {open,update,close,target,fractionAt,checkpoint,heading:menu.heading};
}

// The modal prevents hit testing the page underneath. Locate the first visible
// text run by geometry instead, keeping UTF-16 DOM offsets inside text nodes.
function firstReadingLine(article) {
  const nodes=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  for(let node=nodes.nextNode();node;node=nodes.nextNode()){
    if(!node.length)continue;
    range.selectNodeContents(node);
    if(range.getBoundingClientRect().bottom<=2)continue;
    let start=0,end=node.length;
    while(start<end){
      const mid=(start+end)>>1;
      range.setEnd(node,mid+1);
      if(range.getBoundingClientRect().bottom>2)end=mid;
      else start=mid+1;
    }
    if(start && /[\uDC00-\uDFFF]/.test(node.data[start]))start--;
    range.setStart(node,start);
    range.setEnd(node,Math.min(node.length,start+1));
    return range;
  }
  return null;
}

function readingMenu(host,run,go,theme){
  const el=id=>document.getElementById(id);
  const article=el("text"),root=document.documentElement;
  const dock=document.createElement("nav"),sheet=document.createElement("dialog");
  const turns=el("prev").parentElement;
  const home=document.createComment("page controls");
  turns.before(home);
  dock.id="readingDock";
  dock.setAttribute("aria-label","正文阅读");
  const icon=path=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  dock.innerHTML=`
    <div class="readingMeter"><i></i></div>
    <button id="previousScreen" aria-label="上一屏">${icon("M15 5l-7 7 7 7")}</button>
    <button id="openChapters">${icon("M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11")}目录</button>
    <button id="openProgress"><span></span></button>
    <button id="openTypeset">${icon("M2 18 8 4l6 14M4 14h8m3 0c0-6 7-6 7 0s-7 6-7 0Zm7-4v8")}排版</button>
    <button id="nextScreen" aria-label="下一屏">${icon("M9 5l7 7-7 7")}</button>`;
  sheet.id="readingSheet";
  sheet.setAttribute("aria-label","阅读设置");
  sheet.innerHTML=`
    <div class="readingTabs">
      <button data-pane="chapters">目录</button>
      <button data-pane="progress">进度</button>
      <button data-pane="typeset">排版</button>
      <button id="closeTypeset" aria-label="收起阅读设置">${icon("M6 6l12 12M6 18 18 6")}</button>
    </div>
    <div id="chaptersPane">
      <div class="filterChapter"><input id="filterChapter" type="search" aria-label="筛选章节" placeholder="章名或序号">
        <button id="chapterHere">当前章</button></div>
      <div id="chapterRows"></div>
      <div class="readingShortcuts"><button id="leaveBook">返回书房</button>
        <button id="lookInBook">${icon("M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5")}搜正文</button></div>
    </div>
    <div id="progressPane"></div>
    <div id="typesetPane">
      <div class="paperRow">${Array.from(theme.options,o=>`<button data-paper="${o.value}">${o.text}</button>`).join("")}</div>
      <div class="styleRow">字号<div>
        <button id="fontLess" aria-label="减小字号">A−</button><output id="fontValue" aria-label="字号"></output>
        <button id="fontMore" aria-label="增大字号">A+</button></div></div>
      <div class="styleRow">字体<div>
        <button data-face="serif">宋体</button><button data-face="sans">黑体</button></div></div>
      <div class="styleRow">行距<div>
        <button data-leading="1.55">紧凑</button><button data-leading="1.85">适中</button><button data-leading="2.2">宽松</button></div></div>
      <div class="styleRow">边距<div>
        <button data-inset="0">窄</button><button data-inset="3">中</button><button data-inset="7">宽</button></div></div>
      <div class="readingShortcuts"><button id="resetType">恢复默认</button><button id="switchFocus"></button></div>
    </div>`;
  document.body.append(dock,sheet);
  const pane=el("progressPane"),rows=el("chapterRows"),filter=el("filterChapter");
  pane.append(host);
  theme.parentElement.hidden=true;
  let toc=[],current=-1;
  const key="reader.text.layout";
  const defaults=()=>({size:matchMedia("(max-width:600px)").matches?19:21,face:"serif",leading:1.85,inset:0});
  function layout(){
    let saved;
    try{saved=JSON.parse(localStorage.getItem(key));}catch{}
    const data=defaults();
    if(!saved && localStorage.getItem("reader.size")==="large")data.size=25;
    if(Number.isInteger(saved?.size) && saved.size>=15 && saved.size<=34)data.size=saved.size;
    if(saved?.face==="sans")data.face="sans";
    if([1.55,1.85,2.2].includes(saved?.leading))data.leading=saved.leading;
    if([0,3,7].includes(saved?.inset))data.inset=saved.inset;
    return data;
  }
  function renderType(){
    if(!root.dataset.readingTheme)return;
    const data=layout(),bounds=article.getBoundingClientRect();
    const anchor=bounds.top<0 && bounds.bottom>0 ? firstReadingLine(article) : null;
    const before=anchor?.getBoundingClientRect().top;
    article.style.setProperty("--book-size",data.size+"px");
    article.style.setProperty("--book-leading",data.leading);
    article.style.setProperty("--book-inset",data.inset+"%");
    article.dataset.face=data.face;
    if(anchor)window.scrollBy(0,anchor.getBoundingClientRect().top-before);
    el("fontValue").textContent=String(data.size);
    el("fontLess").disabled=data.size<=15;
    el("fontMore").disabled=data.size>=34;
    for(const field of ["face","leading","inset"]){
      for(const button of sheet.querySelectorAll("[data-"+field+"]")){
        button.setAttribute("aria-pressed",String(button.dataset[field]===String(data[field])));
      }
    }
  }
  function setType(data){
    rememberReadingTheme(key,JSON.stringify(data));
    renderType();
  }
  restoreReadingTheme(key,renderType);
  window.addEventListener("storage",e=>{if(e.key===key)renderType();});
  el("fontLess").onclick=()=>setType({...layout(),size:layout().size-1});
  el("fontMore").onclick=()=>setType({...layout(),size:layout().size+1});
  el("resetType").onclick=()=>{setType(defaults());choosePaper("paper");};
  el("switchFocus").onclick=()=>{
    dismiss();
    el(root.dataset.readingFocus?"exitReadingFocus":"enterReadingFocus").click();
  };
  function choosePaper(value){theme.value=value;theme.onchange();}
  function swatches(){
    for(const button of sheet.querySelectorAll("[data-paper]"))
      button.setAttribute("aria-pressed",String(button.dataset.paper===theme.value));
  }
  function list(start){
    const q=filter.value.trim().toLocaleLowerCase();
    const matches=q?toc.filter((item,i)=>/^\d+$/.test(q)?i+1===Number(q):item.title.toLocaleLowerCase().includes(q)):toc;
    const per=80;
    const at=start??Math.max(0,Math.floor(matches.indexOf(toc[current])/per)*per);
    rows.replaceChildren();
    function row(label,click){
      const b=document.createElement("button");
      b.textContent=label;b.onclick=click;
      rows.append(b);
      return b;
    }
    if(!matches.length)rows.textContent=q?"没有匹配章节":"本书没有目录，可按进度跳转";
    if(at>0)row("上一组",()=>list(at-per));
    for(const chapter of matches.slice(at,at+per)){
      const b=row(chapter.title,()=>{dismiss();run(()=>go(chapter.page,chapter.offset||0));});
      if(chapter===toc[current])b.setAttribute("aria-current","location");
    }
    if(matches.length>at+per)row("下一组",()=>list(at+per));
    rows.scrollTop=0;
    const selected=rows.querySelector("[aria-current]");
    if(selected && start==null)rows.scrollTop=selected.offsetTop-(rows.clientHeight-selected.offsetHeight)/2;
  }
  function here(){filter.value="";list();}
  filter.oninput=()=>list(0);
  el("chapterHere").onclick=here;
  el("leaveBook").onclick=()=>{dismiss();el("back").click();};
  el("lookInBook").onclick=()=>{
    dismiss();
    if(root.dataset.readingFocus)el("exitReadingFocus").click();
    if(el("readingOptions")?.hidden)el("toggleTools").click();
    el("findText").open=true;
    if(filter.value.trim())el("queryText").value=filter.value.trim();
    el("queryText").focus();
    el("queryText").scrollIntoView({block:"center"});
  };
  function display(name){
    if(document.body.hasAttribute("aria-busy"))return;
    for(const button of sheet.querySelectorAll("[data-pane]")){
      const selected=button.dataset.pane===name;
      button.setAttribute("aria-pressed",String(selected));
      el(button.dataset.pane+"Pane").hidden=!selected;
      button.autofocus=selected;
    }
    el("switchFocus").textContent=root.dataset.readingFocus?"退出专注":"专注阅读";
    if(!sheet.open)sheet.showModal();
    sheet.scrollTop=0;
    if(name==="chapters"){
      el("leaveBook").textContent=el("back").textContent.replace(/^←\s*/,"");
      here();
    }
  }
  function dismiss(){if(sheet.open)sheet.close();}
  sheet.onclick=e=>{
    if(e.target===sheet){
      const box=sheet.getBoundingClientRect();
      if(e.clientY<box.top || e.clientY>box.bottom || e.clientX<box.left || e.clientX>box.right)dismiss();
      return;
    }
    const b=e.target.closest("button");
    if(!b)return;
    const d=b.dataset;
    if(d.pane)display(d.pane);
    if(d.paper)choosePaper(d.paper);
    if(d.face)setType({...layout(),face:d.face});
    if(d.leading)setType({...layout(),leading:Number(d.leading)});
    if(d.inset)setType({...layout(),inset:Number(d.inset)});
    if(b.id==="prev" || b.id==="next" || b.id==="closeTypeset")dismiss();
  };
  el("previousScreen").onclick=()=>readingGestures.textStep(-1);
  el("nextScreen").onclick=()=>readingGestures.textStep(1);
  el("openTypeset").onclick=()=>display("typeset");
  el("openChapters").onclick=()=>display("chapters");
  el("openProgress").onclick=()=>display("progress");
  function edges(){
    if(!root.dataset.readingTheme)return;
    const rect=article.getBoundingClientRect();
    const bottom=root.dataset.readingFocus?innerHeight:dock.getBoundingClientRect().top;
    el("previousScreen").disabled=el("prev").disabled && rect.top>=-2;
    el("nextScreen").disabled=el("next").disabled && rect.bottom<=bottom+2;
  }
  window.addEventListener("scroll",edges,{passive:true});
  new ResizeObserver(edges).observe(article);
  new ResizeObserver(edges).observe(dock);
  function progress(page,offset,fraction,partial){
    const chapter=chapterAt(toc,false,page,offset);
    current=chapter?toc.indexOf(chapter):-1;
    const percent=fraction==null?null:Math.max(0,Math.min(100,100*fraction));
    const label=percent==null?"进度":Number(percent.toFixed(1))+"%";
    el("openProgress").firstElementChild.textContent=label;
    el("openProgress").setAttribute("aria-label",(partial?"下载范围进度 ":"全书进度 ")+label);
    dock.querySelector("i").style.width=(percent||0)+"%";
    requestAnimationFrame(edges);
  }
  function heading(){
    const title=el("chapter");
    if(!title || !root.dataset.readingTheme)return;
    const same=article.textContent.split("\n",1)[0].trim()===title.textContent.trim();
    title.classList.toggle("duplicateTitle",same);
    article.classList.toggle("leadLine",same);
  }
  function mount(chapters){
    toc=chapters;current=-1;
    pane.append(turns);
    renderType();
  }
  function reset(){
    dismiss();
    if(turns.parentElement===pane)home.after(turns);
    rows.replaceChildren();filter.value="";toc=[];
    el("chapter")?.classList.remove("duplicateTitle");
    article.classList.remove("leadLine");
  }
  return {mount,reset,dismiss,isOpen:()=>sheet.open,progress,swatches,heading};
}
