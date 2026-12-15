"use strict";

// A set is for browsing only. Transfers, removal and position conflicts still
// address the individual download or its original audio work.
const mediaSets=(()=>{
  const labels={video:"选集",music:"曲目",audiobook:"选章"};
  const units={video:"集",music:"首",audiobook:"章"};
  const fold=t=>String(t??"").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g,"");
  const number=(a,b)=>a.localeCompare(b,"zh-CN",{numeric:true});
  const season=s=>s.seasonName || (s.season===0?"特别篇":"第 "+s.season+" 季");
  const label=m=>m.series?season(m.series)+" · 第 "+m.series.episode+" 集":"";
  const name=m=>m.series?.title || m.collection || m.title;
  const complete=m=>m.size>0 && m.bytes===m.size;
  const key=m=>{
    const id=m.kind==="video"?m.series?.id:mediaStore.albumId(m);
    return id?JSON.stringify([m.owner,m.kind,m.library || "",id]):null;
  };
  function order(a,b){
    if(a.kind!=="video")return mediaStore.byTrack(a,b);
    return episodeOrder(a,b);
  }
  function episodeOrder(a,b){
    const l=a.series,r=b.series;
    return Number(!!l.seasonName)-Number(!!r.seasonName) || l.season-r.season ||
      number(l.seasonName||"",r.seasonName||"") || l.episode-r.episode ||
      number(l.fileTitle||a.title,r.fileTitle||b.title) || a.id.localeCompare(b.id);
  }
  function neighbors(items,m){
    const id=key(m);
    if(!id)return {};
    const tracks=items.filter(t=>key(t)===id && complete(t) && !t.unavailable);
    if(m.kind!=="video"){
      tracks.sort(order);
      const i=tracks.findIndex(t=>t.id===m.id);
      return i<0?{}:{prev:tracks[i-1],next:tracks[i+1]};
    }
    // Never skip an undownloaded episode or implicitly pick a cut.
    const s=m.series;
    const adjacent=n=>{
      const match=tracks.filter(t=>t.series.season===s.season &&
        (t.series.seasonName||"")===(s.seasonName||"") && t.series.episode===n);
      if(match.length===1)return match[0];
    };
    return {prev:adjacent(s.episode-1),next:adjacent(s.episode+1)};
  }
  function row(item,point){
    const here=point?.chapter===item.id;
    const ms=here?point.positionMs:item.positionMs;
    const ended=here && mediaStore.finished(point);
    const used=Math.max(item.openedAt||0,here?point.changedAt||0:0,here?(point.updatedAt||0)*1000:0);
    const status=item.unavailable?"原件暂不可用":ended?"已完成":ms>=1000?cinema.clock(ms/1000):"";
    const played=here && !!(used || point.revision || point.dirty || ms);
    return {item,point,used,ended,played,status,
      words:fold([item.title,label(item),item.detail,item.series?.fileTitle].join(" ")),
      title:item.title,kind:item.kind,bytes:item.bytes+(item.artBytes||0),reason:point?.conflict?"有冲突":point?.dirty?"待同步":""};
  }
  function latest(a,b){
    if(!a)return b;
    if(a.item.library){
      if(!!a.point?.dirty!==!!b.point?.dirty)return b.point?.dirty?b:a;
      if(!a.point?.dirty && a.point?.playOrder!==b.point?.playOrder)
        return (b.point?.playOrder||0)>(a.point?.playOrder||0)?b:a;
    }
    return b.used>=a.used?b:a;
  }
  function target(rows){
    const playable=rows.filter(r=>!r.item.unavailable);
    const recent=playable.filter(r=>r.played).reduce(latest,null);
    let best=recent || playable[0] || rows[0];
    if(best.ended){
      const {next}=neighbors(rows.map(r=>r.item),best.item);
      best=rows.find(r=>r.item===next) || best;
    }
    return {recent,best};
  }
  function collect(media){
    const groups=new Map(),copies=[];
    for(const item of media.items.filter(complete)){
      const r=row(item,media.points.get(mediaStore.work(item)));
      copies.push(r);
      const id=key(item) || item.key;
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(r);
    }
    const sets=[];
    for(const [id,rows] of groups){
      rows.sort((a,b)=>order(a.item,b.item));
      const episodes=new Map();
      rows.forEach((r,i)=>{
        r.index=i+1;
        if(r.item.series){
          const where=label(r.item),other=episodes.get(where);
          if(other)r.variant=other.variant=true;
          episodes.set(where,r);
        }
      });
      const {recent,best}=target(rows),kind=best.kind;
      const title=name(best.item);
      const info={id,rows,kind,best,recent,title,
        used:rows.reduce((v,r)=>Math.max(v,r.used),0),bytes:rows.reduce((v,r)=>v+r.bytes,0),
        downloaded:rows.reduce((v,r)=>Math.max(v,r.item.downloaded||0),0)};
      sets.push(info);
    }
    return {sets,copies};
  }
  async function manage(r){
    close();
    await offlineMedia.open();
    const group=r.point?.conflict?$("mediaConflicts"):$("mediaSaved");
    const el=[...group.children].find(el=>el.dataset.key===(r.point?.conflict?r.point.key:r.item.key));
    el?.scrollIntoView({block:"center"});
    el?.querySelector("button")?.focus({preventScroll:true});
  }
  function play(r){
    if(r.point?.conflict)return manage(r);
    close();
    return offlineMedia.playSaved(r.item);
  }
  function countLabel(rows,kind){
    if(kind!=="video")return rows.length+" "+units[kind];
    const count=new Set(rows.map(r=>JSON.stringify([r.item.series.seasonName||r.item.series.season,r.item.series.episode]))).size;
    return count+" 集"+(count!==rows.length?" · "+rows.length+" 个文件":"");
  }
  function episodeMatch(r,exact){
    const s=r.item.series;
    return s.episode===exact.number && (!exact.qualified || (!s.seasonName && s.season===exact.season));
  }
  function find(set,q){
    const query=fold(q);
    const exact=set.best.item.series && cinema.episodeQuery(query);
    if(exact && (exact.qualified || fold(set.title)!==query))return set.rows.filter(r=>episodeMatch(r,exact));
    if(!query || fold(set.title).includes(query) || set.words?.includes(query))return set.rows;
    return set.rows.filter(r=>r.words.includes(query));
  }
  function cardFor(set,art,icon){
    const {title,kind,rows,best}=set;
    const box=card(title);
    box.classList.add("localBook","localMedia","mediaSet");box.dataset.kind=kind;
    art(box,kind,title);
    const source=best.item.library?best.item.detail:"";
    const parts=[source,"已下载 "+countLabel(rows,kind),size(set.bytes)];
    const position=node("div",null,"localPosition");
    const select=button(labels[kind],()=>open(set));
    const conflict=rows.find(r=>r.point?.conflict);
    const tools=node("div",null,"setActions");
    tools.append(select);
    if(conflict)tools.append(button("处理影音冲突",()=>manage(conflict)));
    else if(rows.some(r=>r.point?.dirty))tools.append(node("small","进度待同步"));
    const start=button("",()=>set.ambiguous?open(set):play(set.pick));
    start.className="primary";
    box.append(node("p",parts.filter(Boolean).join(" · ")),position,start,tools);
    set.filter=q=>{
      const matches=find(set,q);
      if(!matches.length)return false;
      const limited=matches!==rows;
      const pick=limited?(matches.find(r=>!r.item.unavailable) || matches[0]):best;
      const m=pick.item;
      set.pick=pick;set.query=limited?q:"";
      const ambiguous=kind==="video" && (limited?matches.length>1:!set.recent && best.variant);
      if(ambiguous!==set.ambiguous)start.replaceChildren(icon(ambiguous?"video":"play"));
      set.ambiguous=ambiguous;
      const where=label(m) || m.title;
      position.textContent=(limited?"匹配 · ":pick.played && !pick.ended?"上次 · ":"")+where+(pick.status?" · "+pick.status:"");
      select.textContent=labels[kind]+(limited?" ("+matches.length+")":"")+" ›";
      if(set.ambiguous){
        position.textContent=limited?"匹配 · "+countLabel(matches,kind):"同一集有多个版本";
        start.title="选择分集或版本 · "+title;
        start.setAttribute("aria-label",start.title);
        start.disabled=false;
        return true;
      }
      start.disabled=!!m.unavailable;
      const action=pick.point?.conflict?"处理影音冲突":offlineMedia.nativeFor(m)?"后台收听":"离线播放";
      start.title=action+" · "+where;
      start.setAttribute("aria-label",start.title);
      return true;
    };
    return box;
  }
  function directory({query,select,recent,info,list},choose,playingKey){
    let set=null,limit=60,restoreSeason=null,exact=null,shown=[];
    const inPlayer=!!playingKey;
    function update(next,opening=false){
      set=next;
      const {rows,kind}=set;
      const seasons=kind==="video"?new Set(rows.map(r=>season(r.item.series))):new Set();
      const was=opening?"":select.value;
      select.replaceChildren(new Option("全部季",""),...Array.from(seasons,s=>new Option(s,s)));
      select.hidden=seasons.size<2;
      if(!select.hidden && seasons.has(was))select.value=was;
      recent.hidden=!inPlayer && !set.recent;
      query.placeholder=kind==="video"?"集号、片名或 S2E5":kind==="music"?"曲名或歌手":"章名或序号";
      if(opening){
        restoreSeason=null;limit=60;
        query.value=inPlayer?"":set.query || "";
        list.scrollTop=0;
      }
      draw(opening && !query.value);
    }
    function draw(jump=false){
      if(!set)return;
      const {rows,kind}=set,pos=list.scrollTop;
      const current=inPlayer?rows.find(r=>r.item.key===playingKey):set.recent;
      const q=fold(query.value);
      exact=kind==="video"?cinema.episodeQuery(q):null;
      if(exact?.qualified){
        restoreSeason??=select.value;
        select.value="";
      }else if(restoreSeason!==null){
        select.value=restoreSeason;restoreSeason=null;
        if(select.selectedIndex<0)select.value="";
      }
      const s=select.value,index=/^\d+$/.test(q)?Number(q):0;
      shown=rows.filter(r=>(!s || season(r.item.series)===s) &&
        (exact?episodeMatch(r,exact):!q || (index?r.index===index:r.words.includes(q))));
      if(jump)limit=Math.max(60,shown.indexOf(current)+1);
      const count=shown.length;
      info.textContent=count?(q?"匹配 ":"已下载 ")+countLabel(shown,kind)+
        (kind!=="video"?" · 按目录顺序连播":exact && count>1?" · 请选择要播放的文件":""):"没有匹配的下载";
      const frag=document.createDocumentFragment();
      for(const r of shown.slice(0,limit)){
        const m=r.item;
        const line=node("div",null,"setRow");
        const go=button("",()=>choose(r)),copy=node("span");
        go.disabled=!!m.unavailable;
        const title=label(m) || m.title;
        const file=r.variant?m.series.fileTitle || m.title:m.series && !/[. _-]S\d+E\d+$/i.test(m.title) && m.title!==m.series.title?m.title:"";
        const desc=[r===current?(inPlayer?"当前播放":"上次播放"):"",r.status,r.reason,m.detail].filter(Boolean);
        copy.append(node("strong",title));
        if(file)copy.append(node("small",file,"setFile"));
        if(desc.length)copy.append(node("small",desc.join(" · ")));
        go.append(node("span",r===current?"▶":String(m.series?.episode??r.index)),copy);
        if(r===current)line.setAttribute("aria-current","true");
        line.append(go);
        if(!inPlayer){
          const more=button("···",()=>manage(r));
          more.setAttribute("aria-label","管理下载 · "+(file || title));
          line.append(more);
        }
        frag.append(line);
      }
      if(count>limit){
        const more=node("button","再显示 "+Math.min(60,count-limit)+" 项");
        more.onclick=()=>{limit+=60;draw();};
        frag.append(more);
      }
      list.replaceChildren(frag);list.scrollTop=pos;
      if(jump)list.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
    }
    function filter(){limit=60;list.scrollTop=0;draw();}
    query.oninput=filter;
    query.onkeydown=e=>{
      if(e.key!=="Enter" || e.isComposing || e.keyCode===229 || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)return;
      if(!exact || !shown.length)return;
      e.preventDefault();
      const first=list.querySelector(".setRow button:first-child");
      if(shown.length===1)first?.click();
      else first?.focus();
    };
    select.onchange=()=>{
      if(exact?.qualified){query.value=String(exact.number);restoreSeason=null;}
      filter();
    };
    recent.onclick=()=>{query.value=select.value="";restoreSeason=null;draw(true);};
    return {update,clear(){set=null;shown=[];exact=null;list.replaceChildren();select.replaceChildren();info.textContent=query.value="";}};
  }
  function player(m,choose){
    const pane=node("div",null,"savedEpisodes"),tools=node("div",null,"setTools");
    const query=node("input"),select=node("select"),recent=node("button","当前集");
    query.type="search";query.enterKeyHint="go";
    query.setAttribute("aria-label","查找已下载的分集");
    select.setAttribute("aria-label","选择季");
    const info=node("div",null,"setInfo"),list=node("div",null,"setRows");
    info.setAttribute("role","status");
    tools.append(query,select,recent);pane.append(tools,info,list);
    const menu=directory({query,select,recent,info,list},choose,m.key);
    let request=0;
    pane.addEventListener("showepisodes",async()=>{
      const ticket=++request;
      const live=()=>ticket===request && sameLogin() && owner===m.owner && pane.isConnected && pane.closest("dialog[open]");
      menu.clear();info.textContent="正在读取本机下载…";
      try{
        const [items,points]=await Promise.all(["items","points"].map(k=>mediaStore.rows(k,m.owner)));
        if(!live())return;
        const group=collect({items:items.filter(t=>key(t)===key(m)),points:new Map(points.map(p=>[p.key,p]))}).sets[0];
        if(group)menu.update(group,true);
        else info.textContent="找不到本机下载";
      }catch(e){if(live())info.textContent=e.message;}
    });
    return pane;
  }
  let current=null,desk;
  function close(){
    current=null;
    $("setDialog").close();$("setTitle").textContent="";
    desk?.clear();
  }
  function refresh(sets){
    if(!current)return;
    const set=sets.find(s=>s.id===current.id);
    if(!set || set.rows.length<2 || !sameLogin() || viewName!=="shelf")return close();
    current=set;$("setTitle").textContent=set.title;desk.update(set);
  }
  function open(set){
    if(!sameLogin() || set.best.item.owner!==owner)return;
    current=set;$("setTitle").textContent=set.title;
    $("setDialog").showModal();desk.update(set,true);
  }
  function init(){
    desk=directory({query:$("setQuery"),select:$("setSeason"),recent:$("setRecent"),info:$("setInfo"),list:$("setRows")},play);
    $("setClose").onclick=close;
    $("setDialog").addEventListener("close",()=>{if(current && !$("setDialog").open)close();});
  }
  return {init,collect,cardFor,refresh,close,neighbors,label,episodeOrder,season,player,find};
})();
