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
  const toc = detail.txtLayout?.chapters ?? detail.toc ?? [];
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
  const gesture=()=>{gestureUntil=performance.now()+1600;};
  window.addEventListener("wheel",gesture,{passive:true});
  window.addEventListener("touchmove",gesture,{passive:true});
  window.addEventListener("keydown",event=>{
    if(["PageUp","PageDown","ArrowDown","ArrowUp","Home","End"," "].includes(event.key) && !event.target.closest("input,select,button,textarea"))gesture();
  });
  window.addEventListener("scroll",()=>{
    if(!map || !position || performance.now()>gestureUntil)return;
    clearTimeout(scrollTimer);
    const expected=position;
    scrollTimer=setTimeout(()=>{
      if(position===expected && !document.body.hasAttribute("aria-busy") && !document.querySelector("dialog[open]"))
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
      const x=rect.left+1, y=8;
      const point=document.caretPositionFromPoint?.(x,y),caret=document.caretRangeFromPoint?.(x,y);
      const node=point?.offsetNode || caret?.startContainer;
      if(!node || !article.contains(node))return;
      const span=document.createRange();
      span.selectNodeContents(article);
      span.setEnd(node,point?.offset ?? caret.startOffset);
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
  range.onchange=()=>{const fraction=Number(range.value)/100;restore();run(()=>jump(fraction));};
  host.querySelector("form").onsubmit=e=>{
    e.preventDefault();
    if(!map || !number.reportValidity())return;
    const n=Number(number.value);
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
    map=null;position=null;host.hidden=true;delete document.documentElement.dataset.readingTheme;
  }
  function open(data){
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
    host.hidden=false;configure();applyTheme();
  }
  return {open,update,close,target,fractionAt,checkpoint};
}
