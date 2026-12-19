"use strict";

// The leading edge of the viewport is the reading position. Keep it attached
// to a page while inserting or removing neighbours, including across books.
const comicStrip = (() => {
  let current = null, steps, syncRange;
  const active = s => !!s && s === current && !!s.account && s.account === stripSource.account();
  const view = () => $("stripView");
  const pages = () => $("stripPages");
  // Only the vertical reading position travels to another device. A crop
  // is useful on this screen only while that exact position is current.
  function snapshots(s) {
    if (!s.frameKey) return [];
    try {
      const rows = JSON.parse(localStorage.getItem(s.frameKey));
      if (Array.isArray(rows)) return rows.filter(row=>row && typeof row==="object").slice(0,16);
    } catch {}
    return [];
  }
  function remember(s) {
    clearTimeout(s.frameTimer);
    if (!active(s) || !s.frameKey || !s.at || s.pinch || s.preview) return;
    const {book,page,imageY} = s.at;
    const rows = snapshots(s).filter(row=>row.id!==book.id);
    if (s.scale>1) rows.unshift({id:book.id,page,imageY,scale:s.scale,x:s.center});
    try {
      if (rows.length) localStorage.setItem(s.frameKey,JSON.stringify(rows.slice(0,16)));
      else localStorage.removeItem(s.frameKey);
    } catch {}
  }
  function restore(s,book,detail,start) {
    const owner = stripSource.deviceOwner();
    if (owner) s.frameKey = "reader.strip.frame.v1."+(stripSource.local?"offline.":"online.")+owner;
    const point=start || detail;
    const last = (!start || start.resumeFrame) && snapshots(s).find(row=>row.id===book.id &&
      row.page===point.page && row.imageY===point.imageY &&
      Number.isFinite(row.scale) && row.scale>1 && row.scale<=3 && Number.isFinite(row.x) && row.x>=0 && row.x<=1);
    s.center = last ? last.x : .5;
    setScale(s,last ? last.scale : 1);
  }
  function trackCenter(s) {
    const v = view(), r = pages().getBoundingClientRect();
    const x = (v.getBoundingClientRect().left+v.clientWidth/2-r.left)/r.width;
    if (!Number.isFinite(x) || Math.abs(x-s.center)<.0001) return;
    s.center = x;
    clearTimeout(s.frameTimer);
    s.frameTimer = setTimeout(()=>remember(s),340);
  }
  function tools(show) {
    if (!show && $("stripScaleTools").contains(document.activeElement)) {
      $("stripZoom").focus({preventScroll:true});
    }
    $("stripScaleTools").hidden = !show;
    $("stripZoom").setAttribute("aria-expanded",String(show));
  }
  function setScale(s, scale) {
    s.scale = Math.max(1,Math.min(3,scale));
    pages().style.setProperty("--strip-scale",s.scale);
    const button = $("stripZoom");
    button.textContent = Math.round(s.scale*100)+"%";
    button.setAttribute("aria-label","缩放画面，当前 "+button.textContent);
    button.classList.toggle("magnified",s.scale>1);
    for (const [id,limit] of [["stripMinus",1],["stripPlus",3]]) {
      const button = $(id);
      if (s.scale===limit && document.activeElement===button) $("stripFit").focus({preventScroll:true});
      button.disabled = s.scale===limit;
    }
  }
  // Store a point in page coordinates. Prepending a page or re-rendering
  // a PDF changes document coordinates but not this point.
  function focusAt(s,x,y) {
    const item = s.items.find(it=>it.node.getBoundingClientRect().bottom>y) || s.items.at(-1);
    const r = item.node.getBoundingClientRect();
    return {item,u:(x-r.left)/r.width,v:(y-r.top)/r.height};
  }
  function magnify(s,scale,point,x,y) {
    setScale(s,scale);
    const r = point.item.node.getBoundingClientRect();
    view().scrollBy(r.left+point.u*r.width-x,r.top+point.v*r.height-y);
  }
  function settled(s) {
    s.pinch = null;
    s.width = view().clientWidth;
    locate(s);
    remember(s);
    fill(s);
  }
  function zoomTo(scale,x,y) {
    const s = current;
    if (!active(s) || !s.items.length || s.jumping || s.pinch) return;
    if (x==null) {
      // Button and keyboard steps must reuse the saved fraction. Re-reading
      // a rounded top pixel on each step can creep into the preceding issue.
      locate(s);
      setScale(s,scale);
      anchor(s,s.at);
    } else {
      magnify(s,scale,focusAt(s,x,y),x,y);
    }
    settled(s);
  }
  function toggleMenu() {
    if (!$("stripScaleTools").hidden) tools(false);
    else $("strip").classList.toggle("immersive");
    view().focus({preventScroll:true});
  }
  function pinchPair([a,b]) {
    return {x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,
      gap:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
  }
  // An explicit start is required for each session. Keep the timer, decoded
  // page boundary and the saved reading position independent of frame rate.
  const automatic = (()=>{
    const rates=[40,30,24,20,16,12,10,8,6,4];
    const settings=()=>$("stripAutoDialog");
    const key=()=> "reader.strip.speed.v1."+(stripSource.local?"offline.":"online.")+stripSource.deviceOwner();
    function loadRate(){
      try{
        const i=rates.indexOf(Number(localStorage.getItem(key())));
        if(i>=0)return i;
      }catch{}
      return 4;
    }
    function saveRate(i){
      try{if(stripSource.deviceOwner())localStorage.setItem(key(),String(rates[i]));}catch{}
    }
    function bounds(s,cross){
      let index=s.at.index;
      while(index<s.chapters.length-1){
        if(!cross)return {index,note:"已到本话末尾"};
        if(!stripSource.adjacent(s.chapters,index,1))break;
        index++;
      }
      return {index,note:stripSource.tail(s.chapters,index)};
    }
    function rateText(index){
      return rates[index]+" 秒 / 屏";
    }
    function label(m,now){
      $("stripSlower").disabled=m.index===0;
      $("stripFaster").disabled=m.index===rates.length-1;
      $("stripPace").textContent=rateText(m.index);
      $("stripPause").setAttribute("aria-description",rateText(m.index));
      if(!m.end)return;
      const t=Math.max(0,Math.ceil((m.end-now)/1000));
      if(t===m.seconds)return;
      m.seconds=t;
      $("stripRemaining").textContent=Math.floor(t/60)+":"+String(t%60).padStart(2,"0");
    }
    function change(step){
      const m=current?.motion;
      if(!m)return;
      m.index=Math.max(0,Math.min(rates.length-1,m.index+step));
      saveRate(m.index);
      label(m,performance.now());
    }
    function clear(s){
      if(s.motion){
        $("strip").removeAttribute("data-scrolling");
        s.motion.screen?.release().catch(()=>{});
        cancelAnimationFrame(s.motion.frame);
        clearTimeout(s.motion.timer);
        s.motion=null;
      }
      $("stripAutoBar").hidden=true;
    }
    function pause(s,note){
      if(!s?.motion)return;
      clear(s);
      if(!active(s) || !$("strip").open)return;
      locate(s);
      $("strip").classList.remove("immersive");
      view().focus({preventScroll:true});
      flush(s,true);
      if(note && !s.saveError && !s.loadError && !s.preview){
        message(note);
        clearTimeout(s.noteTimer);
        s.noteTimer=setTimeout(()=>{if(active(s) && !s.jumping)errorMessage(s);},3200);
      }
    }
    function tick(s,m,now){
      if(s.motion!==m)return;
      if(!active(s) || document.hidden || !$("strip").open || s.leaving || s.loadError || s.saveError)
        return pause(s);
      if(m.end && now>=m.end)return pause(s,"定时结束，已暂停滚动");
      if(m.end && now>=m.nextLabel){label(m,now);m.nextLabel=now+1000;}
      // Never make up lost time after a blocked frame or a page decode.
      const elapsed=Math.max(0,Math.min(now-m.last,80));
      m.last=now;
      const v=view(), box=v.getBoundingClientRect();
      let last;
      for(const item of s.items)if(item.index<=m.limit.index)last=item;
      if(!last)return pause(s);
      const edge=last.node.getBoundingClientRect().bottom-box.top;
      const final=last.index===m.limit.index && last.page===last.book.pages-1;
      // At the end allow space for the restored controls. While waiting for
      // the next surface, keep the viewport on the decoded image.
      const visible=final ? Math.max(1,v.clientHeight-m.chrome) : v.clientHeight;
      const room=edge-visible;
      if(final && room<=1)return pause(s,m.limit.note);
      if(room>1){
        m.distance+=elapsed*v.clientHeight/(1000*rates[m.index]);
        const step=Math.min(Math.floor(m.distance),Math.floor(room));
        if(step>0){
          v.scrollTop+=step;
          m.distance-=step;
        }
      }else if(!s.loading){
        const [next]=pending(s);
        if(next)fill(s);
        else if(!final && edge>2){
          // Very short panels may fill all eight look-ahead slots.
          m.distance+=elapsed*v.clientHeight/(1000*rates[m.index]);
          const step=Math.min(Math.floor(m.distance),Math.floor(edge-1));
          if(step>0){v.scrollTop+=step;m.distance-=step;}
        }
      }
      if(s.motion===m)m.frame=requestAnimationFrame(time=>tick(s,m,time));
    }
    function start(){
      const s=current;
      settings().close();
      if(!active(s) || !s.at || s.jumping || s.leaving || s.pinch || s.motion || document.hidden)return;
      if(s.loadError || s.saveError)return errorMessage(s);
      const index=Number($("stripSpeed").value);
      const minutes=Number($("stripTimer").value);
      const now=performance.now();
      saveRate(index);
      locate(s);
      const m=s.motion={index,last:now,distance:0,nextLabel:now+1000,
        chrome:Math.max(0,$("strip").clientHeight-view().clientHeight),
        end:minutes ? now+minutes*60000 : 0,limit:bounds(s,$("stripCross").checked)};
      clearTimeout(s.noteTimer);
      clearTimeout(s.tapTimer);
      s.tap=s.finger=null;
      $("stripRemaining").textContent="";
      $("stripPause").removeAttribute("aria-description");
      if(minutes)m.timer=setTimeout(()=>{
        if(s.motion===m)pause(s,"定时结束，已暂停滚动");
      },minutes*60000);
      label(m,now);
      message("");
      $("strip").classList.add("immersive");
      $("strip").setAttribute("data-scrolling","");
      // The Android host handles LAN HTTP. Browsers may reject screen
      // wake requests in power-saving mode or on an insecure origin.
      if(isSecureContext && navigator.wakeLock && !navigator.userAgent.includes("FamilyStripScreen/1")){
        navigator.wakeLock.request("screen").then(lock=>{
          if(s.motion===m)m.screen=lock;
          else return lock.release();
        }).catch(()=>{});
      }
      $("stripAutoBar").hidden=false;
      $("stripPause").focus({preventScroll:true});
      m.frame=requestAnimationFrame(time=>tick(s,m,time));
    }
    function rate(){
      const text=rateText(Number($("stripSpeed").value));
      $("stripSpeedText").textContent=text;
      $("stripSpeed").setAttribute("aria-valuetext",text);
    }
    function show(){
      const s=current;
      if(!active(s) || !s.at || s.jumping || s.leaving || s.motion)return;
      if(s.loadError || s.saveError)return errorMessage(s);
      tools(false);
      $("stripSpeed").value=String(loadRate());
      rate();
      $("stripCrossRow").hidden=!s.group;
      $("stripCross").checked=false;
      $("stripTimer").value="0";
      settings().showModal();
    }
    function init(){
      const strip=$("strip");
      // Both readers use the same controls. Put settings before the main
      // dialog so Android Back dismisses only the topmost sheet.
      strip.insertAdjacentHTML("beforebegin",`
        <dialog id="stripAutoDialog" aria-labelledby="stripAutoTitle">
          <div class="motionHead"><h2 id="stripAutoTitle">自动滚动</h2>
            <button id="stripAutoClose" type="button" aria-label="关闭滚动设置">×</button></div>
          <label for="stripSpeed">滚动速度 <output id="stripSpeedText" for="stripSpeed"></output></label>
          <input type="range" min="0" max="9" step="1" id="stripSpeed" autofocus>
          <div class="motionScale" aria-hidden="true"><span>慢</span><span>快</span></div>
          <label for="stripTimer">定时停止<select id="stripTimer">
            <option value="0">不定时</option><option value="5">5 分钟</option>
            <option value="10">10 分钟</option><option value="15">15 分钟</option>
            <option value="30">30 分钟</option><option value="60">60 分钟</option>
          </select></label>
          <label id="stripCrossRow">自动进入下一话<input type="checkbox" id="stripCross"></label>
          <p>轻点画面或切到后台即暂停。</p>
          <button type="button" id="stripAutoStart">开始滚动</button>
        </dialog>`);
      $("stripZoom").insertAdjacentHTML("beforebegin",`
        <button type="button" id="stripAuto" aria-haspopup="dialog" aria-label="自动滚动" title="自动滚动">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m5 5 7 6 7-6M5 13l7 6 7-6"/>
          </svg>自动</button>`);
      strip.insertAdjacentHTML("beforeend",`
        <div id="stripAutoBar" role="group" aria-label="滚动控制" hidden>
          <button type="button" id="stripSlower" aria-label="减慢滚动">−</button>
          <button type="button" id="stripPause" aria-label="暂停自动滚动">
            <span>暂停 <small id="stripRemaining"></small></span><small id="stripPace"></small>
          </button>
          <button type="button" id="stripFaster" aria-label="加快滚动">＋</button>
        </div>`);
      $("stripAuto").onclick=show;
      $("stripAutoClose").onclick=()=>settings().close();
      $("stripSpeed").oninput=rate;
      $("stripAutoStart").onclick=start;
      $("stripSlower").onclick=()=>change(-1);
      $("stripFaster").onclick=()=>change(1);
      $("stripPause").onclick=()=>pause(current);
      view().addEventListener("pointerdown",()=>{
        if(!current)return;
        current.stopTap=!!current.motion;
        if(current.motion)pause(current);
      },{capture:true});
      view().addEventListener("wheel",()=>pause(current),{passive:true});
      strip.addEventListener("keydown",e=>{
        if(!current?.motion || e.altKey || e.metaKey || e.ctrlKey)return;
        if(e.key==="Escape" || e.key===" " || e.key==="MediaPause"){
          e.preventDefault();pause(current);
        }else if(["ArrowDown","ArrowUp","Home","End","PageDown","PageUp","+","=","-","0"].includes(e.key))pause(current);
      });
      window.addEventListener("blur",()=>pause(current));
    }
    function stop(s){
      clear(s);
      clearTimeout(s.noteTimer);
      settings().close();
    }
    return {init,pause,stop};
  })();

  function touchStart(event) {
    const s = current;
    if (!active(s) || !s.items.length || s.jumping) return;
    const [finger] = event.touches;
    if (event.touches.length===1) {
      if(s.stopTap)return;
      clearTimeout(s.tapTimer);
      s.finger = {x:finger.clientX,y:finger.clientY,time:performance.now()};
      return;
    }
    if (event.cancelable) event.preventDefault();
    tools(false);
    clearTimeout(s.tapTimer);
    s.tap = s.finger = null;
    const {x,y,gap} = pinchPair(event.touches);
    s.pinch = {point:focusAt(s,x,y),ratio:s.scale/gap};
  }
  function touchMove(event) {
    const s = current;
    if (!active(s)) return;
    if (s.pinch && event.touches.length>=2) {
      if (event.cancelable) event.preventDefault();
      const {x,y,gap} = pinchPair(event.touches);
      magnify(s,s.pinch.ratio*gap,s.pinch.point,x,y);
    } else if (s.finger) {
      const [t] = event.touches;
      if (Math.hypot(t.clientX-s.finger.x,t.clientY-s.finger.y)>9) s.finger = null;
    }
  }
  function touchEnd(event) {
    const s = current;
    if (!active(s)) return;
    if (s.pinch && event.touches.length<2) settled(s);
    const tap = s.finger;
    s.finger = null;
    if (event.type==="touchcancel" || !tap || performance.now()-tap.time>420) return;
    if (event.cancelable) event.preventDefault();
    pageTap(s,tap);
  }
  function pageTap(s,tap){
    if(!active(s) || s.motion || s.jumping || s.leaving)return;
    const {x,y} = tap;
    if (s.tap && tap.time-s.tap.time<320 && Math.hypot(x-s.tap.x,y-s.tap.y)<38) {
      clearTimeout(s.tapTimer);
      s.tap = null;
      tools(false);
      zoomTo(s.scale>1 ? 1 : 2,x,y);
      return;
    }
    clearTimeout(s.tapTimer);
    s.tap = tap;
    s.tapTimer = setTimeout(()=>{
      s.tap = null;
      if (active(s) && !s.motion && !s.leaving && !document.querySelector("dialog[open]:not(#strip)"))toggleMenu();
    },320);
  }
  function initZoom() {
    $("stripZoom").onclick = ()=>tools($("stripScaleTools").hidden);
    $("stripMinus").onclick = ()=>zoomTo(current.scale-.25);
    $("stripPlus").onclick = ()=>zoomTo(current.scale+.25);
    $("stripFit").onclick = ()=>{zoomTo(1);tools(false);view().focus({preventScroll:true});};
    $("strip").addEventListener("pointerdown",e=>{
      if(!e.target.closest("#stripView") && current){
        clearTimeout(current.tapTimer);
        current.tap=null;
      }
      if (!e.target.closest("header,#stripView")) tools(false);
    });
    $("strip").addEventListener("keydown",e=>{
      if (e.altKey || e.metaKey || e.ctrlKey || !["=","+","-","0"].includes(e.key)) return;
      e.preventDefault();
      zoomTo(e.key==="0" ? 1 : current.scale+(e.key==="-" ? -.25 : .25));
    });
    view().addEventListener("wheel",e=>{
      if (!e.ctrlKey || !current) return;
      e.preventDefault();
      zoomTo(current.scale*Math.exp(-e.deltaY*.002),e.clientX,e.clientY);
    },{passive:false});
    view().addEventListener("touchstart",touchStart,{passive:false});
    view().addEventListener("touchmove",touchMove,{passive:false});
    view().addEventListener("touchend",touchEnd,{passive:false});
    view().addEventListener("touchcancel",touchEnd);
    pages().onpointerdown = e=>{
      const s=current;
      if (!active(s) || e.pointerType!=="mouse" || e.button!==0) return;
      clearTimeout(s.tapTimer);
      s.dragged=false;
      if (s.scale<=1) return;
      pages().setPointerCapture(e.pointerId);
      s.drag={x:e.clientX,y:e.clientY,left:view().scrollLeft,top:view().scrollTop};
    };
    pages().onpointermove = e=>{
      const s=current;
      if (!s?.drag || !pages().hasPointerCapture(e.pointerId)) return;
      const dx=s.drag.x-e.clientX,dy=s.drag.y-e.clientY;
      if (!s.dragged && Math.hypot(dx,dy)<5) return;
      s.dragged=true;
      view().scrollTo(s.drag.left+dx,s.drag.top+dy);
    };
    pages().onlostpointercapture = ()=>{if (current) current.drag=null;};
    pages().onclick = e=>{
      if (e.pointerType!=="touch" && !e.sourceCapabilities?.firesTouchEvents && !current?.dragged && !current?.stopTap)
        pageTap(current,{x:e.clientX,y:e.clientY,time:performance.now()});
    };
  }

  const locationOf = (s, index, page) => ({index, page, book:s.chapters[index].book});
  function neighbor(s, item, dir) {
    let {page,index,book} = item;
    page += dir;
    if (page < (book.firstPage ?? 0) || page >= book.pages) {
      index += dir;
      const other=s.chapters[index]?.book;
      if (!other || !stripSource.adjacent(s.chapters,item.index,dir)) return null;
      page = dir > 0 ? (other.firstPage ?? 0) : other.pages - 1;
    }
    return locationOf(s,index,page);
  }
  function message(text, retry = null) {
    const box = $("stripMessage");
    box.hidden = !text;
    box.firstElementChild.textContent = text;
    $("stripRetry").hidden = !retry;
    $("stripRetry").onclick = retry;
  }
  function errorMessage(s) {
    const issue = s.saveError || s.loadError;
    if (!issue) return message(s.preview ? "上次位置不在下载范围内，滚动或跳页后才会更新进度。" : "");
    message(issue.message, issue.retry);
  }
  function disposePdf(doc) {
    if (doc.retired) return;
    doc.retired = true;
    doc.render?.cancel();
    function release() {
      doc.abort.abort();
      doc.task?.destroy().catch(() => {});
    }
    // During range setup PDF.js can receive Terminate before its document
    // manager exists. Finish this handshake before destroying a prefetch.
    if (!doc.task || !doc.opening) return release();
    const timeout = setTimeout(release,8000);
    function finish() {
      clearTimeout(timeout);
      if (!doc.abort.signal.aborted) release();
    }
    doc.opening.then(finish,finish);
  }
  function releaseCanvas(canvas) {
    canvas.width=canvas.height=0;
  }
  function clearDetail(item) {
    if (item.detail) {
      item.detail.canvas.remove();
      releaseCanvas(item.detail.canvas);
      item.detail=null;
    }
    item.failedArea=null;
  }
  function drop(item) {
    clearDetail(item);
    item.node.remove();
    if (item.preview) releaseCanvas(item.node.firstElementChild);
    else if (item.node.tagName==="CANVAS") releaseCanvas(item.node);
    else item.node.removeAttribute("src");
    item.raster=null;
  }
  function cancelRender(s) {
    s.run++;
    s.abort.abort();
    for (const doc of s.docs.values()) disposePdf(doc);
    s.docs.clear();
    for (const item of s.items) drop(item);
    s.items = [];
  }
  function reset() {
    const s = current;
    if (!s) return;
    automatic.stop(s);
    current = null;
    clearTimeout(s.saveTimer);
    clearTimeout(s.stageTimer);
    clearTimeout(s.timer);
    clearTimeout(s.tapTimer);
    clearTimeout(s.frameTimer);
    tools(false);
    s.resize.disconnect();
    cancelRender(s);
    comicPagePicker.close();
    syncRange(null);
    steps.update(null);
    stripSource.close();
    $("strip").close();
    $("stripIssue").replaceChildren();
    $("stripIssue").onclick = null;
    $("stripTail").textContent = "";
    $("stripTitle").textContent = "";
    message("");
    activityMeter.setBook(null);
    document.title = s.title;
  }

  // A page can span dozens of screens. Keep the same layout and a complete
  // preview in place while painting a sharper crop over the visible part.
  const maxSurfacePixels = 3200000;
  const pdfWidth = ()=>Math.min(Math.round(pages().clientWidth * Math.max(1,devicePixelRatio)),1600);
  async function paintPdf(doc,leaf,viewport,width,height,y=0) {
    const canvas=document.createElement("canvas");
    canvas.width=width;
    canvas.height=height;
    try {
      doc.render=leaf.render({canvasContext:canvas.getContext("2d"),viewport,
        transform:y ? [1,0,0,1,0,-y] : null});
      await doc.render.promise;
      return canvas;
    } catch (error) {
      releaseCanvas(canvas);
      throw error;
    } finally {
      doc.render=null;
      leaf.cleanup();
    }
  }
  async function renderPdf(s, item) {
    const {book, page} = item;
    let doc = s.docs.get(book.id);
    if (!doc || doc.error) {
      if (doc) disposePdf(doc);
      doc = {strip:true, state:{book,download:book}, abort:new AbortController()};
      s.docs.set(book.id,doc);
      try {
        doc.opening = stripSource.pdf(doc);
        doc.pdf = await doc.opening;
        doc.opening = null;
        if (doc.retired) return;
        if (doc.pdf.numPages !== book.pages) throw Error("页数已变，请重新扫描书库");
      } catch (e) {
        if (s.docs.get(book.id) === doc) s.docs.delete(book.id);
        disposePdf(doc);
        throw e;
      }
    }
    if (doc.abort.signal.aborted) return;
    const leaf = await doc.pdf.getPage(page + 1);
    if (doc.abort.signal.aborted) return;
    const natural = leaf.getViewport({scale:1});
    const width = item.renderWidth = pdfWidth();
    const scale = Math.min(width/natural.width, 8192/natural.height,
      Math.sqrt(maxSurfacePixels / (natural.width * natural.height)));
    const viewport = leaf.getViewport({scale});
    const canvas=await paintPdf(doc,leaf,viewport,Math.max(1,Math.round(viewport.width)),
      Math.max(1,Math.round(viewport.height)));
    if(canvas.width<width)return sheet(item,canvas,natural);
    canvas.style.aspectRatio=natural.width+" / "+natural.height;
    return canvas;
  }
  function sheet(item,canvas,natural) {
    const node=document.createElement("div");
    node.className="stripSheet";
    node.setAttribute("role","img");
    node.style.aspectRatio=natural.width+" / "+natural.height;
    node.append(canvas);
    item.preview=canvas.width;
    item.natural=natural;
    return node;
  }
  // Keep animated (and uncertain) formats on the native image path. APNG
  // announces animation before its first image data chunk. Bound the probe
  // even when a file has unusually large metadata.
  async function stillImage(blob) {
    if(blob.type==="image/jpeg" || blob.type==="image/bmp")return true;
    if(blob.type==="image/webp"){
      const header=new Uint8Array(await blob.slice(0,21).arrayBuffer());
      if(header.length<21 || header[12]!==86 || header[13]!==80 || header[14]!==56)return false;
      // VP8 and VP8L are still frames. VP8X uses the ANIMATION flag.
      return header[15]===32 || header[15]===76 || (header[15]===88 && !(header[20]&2));
    }
    if(blob.type!=="image/png")return false;
    const header=new DataView(await blob.slice(0,65536).arrayBuffer());
    for(let i=8;i+12<=header.byteLength;i+=12+header.getUint32(i)){
      const type=header.getUint32(i+4);
      if(type===0x6163544c)return false; // acTL
      if(type===0x49444154)return true;  // IDAT
    }
    return false;
  }
  async function rasterPage(item,blob) {
    const {image}=await comicPicture(blob);
    const width=image.naturalWidth,height=image.naturalHeight;
    if((width*height<=maxSurfacePixels && Math.max(width,height)<=8192) ||
       typeof createImageBitmap!=="function" || !await stillImage(blob))return image;
    // Preserve the exact page aspect ratio and compressed original. Only
    // keep a modest preview attached when a scan is outside the viewport.
    const target=Math.max(640,Math.min(pdfWidth(),1080));
    const scale=Math.min(1,target/width,8192/height,Math.sqrt(maxSurfacePixels/(2*width*height)));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.floor(width*scale));
    canvas.height=Math.max(1,Math.floor(height*scale));
    try{
      const ctx=canvas.getContext("2d");
      ctx.imageSmoothingQuality="high";
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
    }catch{
      releaseCanvas(canvas);
      return image;
    }
    image.removeAttribute("src");
    item.raster=blob;
    return sheet(item,canvas,{width,height});
  }
  async function render(s,item,run) {
    const {book,page} = item;
    const signal = s.abort.signal;
    if (!s.details.has(book.id)) {
      const detail = await stripSource.position(book,signal);
      if (!active(s) || s.run !== run) return;
      s.details.set(book.id,detail);
    }
    let node;
    if (book.format === "pdf") {
      node = await renderPdf(s,item);
    } else {
      const blob=await stripSource.picture(book,page,signal,s.account);
      if (!active(s) || s.run!==run) return;
      node=await rasterPage(item,blob);
    }
    if (!node) return;
    if (!active(s) || s.run !== run) return drop({...item,node});
    node.setAttribute("aria-label", s.chapters[item.index].label+" · 第 "+(page+1)+" 页");
    node.dataset.page = String(page + 1);
    node.dataset.issue = String(item.index);
    item.node = node;
    return item;
  }
  function info(s, item) {
    const first=item.book.firstPage ?? 0,last=item.book.pages-1;
    $("stripPrevPage").disabled=item.page<=first;
    $("stripNextPage").disabled=item.page>=last;
    syncRange({first,last,page:item.page,go:page=>seekPage(s,item.index,page)});
    stepControls(s,item.index);
    $("stripCount").disabled=false;
    $("stripCount").setAttribute("aria-label","跳到指定页，当前第 "+(item.page+1)+" 页");
    $("stripCount").textContent = (item.page + 1) + " / " + item.book.pages;
    showIssue(s,item.index);
    $("stripTitle").textContent = s.name;
    $("stripPaged").disabled = false;
    activityMeter.setBook(item.book.id);
  }
  function same(a,b) {
    return a && b && a.book.id === b.book.id && a.page === b.page && a.imageY === b.imageY;
  }
  // Capture the visible position before waiting for any outstanding request.
  // Keep each visited chapter, coalescing multiple moves within one chapter.
  function stage(s) {
    const at=s.at;
    if(!at || !active(s) || (s.preview && same(s.preview,at)))return;
    const id=at.book.id;
    if(!s.pending.size && same(s.saved,at))return;
    if(same(s.pending.get(id),at))return;
    s.pending.delete(id);
    s.pending.set(id,at);
    if(s.journal)at.stored=s.journal.stage(at,s.details.get(id).revision);
  }
  function flush(s, keepalive = false) {
    clearTimeout(s.timer);
    clearTimeout(s.saveTimer);
    clearTimeout(s.stageTimer);
    s.saveTimer=s.stageTimer=null;
    remember(s);
    stage(s);
    if(keepalive && s.pending.size)s.keepalive=true;
    if(!s.saving && active(s) && !s.saveError && s.pending.size){
      s.saving=drain(s).finally(()=>{s.saving=null;s.keepalive=false;});
    }
    return s.saving;
  }
  async function drain(s) {
    while(active(s) && s.pending.size){
      const at=s.pending.values().next().value;
      const id=at.book.id,detail=s.details.get(id);
      try {
        const saved=await stripSource.save(at,detail,s.keepalive,s.saved?.book.id!==id);
        if(!active(s))return;
        Object.assign(detail,{...saved,page:at.page,offset:0,imageY:at.imageY});
        at.book.page=at.page;
        s.saved=at;
        const next=s.pending.get(id);
        if(same(next,at)){
          s.pending.delete(id);
          s.journal?.ack(at);
        }else if(s.journal){
          next.stored=s.journal.stage(next,saved.revision);
        }
      }catch(e){
        if(!active(s))return;
        const conflict=e.status===409;
        const stored=s.journal && Array.from(s.pending.values()).every(p=>p.stored);
        let reason=e.message;
        if(s.journal){
          reason=conflict?"另一客户端已更新进度":"连接暂时中断";
          reason+=stored?"，本机已暂存，可回书房核对":"，本机未能暂存";
        }
        s.saveError={
          message:(s.journal?"进度未保存到家庭库 · ":"进度未保存 · ")+reason,
          retry:conflict ? null : ()=>{
            if(!active(s) || s.saving)return;
            s.saveError=null;
            errorMessage(s);
            flush(s);
          }
        };
        errorMessage(s);
        return;
      }
    }
  }
  function locate(s) {
    if (!active(s) || !s.items.length || !$("strip").open || s.pinch || s.width!==view().clientWidth) return;
    trackCenter(s);
    const top = view().getBoundingClientRect().top;
    const item = s.items.find(it=>it.node.getBoundingClientRect().bottom > top + 0.5/Math.min(1,devicePixelRatio)) || s.items.at(-1);
    const rect = item.node.getBoundingClientRect();
    const imageY = Math.min(9999, Math.max(0, Math.round(10000*(top-rect.top)/rect.height)));
    const at = {index:item.index,book:item.book,page:item.page,imageY};
    if (!s.at || item.index !== s.at.index || item.page !== s.at.page) info(s,at);
    // A resize or prepend can move the surface by a subpixel. Do not create
    // a new revision (or a conflict on a second device) just for rounding.
    if (s.at && s.at.index === item.index && s.at.page === item.page &&
        Math.abs(s.at.imageY-imageY)*rect.height <= 10000) return;
    const crossing=s.at && s.at.index!==item.index;
    if (crossing) flush(s);
    if (s.preview) { s.preview=null; errorMessage(s); }
    s.at = at;
    clearTimeout(s.timer);
    if (crossing) flush(s);
    else {
      s.timer = setTimeout(()=>flush(s),340);
      if(s.journal && !s.stageTimer)s.stageTimer=setTimeout(()=>{
        s.stageTimer=null;
        stage(s);
      },750);
      // Smooth movement never settles. Bound unsaved progress without
      // writing to SQLite or IndexedDB on every animation frame.
      if(!s.saveTimer)s.saveTimer=setTimeout(()=>flush(s),5000);
    }
  }
  function anchor(s, at) {
    const item = s.items.find(it=>it.index === at.index && it.page === at.page);
    if (!item) return;
    const rect = item.node.getBoundingClientRect();
    const y = Math.min(rect.height-1,rect.height*at.imageY/10000);
    s.width = view().clientWidth;
    view().scrollLeft = s.center*rect.width-s.width/2;
    view().scrollTop += rect.top-view().getBoundingClientRect().top + y;
    locate(s);
  }

  // Count attached backing pixels, not CSS size or encoded bytes. Three
  // maximum-size PDF surfaces are about 37 MiB at four bytes per pixel.
  // This is a prefetch target, never a reason to remove a visible page.
  const bufferPixels=3*maxSurfacePixels;
  function pixels(item) {
    const node=item.preview ? item.node.firstElementChild : item.node;
    const base=node.tagName==="IMG" ? node.naturalWidth*node.naturalHeight : node.width*node.height;
    return base+(item.detail ? item.detail.width*item.detail.height : 0);
  }
  function buffered(s) {
    return s.items.reduce((sum,item)=>sum+pixels(item),0);
  }
  // Only one decode at a time. Remove offscreen surfaces and release PDF
  // workers once their chapter leaves the window.
  function prune(s) {
    if (!s.items.length || !s.at) return;
    const index = s.items.findIndex(it => it.index === s.at.index && it.page === s.at.page);
    if (index < 0) return;
    let start=Math.max(0,index-3),end=Math.min(s.items.length,index+8);
    let area=0;
    for(let i=start;i<end;i++)area+=pixels(s.items[i]);
    // Compute both edges before mutating the DOM. Removing an earlier
    // panel shifts every following rect until scrollTop is restored.
    // Keep a margin beyond the ordinary prefetch thresholds on both sides.
    if(area>bufferPixels){
      const box=view().getBoundingClientRect();
      while(area>bufferPixels){
        const first=s.items[start],last=s.items[end-1];
        const above=start<index ? box.top-first.node.getBoundingClientRect().bottom-box.height*1.12 : 0;
        const below=end>index+1 ? last.node.getBoundingClientRect().top-box.bottom-box.height*1.52 : 0;
        if(Math.max(above,below)<=0)break;
        if(above>below)area-=pixels(s.items[start++]);
        else area-=pixels(s.items[--end]);
      }
    }
    while(s.items.length>end)drop(s.items.pop());
    if(start){
      const stable=s.items[index].node;
      const before=stable.getBoundingClientRect().top;
      for(let i=0;i<start;i++)drop(s.items.shift());
      view().scrollTop += stable.getBoundingClientRect().top-before;
    }
    for (const [id,doc] of s.docs) {
      if (!s.items.some(it=>it.book.id === id)) {
        disposePdf(doc);
        s.docs.delete(id);
      }
    }
  }
  function pending(s) {
    const box = view().getBoundingClientRect();
    const first = s.items[0], last = s.items.at(-1);
    const forward = neighbor(s,last,1), backward = neighbor(s,first,-1);
    const index = s.items.findIndex(it => it.index === s.at.index && it.page === s.at.page);
    const room = last.node.getBoundingClientRect().bottom-box.bottom;
    const tight=buffered(s)>=bufferPixels*.8;
    if (forward && room < box.height*(tight ? 0.7 : 1.4) && s.items.length-index < 8) return [forward,1];
    if (backward && box.top-first.node.getBoundingClientRect().top < box.height*(tight ? 0.6 : 1) && index<3) return [backward,-1];
    return [];
  }
  // Leave a margin in both directions so smooth scrolling reuses the same
  // pixels. Use integer offsets in the full-size viewport, even on the last row.
  function detailWindow(item,rect,box,target) {
    const width=Math.min(target,Math.floor(Math.sqrt(maxSurfacePixels*rect.width/(1.5*box.height))));
    if (!(width>item.preview*1.08)) return;
    const scale=width/item.natural.width, full=scale*item.natural.height;
    const screen=box.height*full/rect.height;
    const height=Math.min(Math.ceil(full),Math.ceil(screen*2),Math.floor(maxSurfacePixels/width),8192);
    if (height<screen*1.4 && height<full) return;
    const top=(box.top-rect.top)*full/rect.height;
    const y=Math.max(0,Math.min(Math.ceil(full)-height,Math.round(top+(screen-height)/2)));
    return {width,scale,full,height,y,top,screen};
  }
  function covers(band,area) {
    if (!band || band.width!==area.width) return false;
    if (band.y===area.y && band.height===area.height) return true;
    const margin=area.screen*.12;
    return band.y<=Math.max(0,area.top-margin) &&
      band.y+band.height>=Math.min(area.full,area.top+area.screen+margin);
  }
  async function rasterBand(item,{width,scale,height,y}) {
    // Decode from the retained blob without another HTTP or IndexedDB read.
    // Round the source outwards, then align its pixels with the preview.
    const first=Math.floor(y/scale);
    const end=Math.min(item.natural.height,Math.ceil((y+height)/scale));
    const bitmap=await createImageBitmap(item.raster,0,first,item.natural.width,end-first,{
      resizeWidth:width,resizeHeight:Math.max(1,Math.ceil((end-first)*scale)),resizeQuality:"high"
    });
    const canvas=document.createElement("canvas");
    try{
      canvas.width=width;
      canvas.height=height;
      const ctx=canvas.getContext("2d");
      ctx.imageSmoothingQuality="high";
      ctx.drawImage(bitmap,0,first*scale-y,width,(end-first)*scale);
      return canvas;
    }catch(error){
      releaseCanvas(canvas);
      throw error;
    }finally{
      bitmap.close();
    }
  }
  async function paintDetail(s,item,area,run) {
    const {width,scale,full,height,y}=area;
    try {
      let canvas;
      if(item.raster){
        canvas=await rasterBand(item,area);
      }else{
        const doc=s.docs.get(item.book.id);
        const leaf=await doc.pdf.getPage(item.page+1);
        if (!active(s) || s.run!==run) return;
        canvas=await paintPdf(doc,leaf,leaf.getViewport({scale}),width,height,y);
      }
      if (!active(s) || s.run!==run) return releaseCanvas(canvas);
      canvas.className="stripDetail";
      canvas.style.top=100*y/full+"%";
      canvas.style.height=100*height/full+"%";
      clearDetail(item);
      item.node.append(canvas);
      item.detail={width,y,height,canvas};
    } catch {
      // Never retry the same failed crop on every scroll tick.
      item.failedArea=area;
    }
  }
  async function sharpen(s,run) {
    const box = view().getBoundingClientRect(), width = pdfWidth();
    for (const item of s.items) {
      if (!item.renderWidth && !item.raster) continue;
      const r=item.node.getBoundingClientRect();
      if (r.top>=box.bottom || r.bottom<=box.top) {
        clearDetail(item);
        continue;
      }
      if (item.preview) {
        const target=item.raster ? Math.min(item.natural.width,Math.round(r.width*Math.max(1,devicePixelRatio))) : width;
        const area=detailWindow(item,r,box,target);
        if (!area) clearDetail(item);
        else if (!covers(item.detail,area) && !covers(item.failedArea,area)) {
          await paintDetail(s,item,area,run);
          return true;
        }
      } else if (width>item.renderWidth*1.08) {
        const copy=locationOf(s,item.index,item.page);
        try {
          if (!await render(s,copy,run)) return false;
          item.node.replaceWith(copy.node);
          drop(item);
          Object.assign(item,copy);
        } catch {
          item.renderWidth=width;
        }
        return true;
      }
    }
    return false;
  }
  async function fill(s) {
    if (!active(s) || s.pinch || s.loading || !s.items.length) return;
    const run = s.run;
    s.loading = true;
    try {
      while (active(s) && !s.pinch && s.run===run) {
        prune(s);
        const last=s.items.at(-1);
        $("stripTail").textContent = neighbor(s,last,1) ? "" : stripSource.tail(s.chapters,last.index);
        const [target,dir] = s.loadError ? [] : pending(s);
        if (!target) {
          if (await sharpen(s,run)) continue;
          break;
        }
        const item = await render(s,target,run);
        if (!item) break;
        if (dir>0) {
          pages().append(item.node);
          s.items.push(item);
        } else {
          const stable = s.items[0].node;
          const before = stable.getBoundingClientRect().top;
          pages().prepend(item.node);
          s.items.unshift(item);
          view().scrollTop += stable.getBoundingClientRect().top-before;
        }
      }
    } catch (e) {
      if (!active(s) || s.run!==run) return;
      if (s.loadError) return;
      s.loadError = {message:"相邻图页加载失败 · "+e.message,retry:()=>{
        s.loadError = null;
        errorMessage(s);
        fill(s);
      }};
      errorMessage(s);
      // An unavailable neighbour must not prevent sharpening the current page.
      queueMicrotask(()=>fill(s));
    } finally {
      if (s.run===run) s.loading = false;
    }
  }
  function stepControls(s,index) {
    steps.update(stripSource.fileSteps?.(s.chapters[index].book) || s.group && (step=>{
      const next=s.chapters[index+step];
      if (!next || (next.number ?? next.book.series?.number)==null ||
          !stripSource.adjacent(s.chapters,index,step)) return;
      return {label:next.label,select:()=>stripSource.run(async()=>{
        if (!active(s) || s.at?.index!==index || s.leaving || s.jumping) return;
        steps.lock();
        try {await chooseIssue(s,index+step);}
        finally {if(active(s) && s.at)stepControls(s,s.at.index);}
      })};
    }));
  }
  function seekPage(s,index,page){
    if(!active(s) || s.at?.index!==index || s.jumping || s.leaving)return;
    const book=s.at.book;
    if(page<(book.firstPage ?? 0) || page>=book.pages || page===s.at.page)return;
    return stripSource.run(()=>jump(s,index,page));
  }
  function initSeek(){
    const slider=$("stripRange"),count=$("stripCount");
    const preview=document.createElement("output");
    preview.id="stripPreview";
    preview.hidden=true;
    slider.after(preview);
    syncRange=comicTravel.bindRange(slider,preview);
    for(const step of [-1,1]){
      const button=document.createElement("button");
      button.type="button";
      button.id=step===-1?"stripPrevPage":"stripNextPage";
      button.textContent=step===-1?"上一页":"下一页";
      button.disabled=true;
      button.onclick=()=>{
        const s=current;
        if(s?.at)seekPage(s,s.at.index,s.at.page+step);
      };
      if(step===-1)count.before(button);else count.after(button);
    }
    count.onclick=()=>{
      const s=current;
      if(!active(s) || !s.at || s.jumping || s.leaving)return;
      const {book,index,page}=s.at;
      tools(false);
      comicPagePicker.open({
        book,pdf:()=>s.docs.get(book.id)?.pdf,
        first:book.firstPage ?? 0,last:book.pages-1,page,offline:!!stripSource.local,
        title:s.group?s.chapters[index].label:s.name,
        go:target=>seekPage(s,index,target)
      });
    };
  }
  function showIssue(s,index) {
    const control = $("stripIssue");
    if (!s.group || control.value === String(index) && control.childElementCount) return;
    control.value = String(index);
    stripSource.label(control,s.chapters[index].label);
  }
  async function chooseIssue(s,index) {
    if (!active(s) || s.jumping || s.at?.index===index) return;
    const {book} = s.chapters[index];
    try {
      const detail = s.details.get(book.id) ?? await stripSource.position(book,s.abort.signal);
      if (!active(s)) return;
      s.details.set(book.id,detail);
      await jump(s,index,detail.page,detail.imageY ?? 0);
    } catch(e) {
      if (!active(s)) return;
      s.loadError = {message:"分话加载失败 · "+e.message,retry:()=>chooseIssue(s,index)};
      errorMessage(s);
    }
  }
  async function jump(s, index, page, imageY = 0) {
    if (!active(s) || s.jumping) return;
    automatic.stop(s);
    const book=s.chapters[index].book;
    const detail=s.details.get(book.id);
    const preview=stripSource.local && (!s.at || s.at.book.id!==book.id) &&
      (detail?.revision || detail?.dirty) && (detail.page<(book.firstPage ?? 0) || detail.page>=book.pages);
    if (page<(book.firstPage ?? 0) || page>=book.pages) {
      page=book.firstPage ?? 0;
      imageY=0;
    }
    tools(false);
    clearTimeout(s.tapTimer);
    s.tap = s.finger = null;
    if (s.pinch) settled(s);
    s.jumping = true;
    await flush(s);
    if (!active(s)) return;
    if (s.saveError) {
      s.jumping = false;
      if (s.at) info(s,s.at);
      return;
    }
    cancelRender(s);
    const run = s.run;
    s.abort = new AbortController();
    s.loading = false;
    s.at = null;
    s.loadError = null;
    showIssue(s,index);
    steps.lock();
    $("stripCount").disabled = $("stripPaged").disabled = $("stripRange").disabled = $("stripIssue").disabled = true;
    $("stripPrevPage").disabled=$("stripNextPage").disabled=true;
    $("stripCount").textContent = "";
    message("正在载入图页…");
    try {
      const item = await render(s,locationOf(s,index,page),run);
      if (!item) return;
      pages().append(item.node);
      s.items.push(item);
      s.at = {index,page,imageY,book:item.book};
      s.preview=preview ? s.at : null;
      info(s,s.at);
      anchor(s,s.at);
      $("stripRange").disabled = false;
      errorMessage(s);
      await flush(s);
      fill(s);
    } catch(e) {
      if (!active(s) || s.run!==run) return;
      s.loadError = {message:"图页加载失败 · "+e.message,retry:()=>jump(s,index,page,imageY)};
      errorMessage(s);
    } finally {
      s.jumping = false;
      if (active(s)) $("stripIssue").disabled = false;
    }
  }
  async function leave(paged = false) {
    const s = current;
    if (!active(s) || s.leaving) return;
    automatic.stop(s);
    s.leaving = true;
    s.pinch = null;
    locate(s);
    await flush(s,true);
    if (!active(s)) return;
    const at = s.at, failed = s.saveError;
    reset();
    if (paged && at && !failed) {
      await stripSource.paged(at,s);
    } else {
      await stripSource.shelf(s);
    }
    if (failed && !stripSource.recovery?.visible()) stripSource.error(failed.message);
  }
  async function open(book, issue, detail, start) {
    const account=stripSource.account();
    if (!account || current || !stripSource.supports(book)) return;
    detail ||= await stripSource.position(book);
    await stripSource.recovery?.ready();
    if (current || stripSource.account()!==account) return;
    const group = issue?.group;
    const chapters = group?.chapters || [{book,label:book.title}];
    const index = issue?.index ?? 0;
    const name = group ? group.folder.split("/").at(-1) : book.title;
    const s = current = {
      chapters,group,name,title:document.title,account,run:0,items:[],fromSearch:!!detail.returnToSearch,
      pending:new Map(),journal:stripSource.recovery?.journal(start?.pending),
      saved:detail.imageY == null || stripSource.local ? null : {index,book,page:detail.page,imageY:detail.imageY},
      docs:new Map(),abort:new AbortController(),details:new Map([[book.id,detail]]),
      resize:new ResizeObserver(()=>{
        if (!active(s) || !s.at || s.pinch) return;
        anchor(s,s.at);
        fill(s);
      })
    };
    stripSource.start(s);
    comicReader.close();
    document.title = name+" · 家庭书房";
    $("stripTitle").textContent = name;
    $("stripIssue").removeAttribute("aria-label");
    $("stripIssue").hidden = !group;
    $("stripIssue").onclick = () => stripSource.run(()=>stripSource.issues({
      group,index:s.at?.index ?? Number($("stripIssue").value),page:s.at?.page ?? null,
      select:i=>chooseIssue(s,i)
    }));
    stripSource.filePicker?.($("stripIssue"),book);
    $("strip").classList.remove("immersive");
    $("strip").showModal();
    restore(s,book,detail,start);
    s.resize.observe(view());
    await jump(s,index,start?.page ?? detail.page,start?.imageY ?? detail.imageY ?? 0);
    if (active(s) && s.at && !s.saveError && !s.loadError) await stripSource.opened?.(book,detail);
  }
  function back(){
    if(!current || !$("strip").open)return false;
    clearTimeout(current.tapTimer);
    current.tap=null;
    if(current.motion)automatic.pause(current);
    else if(!$("stripScaleTools").hidden)tools(false);
    else if($("strip").classList.contains("immersive"))$("strip").classList.remove("immersive");
    else return false;
    view().focus({preventScroll:true});
    return true;
  }
  function checkpoint(){
    if (!current || !current.items.length) return;
    automatic.pause(current);
    locate(current);
    return flush(current,true);
  }
  function init() {
    steps=comicTravel.surround($("stripIssue"),"strip");
    initSeek();
    automatic.init();
    $("readStrip").onclick = ()=>stripSource.run(stripSource.fromPage);
    $("stripBack").onclick = () => stripSource.run(()=>leave());
    $("stripPaged").onclick = () => stripSource.run(()=>leave(true));
    $("strip").onclose = () => {
      if (current && !$("strip").open) leave().catch(e=>stripSource.error(e.message));
    };
    $("strip").oncancel = event => {
      event.preventDefault();
      if(!back())stripSource.run(()=>leave());
    };
    view().onscroll = ()=>{
      if (!current || current.leaving || !current.items.length) return;
      locate(current);
      fill(current);
    };
    initZoom();
    window.addEventListener("pagehide",checkpoint);
    if(stripSource.recovery)window.addEventListener("online",()=>current?.saveError?.retry?.());
    document.addEventListener("visibilitychange",()=>{if(document.hidden)checkpoint();});
  }
  async function finishForSwitch(){
    const s=current;
    if(!s)return;
    if(s.leaving || s.jumping)throw Error("请等当前图页载入后重试。");
    automatic.stop(s);
    s.leaving=true;
    try{
      locate(s);
      await flush(s,true);
      if(!active(s))throw Error("阅读状态已变化。");
      if(s.saveError)throw Error(s.saveError.message);
      reset();
    }finally{s.leaving=false;}
  }
  return {init,open,reset,back,checkpoint,finishForSwitch,supports:stripSource.supports};
})();
