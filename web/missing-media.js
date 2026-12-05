"use strict";

const missingMedia=(()=>{
  const names={videos:"影片",music:"音乐",audiobooks:"有声书"};
  let generation=0,next=null,query="",archived=false;
  function selections(){return [...$("missingList").querySelectorAll("input:checked")];}
  function updateButton(){
    const count=selections().length;
    $("missingApply").disabled=count===0;
    $("missingApply").textContent=(archived?"移回待整理":"归档所选记录")+(count?"（"+count+"）":"");
  }
  function empty(){
    next=null;
    $("missingMore").hidden=true;
    $("missingList").replaceChildren();
    $("missingMessage").textContent="";
    updateButton();
  }
  function reset(){
    generation++;
    $("missingMedia").open=false;
    $("missingKind").value=$("missingQuery").value=query="";
    $("missingState").value="pending";archived=false;
    empty();
  }
  function row(item){
    const li=element("li","","versionRow");
    const label=element("label","");
    const check=document.createElement("input");
    check.type="checkbox";check.value=item.id;check.dataset.kind=item.kind;
    check.onchange=()=>{
      if(check.checked && selections().length>100){check.checked=false;$("missingMessage").textContent="一次最多选择 100 项。";}
      updateButton();
    };
    label.append(check,document.createTextNode(" "+item.title));
    const description=[names[item.kind],item.collection,item.path || "旧索引未记录原路径",
      (item.size/1048576).toFixed(1)+" MiB",item.trashed?"原件已移入回收站，可到「原文件与回收站」恢复":""];
    li.append(label,element("p",description.filter(Boolean).join(" · "),"meta"));
    if(item.path && !item.trashed)li.append(button("核对文件配对",()=>originalManager.openIdentity(item.kind,item,false,true)));
    return li;
  }
  async function load(more=false){
    if(!user?.admin || !$("missingMedia").open || (more && !next))return;
    const current=++generation;
    if(!more){
      query=$("missingQuery").value.trim();archived=$("missingState").value==="archived";
      empty();
    }
    const p=new URLSearchParams({archived:String(archived),q:query});
    if($("missingKind").value)p.set("kind",$("missingKind").value);
    if(more)p.set("after",next);
    try{
      const result=await api("/missing-media?"+p);
      if(current!==generation || !$("missingMedia").open)return;
      $("missingList").append(...result.items.map(row));
      next=result.next;$("missingMore").hidden=!next;
      $("missingMessage").textContent=$("missingList").childElementCount
        ?"已列出 "+$("missingList").childElementCount+" 项"+(next?"，可继续加载。":"。")
        :archived?"没有匹配的已归档记录。":"没有匹配的待整理记录。";
    }catch(e){if(current===generation)$("missingMessage").textContent=e.message;}
  }
  async function apply(){
    const items=selections().map(check=>({id:check.value,kind:check.dataset.kind}));
    if(!items.length)return;
    if(!archived && !confirm("将所选 "+items.length+" 项移出当前媒体库列表？观看进度、收藏和歌单会保留。相同原件重新入库后将自动恢复。"))return;
    try{
      await api("/missing-media","PUT",{items,archived:!archived});
      const message=archived?"已移回待整理。":"已归档。";
      await load();$("missingMessage").textContent=message;
    }catch(e){await load();$("missingMessage").textContent=e.message;}
  }
  function init(){
    $("missingMedia").ontoggle=()=>{if($("missingMedia").open)load();else generation++;};
    $("missingState").onchange=$("missingKind").onchange=()=>load();
    $("missingSearch").onsubmit=e=>{e.preventDefault();load();};
    $("missingMore").onclick=()=>action(()=>load(true));
    $("missingApply").onclick=()=>action(apply);
  }
  return {reset,init,load};
})();
