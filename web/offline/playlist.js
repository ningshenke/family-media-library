"use strict";

// Also loaded in Android's network-disabled audio bridge. Derive the exact
// same sequence from local metadata there, without sending a list of titles
// or granting permission to read arbitrary downloads from a page.
const offlinePlaylist=(()=>{
  const kinds={music:"音乐",audiobook:"有声书",video:"影片"};
  const units={music:"首",audiobook:"章",video:"个文件"};
  const title=m=>m.series?.title || m.collection || m.title;
  const numeric=(a,b)=>String(a || "").localeCompare(String(b || ""),"zh-CN",{numeric:true});
  function order(a,b){
    const compare=numeric(title(a),title(b));
    if(compare)return compare;
    if(a.kind!=="video")return a.work.localeCompare(b.work) || mediaStore.byTrack(a,b);
    const l=a.series,r=b.series;
    if(!l || !r)return Number(!!l)-Number(!!r) || a.id.localeCompare(b.id);
    return numeric(l.id,r.id) || Number(!!l.seasonName)-Number(!!r.seasonName) ||
      l.season-r.season || numeric(l.seasonName,r.seasonName) || l.episode-r.episode ||
      numeric(l.fileTitle||a.title,r.fileTitle||b.title) || a.id.localeCompare(b.id);
  }
  function eligible(account,group,m,p){
    return m && m.owner===account && !m.library && group.visible(m) && !m.unavailable &&
      m.size>0 && m.bytes===m.size && p && !p.conflict;
  }
  function collect(account,group,kind,items,points){
    if(!group.choice || !group.labels.has(Number(group.choice)))return [];
    return items.filter(m=>m.kind===kind && eligible(account,group,m,points.get(mediaStore.work(m)))).sort(order);
  }
  function signature(group,tracks){
    return sha256(JSON.stringify([group,...tracks.map(m=>[m.key,m.generation,m.work])]));
  }
  const matches=(a,b)=>a.key===b.key && a.generation===b.generation && a.work===b.work;
  async function verify(queue,item){
    const account=item.owner;
    const [data,current,point]=await Promise.all([copyGroups.read(account),
      mediaStore.item(account,item.key),mediaStore.point(account,mediaStore.work(item))]);
    const view=copyGroups.view(data,queue.group);
    if((!queue.album && !view.labels.has(Number(queue.group))) || !eligible(account,view,current,point) ||
       !matches(current,item) || localGroups.scope()!==queue.group || owner!==account || !sameLogin())
      throw Error("这项下载已变化，请返回分组重新选择。");
  }
  function recent(tracks,points){
    let at=0,when=0;
    tracks.forEach((m,i)=>{
      const p=points.get(mediaStore.work(m));
      if(p?.chapter!==m.id)return;
      const touched=Math.max(m.openedAt||0,p.changedAt||0,(p.updatedAt||0)*1000);
      if(touched>when){
        when=touched;
        at=mediaStore.finished(p)?(i+1)%tracks.length:i;
      }
    });
    return at;
  }
  let currentList=null;
  function clear(){
    currentList=null;
    const dialog=$("playlistDialog");
    dialog.close();
    $("playlistRows").replaceChildren();
    $("playlistTitle").textContent=$("playlistStatus").textContent="";
    $("playlistSearch").value="";
    $("playlistResume").textContent="";
    $("playlistKinds").replaceChildren();
    $("playlistSearch").oninput=$("playlistResume").onclick=$("playlistMore").onclick=null;
  }
  function reset(){
    clear();
    $("playlistOpen").onclick=null;
    $("playlistOpen").hidden=true;
  }
  function bind(account,media){
    const trigger=$("playlistOpen"),group=localGroups.scope();
    const counts=new Map();
    if(group && group!=="hidden")for(const m of media.items){
      const p=media.points.get(mediaStore.work(m));
      if(eligible(account,localGroups,m,p))
        counts.set(m.kind,(counts.get(m.kind)||0)+1);
    }
    trigger.hidden=![...counts.values()].some(n=>n>1);
    trigger.onclick=trigger.hidden?null:()=>run(async()=>{
      const data=await copyGroups.read(account);
      if(!data || account!==owner || !sameLogin() || group!==localGroups.scope() || data.stamp!==localGroups.stamp())
        throw Error("本机分组已变化，请刷新后重试。");
      await show(account,copyGroups.view(data,group),media);
    });
    // An unrelated background refresh must not erase an in-progress search.
    if(currentList && (trigger.hidden || !currentList(account,group,media)))clear();
  }
  async function show(account,view,media){
    const dialog=$("playlistDialog"),tabs=$("playlistKinds"),rows=$("playlistRows");
    const search=$("playlistSearch"),resume=$("playlistResume"),more=$("playlistMore");
    const group=view.choice,name=view.labels.get(Number(group))?.name;
    const text=s=>String(s??"").normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"");
    const options=Object.keys(kinds).map(kind=>({kind,tracks:collect(account,view,kind,media.items,media.points)}))
      .filter(list=>list.tracks.length>1);
    if(!options.length || !name)throw Error("没有可以连播的下载。");
    const music=options.find(o=>o.kind==="music");
    if(music){
      music.player=await offlineMusic.open(music.tracks,group,true);
      if(!sameLogin() || account!==owner || viewName!=="shelf" || group!==localGroups.scope() ||
         view.stamp!==localGroups.stamp())throw Error("分组已变化，请重新打开。");
    }
    currentList=(who,scope,latest)=>{
      const updated=localGroups.view();
      if(account!==who || scope!==group || updated.labels.get(Number(group))?.name!==name)return false;
      return Object.keys(kinds).every(kind=>{
        const prev=options.find(list=>list.kind===kind)?.tracks;
        const next=collect(account,updated,kind,latest.items,latest.points);
        return prev?prev.length===next.length && prev.every((m,i)=>matches(m,next[i])):next.length<2;
      });
    };
    $("playlistTitle").textContent=name+" · 分组连播";
    const selected=document.querySelector('#localTypes [aria-pressed="true"]')?.dataset.type;
    let active,entries,first,limit;
    function start(index){
      if(!dialog.open || owner!==account || !sameLogin() || localGroups.scope()!==group)return;
      const queue={group,name,tracks:active.tracks,signature:signature(group,active.tracks)};
      if(active.player)Object.assign(queue,{music:active.player},active.player.state());
      clear();
      run(()=>offlineMedia.playSaved(queue.tracks[index],queue));
    }
    function draw(){
      const key=text(search.value);
      const results=entries.filter(row=>!key || String(row.index+1)===key || row.words.includes(key));
      const list=document.createDocumentFragment();
      for(const {index,label,info} of results.slice(0,limit)){
        const b=node("button"),copy=node("span");
        copy.append(node("strong",label),node("small",info));
        b.append(node("span",String(index+1)),copy,node("span",index===first?"起点":"播放"));
        if(index===first)b.className="recommended";
        b.onclick=()=>start(index);
        list.append(b);
      }
      rows.replaceChildren(list);
      more.hidden=results.length<=limit;
      $("playlistStatus").textContent=key?"找到 "+results.length+" 项，按原顺序连播":
        "只播组内已下载且进度无冲突的文件。"+(active.player?offlineMusic.modes[active.player.state().mode]+"，播放中可调序。":active.kind==="video"?"缺集跳过，同集多版依次播放。":"按作品名称和曲目顺序播放。");
    }
    function choose(list){
      active=list;
      for(const child of tabs.children)child.setAttribute("aria-pressed",String(child.dataset.kind===list.kind));
      const {tracks}=list.player?.state() || list;
      first=recent(tracks,media.points);
      entries=tracks.map((m,index)=>{
        const p=media.points.get(mediaStore.work(m));
        const position=p.chapter===m.id && !mediaStore.finished(p)?p.positionMs:0;
        const label=m.series?(m.series.fileTitle || m.title):m.title;
        const info=[title(m)!==label?title(m):"",mediaSets.label(m),position?cinema.clock(position/1000):""]
          .filter(Boolean).join(" · ") || kinds[m.kind];
        return {index,label,info,words:text(label+info)};
      });
      resume.textContent="从第 "+(first+1)+" 项开始 · "+entries[first].label;
      resume.onclick=()=>start(first);
      search.value="";
      search.oninput=()=>{limit=50;draw();$("playlistScroll").scrollTop=0;};
      search.oninput();
    }
    for(const list of options){
      const b=node("button",kinds[list.kind]+" "+list.tracks.length+" "+units[list.kind]);
      b.dataset.kind=list.kind;
      b.onclick=()=>choose(list);
      tabs.append(b);
    }
    more.onclick=()=>{limit+=50;draw();};
    $("playlistClose").onclick=clear;
    dialog.onclose=()=>{if(!dialog.open)clear();};
    choose(options.find(l=>l.kind===selected) || options[0]);
    dialog.showModal();
  }
  return {bind,reset,collect,signature,verify,matches};
})();
