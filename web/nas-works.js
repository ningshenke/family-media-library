"use strict";
const nasWorks = (() => {
  const names={film:"影片",series:"剧集",album:"音乐专辑",audiobook:"有声书"};
  let selected, play, request, work=null, offset=0;
  const fields=()=> $("nasWorks");
  function cancel(){request?.abort(); request=null;}
  function reset(){
    cancel(); work=null; offset=0; fields().open=false;
    $("nasWorksQuery").value=""; $("nasOnlyFavorites").checked=false; $("nasRecent").checked=false;
    $("nasWorkRows").replaceChildren(); $("nasParts").replaceChildren(); $("nasWorkStatus").textContent="";
    $("nasWorkDetail").hidden=true; $("nasWorkIndex").hidden=false; $("nasWorksMore").hidden=true;
  }
  function begin(){cancel();request=new AbortController();return request;}
  function endpoint(){const lib=selected();return lib && "/nas/"+lib.id+"/works";}
  function describe(part){
    if (part.episode!=null) return "第 "+part.season+" 季 · 第 "+part.episode+" 集";
    return "";
  }
  async function index(more=false){
    const url=endpoint(), active=begin();work=null;
    $("nasWorkDetail").hidden=true; $("nasWorkIndex").hidden=false;
    if (!more){offset=0;$("nasWorkRows").replaceChildren();}
    $("nasWorksMore").hidden=true;
    if(!url || selected()?.settings?.enabled===false){$("nasWorkStatus").textContent="请选择已启用的目录。";return;}
    const params=new URLSearchParams({query:$("nasWorksQuery").value.trim(),favorites:$("nasOnlyFavorites").checked,recent:$("nasRecent").checked,offset});
    try{
      const page=await api(url+"?"+params,"GET",undefined,active.signal);
      if(active.signal.aborted) return;
      for (const row of page.items){
        const li=element("li","");
        li.append(button(row.title,()=>detail(row.id)),element("span",
          [names[row.kind],row.folder,row.count+" 个文件",row.favorite?"已收藏":""].filter(Boolean).join(" · "),"meta"));
        $("nasWorkRows").append(li);
      }
      offset+=page.items.length; $("nasWorksMore").hidden=!page.more;
      $("nasWorkStatus").textContent=offset?"已列出 "+offset+" 部作品。":$("nasOnlyFavorites").checked?"还没有符合条件的收藏。":"没有匹配的作品。";
    }catch(e){if(!active.signal.aborted)throw e;}
  }
  async function detail(id,{more=false,season=""}={}){
    const url=endpoint(),active=begin();if(!url)return;
    const previous=work?.id;
    if(!more){offset=0;$("nasParts").replaceChildren();}
    $("nasPartsMore").hidden=true;
    const params=new URLSearchParams({offset});if(season!=="")params.set("season",season);
    try{
      const data=await api(url+"/"+id+"?"+params,"GET",undefined,active.signal);
      if(active.signal.aborted)return;
      work=data; fields().open=true; $("nasWorkIndex").hidden=true;$("nasWorkDetail").hidden=false;
      $("nasWorkTitle").textContent=data.title;
      const folderInfo=data.directoryInfo, infoBox=$("nasWorkInfo");
      infoBox.replaceChildren();
      for(const info of [folderInfo?.work,folderInfo?.season]){
        if(!info)continue;
        if(info.kind==="season" && info.title)infoBox.append(element("strong",info.title));
        const facts=[info.year,info.genre].filter(Boolean).join(" · ");
        if(facts)infoBox.append(element("p",facts));
        if(info.synopsis)infoBox.append(element("p",info.synopsis));
      }
      $("nasWorkStatus").textContent=[names[data.kind],data.folder].filter(Boolean).join(" · ");
      $("nasFavorite").textContent=data.favorite?"取消收藏":"收藏作品";
      $("nasResumeWork").textContent=(data.replay?"从头播放":"播放 / 继续")+" · "+(data.resume.title || data.resume.name);
      $("nasKindBox").hidden=!user?.admin || !["album","audiobook"].includes(data.kind);
      $("nasKind").value=data.audioKind || "";
      const selector=$("nasSeason");
      if (!more || previous!==id) {
        selector.replaceChildren(new Option("全部季",""));
        for (const n of data.seasons) {
          const name=folderInfo?.seasonNames?.[n], label=n===0?"特别篇":"第 "+n+" 季";
          selector.add(new Option(name && name!==label ? label+" · "+name : label,String(n)));
        }
        selector.value=season; $("nasSeasonBox").hidden=!data.seasons.length;
      }
      for (const part of data.items){
        const row=element("li","");
        const status=part.finished?"已播完":part.positionMs>0?"上次 "+Math.floor(part.positionMs/1000)+" 秒":"";
        row.append(button(part.title || part.name,()=>play(part)),element("span",[describe(part),part.title && part.title!==part.name && part.name,status].filter(Boolean).join(" · "),"meta"));
        $("nasParts").append(row);
      }
      offset+=data.items.length;$("nasPartsMore").hidden=!data.more;
    }catch(e){if(!active.signal.aborted)throw e;}
  }
  function init(getLibrary,start){
    selected=getLibrary;play=start;
    fields().ontoggle=()=>{
      if(!fields().open) cancel();
      else if(!work) index().catch(error=>{$("nasWorkStatus").textContent=error.message;});
    };
    $("nasWorkFilter").onsubmit=e=>{e.preventDefault();action(()=>index());};
    $("nasRecent").onchange=()=>action(()=>index());
    $("nasOnlyFavorites").onchange=()=>action(()=>index());
    $("nasWorksMore").onclick=()=>action(()=>index(true));
    $("nasWorkBack").onclick=()=>action(()=>index());
    $("nasSeason").onchange=()=>action(()=>detail(work.id,{season:$("nasSeason").value}));
    $("nasPartsMore").onclick=()=>action(()=>detail(work.id,{season:$("nasSeason").value,more:true}));
    $("nasResumeWork").onclick=()=>action(()=>play(work.resume));
    $("nasFavorite").onclick=()=>action(async()=>{
      await api(endpoint()+"/"+work.id+"/favorite","PUT",{on:!work.favorite});
      await detail(work.id,{season:$("nasSeason").value});
    });
    $("nasKind").onchange=()=>action(async()=>{
      await api(endpoint()+"/"+work.id+"/audio-kind","PUT",{kind:$("nasKind").value||null});
      await detail(work.id);
    });
  }
  return {init,reset,detail,describe};
})();
