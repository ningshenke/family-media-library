"use strict";

// Resolve only the displayed work. Never fall back to a title search or a full catalog.
const filmPicker=(()=>{
  const pageSize=20;
  const family=v=>v.series?"series/"+v.series.id:v.versionGroup?"film/"+v.versionGroup.id:"file/"+v.id;
  const amount=n=>n<1048576?Math.ceil(n/1024)+" KiB":n<1073741824?
    (n/1048576).toFixed(1)+" MiB":(n/1073741824).toFixed(2)+" GiB";
  function filter(id,group){
    if(!/^[a-f0-9]{64}$/.test(id))throw Error("影片编号无效，请从影视详情重新打开。");
    if(group==="file/"+id)return {id};
    if(/^series\/[a-f0-9]{64}$/.test(group))return {series:group.slice(7)};
    if(/^film\/[a-fA-F0-9]{32}$/.test(group))return {group:group.slice(5)};
    throw Error("影片分组无效，请从影视详情重新打开。");
  }
  function item(v){
    const g=v.versionGroup,s=v.series;
    return {id:v.id,work:v.id,kind:"video",title:v.title,collection:g?.title || s?.title || "",
      detail:g?.label || "",series:s?{id:s.id,title:s.title,season:s.season,seasonName:s.seasonName,
        episode:s.episode,fileTitle:s.fileTitle}:null,ordinal:0,progress:{...v.progress,chapter:v.id}};
  }
  async function catalog(id,group,signal){
    const rows=await call("/videos?"+new URLSearchParams(filter(id,group)),"GET",undefined,signal);
    const current=rows.find(v=>v.id===id);
    if(!current?.available || !rows.every(v=>family(v)===group))
      throw Error("影片已移走或分组有变，请返回影视库重新选择。");
    return {current,rows};
  }

  let request;
  function close(){
    request?.abort();
    request=null;
    const dialog=$("filmPick");
    if(dialog.open)dialog.close();
    for(const key of ["fpItems","fpSeasons","fpRange","filmPickTitle","fpSummary","fpNote","fpTotal","fpHint"])
      $(key).replaceChildren();
    for(const el of dialog.querySelectorAll("button,select,input"))el.onclick=el.onchange=null;
    dialog.querySelector(".fpBody").inert=dialog.querySelector(".fpFoot").inert=false;
    dialog.querySelector(".fpFoot").hidden=true;
    dialog.querySelector(".fpTools").hidden=$("fpPages").hidden=true;
    $("fpCompatible").checked=false;
  }
  async function open(id,group){
    close();
    const dialog=$("filmPick"),account=owner;
    const controller=new AbortController(),signal=controller.signal;
    request=controller;
    const live=()=>!signal.aborted && owner===account && sameLogin() && dialog.open;
    dialog.onclose=()=>{if(!dialog.open)close();};
    $("fpClose").onclick=close;
    $("filmPickTitle").textContent="正在查找影片…";
    dialog.showModal();
    try{
      const [{current,rows},local]=await Promise.all([catalog(id,group,signal),mediaStore.rows("items",account)]);
      if(!live())return;
      const saved=new Map(local.filter(m=>!m.library && m.kind==="video").map(m=>[m.id,m]));
      const series=!!current.series, versions=!!current.versionGroup;
      const seasons=new Map(), selected=new Set(),tabs=new Map();
      const seasonOf=v=>v.series?.seasonName ?? v.series?.season;
      const ready=v=>{const m=saved.get(v.id);return !!m?.size && m.bytes===m.size;};
      const allowed=v=>v.available && !ready(v);
      const title=v=>v.versionGroup?.label || v.edition || v.series?.fileTitle || v.title;
      if(series)rows.sort(mediaSets.episodeOrder);
      if(versions)rows.sort((a,b)=>a.versionGroup.position-b.versionGroup.position);
      for(const v of rows){
        const season=seasonOf(v),number=v.series?.episode ?? v.id;
        if(!seasons.has(season))seasons.set(season,new Map());
        const files=seasons.get(season);
        if(!files.has(number))files.set(number,[]);
        files.get(number).push(v);
      }
      if(allowed(current))selected.add(id);
      const count=[...seasons.values()].reduce((sum,files)=>sum+files.size,0);
      const total=rows.filter(ready).length;
      const onlySaved=total>0 && !rows.some(allowed);
      $("filmPickTitle").textContent=current.series?.title || current.versionGroup?.title || current.title;
      const summary=series?seasons.size+" 季 · "+count+" 集":versions?count+" 个版本":"电影";
      $("fpSummary").textContent=summary+(total?" · 已下载 "+total+" 份":"");
      let season,page,visible=[],review=false,checking=false;
      const grid=$("fpItems"),range=$("fpRange"),start=$("fpStart"),all=$("fpAll"),reviewButton=$("fpTotal");
      function update(){
        const picks=rows.filter(v=>selected.has(v.id));
        const bytes=picks.reduce((sum,v)=>sum+v.size,0);
        const available=visible.filter(allowed);
        all.disabled=!available.length;
        all.textContent=available.length && available.every(v=>selected.has(v.id))?"取消本页":"全选本页";
        for(const tile of grid.children){
          const on=selected.has(tile.dataset.id);
          tile.setAttribute("aria-pressed",String(on));
        }
        reviewButton.textContent=review?"返回选择":picks.length?"已选 "+picks.length+" 份 · 原件 "+amount(bytes)+" ›":"尚未选择";
        reviewButton.disabled=!picks.length && !review;
        $("fpClear").disabled=!picks.length;
        $("fpCompatible").disabled=!picks.some(v=>!saved.has(v.id));
        $("fpHint").textContent=picks.some(v=>saved.has(v.id))?"未完成的任务按上次格式续传。":
          $("fpCompatible").checked?"新任务转为 H.264，实际大小可能变化。":"";
        start.disabled=checking || (!picks.length && !onlySaved);
        start.textContent=onlySaved?"查看本机下载":checking?"正在核对…":picks.length?"下载 "+picks.length+" 份":"下载所选";
      }
      function tile(v,wide){
        const number=v.series?.episode,onDisk=saved.get(v.id);
        const state=ready(v)?"已下载":!v.available?"暂缺":onDisk?"续传":v.id===id?"当前":"";
        const label=series?mediaSets.season(v.series)+" 第 "+number+" 集":"";
        const name=[label,title(v),amount(v.size),state].filter(Boolean).join(" · ");
        const el=node("button",null,wide?"fpRow":"fpTile");
        el.title=name;el.dataset.id=v.id;el.disabled=!allowed(v);
        el.setAttribute("aria-label",name);
        if(v.id===id)el.setAttribute("aria-current","true");
        if(wide){
          const copy=node("span");
          copy.append(node("strong",title(v)),node("small",[label,amount(v.size),state].filter(Boolean).join(" · ")));
          el.append(copy);
        }else{
          el.append(node("strong",String(number).padStart(2,"0")));
          if(state)el.append(node("small",state));
          const p=v.progress;
          if(p.positionMs && p.durationMs && !onDisk){
            const mark=node("progress");
            mark.max=p.durationMs;mark.value=p.positionMs;mark.setAttribute("aria-hidden","true");
            el.append(mark);
          }
        }
        el.onclick=()=>{
          if(checking)return;
          if(selected.has(v.id))selected.delete(v.id);else selected.add(v.id);
          if(review){if(!selected.size)review=false;draw(false);}
          else update();
        };
        grid.append(el);
      }
      function draw(reset=true){
        const numbers=Array.from(seasons.get(season).entries());
        const pages=Math.ceil(numbers.length/pageSize);
        const first=page*pageSize;
        const slice=numbers.slice(first,first+pageSize);
        visible=review?rows.filter(v=>selected.has(v.id)):slice.flatMap(([,files])=>files);
        const wide=!series || review || slice.some(([,files])=>files.length>1);
        grid.classList.toggle("fpList",wide);
        grid.replaceChildren();
        for(const v of visible)tile(v,wide);
        $("fpSeasons").hidden=review || seasons.size<2;
        for(const [key,tab] of tabs)tab.setAttribute("aria-pressed",String(key===season));
        dialog.querySelector(".fpTools").hidden=review || !series;
        range.hidden=pages<2;
        range.replaceChildren();
        for(let i=0;i<pages;i++){
          const text=series?numbers[i*pageSize][0]+" – "+numbers[Math.min((i+1)*pageSize,numbers.length)-1][0]+" 集":"";
          range.add(new Option(text,String(i),false,page===i));
        }
        $("fpPages").hidden=review || pages<2;
        $("fpPrev").disabled=!page;$("fpNext").disabled=page===pages-1;
        $("fpPage").textContent=(page+1)+" / "+pages;
        $("fpNote").textContent=review?"点选文件可将它从本次下载中移除。":
          series && wide?"同集有多个文件，请按版本选择。":"";
        if(reset)dialog.querySelector(".fpBody").scrollTop=0;
        update();
      }
      function show(key,index){
        season=key;page=index;review=false;
        draw();
        tabs.get(key)?.scrollIntoView({block:"nearest",inline:"nearest"});
      }
      if(series)for(const [key,files] of seasons){
        const tab=node("button",mediaSets.season(files.values().next().value[0].series));
        tab.onclick=()=>show(key,0);
        tabs.set(key,tab);$("fpSeasons").append(tab);
      }
      const locate=()=>{
        const key=seasonOf(current);
        const index=[...seasons.get(key).keys()].indexOf(current.series?.episode ?? id);
        show(key,Math.floor(index/pageSize));
        grid.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
      };
      $("fpLocate").onclick=locate;
      range.onchange=()=>show(season,Number(range.value));
      $("fpPrev").onclick=()=>show(season,page-1);
      $("fpNext").onclick=()=>show(season,page+1);
      all.onclick=()=>{
        const candidates=visible.filter(allowed);
        const clear=candidates.every(v=>selected.has(v.id));
        for(const v of candidates)if(clear)selected.delete(v.id);else selected.add(v.id);
        update();
      };
      reviewButton.onclick=()=>{review=!review;draw();};
      $("fpClear").onclick=()=>{selected.clear();review=false;draw();};
      $("fpCompatible").closest("label").hidden=onlySaved;
      $("fpCompatible").onchange=update;
      start.onclick=async()=>{
        if(!live() || checking)return;
        if(onlySaved){
          close();
          await shelf().catch(e=>tell(e.message,true));
          return;
        }
        if(!selected.size)return;
        checking=true;update();
        const compatible=$("fpCompatible").checked;
        dialog.querySelector(".fpBody").inert=dialog.querySelector(".fpFoot").inert=true;
        try{
          const latest=await catalog(id,group,signal);
          if(!live())return;
          const fresh=new Map(latest.rows.map(v=>[v.id,v]));
          const picks=rows.filter(v=>selected.has(v.id)).map(v=>{
            const now=fresh.get(v.id);
            if(!now?.available || now.versionGroup?.revision!==v.versionGroup?.revision ||
              now.series?.episode!==v.series?.episode || seasonOf(now)!==seasonOf(v))
              throw Error("选中的文件或分组已变化，请重新打开详情。");
            return item(now);
          });
          close();
          await offlineMedia.downloadFilms(account,picks,compatible);
        }catch(e){
          if(live())$("fpHint").textContent=e.message;
          else if(owner===account && sameLogin() && e.name!=="AbortError")tell(e.message,true);
        }finally{
          checking=false;
          if(live()){
            dialog.querySelector(".fpBody").inert=dialog.querySelector(".fpFoot").inert=false;
            start.disabled=false;start.textContent="重试下载";
          }
        }
      };
      dialog.querySelector(".fpFoot").hidden=false;
      locate();
    }catch(e){
      if(live()){$("filmPickTitle").textContent="暂时无法下载";$("fpNote").textContent=e.message;}
    }
  }
  return {open,close};
})();
