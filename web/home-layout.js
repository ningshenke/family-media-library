"use strict";

// These preferences apply to resume slots only. Library, recent history and
// arrival lists keep their own ordering and access rules.
const homeLayout=(()=>{
  const get=id=>document.getElementById(id);
  const modal=get("homeEditor"), entry=get("editHome");
  let loaded;
  const names={books:"阅读",videos:"影视",music:"音乐",headset:"有声书"};
  const defaults=()=>({pinned:[],hidden:[],order:[]});
  let state=null,layout=defaults(),reading=[],playback=[],groups=new Map();
  const request=()=>api("/me/home-layout").catch(error=>{
    if(error.status===404)return null; // Older host without editable layouts.
    throw error;
  });
  function reset(data=null){
    modal.close();
    modal.replaceChildren();
    state=data;
    layout=data?.layout||defaults();
    entry.hidden=!state;
    loaded=null;
    modal.oncancel=null;
    get("restoreHome")?.remove();
    reading=[];playback=[];
    bindGroups();
  }
  // Sorting, changing density and paging replace the group objects even
  // when the saved layout revision itself has not changed.
  function bindGroups(){
    groups.clear();
    // A saved issue identifies the entire series even after a directory
    // rename or a change in which chapter has the most recent progress.
    for(const key of [...layout.hidden,...layout.pinned])if(key.startsWith("books/")){
      const group=comicSeries.groupFor({id:key.slice(6)});
      if(group && !groups.has(group))groups.set(group,key);
    }
  }
  function bookKey(book){
    const group=comicSeries.groupFor(book);
    return groups.get(group)||"books/"+book.id;
  }
  const keyOf=({book,item,kind})=>book?bookKey(book):item.series?"series/"+item.series.id:
    item.versionGroup?"film/"+item.versionGroup.id:(kind==="videos"?"file":kind)+"/"+item.id;
  const rank=(list,k)=>{const n=list.indexOf(k);return n<0?list.length:n;};
  const compare=(a,b)=>rank(layout.pinned,keyOf(a))-rank(layout.pinned,keyOf(b)) ||
    rank(layout.order,a.kind)-rank(layout.order,b.kind) || b.at-a.at;
  const hasPin=e=>layout.pinned.includes(keyOf(e));
  function selectBooks(list){
    return list.filter(b=>!layout.hidden.includes(bookKey(b))).sort((a,b)=>
      compare({book:a,kind:"books",at:a.shelf?.lastReadAt||0},{book:b,kind:"books",at:b.shelf?.lastReadAt||0}));
  }
  function rememberBooks(list){
    const seen=new Set();
    reading=list.filter(({book})=>{
      const group=comicSeries.groupFor(book)||book.id;
      if(seen.has(group))return false;
      seen.add(group);return true;
    });
    return reading;
  }
  function arrange(list){
    playback=list;
    return list.filter(e=>!layout.hidden.includes(keyOf(e))).sort(compare);
  }
  function lead(){
    return reading.filter(e=>!layout.hidden.includes(keyOf(e))).sort(compare)[0];
  }
  function describe({book,item,kind}){
    if(book){
      const issue=comicSeries.context(book);
      const name=comicSeries.groupFor(book)?.folder.split("/").at(-1)||book.title;
      const label=issue?"漫画 · "+issue.group.chapters[issue.index].label:"阅读";
      return [name,label+" · 第 "+((book.displayPage??book.page)+1)+" 页"];
    }
    if(kind==="videos"){
      const series=item.series;
      return [series?.title || item.versionGroup?.title || item.title,
        series?seasonLabel(seasonOf(item))+" · 第 "+series.episode+" 集":
          item.versionGroup?"电影 · "+item.versionGroup.label:"电影"];
    }
    return item.music?[item.album||item.title,"音乐 · "+item.title]:
      [item.album||item.title,"有声书 · "+item.title];
  }
  const kindFor=key=>key.startsWith("books/")?"books":key.startsWith("music/")?"music":
    key.startsWith("headset/")?"headset":"videos";
  async function open(){
    if(shelfPreview.historyPartial())await loadCollection("shelf",{full:true});
    const base=state;
    await loaded;
    if(!base || base!==state || modal.open)return;
    const fresh=()=>JSON.parse(JSON.stringify(base.layout));
    let draft=fresh(),mode="works",saving=false;
    const catalog=new Map();
    for(const e of [...reading,...playback].sort((a,b)=>b.at-a.at)){
      const key=keyOf(e);
      if(!catalog.has(key))catalog.set(key,describe(e));
    }
    const head=element("div","","editorTop"),heading=element("h2","整理首页");
    heading.id="homeEditorTitle";
    const close=button("",()=>modal.close());
    close.append(room.icon("close"));close.setAttribute("aria-label","关闭首页整理");
    head.append(heading,close);
    const hint=element("p","调整续读与续播，保留书架和进度。","editorNote");
    const tabs=element("div","","editorTabs");
    const list=element("div","","editorList"),status=element("p","","editorStatus");
    status.setAttribute("role","status");status.hidden=true;
    const foot=element("div","","editorFoot");
    const save=button("保存",commit,"primary");
    const reload=button("载入最新设置",async()=>{
      modal.close();await loadCollection("shelf");await open();
    });
    reload.hidden=true;
    const resetButton=button("恢复默认",()=>{
      draft=defaults();mode="works";draw("已恢复默认，点保存后生效。");
    });
    foot.append(resetButton,reload,save);
    const search=element("input","","editorFind");
    search.type="search";
    search.placeholder="搜索作品名、章节或曲名";
    search.setAttribute("aria-label","搜索首页作品");
    search.oninput=()=>draw();
    const choices={works:"作品",order:"排序",hidden:"已隐藏"};
    for(const [id,label] of Object.entries(choices)){
      const tab=button(label,()=>{mode=id;search.value="";draw();});
      tab.dataset.section=id;
      tabs.append(tab);
    }
    function announce(message){
      status.hidden=!message;status.textContent=message;
    }
    function draw(message=""){
      for(const b of tabs.children){
        b.setAttribute("aria-pressed",String(b.dataset.section===mode));
        if(b.dataset.section==="hidden")b.textContent="已隐藏 "+draft.hidden.length;
      }
      search.hidden=mode==="order" || (catalog.size+draft.hidden.length<12 && !search.value);
      const term=search.value.trim().toLocaleLowerCase();
      const matches=key=>!term || catalog.get(key)?.some(part=>part.toLocaleLowerCase().includes(term));
      list.replaceChildren();
      save.disabled=!reload.hidden || JSON.stringify(draft)===JSON.stringify(base.layout);
      announce(message);
      if(mode==="order"){
        const auto=button("按最近使用自动排序",()=>{draft.order=[];draw("已选择自动排序。");});
        auto.className="autoOrder";
        auto.setAttribute("aria-pressed",String(!draft.order.length));
        list.append(auto,element("p","置顶作品优先。上下移动类别可改变首屏顺序，阅读和影音各自集中显示。","editorNote"));
        for(const kind of draft.order.length?draft.order:Object.keys(names))row(kind,true);
        if(draft.pinned.length>1){
          list.append(element("h3","置顶顺序"));
          for(const key of draft.pinned)row(key,true);
        }
      }else if(mode==="hidden"){
        for(const key of draft.hidden.filter(matches))row(key);
        if(!list.childElementCount)list.append(element("p",term?"没有匹配的隐藏作品。":"还没有隐藏的作品。","editorNote"));
      }else{
        const pinned=draft.pinned.filter(matches);
        if(pinned.length){
          list.append(element("h3","已置顶"));
          for(const key of pinned)row(key);
        }
        const rest=[...catalog.keys()].filter(k=>!draft.pinned.includes(k) && !draft.hidden.includes(k) && matches(k));
        if(rest.length){
          list.append(element("h3","最近使用"));
          // Keep large personal histories inexpensive on mobile.
          let at=0;
          function more(){
            const stop=Math.min(rest.length,at+40);
            while(at<stop)row(rest[at++]);
            if(at<rest.length){
              const next=button("再显示 "+Math.min(rest.length-at,40)+" 部",()=>{
                const previous=next.previousElementSibling;
                next.remove();more();
                previous.nextElementSibling.querySelector("button").focus();
              },"autoOrder");
              list.append(next);
            }
          }
          more();
        }else if(!pinned.length)list.append(element("p",term?"没有匹配的作品。":"这里会列出可以继续阅读或播放的作品。","editorNote"));
      }
      list.scrollTop=0;
    }
    function row(key,sorting=false){
      const category=Object.prototype.hasOwnProperty.call(names,key);
      const kind=category?key:kindFor(key);
      const [title,detail]=category?[names[key],""]:catalog.get(key)||
        ["暂时无法接续",names[kind]+" · "+key.slice(-6)];
      const node=element("div","","editorRow");
      const art=element("span","","editorGlyph");
      art.append(room.icon(kind==="books"?"library":kind));
      const copy=element("div","","editorCopy");
      copy.append(element("strong",title));copy.title=title;
      if(detail)copy.append(element("small",detail));
      node.append(art,copy);
      const pinned=draft.pinned.includes(key);
      const remove=()=>{draft.pinned=draft.pinned.filter(k=>k!==key);draft.hidden=draft.hidden.filter(k=>k!==key);};
      function control(label,glyph,task){
        const b=button(glyph?"":label,task);
        b.setAttribute("aria-label",label+" · "+title);
        b.title=label;
        if(glyph)b.append(room.icon(glyph));
        node.append(b);return b;
      }
      function redraw(message,focusKey){
        const pos=list.scrollTop;
        const idx=Array.from(list.children).indexOf(node);
        draw(message);
        const target=[...list.children].find(n=>n.entryKey===focusKey)||list.children[idx]||list.lastElementChild;
        list.scrollTop=pos;
        (target?.querySelector("button:enabled")||tabs.querySelector('[aria-pressed="true"]')).focus();
      }
      if(sorting){
        const entries=category?(draft.order.length?draft.order:Object.keys(names)):draft.pinned;
        const i=entries.indexOf(key);
        for(const step of [-1,1]){
          const j=i+step;
          control(step<0?"上移":"下移",step<0?"up":"down",()=>{
            [entries[i],entries[j]]=[entries[j],entries[i]];
            if(category)draft.order=entries;
            redraw(title+" 已移到第 "+(j+1)+" 位",key);
          }).disabled=j<0 || j>=entries.length;
        }
      }else if(mode==="hidden"){
        control("恢复","",()=>{remove();redraw("已恢复到首页候选。");});
      }else{
        const pin=control(pinned?"取消置顶":"置顶","",()=>{
          if(!pinned){
            const isBook=kind==="books";
            const count=draft.pinned.filter(k=>(kindFor(k)==="books")===isBook).length;
            if(count>=(isBook?8:3))return announce(isBook?"最多可置顶 8 部读物。":"最多可置顶 3 部影音作品。");
          }
          remove();if(!pinned)draft.pinned.unshift(key);
          redraw(pinned?"已取消置顶。":"已放在置顶首位。",key);
        });
        if(pinned)pin.className="chosen";
        control("隐藏","hide",()=>{
          if(draft.hidden.length>=200)return announce("隐藏列表已满，请先恢复部分作品。");
          remove();draft.hidden.unshift(key);redraw("已隐藏，可在「已隐藏」中恢复。");
        });
      }
      node.entryKey=key;
      list.append(node);
    }
    async function commit(){
      if(saving || base!==state)return;
      saving=true;modal.setAttribute("aria-busy","true");
      try{
        await api("/me/home-layout","PUT",{...base,layout:draft});
        if(base!==state)return;
        modal.close();
        await loadCollection("shelf");
        notice("首页已保存");
      }catch(error){
        if(!modal.open || state!==base)throw error;
        if(error.status===409){reload.hidden=false;save.disabled=true;resetButton.hidden=true;}
        announce(error.message);
      }finally{saving=false;modal.removeAttribute("aria-busy");}
    }
    modal.replaceChildren(head,hint,tabs,search,list,status,foot);
    modal.oncancel=e=>{if(saving)e.preventDefault();};
    draw();modal.showModal();
  }
  entry.onclick=()=>{get("bookActions").open=false;action(open);};
  function recovery(empty){
    const link=get("restoreHome");
    if(!empty || !layout.hidden.length){link?.remove();return;}
    if(link)return;
    const restore=button("整理首页",open);
    restore.id="restoreHome";
    restore.setAttribute("aria-haspopup","dialog");
    restore.prepend(room.icon("order"));
    get("homeResume").after(restore);
  }
  return {reset,bindGroups,request,open,selectBooks,rememberBooks,arrange,compare,lead,hasPin,recovery,
    enabled:()=>!!state,revision:()=>state?.revision,loading:promise=>{loaded=promise;}};

})();
