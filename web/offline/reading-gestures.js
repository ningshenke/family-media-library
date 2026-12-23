"use strict";

const readingGestures = (() => {
  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const mode = () => root.dataset.readingFocus;
  let controls, revealTimer, stopTimed;
  const otherDialog = () => document.querySelector("dialog[open]:not(#editionDialog)");
  const pageSurface = () => ["pdfScroll","comicSurface","text"].map(byId).find(el => el?.getClientRects().length);
  const exitButton = () => byId(mode()==="edition" ? "exitEditionFocus" : "exitReadingFocus");

  function reveal() {
    if (!mode()) return;
    root.classList.add("showFocusExit");
    clearTimeout(revealTimer);
    revealTimer=setTimeout(()=>root.classList.remove("showFocusExit"),3500);
  }
  function hideTools(){
    clearTimeout(revealTimer);
    root.classList.remove("showFocusExit");
    if(mode() && document.activeElement===exitButton())exitButton()?.blur();
  }
  function toggleTools(){
    if(root.classList.contains("showFocusExit"))hideTools();
    else {
      // A deliberate tap keeps controls available until the next tap or turn.
      clearTimeout(revealTimer);
      root.classList.add("showFocusExit");
    }
  }
  const comicPdf=surface=>surface.id==="pdfScroll" && byId("reader").classList.contains("comicPage");
  // Expanding the viewport can clamp a zoomed PDF at either edge. Restore
  // the exact previous scroll only if the person stayed there on this page.
  const pageOffsets=new WeakMap();
  function preservePanel(surface,entering){
    const canvas=surface.querySelector("canvas");
    if(!canvas || byId("pdfZoom").value==="page")return;
    const top=surface.scrollTop,height=surface.clientHeight;
    const old=pageOffsets.get(canvas);
    return ()=>{
      const restore=!entering && old && height===old.height && old.expanded===top;
      surface.scrollTop=restore?old.top:top+(height-surface.clientHeight)/2;
      if(entering)pageOffsets.set(canvas,{top,height:surface.clientHeight,expanded:surface.scrollTop});
      else pageOffsets.delete(canvas);
    };
  }
  function comicTap(surface,side){
    if(!byId("reader").classList.contains("comicPage") || otherDialog() ||
        document.getSelection()?.isCollapsed===false || surface!==pageSurface())return;
    if(!side){
      if(comicPage.back())return;
      setFocus(mode()?undefined:"page",true,true);
    }else if(comicPdf(surface) && surface.scrollWidth<=surface.clientWidth+2){
      controls.run(()=>pageStep(surface,side));
    }
  }
  function setFocus(next,align=true,fromPanel=false) {
    const previous=mode();
    if (next===previous) return;
    stopTimed?.();
    const edition=previous==="edition" || next==="edition" ? editionView : null;
    const bookmark=align && edition?.textMap && !edition.fixed ? viewportPosition(edition) : null;
    // Keep the same visible line when the controls above the article change height.
    const surface=previous==="edition" || next==="edition" ? null : pageSurface();
    const comic=surface && byId("reader").classList.contains("comicPage");
    const restore=comic && comicPdf(surface) && preservePanel(surface,!!next);
    const rect=surface?.getBoundingClientRect();
    const visible=rect && rect.top<innerHeight && rect.bottom>0;
    clearTimeout(revealTimer);
    root.classList.remove("showFocusExit");
    if (next) root.dataset.readingFocus=next;
    else delete root.dataset.readingFocus;
    if(edition?.pager)edition.pager.reflow();
    else if(bookmark!=null)scrollToCompact(edition,bookmark);
    if(restore)restore();
    if (align && surface && !comic) {
      if (visible) {
        const delta=surface.getBoundingClientRect().top-rect.top;
        if(surface.id==="text" && root.dataset.readingTheme)shiftReadingSurface(surface,delta);
        else window.scrollBy(0,delta);
      }
      else if (next) surface.scrollIntoView({block:"start"});
    }
    if(next==="page" && surface?.id==="text" && root.dataset.readingTheme){
      // Leave the first screen clear. A centre tap or Tab reveals the dock.
      const reader=byId("reader");
      const temporary=!reader.hasAttribute("tabindex");
      if(temporary)reader.tabIndex=-1;
      reader.focus({preventScroll:true});
      if(temporary)reader.removeAttribute("tabindex");
    }else if(fromPanel){
      // A tap on the art should immediately leave the entire page clear.
      // Keep keyboard navigation on the reader instead of a hidden button.
      byId("reader").focus({preventScroll:true});
    } else if (next) {
      reveal();
      exitButton()?.focus({preventScroll:true});
    } else if (previous && align) {
      const anchor=byId(previous==="edition"?"enterEditionFocus":"enterReadingFocus");
      (anchor?.offsetHeight ? anchor : byId("moreReading"))?.focus({preventScroll:true});
    }
  }
  function back() {
    if (otherDialog()) return false;
    if (byId("editionDialog")?.open && byId("editionDialog").classList.contains("editionOptionsOpen")){
      hideEditionPanel();
      return true;
    }
    if (typeof comicPage!=="undefined" && comicPage.back()) return true;
    if (!mode()) return textTools.closeExtra();
    setFocus(undefined);
    return true;
  }
  function escape(event) {
    if(event.key==="Tab" && mode()==="page" && root.dataset.readingTheme &&
       !root.classList.contains("showFocusExit") && !otherDialog()){
      event.preventDefault();
      toggleTools();
      exitButton().focus({preventScroll:true});
      return;
    }
    if (event.key==="Escape" && back()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  // Touch distances are measured in displayed pixels, also for scaled publication sheets.
  function bind(surface,{active,trackSwipe=active,scale=()=>1,step,blockedTarget,clickCenter=false}) {
    const doc=surface.ownerDocument || surface;
    const win=doc.defaultView;
    const targetBlocked=t=>t?.closest?.(blockedTarget);
    const prose=["text","flowText","flowPrevious"].includes(surface.id);
    const selected=()=>doc.getSelection()?.isCollapsed===false;
    const pagedY=()=>prose && surface.id!=="flowPrevious" && root.hasAttribute("data-vertical-screens");
    let start=null, timer=0, pending=null, lastTouch=-1000;
    function clear(){start=null;pending=null;win.clearTimeout(timer);}
    surface.addEventListener("touchstart",e=>{
      const t=e.touches[0];
      const double=pending && t && Math.hypot(t.clientX-pending.x,t.clientY-pending.y)<36;
      clear();
      if(t && e.touches.length===1 && trackSwipe() && !targetBlocked(e.target) && !selected())
        start={x:t.clientX,y:t.clientY,id:t.identifier,at:performance.now(),moved:false,double,vertical:pagedY()};
    },{passive:true});
    surface.addEventListener("touchmove",e=>{
      if(e.touches.length!==1){clear();return;}
      if(!start)return;
      if(!trackSwipe() || selected()){clear();return;}
      const dx=(e.touches[0].clientX-start.x)*scale(),dy=(e.touches[0].clientY-start.y)*scale();
      // Keep native vertical scrolling except for explicit screen turns.
      if((!start.vertical && Math.abs(dy)>14 && Math.abs(dy)>Math.abs(dx)) ||
          (!start.moved && prose && performance.now()-start.at>420)){
        clear();
        return;
      }
      if(Math.hypot(dx,dy)>14)start.moved=true;
      if(e.cancelable && ((Math.abs(dx)>10 && Math.abs(dx)>1.7*Math.abs(dy)) ||
          (start.vertical && pagedY() && Math.abs(dy)>10 && Math.abs(dy)>1.7*Math.abs(dx))) &&
          (win.visualViewport?.scale || 1)<=1.02)e.preventDefault();
    },{passive:false});
    surface.addEventListener("touchcancel",clear,{passive:true});
    surface.addEventListener("contextmenu",clear);
    surface.addEventListener("touchend",e=>{
      lastTouch=performance.now();
      const from=start,t=e.changedTouches[0];start=null;
      if(!from || !t || t.identifier!==from.id || e.touches.length || !trackSwipe() || selected() ||
          targetBlocked(e.target) || (win.visualViewport?.scale || 1)>1.02) return;
      const dx=(t.clientX-from.x)*scale(),dy=(t.clientY-from.y)*scale(),now=performance.now();
      const vertical=from.vertical && pagedY() && Math.abs(dy)>=48 && Math.abs(dy)>1.7*Math.abs(dx);
      if(vertical || (Math.abs(dx)>=48 && Math.abs(dx)>1.7*Math.abs(dy))){
        if(!from.moved && prose && now-from.at>420)return;
        if(e.cancelable)e.preventDefault();
        if(active())step((vertical?dy:dx)<0?1:-1);
        return;
      }
      // Comic taps are resolved by the same pointer handler as double tap
      // magnification. This recognizer still owns PDF horizontal swipes.
      if(!active() || comicPdf(surface))return;
      const text=prose && root.dataset.readingTheme;
      if(e.target.closest?.("[data-reading-note]"))return;
      if((!mode() && !text) || from.moved || Math.hypot(dx,dy)>12 || now-from.at>320)return;
      const bounds=surface.nodeType===9 ? {left:0,width:win.innerWidth} : surface.getBoundingClientRect();
      const x=(t.clientX-bounds.left)/bounds.width;
      const side=x<.28?-1:x>.72?1:0;
      if(from.double)return;
      const focused=mode(), first=surface.firstChild;
      let dir=side;
      if(text && side){
        const prefs=textTapSettings();
        if(!focused && !prefs.normal)return;
        dir=side<0?prefs.left:prefs.right;
        if(!dir)return;
      }
      // Do not navigate on a double tap, a selection, or a delayed tap
      // belonging to an article that has since been replaced.
      pending={x:t.clientX,y:t.clientY};
      timer=win.setTimeout(()=>{
        pending=null;
        if(!active() || selected() || focused!==mode() || first!==surface.firstChild ||
            (win.visualViewport?.scale || 1)>1.02)return;
        if(dir)step(dir);
        else if(text && focused)toggleTools();
        else if(focused)reveal();
        else if(!textTools.toggleExtra() && byId("findJumps").hidden)byId("openTypeset").click();
      },320);
    },{passive:false});
    if(clickCenter)surface.addEventListener("click",e=>{
      if(!comicPdf(surface) && active() && !e.target.closest?.("[data-reading-note]") && !targetBlocked(e.target) && !selected() &&
          !e.sourceCapabilities?.firesTouchEvents && e.pointerType!=="touch" && performance.now()-lastTouch>500) {
        if(prose && root.dataset.readingTheme){
          if(mode())toggleTools();
          else if(e.detail===1){
            const box=surface.getBoundingClientRect(),x=(e.clientX-box.left)/box.width;
            if(x>=.28 && x<=.72){
              const first=surface.firstChild;
              win.clearTimeout(timer);
              timer=win.setTimeout(()=>{
                if(active() && !selected() && !mode() && first===surface.firstChild)textTools.toggleExtra();
              },320);
            }
          }else win.clearTimeout(timer);
        }else if(mode())reveal();
      }
    });
  }

  function textStep(dir){
    // Android volume keys call this directly without a DOM key event.
    stopTimed?.();
    if(byId("editionDialog")?.open && editionView?.pager){
      if(!otherDialog() && !document.body.hasAttribute("aria-busy"))controls.run(()=>turnEditionScreen(dir));
      return true;
    }
    if(!root.dataset.readingTheme || document.querySelector("dialog[open]") || pageSurface()?.id!=="text")return false;
    controls.run(()=>pageStep(byId("text"),dir));
    return true;
  }
  // Manual reading and timed turns own independent deadlines. Share a
  // single foreground screen request and release late grants after exit.
  function readingLight({dismiss,showTurns,pause}){
    const entry=byId("openLight"),panel=byId("lightSettings"),off=byId("lightOff");
    const info=byId("lightInfo"),auto=byId("lightAuto");
    const key="reader.text.lightDuringTurns";
    const native=navigator.userAgent.includes("FamilyTextScreen/1");
    const available=()=>native ? !!port : isSecureContext && typeof navigator.wakeLock?.request==="function";
    const unavailable="当前环境不支持亮屏。可使用新版 Android 应用或支持亮屏的 HTTPS 浏览器。";
    let port,manual=0,automatic=0,expiry,request,serial=0;
    function render(){
      entry.setAttribute("aria-pressed",String(!!manual && !!request?.held));
      off.hidden=!manual;
      byId("lightTimes").hidden=!available();
      byId("lightAutoRow").hidden=!available();
      const remaining=Math.max(1,Math.ceil((manual-Date.now())/60000));
      info.textContent=!available() ? unavailable : manual ?
        (request?.held ? "剩余约 "+remaining+" 分钟。可重新选择时长。" : "正在申请亮屏…") :
        "仅本次阅读生效。退出这本书、切到后台或到时，屏幕恢复系统休眠设置。";
    }
    function release(){
      const old=request;
      request=null;
      if(!old)return;
      clearTimeout(old.timeout);
      if(old.port){
        try{old.port.postMessage("light:off");}catch{}
      }
      old.lock?.release().catch(()=>{});
    }
    function reset(){
      clearTimeout(expiry);
      manual=automatic=0;
      release();
      render();
    }
    function denied(item){
      if(request!==item)return;
      const ended=item.until<=Date.now()+250;
      reset();
      if(!ended && !document.hidden)textTools.notify("系统未保持亮屏，屏幕将按系统设置休眠。",true);
    }
    function granted(item){
      clearTimeout(item.timeout);
      if(request!==item || document.hidden || item.until<=Date.now()){
        if(request===item)reset();
        else item.lock?.release().catch(()=>{});
        return;
      }
      item.held=true;
      render();
      if(manual && !automatic)textTools.notify("本次阅读亮屏 "+Math.ceil((manual-Date.now())/60000)+" 分钟");
    }
    function sync(){
      const now=Date.now();
      if(manual<=now)manual=0;
      if(automatic<=now)automatic=0;
      const until=Math.max(manual,automatic);
      if(!until || document.hidden || !root.dataset.readingTheme)return reset();
      if(request?.until===until)return render();
      if(!available())return reset();
      if(request && !native){
        request.until=until;
        return render();
      }
      if(request)clearTimeout(request.timeout);
      const item=request={id:++serial,until,port};
      render();
      item.timeout=setTimeout(()=>denied(item),5000);
      if(native){
        try{port.postMessage("light:"+item.id+":"+Math.min(5400000,until-now));}
        catch{denied(item);}
      }else{
        try{
          navigator.wakeLock.request("screen").then(lock=>{
            item.lock=lock;
            if(lock.released)return denied(item);
            lock.addEventListener("release",()=>denied(item),{once:true});
            granted(item);
          }).catch(()=>denied(item));
        }catch{denied(item);}
      }
    }
    entry.onclick=()=>{
      showTurns();
      byId("tapSettings").hidden=true;
      panel.hidden=false;
      render();
      byId("readingSheet").scrollTop=0;
      (available()?panel.querySelector("[data-light]"):byId("lightBack")).focus({preventScroll:true});
    };
    byId("lightBack").onclick=()=>{showTurns();entry.focus();};
    function setManual(minutes){
      clearTimeout(expiry);
      manual=minutes ? Date.now()+minutes*60000 : 0;
      if(manual)expiry=setTimeout(()=>{
        manual=0;sync();
        if(!automatic)textTools.notify("阅读亮屏已到时");
      },minutes*60000);
      dismiss();
      sync();
    }
    for(const b of panel.querySelectorAll("[data-light]"))b.onclick=()=>setManual(Number(b.dataset.light));
    off.onclick=()=>{setManual(0);textTools.notify("已恢复系统休眠设置");};
    return {
      reset,
      setup(open){
        panel.hidden=true;
        if(open)auto.checked=textChoice(key)!=="off";
        render();
        return available();
      },
      timer(until){
        if(until && available())saveTextChoice(key,auto.checked?"on":"off");
        automatic=until && auto.checked ? until : 0;
        sync();
      },
      attach(channel){
        if(!native)return;
        if(port && port!==channel)reset();
        port=channel;
        render();
      },
      receive(message){
        if(message==="light:paused")return pause();
        if(!request?.port)return;
        if(message==="light:held:"+request.id)granted(request);
        if(message==="light:ended:"+request?.id)denied(request);
      }
    };
  }

  // Only foreground reading can advance automatically. Keep a single
  // screen in flight and begin each interval after the position is saved.
  function timedReading({dismiss,canContinue}){
    const dock=byId("readingDock"),progress=byId("openProgress");
    const gap=byId("screenSeconds"),limit=byId("screenMinutes"),start=byId("startScreens");
    const normal=byId("tapSettings"),settings=byId("screenSettings");
    const badge=byId("screenClock"),status=byId("screenStatus");
    const key="reader.text.screenSeconds";
    let active,timer,deadline;
    const light=readingLight({dismiss,showTurns:()=>setup(false),pause:reset});
    function reset(){
      light.reset();
      stop();
    }
    function stop(message){
      if(!active)return;
      active.pending.abort();
      active=null;
      clearTimeout(timer);
      clearTimeout(deadline);
      light.timer(0);
      badge.hidden=true;
      progress.hidden=false;
      if(message)textTools.notify(message);
    }
    const manual=()=>stop("自动翻屏已停止");
    stopTimed=manual;
    const speaking=()=>byId("speechStop")?.hidden===false;
    const searching=()=>!byId("findJumps").hidden;
    function ready(){
      return root.dataset.readingTheme && !document.hidden && !otherDialog() &&
        !byId("editionDialog")?.open && !byId("reader").hidden && pageSurface()===byId("text") &&
        document.getSelection()?.isCollapsed!==false && !speaking() && !searching() &&
        !document.body.hasAttribute("aria-busy") && !root.classList.contains("showFocusExit");
    }
    function setup(open){
      settings.hidden=!open;
      normal.hidden=open;
      const canLight=light.setup(open);
      if(!open)return;
      const saved=textChoice(key);
      gap.value=Array.from(gap.options).some(o=>o.value===saved)?saved:"20";
      limit.value="30";
      start.disabled=speaking() || searching();
      status.textContent=speaking() ? "请先停止朗读。" : searching() ? "请先关闭正文搜索结果。" : "触屏、滚轮、按键或离开页面都会停止翻屏。"+(canLight?"":"此环境将按系统设置休眠。");
    }
    byId("openScreens").onclick=()=>{setup(true);gap.focus({preventScroll:true});};
    byId("backToTaps").onclick=()=>{setup(false);byId("openScreens").focus({preventScroll:true});};
    badge.onclick=()=>{manual();progress.focus({preventScroll:true});};
    for(const type of ["pointerdown","wheel","keydown","touchstart"])
      document.addEventListener(type,event=>{
        if(active && !(badge.contains(event.target) && type!=="wheel" &&
          (type!=="keydown" || ["Enter"," "].includes(event.key))))manual();
      },{capture:true,passive:true});
    window.addEventListener("pagehide",reset);
    window.addEventListener("blur",manual);
    document.addEventListener("visibilitychange",()=>{if(document.hidden)reset();});
    document.addEventListener("selectionchange",()=>{if(!document.getSelection()?.isCollapsed)manual();});
    document.addEventListener("click",event=>{if(active && !badge.contains(event.target))manual();},true);
    function schedule(session){
      if(active!==session)return;
      if(!ready())return manual();
      const left=session.until-Date.now();
      if(left<=0)return stop("已到定时结束时间");
      const wait=session.next-performance.now();
      if(wait<=0)return advance(session);
      badge.querySelector("b").textContent=Math.ceil(wait/1000)+" 秒";
      timer=setTimeout(()=>schedule(session),Math.min(1000,left,wait));
    }
    async function advance(session){
      let moved=false;
      const surface=byId("text"),first=surface.firstChild,y=scrollY;
      await controls.run(async()=>{
        await pageStep(surface,1,canContinue,session.pending.signal);
        moved=surface.firstChild!==first || scrollY!==y;
      });
      if(active!==session)return;
      if(!moved)return stop(); // Preserve any error reported by the normal turn path.
      const {bottom}=readingViewport();
      if(byId("next").disabled && !readingLines(surface).some(line=>line.bottom>bottom))
        return stop("已到末屏，自动翻屏结束");
      session.next=performance.now()+session.interval;
      schedule(session);
    }
    start.onclick=()=>{
      if(speaking() || searching())return setup(true);
      const interval=Number(gap.value)*1000;
      const minutes=Number(limit.value);
      if(!interval || !minutes || active)return;
      saveTextChoice(key,gap.value);
      dismiss();
      hideTools();
      if(!ready())return textTools.notify("请结束选字或其他操作后再开启自动翻屏。");
      if(byId("nextScreen").disabled)return textTools.notify("已经是最后一屏");
      active={pending:new AbortController(),interval,next:performance.now()+interval,until:Date.now()+minutes*60000};
      // A delayed page read must also respect the sleep timer.
      deadline=setTimeout(()=>stop("已到定时结束时间"),minutes*60000);
      progress.hidden=true;
      badge.hidden=false;
      textTools.notify("每 "+gap.value+" 秒翻一屏，"+minutes+" 分钟后停止");
      light.timer(active.until);
      schedule(active);
    };
    return {reset,setup,light};
  }

  async function pageStep(surface,dir,canContinue,signal) {
    if(comicPdf(surface)) {
      const room=dir>0 ? surface.scrollHeight-surface.clientHeight-surface.scrollTop : surface.scrollTop;
      if(room>2) {
        surface.scrollBy(0,dir*Math.min(room,Math.round(surface.clientHeight*.86)));
        return;
      }
    }
    const text=surface.id==="text" && root.dataset.readingTheme;
    if(text)return bookNavigator.screen(dir,signal,canContinue,controls.turn);
    const rect=surface.getBoundingClientRect();
    const distance=dir>0 ? rect.bottom-innerHeight : -rect.top;
    if(distance>(surface.id==="text"?2:18)){
      window.scrollBy(0,dir*Math.min(Math.round(innerHeight*.86),Math.ceil(distance)));
      return;
    }
    if(byId(dir>0?"next":"prev").disabled)return;
    if(canContinue && !canContinue())return;
    await controls.turn(dir,signal);
    if(signal?.aborted)return;
    if(byId("reader").hidden || byId("editionDialog")?.open || !surface.getClientRects().length)return;
    surface.scrollIntoView({block:dir>0?"start":"end"});
  }

  function init(config) {
    controls=config;
    byId("enterReadingFocus").onclick=()=>{
      if(typeof comicPage!=="undefined")comicPage.fold();
      setFocus("page");
    };
    byId("exitReadingFocus").onclick=()=>setFocus(undefined);
    document.addEventListener("keydown",escape,true);
    document.addEventListener("click",event=>{
      if(!mode() || !event.target.matches?.("html,body,main,#reader,.reading,#editionStage,#comicReader"))return;
      if(mode()==="page" && root.dataset.readingTheme)toggleTools();
      else reveal();
    });
    // The centre of a phone can fall on the previous/next chapter preview.
    // Turn the active article, never the clipped, read-only preview itself.
    for(const id of ["text","pdfScroll","flowText","flowPrevious"]){
      const surface=byId(id);
      const preview=id==="flowText" || id==="flowPrevious";
      bind(surface,{
        active:()=>!byId("reader").hidden && !surface.hidden && !document.querySelector("dialog[open]") &&
          (!preview || (root.dataset.readingTheme && surface.getClientRects().length)) &&
          !document.body.hasAttribute("aria-busy") && (id!=="pdfScroll" || surface.scrollWidth<=surface.clientWidth+2),
        blockedTarget:"a,button,input,select,textarea,summary,mark[data-id],figure",
        step:dir=>config.run(()=>pageStep(preview?byId("text"):surface,dir)),clickCenter:true
      });
    }
  }
  function sheet(view,item) {
    const doc=item.doc,win=doc.defaultView;
    const writingMode=()=>win.getComputedStyle(doc.body || doc.documentElement).writingMode;
    const vertical=()=>writingMode().startsWith("vertical");
    const scroller=doc.scrollingElement || doc.documentElement;
    doc.documentElement.style.overscrollBehaviorX="contain";
    // The next swipe can start while the previous screen is still saving.
    // Claim horizontal movement inside the book before the browser goes
    // back in history. Commit a turn only if the reader is ready on release.
    const trackSwipe=()=>editionView===view && view.sheets?.includes(item) && !otherDialog() &&
      (item.fixed || vertical() || scroller.scrollWidth<=win.innerWidth+2);
    doc.addEventListener("keydown",escape,true);
    bind(doc,{
      trackSwipe,active:()=>!document.body.hasAttribute("aria-busy") && trackSwipe(),
      scale:()=>item.scale || 1,
      blockedTarget:item.fixed?"a,button,input,select,textarea":"a,button,input,select,textarea,img,svg,video,audio",
      clickCenter:true,
      step:dir=>controls.run(async()=>{
        if(view.pager)return turnEditionScreen(view.pager.direction(dir));
        let n=editionSheetStep(view,dir>0?"ArrowRight":"ArrowLeft");
        if(!item.fixed){
          const sideways=vertical();
          const rtl=sideways && writingMode()==="vertical-rl";
          const position=sideways?Math.abs(win.scrollX):win.scrollY;
          const viewport=sideways?win.innerWidth:win.innerHeight;
          const extent=sideways?scroller.scrollWidth:scroller.scrollHeight;
          if(rtl)n=-dir;
          const distance=n>0?extent-viewport-position:position;
          if(distance>12){
            const delta=Math.min(Math.round(viewport*.86),distance)*dir;
            win.scrollBy(sideways?delta:0,sideways?0:delta);
            return;
          }
        }
        if(byId(n>0?"editionNext":"editionPrev").disabled)return;
        await moveEdition(n);
        if(editionView===view && !view.fixed && n<0){
          const prev=view.frame.contentWindow;
          const writing=prev.getComputedStyle(view.doc.body).writingMode;
          const end=view.doc.scrollingElement || view.doc.documentElement;
          if(writing.startsWith("vertical"))prev.scrollTo((writing==="vertical-rl"?-1:1)*end.scrollWidth,0);
          else prev.scrollTo(0,end.scrollHeight);
        }
      })
    });
  }
  function editionControls() {
    byId("enterEditionFocus").onclick=()=>setFocus("edition");
    byId("exitEditionFocus").onclick=()=>setFocus(undefined);
  }
  return {init,sheet,editionControls,back,reveal,hideTools,textStep,timedReading,comicTap,
    close:()=>setFocus(undefined,false),
    editionClosed:()=>{if(mode()==="edition")setFocus(undefined,false);},
    focused:()=>Boolean(mode())};
})();
