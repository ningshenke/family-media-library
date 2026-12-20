"use strict";

const room = (() => {
  const paths = {
    number: "M10 4 6 20M18 4l-4 16M4 9H21M3 15H20",
    left: "m15 5-7 7 7 7",
    right: "m9 5 7 7-7 7",
    list: "M4 6h.1M4 12h.1M4 18h.1M9 6h11M9 12h11M9 18h11",
    person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2Z",
    home: "M3 10l9-7 9 7v10H15v-7H9v7H3Z",
    play: "M8 5v14l11-7Z",
    expand: "M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6",
    pause: "M8 5v14M16 5v14",
    previous: "M6 5v14M19 5v14L9 12Z",
    next: "M18 5v14M5 5v14l10-7Z",
    close: "M6 6l12 12M18 6 6 18",
    hide: "M3 3l18 18M9 5.5Q18 3 22 12q-1 2-3 4M5.5 7Q3 9 2 12q5 9 14 6M10 10a3 3 0 0 0 4 4",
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
    details: "M3 4h18v16H3ZM7 8h4v5H7Zm8 0h2m-2 4h2M7 16h10",
    search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
    sliders: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
    upload: "M12 16V3m-5 5 5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
    download: "M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
    film: "M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4",
    highlight: "M3 20h9M5 16l5 2 11-11-5-5L5 13v3ZM13 5l5 5",
    note: "M16 4H5v16h14v-8M10 14l1-4 8-8 3 3-8 8Z",
    shelfAdd: "M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5ZM9 10h6m-3-3v6",
    swap: "M3 8h17l-4-4m5 12H4l4 4",
    bookmark: "M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5Z",
    key: "M14 12a6 6 0 1 1-3-3L18 2h4v5h-3v3h-3Z",
    history: "M3 11a9 9 0 1 1 2 7M3 4v7h6M12 7v5l3 2",
    refresh: "M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5",
    exit: "M11 4H4v16h7m-1-8h11m-5-5 5 5-5 5",
    tune: "M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m8 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
    dots: "M5 12h.1m6.9 0h.1m6.9 0h.1",
    folder: "M2 7V5a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Zm0 2h20",
    order: "M7 4v16m-4-4 4 4 4-4M12 5h9m-9 5h6m-4 5h2",
    plus: "M12 5v14M5 12h14",
    up: "M12 20V4m-7 7 7-7 7 7",
    down: "M12 4v16m-7-7 7 7 7-7",
    addSong: "M3 6h16M3 11h10M3 16h6m4 1h8m-4-4v8",
    locate: "M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 2v4m0 12v4M2 12h4m12 0h4m-11-2v4l3-2Z",
    rewind15: "M6 6a9 9 0 1 1-3 7M6 1v5h5",
    poster: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 16l5-5 4 4 3-3 6 6M17.5 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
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

  const compact=matchMedia("(max-width:900px)");
  const hub=document.getElementById("memberHub"),profile=document.getElementById("profileMenu");
  const accountButton=profile.querySelector("summary");
  const nav=document.getElementById("navigation"),shortcut=document.getElementById("moreViews");
  const entry=name=>nav.querySelector('button[data-view="'+name+'"]');
  const pinKey=()=>user ? "reader.navigation.audio."+user.id : null;
  let owner, pinned="music";
  const phone=matchMedia("(max-width:720px)");
  const desk=matchMedia("(min-width:1100px)");
  const styleKey=(wide=false)=>"reader.home."+(wide?"desktop.":"")+"style."+user.id;
  let simple=true,wideSimple=true;
  function homeStyles(){
    for(const option of $("homePreference").children)
      option.setAttribute("aria-pressed",String(simple===(option.dataset.homeStyle==="simple")));
    $("phoneHomeChoice").hidden=!phone.matches;
    $("memberLayout").querySelector("small").textContent=phone.matches?"主题、首页、底栏":"主题、底栏";
    $("deskHomeToggle").hidden=!desk.matches;
    $("deskHomeToggle").setAttribute("aria-checked",String(wideSimple));
    const brief=!!user && simple && phone.matches;
    const wide=!!user && wideSimple && desk.matches;
    const section=$("collection");
    if(section.classList.contains("simpleHome")===brief && section.classList.contains("deskHome")===wide)return;
    section.classList.toggle("simpleHome",brief);
    section.classList.toggle("deskHome",wide);
    placeReads();
    if(user && collection==="shelf" && !$("home").hidden)bookGallery.refreshHome();
  }
  function loadPin(){
    const key=pinKey();
    if(owner===key)return;
    owner=key;
    simple=wideSimple=true;
    if(key)try{
      simple=localStorage.getItem(styleKey())!=="classic";
      wideSimple=localStorage.getItem(styleKey(true))!=="classic";
    }catch{}
    homeStyles();
    pinned="music";
    if(key)try{
      if(localStorage.getItem(key)==="audioBooks")pinned="audioBooks";
    }catch{}
    placeAudio();
  }
  function placeAudio(){
    const useBooks=compact.matches && pinned==="audioBooks";
    const chosen=entry(useBooks?"audioBooks":"music");
    if(chosen.nextElementSibling!==shortcut)shortcut.before(chosen);
    const other=entry(useBooks?"music":"audioBooks");
    const list=compact.matches ? $("memberShortcuts") : $("extraViews");
    if(list.firstElementChild!==other)list.prepend(other);
    // Keep the two real destinations and the member's existing preference.
    // Only the bottom navigation represents the whole listening section.
    for(const item of [chosen,other]){
      const combined=compact.matches && item===chosen;
      const label=item.dataset.view==="music"?"音乐":"有声书";
      item.classList.toggle("listenNav",combined);
      item.replaceChildren(icon(combined?"headset":item.dataset.icon),combined?"收听":label);
      if(combined)item.setAttribute("aria-description","默认打开"+label);
      else item.removeAttribute("aria-description");
    }
    for(const button of $("listenPreference").children)
      button.setAttribute("aria-pressed",String(button.dataset.pin===pinned));
  }
  function expanded(value){
    shortcut.setAttribute("aria-expanded",String(value));
    if(compact.matches)accountButton.setAttribute("aria-expanded",String(value));
    else accountButton.removeAttribute("aria-expanded");
  }
  function closeHub(){
    if(hub.open)hub.close();
    for(const fold of hub.querySelectorAll("details[open]"))fold.open=false;
    expanded(false);
    for(const id of ["hubName","memberBadge","memberRole","preferenceStatus"])$(id).textContent="";
  }
  function layout(){
    const wasOpen=hub.open;
    closeHub();
    profile.open=false;
    // Move the actual buttons. There is one active view, one permission
    // check and one handler per destination at every screen width.
    if(compact.matches){
      if($("openOrganizer"))$("memberShortcuts").before($("openOrganizer"));
      $("memberShortcuts").append(entry("statistics"));
      $("memberServices").append(entry("sources"),$("manageTab"));
      $("memberAccount").append($("changeMyPassword"),$("logout"));
      accountButton.setAttribute("aria-haspopup","dialog");
      accountButton.setAttribute("aria-controls",hub.id);
    }else{
      if($("openOrganizer"))$("extraViews").append($("openOrganizer"));
      $("extraViews").append(entry("sources"),entry("statistics"),$("manageTab"));
      $("profileActions").append($("changeMyPassword"),$("logout"));
      accountButton.removeAttribute("aria-haspopup");
      accountButton.removeAttribute("aria-controls");
    }
    placeAudio();
    if(wasOpen)accountButton.focus({preventScroll:true});
  }
  function openHub(){
    if(!compact.matches || !user || hub.open)return;
    dismiss();
    $("hubName").textContent=user.name;
    $("memberBadge").textContent=$("avatar").textContent;
    $("memberRole").textContent=user.admin?"家庭管理员":"家庭成员";
    expanded(true);
    hub.showModal();
    $("preferenceStatus").classList.add("visuallyHidden");
    hub.scrollTop=0;
  }
  function memberSections(){
    // Keep the actual account and navigation controls. Their permissions,
    // shortcuts and event handlers must survive rotation and sign-in changes.
    const settings=hub.querySelector(".memberSettings");
    const family=$("memberServices");
    const account=$("memberAccount");
    const preferences=element("div","","memberGroups");
    function section(id,heading,caption,symbol,content){
      const fold=element("details");
      const header=element("summary");
      header.id=id;
      header.setAttribute("aria-label",heading);
      header.append(icon(symbol),element("span",heading),element("small",caption),icon("right"));
      fold.append(header,content);
      preferences.append(fold);
      fold.addEventListener("toggle",()=>{
        if(!fold.open || !hub.open)return;
        for(const other of preferences.children)if(other!==fold)other.open=false;
        requestAnimationFrame(()=>{
          if(fold.open && hub.open)fold.scrollIntoView({block:"nearest"});
        });
      });
    }
    settings.before(element("h3","个人设置","memberGroupName"),preferences,
      element("h3","家庭库","memberGroupName"),family);
    section("memberLayout","外观与布局","主题、首页、底栏","grid",settings);
    section("memberSecurity","账号与安全","修改密码、退出登录","key",account);
    const toggle=element("button","简洁首页");
    toggle.type="button";
    toggle.id="deskHomeToggle";
    toggle.dataset.icon="grid";
    toggle.setAttribute("role","switch");
    toggle.title="切换本机电脑首页样式";
    toggle.prepend(icon("grid"));
    $("profileActions").querySelector("[data-appearance-trigger]").after(toggle);
    toggle.onclick=()=>{
      if(!user)return;
      wideSimple=!wideSimple;
      homeStyles();
      try{localStorage.setItem(styleKey(true),wideSimple?"simple":"classic");}
      catch{notice("电脑首页已切换，浏览器无法保存此次偏好");}
      accountButton.focus({preventScroll:true});
    };
  }
  function initHub(){
    // A navigation intercepted by an existing offline worker can still
    // supply the previous HTML during an upgrade. Mount with this script.
    const choice=element("div","","memberPreference");
    choice.id="phoneHomeChoice";
    const variants=element("div");
    variants.id="homePreference";
    variants.setAttribute("role","group");
    variants.setAttribute("aria-label","手机首页");
    for(const [name,label] of [["simple","简洁"],["classic","常规"]]){
      const option=element("button",label);
      option.dataset.homeStyle=name;
      variants.append(option);
    }
    choice.append(element("span","手机首页"),variants);
    $("memberServices").before(choice);
    const pref=$("listenPreference");
    pref.previousElementSibling.textContent="收听默认打开";
    pref.setAttribute("aria-label","收听默认打开");
    for(const item of pref.children)item.setAttribute("aria-label","收听默认打开"+item.textContent);
    memberSections();
    homeStyles();
    layout();
    compact.addEventListener("change",layout);
    phone.addEventListener("change",homeStyles);
    desk.addEventListener("change",homeStyles);
    shortcut.onclick=openHub;
    accountButton.onclick=event=>{
      if(!compact.matches)return;
      event.preventDefault();
      openHub();
    };
    hub.onclose=()=>{if(!hub.open)closeHub();};
    hub.addEventListener("click",event=>{
      if(event.target===hub){
        const r=hub.getBoundingClientRect();
        if(event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom)closeHub();
        return;
      }
      const control=event.target.closest("button,a");
      if(control && !control.dataset.pin && !control.dataset.homeStyle)closeHub();
    },true);
    $("homePreference").onclick=event=>{
      const choice=event.target.closest("[data-home-style]");
      if(!choice || !user || !hub.open)return;
      simple=choice.dataset.homeStyle==="simple";
      homeStyles();
      let saved=true;
      try{localStorage.setItem(styleKey(),choice.dataset.homeStyle);}catch{saved=false;}
      const status=$("preferenceStatus");
      status.classList.toggle("visuallyHidden",saved);
      status.textContent="手机首页已切换到"+choice.textContent+(saved?"":"，浏览器无法保存此次偏好");
    };
    $("listenPreference").onclick=event=>{
      const control=event.target.closest("[data-pin]");
      if(!control || !user || !hub.open)return;
      pinned=control.dataset.pin;
      placeAudio();
      let saved=true;
      try{localStorage.setItem(pinKey(),pinned);}catch{saved=false;}
      const status=$("preferenceStatus");
      status.classList.toggle("visuallyHidden",saved);
      status.textContent="收听默认打开"+control.textContent+(saved?"":"，浏览器无法保存此次偏好");
    };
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
    closeHub();
    loadPin();
    tools(false);
  }
  // Leave room for the phone's bottom navigation and floating audio controls.
  // Read the full scroll height even if a previous placement clipped the list.
  function fitMenu(menu) {
    const list=menu.querySelector(":scope > div"), viewport=window.visualViewport;
    function place(){
      if(!menu.open)return;
      const anchor=menu.getBoundingClientRect();
      const top=viewport?.offsetTop||0;
      let bottom=top+(viewport?.height||innerHeight);
      for(const id of ["rail","miniPlayer"]){
        const bar=$(id),r=bar.getBoundingClientRect();
        if(r.height && r.top>top && getComputedStyle(bar).position==="fixed")
          bottom=Math.min(bottom,r.top);
      }
      const above=anchor.top-top-16,below=bottom-anchor.bottom-16;
      const up=below<list.scrollHeight+2 && above>below;
      menu.toggleAttribute("data-above",up);
      list.style.maxHeight=Math.max(0,Math.floor(up?above:below))+"px";
    }
    const bars=new ResizeObserver(place);
    menu.addEventListener("toggle",()=>{
      if(menu.open){
        list.scrollTop=0;
        place();
        for(const id of ["rail","miniPlayer"])bars.observe($(id));
        window.addEventListener("resize",place);
        window.addEventListener("scroll",place);
        viewport?.addEventListener("resize",place);
        viewport?.addEventListener("scroll",place);
      }else{
        bars.disconnect();
        window.removeEventListener("resize",place);
        window.removeEventListener("scroll",place);
        viewport?.removeEventListener("resize",place);
        viewport?.removeEventListener("scroll",place);
      }
    });
  }
  // Do not let a horizontal gesture activate the button underneath. A second
  // finger or a re-render invalidates the whole gesture, including its end.
  function swipe(row,turn,enabled=()=>true){
    let first,anchor;
    row.addEventListener("touchstart",event=>{
      first=enabled() && event.touches.length===1 ? event.touches[0] : null;
      anchor=row.firstElementChild;
    },{passive:true});
    row.addEventListener("touchcancel",()=>{first=anchor=null;});
    row.addEventListener("touchend",event=>{
      const start=first,origin=anchor,last=event.changedTouches[0];
      first=anchor=null;
      if(!start || !enabled() || event.touches.length || start.identifier!==last?.identifier)return;
      const dx=last.clientX-start.clientX,dy=last.clientY-start.clientY;
      if(Math.abs(dx)<42 || Math.abs(dx)<1.6*Math.abs(dy))return;
      if(event.cancelable)event.preventDefault();
      if(row.isConnected && origin===row.firstElementChild)turn(dx<0?1:-1);
    },{passive:false});
  }
  const phoneIssues=matchMedia("(max-width:720px)");
  function init() {
    // Only the mounted chapter grid receives a change on rotation.
    phoneIssues.addEventListener("change",()=>{
      $("homeIssueGrid")?.dispatchEvent(new Event("layoutchange"));
    });
    const hero=$("lastReading");
    swipe(hero,step=>{
      const direction=step<0?"left":"right";
      const next=hero.querySelector('.readingSwitch [data-direction="'+direction+'"]');
      if(next)next.click();
      else resumeDesk.cycle(step);
    });
    // The panels survive account changes. Bind their gesture only once.
    swipe($("watchShelfCards"),resumeDesk.cycle,()=>$("resumeStrip")?.hidden===false && !busy);
    fitMenu($("bookActions"));
    fitMenu($("shelfOptions"));
    $("speechTools").addEventListener("toggle", () => {
      if ($("speechTools").open) tools(true);
    });
    initHub();
    $("toggleTools").onclick = () => tools($("toggleTools").getAttribute("aria-expanded")!=="true");
    $("closeUploader").onclick = () => {
      placeUploader(false);
      const entry=$("bookUploadEntry");
      (entry.closest("#bookActions") ? $("bookActions").querySelector("summary") : entry).focus();
    };
    document.addEventListener("click", event => {
      const target = event.target;
      const menu = target.closest(".flyout");
      dismiss(target.closest("a,button") && menu !== $("shelfOptions") ? null : menu);
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]") || document.documentElement.dataset.readingFocus) return;
      const menu = document.querySelector(".flyout[open]");
      if (menu) {
        dismiss();
        menu.querySelector("summary").focus();
      } else if (!$("readingOptions").hidden) {
        tools(false);
        $("toggleTools").focus();
      }
    });
  }
  // The series dialog is shared by home and the family book collection.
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

  function jacketButton(group,index,leave){
    const go=button("我的封面",()=>{
      leave?.();
      const menu=readingMenu("我的封面",group.folder.split("/").at(-1));
      bookCovers.chooseJacket(menu,group,index);
      if(!menu.open)menu.showModal();
      menu.querySelector("select").focus({preventScroll:true});
    },"jacketChoice");
    go.setAttribute("aria-haspopup","dialog");
    go.append(icon("right"));
    return go;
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

  function saveSeries(group,current,first=false){
    if(group.summary)return comicSeries.expand(group).then(full=>saveSeries(full,full.chapters[current.slot],first));
    const left=group.chapters.filter(c=>!c.book.onShelf && c.number!=null).length;
    const caption=group.folder.split("/").at(-1)+" · "+current.label+" · "+(left?"还有 "+left+" 话未入架":"仅封面未入架");
    const menu=readingMenu("加入我的书架",caption);
    menu.append(shelfChoices(group,current,first,menu));
    menu.showModal();
  }
  function jumpControl(group,index){
    const jump=button("跳话",()=>comicSeries.choose(group,index,{focusNumber:true}),"jumpToIssue");
    jump.setAttribute("aria-haspopup","dialog");
    return jump;
  }
  // Keep file labels for lookups, accessibility and disambiguation. Only
  // simplify a standalone number, never drop a subtitle or a copy label.
  function issueName(chapter){
    return chapter.number!=null && /^第\d+[话話]$/.test(chapter.label)
      ? "第 "+chapter.number+" 话" : chapter.label;
  }
  // This is a map of actual directory entries, not an estimate from the
  // furthest page. A missing number adds no entry and copies remain selectable.
  function issueOverview(group,numbered,index,onPick) {
    const ranges=comicIssueRanges(numbered);
    if(ranges.length<2 && !onPick)return;
    const state=c=>comicReadingState(c.book.shelf,c.book.page);
    const kinds=[["finished","已读"],["reading","在读"],["new","未读"]];
    const duplicates=numbered.some((c,i)=>i && c.number===numbered[i-1].number);
    const host=element("section","","issueOverview");
    host.setAttribute("aria-label","分话阅读进度");
    const counts=element("div","","issueCounts");
    function shortcut(label,focusIndex,initialFilter="all"){
      const open=button("",()=>onPick ? onPick(focusIndex,initialFilter) :
        comicSeries.choose(group,index,{focusIndex,initialFilter}));
      open.setAttribute("aria-label",label);
      if(!onPick)open.setAttribute("aria-haspopup","dialog");
      return open;
    }
    for(const [key,label] of kinds){
      const entries=numbered.filter(c=>state(c)===key);
      const focus=entries.find(c=>c.index===index) ?? entries[0];
      const control=shortcut("查看"+label+" "+entries.length+" 话",focus?.index,key);
      if(duplicates)control.setAttribute("aria-description","同号分话按文件分别统计");
      control.dataset.kind=key;
      control.disabled=!entries.length;
      control.append(element("i",""),element("span",label),element("strong",entries.length));
      if(entries.length)control.append(icon("right"));
      counts.append(control);
    }
    const grid=element("div","","issueBlocks");
    const pageSize=6;
    const current=ranges.findIndex(r=>r.entries.some(c=>c.index===index));
    let page=Math.max(0,Math.floor(current/pageSize));
    const pages=Math.ceil(ranges.length/pageSize);
    const nav=element("div","","issueBlockNav");
    const label=element("span","");
    label.setAttribute("role","status");
    const move=step=>{
      if(page+step<0 || page+step>=pages)return;
      page+=step;
      draw();
    };
    function arrow(step,name,glyph){
      const control=button("",()=>move(step));
      control.setAttribute("aria-label",name);
      control.append(icon(glyph));
      return control;
    }
    const prev=arrow(-1,"上一页分话进度","left"),next=arrow(1,"下一页分话进度","right");
    nav.append(prev,label,next);
    if(pages>1)swipe(grid,move);
    function draw(){
      label.textContent=(page+1)+" / "+pages;
      prev.setAttribute("aria-disabled",String(!page));
      next.setAttribute("aria-disabled",String(page===pages-1));
      const part=ranges.slice(page*pageSize,(page+1)*pageSize);
      grid.replaceChildren();
      for(const range of part){
        const {entries}=range;
        const here=entries.find(c=>c.index===index);
        const focus=here ?? entries.find(c=>state(c)==="new") ?? entries[0];
        const title=range.label+" 话";
        const control=shortcut(title,focus.index);
        const summary=kinds.map(([key,name])=>name+" "+entries.filter(c=>state(c)===key).length+" 话");
        if(here)summary.unshift("当前第 "+here.number+" 话");
        control.setAttribute("aria-description",summary.join("，"));
        control.title=summary.join(" · ");
        control.classList.toggle("currentBlock",!!here);
        const marks=element("span","","issueMarks");
        marks.setAttribute("aria-hidden","true");
        // Coalesce long runs, so even many copies fit a small phone.
        for(const c of entries){
          const kind=state(c);
          let mark=marks.lastElementChild;
          if(!mark || mark.dataset.kind!==kind || c===here || mark.classList.contains("here")){
            mark=element("i","");
            mark.dataset.kind=kind;
            if(c===here)mark.className="here";
            marks.append(mark);
          }
          mark.style.flexGrow=String(Number(mark.style.flexGrow)+1);
        }
        control.append(element("span",range.label),marks);
        if(onPick){
          const unread=entries.filter(c=>state(c)==="new").length;
          const reading=entries.filter(c=>state(c)==="reading").length;
          const status=here ? "上次 · 第 "+here.number+" 话" : unread===entries.length ? "未读" :
            unread ? "未读 "+unread+" 话" : reading ? "在读 "+reading+" 话" : "全部已读";
          control.append(element("small",status));
        }
        grid.append(control);
      }
    }
    const panel=element("div","");
    panel.append(grid);
    if(pages>1)panel.append(nav);
    // Inside the directory use the existing modal and selection, with
    // no persisted state or nested directory. Home owns its own toggle.
    if(onPick){
      draw();
      host.append(counts,panel);
      return host;
    }
    panel.id="homeIssueMap";
    const preference="reader.home.issueMap."+user.id;
    const toggle=button("阅读总览",()=>{
      expand(panel.hidden);
      try{localStorage.setItem(preference,panel.hidden?"closed":"open");}catch{}
    },"issueMapToggle");
    toggle.setAttribute("aria-controls",panel.id);
    toggle.prepend(icon("chart"));
    toggle.append(icon("right"));
    function expand(open){
      panel.hidden=!open;
      toggle.setAttribute("aria-expanded",String(open));
      if(open && !grid.childElementCount)draw();
    }
    let expanded=false;
    try{expanded=localStorage.getItem(preference)==="open";}catch{}
    expand(expanded);
    panel.prepend(counts);
    host.append(homeJump(group,index,numbered),toggle,panel);
    return host;
  }
  function homeJump(group,index,numbered,compact=false) {
    const form=element("form","","homeJump");
    const input=element("input","");
    input.type="text";
    input.inputMode="numeric";
    input.enterKeyHint="go";
    input.maxLength=18;
    input.autocomplete="off";
    input.setAttribute("aria-label","指定话号");
    input.title=numbered.length===1?"输入话号":"输入话号，"+numbered[0].number+" 至 "+numbered.at(-1).number;
    input.placeholder=compact?"话号":"输入话号";
    const go=element("button","跳转");
    go.type="submit";
    form.append(icon("number"),input,go);
    input.oninput=()=>input.setCustomValidity("");
    form.onsubmit=event=>{
      event.preventDefault();
      const number=comicIssueNumber(input.value);
      if(!Number.isSafeInteger(number)){
        input.setCustomValidity("请输入数字话号，例如 38");
        input.reportValidity();
        return;
      }
      action(async()=>{
        const issue=await comicSeries.resolve({group,index});
        if(!form.isConnected)return;
        const found=issue.group.chapters.filter(c=>c.number===number);
        if(found.length!==1){
          input.focus();
          return comicSeries.choose(issue.group,issue.index,{number});
        }
        input.blur();
        const chapter=found[0];
        return openBook(chapter.book,{issue:{group:issue.group,index:chapter.index}});
      });
    };
    return form;
  }
  let stopCopies;
  function homeCopies(group,index,numbered,mark,compact=false) {
    const current=group.chapters[index];
    const link=issueDownload(group,current.book.id);
    const host=element("div","","homeCopies");
    const manualTitle="打开下载目录，自选分话";
    const hint=element("small",compact?"核对本机下载…":"正在查看本机下载…");
    hint.id="homeCopyHint";
    hint.setAttribute("role","status");
    // Keep this control in the original accessibility tree. Some Android
    // WebViews miss a new sibling added during the initial library load.
    let saved;
    const select=element("button","","homeBatch");
    const label=element("span","选择分话");
    select.value=link;
    select.type="button";
    select.onclick=()=>location.assign(select.value);
    if(compact){
      const info=element("span","","copyInfo");
      info.append(label,hint);
      select.append(icon("download"),info);
      select.setAttribute("aria-describedby",hint.id);
      select.setAttribute("aria-label","下载漫画，选择分话");
    }else{
      const heading=element("div","","copyHeading");
      const title=element("strong","本机离线");
      title.prepend(icon("download"));
      saved=button("",()=>comicSeries.choose(group,index,{initialFilter:"local"}),"savedIssues");
      saved.setAttribute("aria-haspopup","dialog");
      saved.hidden=true;
      heading.append(title,saved);
      const manual=element("a","自选分话","homeDownload");
      manual.href=link;
      manual.setAttribute("aria-label","下载漫画");
      manual.setAttribute("aria-description",manualTitle);
      manual.title=manualTitle;
      manual.prepend(icon("list"));
      select.setAttribute("aria-describedby",hint.id);
      host.append(heading,hint,manual);
      select.append(label);
    }
    const session=token,life=new AbortController();
    let target;
    const read=button("离线读"+(current.number==null?"封面":"第 "+current.number+" 话"),()=>{
      if(!target || token!==session || life.signal.aborted || !host.isConnected)return;
      try{
        sessionStorage.setItem("reader.localIssue",JSON.stringify({...target,time:Date.now()}));
      }catch{throw Error("本页无法暂存选择，请从离线书房打开下载。");}
      location.assign("/offline/#read-copy");
    },"readCopy");
    read.prepend(icon("library"));
    read.hidden=true;
    // A delayed storage open must not block signing out or changing views.
    const retry=element("button","重新核对下载","retryCopy");
    retry.type="button";
    retry.onclick=async()=>{
      const focused=document.activeElement===retry;
      await refresh();
      if(focused && retry.hidden && host.isConnected && document.activeElement===document.body)
        (host.querySelector(".readCopy:not([hidden])") ??
          host.querySelector(".homeBatch:not([hidden]),.homeDownload"))?.focus({preventScroll:true});
    };
    retry.hidden=true;
    host.append(select,read,retry);
    function plan(chapters,copies){
      return comicLocalWindow(chapters.map(c=>({
        id:c.book.id,number:c.number,slot:c.slot,complete:copies.has(c.book.id),
        available:c.book.pages>0 && (comicFormat(c.book.format) || c.book.format==="pdf")
      })),current.book.id);
    }
    let loading;
    stopCopies=()=>{life.abort();loading?.abort();};
    async function refresh(){
      if(document.hidden || life.signal.aborted || token!==session)return;
      loading?.abort();
      const ctrl=loading=new AbortController();
      let copies,owner,suggestion,failed=false;
      retry.disabled=true;
      if(!retry.hidden)hint.textContent="正在核对本机下载…";
      const stale=()=>life.signal.aborted || token!==session || ctrl!==loading || !host.isConnected;
      function showCopy(){
        const {id,format,pages}=current.book,gen=copies?.get(id);
        target=gen && typeof sha256==="function" ?
          {id,key:comicCopyKey(session,owner,id,gen,format,pages)} : null;
        read.hidden=!target;
      }
      try{
        ({owner,copies}=await localIssues(numbered,ctrl.signal));
        if(stale())return;
        showCopy();
        suggestion=plan(group.chapters,copies);
        // Retain the verified local action even if a longer run needs a
        // directory that is no longer reachable. Never suggest a partial run.
        if(group.summary && suggestion.partial){
          const directory=await comicSeries.expand(group);
          if(stale())return;
          const full=await localIssues(directory.chapters,ctrl.signal);
          if(stale())return;
          if(full.owner!==owner){copies=null;showCopy();throw Error("账号已变化");}
          copies=full.copies;
          showCopy();
          suggestion=plan(directory.chapters,copies);
        }
      }catch{
        failed=true;
        suggestion={ahead:[],hint:target && copies?"本话已下载 · 目录暂不可用":"暂时无法读取下载记录"};
      }
      if(stale())return;
      retry.hidden=!failed;
      retry.disabled=false;
      const {ahead,hint:message}=suggestion;
      hint.textContent=copies?.size===0 && ahead.length && !group.summary ?
        (compact?"本机暂无下载":"下载后可在离线书房阅读") : message;
      if(saved){
        // Count the same entries as the directory, including shared files.
        const count=numbered.filter(c=>copies?.has(c.book.id)).length;
        saved.hidden=!count;
        saved.replaceChildren();
        if(count)saved.append("已存 "+count+" 话",icon("right"));
      }
      mark(copies);
      const suggested=ahead.length && typeof sha256==="function";
      select.hidden=!compact && !suggested;
      if(suggested){
        select.value=link+"&ahead="+comicWindowKey(owner,sha256(group.folder),ahead);
        label.textContent="下载 "+comicWindowLabel(ahead);
        select.title="核对分话和大小后开始下载";
      }else{
        select.value=link;
        label.textContent="选择分话";
        select.title=manualTitle;
      }
      select.setAttribute("aria-label",suggested ? label.textContent+"，确认后下载" : "下载漫画，选择分话");
    }
    document.addEventListener("visibilitychange",refresh,{signal:life.signal});
    window.addEventListener("pageshow",event=>{
      if(event.persisted)refresh();
    },{signal:life.signal});
    refresh();
    return host;
  }
  function issuePages(host,group,numbered,index,all,{pick,header,steps}) {
    // Keep the actual chapter index. Numbers may be duplicated or missing.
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
    // Center the actual reading file, including when its number has two copies.
    // Build the other groups outwards from it so swiping back restores that file.
    const modeKey="reader.home.issueGroups."+user.id;
    let grouped=false,starts=[],page=0,start=0,size=8;
    try{grouped=localStorage.getItem(modeKey)==="wide";}catch{}
    const artKey="reader.home.issueArt."+user.id;
    let illustrated=!navigator.connection?.saveData;
    try{
      const choice=localStorage.getItem(artKey);
      if(choice!==null)illustrated=choice==="on";
    }catch{}
    const settings=button("",()=>{
      const issue={group,index}, chapter=group.chapters[index];
      const menu=readingMenu("漫画选项",group.folder.split("/").at(-1)+" · "+issueName(chapter));
      const mode=comicSeries.alternate(chapter.book,issue,()=>menu.close());
      if(mode){
        const tip=element("small",mode.title);
        tip.id="comicModeHint";
        mode.setAttribute("aria-describedby",tip.id);
        menu.append(mode,tip);
      }
      function option(cls,label,hint,checked,change){
        const control=button("",()=>{menu.close();change();layout();},cls);
        control.setAttribute("role","switch");
        control.setAttribute("aria-checked",String(checked));
        control.setAttribute("aria-label",label);
        control.append(element("strong",label),element("small",hint),element("i",""));
        menu.append(control);
      }
      option("issueArtToggle","显示预览图","关闭后只显示话号和阅读状态",illustrated,()=>{
        illustrated=!illustrated;
        try{localStorage.setItem(artKey,illustrated?"on":"off");}catch{}
      });
      if(phoneIssues.matches && numbered.length>5){
        option("issueMode","每组八话","关闭后显示当前话附近的五话",grouped,()=>{
          grouped=!grouped;
          try{localStorage.setItem(modeKey,grouped?"wide":"near");}catch{}
        });
      }
      menu.append(element("small","预览和分组仅影响此账号在本机的首页。","issuePrefsHint"));
      if(group.jacket)menu.append(jacketButton(group,index));
      menu.showModal();
    },"issueSettings");
    settings.title="漫画选项";
    settings.setAttribute("aria-label",settings.title);
    settings.setAttribute("aria-haspopup","dialog");
    settings.append(icon("dots"));
    header.append(settings);
    const bar=element("div","","issuePageBar");
    const heading=element("h2","");
    const toggle=button("选话",()=>{setExpanded(section.hidden,true);render();},"issueToggle");
    toggle.append(icon("right"));
    heading.append(toggle);
    const section=element("div","","issueGrid");
    section.id="homeIssueGrid";
    toggle.setAttribute("aria-controls",section.id);
    const preference="reader.home.issueGrid."+user.id;
    function setExpanded(expanded,remember=false){
      section.hidden=!expanded;
      toggle.setAttribute("aria-expanded",String(expanded));
      if(remember)try{
        localStorage.setItem(preference,expanded?"open":"closed");
      }catch{}
    }
    let expanded=true;
    try{expanded=localStorage.getItem(preference)!=="closed";}catch{}
    setExpanded(expanded);
    const locate=button("回到本话",()=>{page=start;render();row.querySelector("[aria-current]")?.focus();});
    locate.className="returnIssue";
    const row=element("div","","issuePageList");
    let local;
    function markCopies(copies){
      local=copies;
      for(const tile of row.children){
        const downloaded=copies?.has(group.chapters[Number(tile.dataset.index)].book.id);
        const name=tile.querySelector("small")?.textContent;
        tile.querySelector(".copyBadge")?.remove();
        if(downloaded){
          const badge=icon("download");
          badge.classList.add("copyBadge");
          tile.append(badge);
          tile.setAttribute("aria-description",[name,"本机已下载"].filter(Boolean).join("，"));
        }else if(name)tile.setAttribute("aria-description",name);
        else tile.removeAttribute("aria-description");
      }
    }
    const log=issueLog(group,group.chapters[index].book);
    let lastPage;
    const navigation=element("div","","issueRanges");
    const seek=document.createElement("input");
    seek.type="range";
    seek.min="0";
    seek.step="1";
    seek.setAttribute("aria-label","滑动切换分话组");
    const label=element("output","");
    label.setAttribute("aria-hidden","true");
    function moveTo(n){
      const dest=Math.max(0,Math.min(lastPage,n));
      if(dest===page)return;
      page=dest;
      render();
    }
    // Navigate by file order, not by dividing possibly sparse issue numbers.
    // Dragging changes only the displayed choices. A book opens on explicit tap.
    seek.oninput=()=>moveTo(seek.valueAsNumber);
    const change=(step,name,key)=>{
      const control=button("",()=>moveTo(page+step));
      control.setAttribute("aria-label",name);
      control.title=name;
      control.append(icon(key));
      return control;
    };
    const prev=change(-1,"上一组选话","left"), next=change(1,"下一组选话","right");
    navigation.append(label,prev,seek,next);
    function layout(){
      const compact=phoneIssues.matches && !grouped;
      const away=page!==start?starts[page]:null;
      size=compact?5:8;
      const anchor=compact ? Math.min(Math.max(0,current-2),Math.max(0,numbered.length-size)) :
        Math.floor(Math.max(0,current)/size)*size;
      starts=[];
      // The first and last group can be short. Do not overlap, skip or invent files.
      for(let n=anchor%size;n<numbered.length;n+=size)starts.push(n);
      if(starts[0]!==0)starts.unshift(0);
      start=starts.indexOf(anchor);
      lastPage=starts.length-1;
      page=away==null?start:starts.findLastIndex(n=>n<=away);
      seek.max=String(lastPage);
      section.classList.toggle("nearIssues",compact);
      render();
    }
    section.addEventListener("layoutchange",layout);
    function render(){
      prev.disabled=page===0;
      next.disabled=page===lastPage;
      locate.hidden=page===start || current<0;
      row.replaceChildren();
      const shown=numbered.slice(starts[page],starts[page+1]);
      navigation.hidden=!lastPage || (size===5 && page===start);
      toggle.firstChild.textContent=size===5 && page===start && !section.hidden ? "附近分话" : "选话";
      bookCovers.clearIssues();
      row.classList.toggle("illustrated",illustrated);
      const left=shown[0].number,right=shown.at(-1).number;
      const range=(left===right?left:left+"–"+right)+" 话";
      label.value=range;
      seek.value=String(page);
      seek.setAttribute("aria-valuetext",range+"，第 "+(page+1)+" 组，共 "+(lastPage+1)+" 组");
      seek.style.setProperty("--pos",(100*page/Math.max(1,lastPage))+"%");
      for(const c of shown){
        const rank=ranks.get(c);
        const b=c.book;
        const open=button("",()=>openBook(b,{issue:{group,index:c.index}}));
        const state=comicReadingState(b.shelf,b.page);
        const label=state==="finished" ? "已读" : b.page!=null ? "第 "+((b.displayPage??b.page)+1)+" 页" :
          state==="reading" ? "在读" : b.onShelf ? "已在架" : "";
        open.dataset.state=state;
        open.dataset.index=c.index;
        open.title=rank ? c.label+" · "+b.title : c.label;
        open.setAttribute("aria-label",rank ? c.label+"，第 "+rank+" 项，"+b.title : c.label);
        const text=c.number+(size===5?"":" 话")+(rank?" · "+rank:"");
        open.append(bookCovers.issueCaption(text,"issueNumber",!rank && b.pages));
        if(label || !illustrated)open.append(element("small",label || "未读"));
        if(c.index===index)open.setAttribute("aria-current","step");
        if(b.page!=null && b.pages>0){
          const position=(b.page+(b.imageY||0)/10000)/b.pages;
          open.style.setProperty("--at",Math.max(0,Math.min(100,position*100))+"%");
          open.classList.add("hasPosition");
        }
        if(illustrated && !section.hidden)bookCovers.issueArt(open,b,c.number);
        row.append(open);
      }
      markCopies(local);
      steps?.(!section.hidden && page===start && size===5 ? shown : []);
      log?.omit(section.hidden?[]:shown,illustrated);
    }
    if(numbered.length>5)swipe(row,step=>moveTo(page+step));
    row.setAttribute("aria-live","polite");
    bar.append(heading);
    bar.append(locate,jumpControl(group,index),all,pick);
    section.append(row,navigation,issueOverview(group,numbered,index) ?? homeJump(group,index,numbered));
    host.append(bar,section,homeCopies(group,index,numbered,markCopies));
    if(log)host.append(log.panel,log.preview);
    layout();
  }
  function issues({group,index},quickPick) {
    const host = $("homeIssues");
    const chapters = group.chapters;
    const jump = i => openBook(chapters[i].book,{issue:{group,index:i}});
    const all = comicSeries.picker(group,index);
    const row = element("div","","issueShortcuts");
    const numbered=chapters.filter(c=>c.number!==null);
    host.classList.toggle("issuePages",!!quickPick);
    if(quickPick){
      issuePages(host,group,numbered,index,all,quickPick);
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
      go.dataset.index=i;
      go.replaceChildren(element("span",chapter.label,"fullIssue"),element("span",chapter.number+"话","shortIssue"));
      if (i===index) go.setAttribute("aria-current","step");
      row.append(go);
    }
    host.append(element("h2","选话"),row);
    if(numbered.length && at>=0){
      host.classList.add("mixedIssues");
      host.append(homeJump(group,index,numbered,true),homeCopies(group,index,numbered,copies=>{
        for(const tile of row.children){
          const chapter=chapters[Number(tile.dataset.index)];
          const saved=copies?.has(chapter.book.id);
          tile.classList.toggle("onDevice",!!saved);
          if(saved)tile.setAttribute("aria-description","本机已下载");
          else tile.removeAttribute("aria-description");
        }
      },true));
    }else if(numbered.length>4)host.append(jumpControl(group,index));
    if(numbered.length>4){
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
  function addNeighbors(host,{group,index},resume=null){
    const here=group.chapters[index];
    if(here.number==null || here.book.page==null)return;
    const row=element("div","","nearbyIssues");
    row.setAttribute("role","group");
    row.setAttribute("aria-label","相邻分话");
    const destinations=[];
    for(const step of [-1,1]){
      let dest;
      for(let i=index+step;i>=0 && i<group.chapters.length;i+=step){
        const c=group.chapters[i];
        if(c.number!=null && c.number!==here.number){dest=c;break;}
      }
      if(!dest)continue;
      destinations.push(dest);
      const expected=here.number+step;
      const gap=dest.number!==expected;
      const duplicate=group.chapters.some(c=>c.number===dest.number && c!==dest);
      const direction=step<0?"上一话":"下一话";
      const label=gap?"缺第 "+expected+" 话":direction;
      const number=gap?"查看相邻话":(duplicate?"选择 ":"")+dest.number+" 话";
      const item=button("",()=>gap || duplicate
        ? comicSeries.choose(group,index,{number:expected})
        : openBook(dest.book,{issue:{group,index:dest.index}}));
      item.dataset.direction=step<0?"prev":"next";
      if(resume && !gap && !duplicate)item.classList.add("adjacentStep");
      item.title=label+" · "+number;
      item.setAttribute("aria-label",item.title);
      if(gap || duplicate)item.setAttribute("aria-haspopup","dialog");
      item.append(element("span",resume && !gap && duplicate ? number : label));
      if(!resume)item.append(element("strong",number));
      if(step<0)item.prepend(icon("left"));
      else item.append(icon("right"));
      row.append(item);
    }
    if(!row.childElementCount)return;
    if(resume){
      row.insertBefore(resume,row.querySelector('[data-direction="next"]'));
      row.setAttribute("aria-label","继续阅读与换话");
    }
    host.append(row);
    // Only replace the arrows when the same unambiguous destinations have
    // direct shortcuts below the cover. Never hide a gap or a copy choice.
    if(resume && !row.querySelector("[aria-haspopup]")){
      return shown=>row.classList.toggle("stepsInGrid",
        destinations.every(chapter=>shown.includes(chapter)));
    }
  }
  function currentIssue(detail,total){
    total.id="seriesPageCount";
    total.hidden=true;
    const reveal=button(detail,()=>{
      total.hidden=!total.hidden;
      $("homeIssues").classList.toggle("showShortcuts",!total.hidden);
      reveal.setAttribute("aria-expanded",String(!total.hidden));
    },"currentIssue");
    const separator=detail.lastIndexOf(" · ");
    if(separator>=0){
      const location=element("span","");
      location.append(element("span",detail.slice(0,separator)), " · ", element("span",detail.slice(separator+3)));
      reveal.replaceChildren(location);
      reveal.setAttribute("aria-label",detail+"，全套进度");
    }
    reveal.append(icon("right"));
    reveal.setAttribute("aria-expanded","false");
    reveal.setAttribute("aria-controls",total.id);
    reveal.title="全套进度";
    return reveal;
  }
  // One content ID can appear under multiple issue numbers in the same
  // folder. Progress identifies the bytes, not which neighbors to open.
  function chooseLocation(group,book,select){
    const menu=readingMenu("选择话号","以下分话内容相同，共用阅读进度。");
    const choices=element("div","","sameBookChoices");
    for(const c of group.chapters){
      if(c.book.id!==book.id)continue;
      const entry=button(issueName(c),()=>{
        menu.close();
        return select({group,index:c.index});
      });
      entry.setAttribute("aria-label",c.label);
      entry.append(icon("right"));
      choices.append(entry);
    }
    menu.append(choices);
    menu.showModal();
  }
  function resumeBook(book,issue){
    const group=!issue && comicSeries.groupFor(book);
    if(group)return chooseLocation(group,book,choice=>openBook(book,{issue:choice}));
    return openBook(book,{issue});
  }
  function readingOptionsButton(host,title,alternate,add,issue){
    const options=element("button","","readingMore");
    options.setAttribute("aria-label","更多阅读操作");
    options.setAttribute("aria-haspopup","dialog");
    options.title="更多阅读操作";
    options.append(icon("dots"));
    options.onclick=()=>{
      const menu=readingMenu("阅读操作",title);
      const choices=element("div","","homeReadingChoices");
      // Close the sheet before opening a directory or the range picker.
      // Forward to the live controls so that all permission checks,
      // edition selection and keyboard behaviour stay in one place.
      const item=(text,symbol,go)=>{
        const control=element("button",text);
        control.prepend(icon(symbol));
        control.onclick=()=>{
          menu.close();
          if(options.isConnected)go();
        };
        choices.append(control);
      };
      if(issue){
        const reveal=host.querySelector(".currentIssue");
        if(reveal && $("homeIssues").classList.contains("mixedIssues")){
          item("跳话与下载","download",()=>{
            if(reveal.getAttribute("aria-expanded")!=="true")reveal.click();
            $("homeIssues").querySelector(".homeJump input")?.focus();
          });
        }
      }
      if(alternate)item(alternate.textContent,"swap",()=>alternate.click());
      if(add)item(add.title,"shelfAdd",()=>add.click());
      item(host.classList.contains("readingSeries")?"漫画目录":"书籍详情","list",()=>host.querySelector(".homeSeriesTitle").click());
      menu.append(choices);
      menu.showModal();
    };
    return options;
  }
  function recent(books, selected, first, single) {
    const host = $("lastReading");
    stopCopies?.();
    stopCopies=null;
    $("collectionTitle").parentElement.querySelector(".homeDownload,.chooseShelf")?.remove();
    $("homeIssues").hidden = true;
    $("homeIssues").classList.remove("mixedIssues","showShortcuts");
    $("homeIssues").replaceChildren();
    $("otherReading").replaceChildren();
    $("otherReading").hidden=true;
    delete host.dataset.book;
    host.hidden = true;
    host.replaceChildren();
    const distinct=new Map();
    const updated=book=>book.shelf?.lastReadAt??0;
    for(const book of books) {
      if(book.page==null || book.shelf?.mark==="finished")continue;
      const key=comicSeries.groupFor(book) || book.id;
      if(!distinct.has(key) || updated(book)>updated(distinct.get(key)))distinct.set(key,book);
    }
    const recent=homeLayout.selectBooks([...distinct.values()]).slice(0,8);
    if(!recent.length && !first)return;
    const current=Math.max(0,recent.indexOf(selected));
    const last=first?.book ?? recent[current];
    host.dataset.book=last.id;
    if(!single)otherBooks(recent,last);
    const issue = first ? {group:first.group,index:first.recent.index} : comicSeries.context(last);
    const group = issue?.group || comicSeries.groupFor(last);
    const shared=group && !issue;
    const title = group ? group.folder.split("/").at(-1) : last.title;
    const page = (last.displayPage ?? last.page) + 1;
    const labelForIssue=issue && issueName(group.chapters[issue.index]);
    const detail = (issue ? labelForIssue + " · " : shared ? "共用进度 · " : "") + "第 " + page + " / " + last.pages + " 页";
    host.classList.toggle("readingSeries",!!group);
    const solo=single && !shared && group?.chapters.some(c=>c.number!==null);
    host.classList.toggle("soloSeries",!!solo);
    const resume = button(first?"开始阅读":"继续阅读", () => resumeBook(last,issue), "primary");
    if(shared)resume.setAttribute("aria-haspopup","dialog");
    const emptyShelf=group && !books.some(book=>book.onShelf);
    const add = button(group ? "入架" : "加入书架", async () => {
      if (shared)return chooseLocation(group,last,choice=>saveSeries(group,group.chapters[choice.index]));
      if (group) return saveSeries(group,group.chapters[issue.index]);
      else {
        await api("/books/" + last.id + "/shelf", "PUT", {on:true});
        await loadCollection();
      }
    });
    const actions = element("div", "", "bookFoot");
    actions.append(resume);
    const alternate=!solo && !shared && comicSeries.alternate(last,issue);
    if (alternate) actions.append(alternate);
    let pick;
    if(group){
      const count=group.summary?.count ?? group.chapters.filter(c=>c.number!==null).length;
      const browse=choice=>comicSeries.choose(group,choice.index);
      pick=button(solo?"全部 "+count+" 话":shared?"目录":"选话",()=>shared?chooseLocation(group,last,browse):browse(issue),"homePick");
      pick.setAttribute("aria-haspopup","dialog");
      pick.setAttribute("aria-label","选话，共 "+count+" 话");
      pick.prepend(icon("grid"));
      if(!solo){
        pick.append(element("small",String(count)));
        actions.append(pick);
      }
    }
    const top=element("div","","recentHead");
    const count = group ? comicSeries.outside(group).length : (last.onShelf ? 0 : 1);
    if (count) {
      if(group)add.setAttribute("aria-haspopup","dialog");
      add.title=group && !emptyShelf?"选择入架范围":"加入书架";
      add.setAttribute("aria-label",add.title);
      add.classList.add("homeAdd");
      add.replaceChildren(icon("shelfAdd"),element("span",add.textContent));
      (solo?top:actions).append(add);
    }
    const position = element("div","","readingPosition");
    const meter = element("progress","");
    meter.value=positionOf(last);
    meter.setAttribute("aria-label",group ? "本话进度" : "全书进度");
    if(!issue && ["txt","epub","kindle"].includes(last.format)){
      const chapter=element("span","","currentChapter");
      chapter.book=last;
      chapter.hidden=true;
      position.append(chapter);
    }
    let total;
    if (issue) {
      const overall=comicSeries.location(group,issue.index);
      if (overall.at!=null) {
        meter.value=overall.fraction;
        meter.setAttribute("aria-label","全套位置");
        total=element("small","全套第 "+(overall.at+1)+" / "+overall.total+" 页");
      }
    }
    const caption=first?"漫画合集":"最近阅读";
    host.setAttribute("aria-label",caption);
    const label=element("span",caption);
    label.prepend(icon("bookmark"));
    top.prepend(label);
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
    if (first) {
      const count=group.chapters.filter(c=>c.number!=null).length;
      position.replaceChildren(element("p","共 "+count+" 话 · 从"+issueName(first.recent)+"开始"));
    } else {
      const summary=element("div","","homeProgress");
      const percent=personalShelf.percent(meter.value);
      summary.append(meter);
      if(total){
        summary.append(element("span",(solo?"全套位置 ":"全套 ")+percent,"overallPercent"));
        position.append(currentIssue(detail,total));
      }else{
        position.append(element("p",detail));
        summary.append(element("span",percent));
      }
      position.append(summary);
      if(total)position.append(total);
    }
    resume.prepend(icon("library"));
    const heading=element("h2",title);
    heading.title=title;
    host.append(top,heading,position,actions);
    // The compact card shares the original cover and direct reader action.
    // Include the complete title and location even on the narrowest tile.
    const quick=button("",()=>resumeBook(last,issue),"quickRead");
    const at=first?"开始阅读":issue ? issueName(group.chapters[issue.index])+" · "+page+"/"+last.pages : "第 "+page+" 页";
    quick.title=title+" · "+detail;
    quick.setAttribute("aria-label",resume.textContent+"《"+title+"》 "+detail);
    if(shared)quick.setAttribute("aria-haspopup","dialog");
    quick.append(icon("library"),element("strong",title),element("span",at));
    if(!first){
      quick.classList.add("hasPosition");
      quick.style.setProperty("--at",meter.value*100+"%");
    }
    host.append(quick);

    const steps=issue && !first && (single || last.page===last.pages-1)
      ? addNeighbors(solo?actions:host,issue,solo?resume:null) : null;
    const details=issue ? issues(issue,solo?{pick,header:top,steps}:null) : shared ? pick : null;
    if(total && $("homeIssues").classList.contains("mixedIssues")){
      const reveal=host.querySelector(".currentIssue");
      reveal.setAttribute("aria-controls",total.id+" homeIssues");
      reveal.setAttribute("aria-description","展开查看全套进度、跳转话号和下载");
      reveal.title="全套进度、跳转与下载";
    }
    const titleLink=element("button",title,"homeSeriesTitle");
    titleLink.append(icon("right"));
    titleLink.setAttribute("aria-haspopup","dialog");
    titleLink.onclick=()=>{
      if(!details)return bookGallery.details({book:last,cover:last,title});
      // Follow the visible picker even when rotating without a redraw.
      (pick.getClientRects().length ? pick : details).click();
    };
    heading.replaceChildren(titleLink);
    if(!solo)actions.append(readingOptionsButton(host,title,alternate,count?add:null,issue));
    bookCovers.mount(host,group?.art.book || last,title,details ? titleLink : resume,group?.previewPdf);
    host.hidden=false;
    if(details){
      const jacket=host.querySelector(".jacket");
      jacket.title="查看漫画详情与选话";
      jacket.setAttribute("aria-haspopup","dialog");
      jacket.setAttribute("aria-label","查看《"+title+"》详情与选话");
    }
    if(single && shared){
      const log=issueLog(group,last);
      if(log){
        $("homeIssues").classList.add("issuePages");
        $("homeIssues").append(log.panel,log.preview);
        $("homeIssues").hidden=false;
        log.omit([],false);
      }
    }
    return {id:last.id,group,issue,first,solo:solo || !!(single && shared)};
  }
  function positionOf(book){
    const page=book.displayPage??book.page;
    return book.imageY==null ? (book.shelf?.progress ?? page/book.pages)
      : (page+book.imageY/10000)/book.pages;
  }
  function readingShortcut(book,issue,title,detail){
    const item=button("",()=>resumeBook(book,issue));
    const group=issue?.group ?? comicSeries.groupFor(book);
    bookCovers.mount(item,group?.art.book||book,title,null,group?.previewPdf);
    const copy=element("span","","previousCopy");
    const meter=element("progress","");
    const location=issue ? comicSeries.location(issue.group,issue.index) : null;
    meter.value=location?.at!=null ? location.fraction : positionOf(book);
    meter.setAttribute("aria-label",location?.at!=null?"全套位置":issue?"本话位置":"全书进度");
    copy.append(element("strong",title));
    if(!issue && ["txt","epub","kindle"].includes(book.format)){
      const chapter=element("span","","currentChapter");
      chapter.book=book;
      chapter.hidden=true;
      copy.append(chapter);
    }
    copy.append(element("span",detail),meter);
    item.append(copy,icon("right"));
    item.title=title+" · "+detail;
    return item;
  }
  // Keep one mounted copy per work, including the current member's cover.
  // Moving it across the breakpoint must not reread the library or reset
  // a manga jump, a player or the choice in the reading carousel.
  const tallHome=matchMedia("(min-height:560px)");
  function placeReads(){
    const list=$("otherReading");
    if(!list.childElementCount)return;
    const home=$("homeResume"), section=$("collection");
    const small=section.classList.contains("simpleHome") && tallHome.matches;
    const side=section.classList.contains("deskHome") && !home.classList.contains("quickResume");
    const inline=(small || side) && !home.matches(".mediaFirst,.singleResume");
    const parent=inline?$("homeReading"):$("home");
    const focus=list.contains(document.activeElement)?document.activeElement:null;
    if(list.parentElement!==parent){
      if(inline)parent.append(list);
      else home.after(list);
    }
    list.firstElementChild.textContent=inline?"还在读":"最近读过";
    let count=0;
    for(const item of list.querySelectorAll("button")){
      item.hidden=inline ? count>=(small?2:3) : item.classList.contains("onShelf") || count>=3;
      if(!item.hidden)count++;
    }
    list.hidden=!count;
    if(focus){
      const next=focus.hidden ? list.querySelector("button:not([hidden])") || $("lastReading").querySelector(".primary") : focus;
      next?.focus({preventScroll:true});
    }
  }
  tallHome.addEventListener("change",()=>{
    placeReads();
    bookGallery.syncFeature();
  });
  function otherBooks(recent,last){
    const list=$("otherReading");
    let extra=0,offShelf=0;
    for(const book of recent){
      if(book===last)continue;
      const issue=comicSeries.context(book);
      const group=comicSeries.groupFor(book);
      const shelved=book.onShelf || group?.chapters.some(c=>c.book.onShelf);
      // Keep the three most recent works plus the classic home's shortcuts
      // for books without a shelf entry. Never repeat another issue.
      if(extra>=3 && (shelved || offShelf>=3))continue;
      extra++;
      if(!shelved)offShelf++;
      const title=group?group.folder.split("/").at(-1):book.title;
      const page="第 "+((book.displayPage??book.page)+1)+" / "+book.pages+" 页";
      const detail=issue?issue.group.chapters[issue.index].label+" · "+page:group?"共用进度 · "+page:page;
      const item=readingShortcut(book,issue,title,detail);
      item.dataset.book=book.id;
      // A shared file with no known issue does not stand for the whole series.
      item.readingKey=issue?.group || book.id;
      if(shelved)item.classList.add("onShelf");
      if(group && !issue)item.setAttribute("aria-haspopup","dialog");
      const meter=item.querySelector("progress");
      const percent=personalShelf.percent(meter.value);
      item.setAttribute("aria-label","继续阅读《"+title+"》 "+detail+" · "+meter.getAttribute("aria-label")+" "+percent);
      item.append(element("span",percent,"readAmount"));
      if(!list.childElementCount)list.append(element("h2"));
      list.append(item);
    }
    placeReads();
  }
  // One history row per content ID. Different files with the same number
  // still need separate targets, even if only one of them was read.
  function issueLog(group,current,dialog=null,expanded=false){
    if(group.summary){
      if(group.summary.history<2)return null;
      const panel=element("details","","issueLog"),label=element("summary","");
      label.append(element("strong","分话记录"),element("span",(group.summary.history-1)+" 条","logCount"),icon("collapse"));
      panel.append(label);
      panel.ontoggle=async()=>{
        if(!panel.open || panel.hasAttribute("aria-busy"))return;
        panel.setAttribute("aria-busy","true");
        try{
          const full=await comicSeries.expand(group);
          if(!panel.isConnected || !panel.open)return;
          const log=issueLog(full,current,dialog,true);
          if(!log)return panel.remove();
          panel.replaceWith(log.panel);
          log.panel.open=true;
          log.panel.querySelector("summary").focus({preventScroll:true});
        }catch(e){
          panel.open=false;
          label.querySelector(".logCount").textContent=e.message+" · 点击重试";
        }finally{panel.removeAttribute("aria-busy");}
      };
      return {panel};
    }
    const counts=new Map(),seen=new Set(),prior=[];
    for(const c of group.chapters){
      const rank=(counts.get(c.number)||0)+1;
      counts.set(c.number,rank);
      if(c.book.page==null || c.book.id===current.id || (!expanded && comicSeries.groupFor(c.book)!==group))continue;
      if(seen.has(c.book.id))continue;
      if(c.number===null && !dialog)continue;
      seen.add(c.book.id);
      prior.push({chapter:c,rank,at:c.book.shelf?.lastReadAt||0});
    }
    if(!prior.length)return null;
    prior.sort((a,b)=>b.at-a.at);
    const panel=element("details","","issueLog"),summary=element("summary","");
    const count=element("span","","logCount"),hint=element("span","","logLast");
    summary.append(element("strong","分话记录"),count,hint,icon("collapse"));
    const rows=element("div","","logRows");
    const more=button("",()=>append(true),"logMore");
    panel.append(summary,rows,more);
    const title=group.folder.split("/").at(-1);
    const preview=dialog?null:element("section","","logPreview");
    if(preview)summary.append(element("span","最近读过","previewHeading"));
    let visible=[],end=0;
    function append(focus=false){
      const stop=Math.min(end+12,visible.length);
      let first;
      for(;end<stop;end++){
        const row=entry(visible[end]);
        rows.append(row);
        first??=row;
      }
      more.hidden=end===visible.length;
      more.textContent=more.hidden?"":"再显示 "+Math.min(12,visible.length-end)+" 条";
      if(focus)first?.focus();
    }
    function entry({chapter:c,rank},shortcut=false,illustrated=false){
      const book=c.book;
      const extra=book.title && book.title!==c.label?" · "+book.title:"";
      const issue=expanded ? {group,index:c.index} : comicSeries.context(book);
      const label=!issue ? "共用进度 · "+c.label+" 等" : counts.get(c.number)>1 ? c.label+" · "+rank+extra : c.label;
      const detail="第 "+((book.displayPage??book.page)+1)+" / "+book.pages+" 页";
      const row=button("",()=>{
        dialog?.close();
        return resumeBook(book,issue);
      },shortcut?"previewIssue":"logEntry");
      row.dataset.book=book.id;
      row.title=label+" · "+detail;
      row.setAttribute("aria-label","继续阅读《"+title+"》 "+row.title);
      const progress=element("progress","");
      progress.value=positionOf(book);
      progress.setAttribute("aria-label","本话位置");
      if(shortcut){
        if(illustrated)bookCovers.issueArt(row,book,c.number);
        const copy=element("span","","previousCopy");
        const name=!issue || counts.get(c.number)>1 ? label : issueName(c);
        copy.append(element("strong",name),element("span",detail),progress);
        row.append(copy);
      }else row.append(element("strong",label),element("span",detail),progress,icon("right"));
      return row;
    }
    function omit(shown,illustrated=false){
      // The open grid already has direct shortcuts to nearby chapters.
      const excluded=new Set(shown.map(c=>c.book.id));
      visible=prior.filter(item=>!excluded.has(item.chapter.book.id));
      panel.hidden=!visible.length;
      count.textContent=visible.length+" 条";
      if(preview){
        // Avoid fetching artwork for the full log. The same observer as the
        // adjacent chapters releases cards outside the visible columns.
        preview.replaceChildren(...visible.slice(0,4).map(item=>entry(item,true,illustrated)));
        if(visible.length<=2)preview.prepend(element("h2","最近读过"));
        panel.classList.toggle("shortLog",visible.length<=2);
      }
      const last=visible[0]?.chapter;
      hint.textContent=last ? last.label+" · 第 "+((last.book.displayPage??last.book.page)+1)+" 页" : "";
      rows.replaceChildren();
      more.hidden=true;
      end=0;
      if(panel.open && visible.length)append();
    }
    panel.ontoggle=()=>{if(panel.open && !end)append();};
    if(dialog)omit([]);
    return {panel,omit,preview};
  }
  function empty(grid, onShelf, recent) {
    const box=element("div","","empty");
    if (onShelf && library.length) {
      box.classList.add("startShelf");
      const mark=element("div","","shelfMark");
      mark.append(icon("bookmark"));
      const copy=element("div","","shelfCopy");
      const actions=element("div","","firstPicks");
      if(recent?.solo){
        if(recent.issue)return;
        // A shared file has no unambiguous issue grid on the home page.
        const download=element("a","下载漫画","homeDownload");
        download.prepend(icon("download"));
        download.href=issueDownload(recent.group,recent.id);
        // Folder visibility refreshes the heading after drawBooks.
        $("collectionTitle").after(download);
        return;
      }
      if(recent){
        // The banner already offers the current work. Keep a single way
        // to choose other works without repeating the banner or an empty card.
        const choose=button("选书入架",shelfSelection.browse,"chooseShelf");
        choose.prepend(icon("shelfAdd"));
        $("collectionTitle").after(choose);
        return;
      }
      copy.append(element("h2","挑几本喜欢的书"),element("p","在这里收好想读的书，只有你能看到。"));
      actions.append(button("选书入架",shelfSelection.browse,"primary"));
      box.append(mark,copy,actions);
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
    if(onShelf && box.classList.contains("emptyShelf")){
      const destinations=element("div","","firstMedia");
      for(const [view,title,key] of [["videos","影视","videos"],["music","音乐","music"],["audioBooks","有声书","headset"]]){
        const open=element("button",title);
        open.prepend(icon(key));
        open.append(icon("right"));
        open.onclick=()=>entry(view).click();
        destinations.append(open);
      }
      grid.append(destinations);
    }
  }
  function libraryBack(){
    if(!$("noteLibrary").hidden){
      const menu=document.querySelector("#noteLibrary .flyout[open], #noteFiles[open]");
      if(menu){
        menu.open=false;
        menu.querySelector("summary").focus({preventScroll:true});
        return true;
      }
      if($("noteScope").offsetWidth && !$("noteFields").hidden){
        $("noteScope").click();
        return true;
      }
      return false;
    }
    if(!$("audioBooks").hidden){
      if($("cancelAudioSwitch").offsetWidth || $("audioPlayer").open)return false;
      if(busy)return true;
      if(!soundLibrary.back())entry("shelf").click();
      return true;
    }
    if($("collection").hidden)return false;
    const menu=document.querySelector("#collection .flyout[open]");
    if(menu){
      menu.open=false;
      menu.querySelector("summary").focus({preventScroll:true});
      return true;
    }
    if(!$("closeFamilySearch").hidden){
      $("closeFamilySearch").click();
      return true;
    }
    if(!$("libraryUploader").hidden){
      $("closeUploader").click();
      return true;
    }
    if($("folderPanel").hidden)return false;
    ($("folderParent").hidden ? $("folderToggle") : $("folderParent")).click();
    return true;
  }
  return { init, panel, empty, recent, icon, jacketButton, issueLog, issueOverview, resumeBook, placeReads, saveSeries, libraryBack, swipe };
})();
