"use strict";

const originalManager=(()=>{
  let cursor="", jobCursor="", search="", generation=0;
  const kind=()=>$("originalKind").value;
  const base=()=>"/originals/"+kind();
  const parent=path=>path.split("/").slice(0,-1).join("/");
  function reset(){
    generation++;
    uploadDirectories.close();
    $("originalManager").open=false;
    $("originalQuery").value=search=cursor="";
    $("originalKind").value="books";
    $("originalFiles").replaceChildren();$("originalJobs").replaceChildren();
    $("originalMessage").textContent="";$("originalMore").hidden=$("originalJobsMore").hidden=true;
  }
  async function perform(url,body,success){
    let message=success;
    $("originalMessage").textContent="正在核对原件并更新文件位置…";
    try{await api(url,"POST",body);}
    catch(e){message=e.message;}
    await load();
    $("originalMessage").textContent=message;
  }
  function renderFile(f){
    const li=element("li","");
    li.append(element("strong",f.title),element("p",f.path,"meta"));
    if(f.reason){li.append(element("span",f.reason,"meta"));return li;}
    if(f.group)li.append(element("p","目录漫画 · "+f.memberCount+" 份图页或分卷压缩包。其他文件保留在原目录。","meta"));
    if(kind()==="books" && !f.group)li.append(button("更换版本",()=>bookReplacements.open(f)));
    li.append(button(f.group?"整组移动到…":"移动到…",()=>uploadDirectories.open(kind(),parent(f.path),dir=>
      perform(base(),{operation:"move",path:f.path,id:f.id,directory:dir},"原件已移动。"))));
    li.append(button(f.group?"整组移入回收站":"移入回收站",async()=>{
      if(confirm(f.group?"将「"+f.path+"」的图页和分卷整组移入回收站？其他文件留在原处。":"将「"+f.path+"」移入回收站？这份原件会从库中移除，可在回收站恢复。"))
        await perform(base(),{operation:"trash",path:f.path,id:f.id},"原件已移入回收站。");
    }));
    return li;
  }
  function renderJob(j){
    const li=element("li","");
    const names={trash:"移入回收站",move:"移动",restore:"恢复",purge:"永久删除"};
    li.append(element("strong",j.original),element("p",j.state==="trashed"?"已移入回收站":"待处理 · "+names[j.operation],"meta"));
    const cmd=(operation,message,directory)=>perform("/original-jobs/"+j.id,{operation,directory},message);
    if(j.state==="pending" && ["restore","move"].includes(j.operation))li.append(element("p","目标目录 · "+(parent(j.target)||"根目录"),"meta"));
    if(j.state==="trashed"){
      li.append(button("恢复原位",()=>cmd("restore","原件已恢复。")),
        button("恢复到…",()=>uploadDirectories.open(kind(),parent(j.original),dir=>cmd("restore","原件已恢复。",dir))),
        button("永久删除",async()=>{
          if(confirm("永久删除回收站中的「"+j.original+"」？此操作会从磁盘移除这一份原件，之后只能从已有备份取回。"))
            await cmd("purge","已永久删除该份原件。");
        }));
    }else{
      li.append(button("继续完成",()=>{if(j.operation!=="purge" || confirm("继续永久删除「"+j.original+"」？"))return cmd("retry","文件操作已完成。");}),
        button("取消待处理操作",()=>cmd("cancel","已取消待处理操作。")));
    }
    return li;
  }
  function showJobs(data,more){
    const list=$("originalJobs");
    if(!more)list.replaceChildren();
    list.append(...data.items.map(renderJob));
    if(!list.childElementCount)list.append(element("li","没有匹配的回收或待处理原件。","meta"));
    jobCursor=data.items.at(-1)?.id || "";
    $("originalJobsMore").hidden=!data.more;
  }
  async function load(more=false){
    if(!user?.admin || !$("originalManager").open)return;
    const turn=++generation;
    if(!more){
      search=$("originalQuery").value.trim();cursor="";
      $("originalFiles").replaceChildren();$("originalJobs").replaceChildren();
      $("originalMore").hidden=true;
    }
    $("originalMessage").textContent="";
    try{
      const [data,jobs]=await Promise.all([
        api(base()+"?"+new URLSearchParams({q:search,after:cursor})),more?null:api(base()+"/jobs?"+new URLSearchParams({q:search}))
      ]);
      if(turn!==generation)return;
      const rows=$("originalFiles");
      for(const f of data.files)rows.append(renderFile(f));
      if(!rows.childElementCount)rows.append(element("li","没有匹配的已入库原件。","meta"));
      cursor=data.files.at(-1)?.path || "";
      $("originalMore").hidden=!data.more;
      if(jobs)showJobs(jobs,false);
    }catch(e){if(turn===generation)$("originalMessage").textContent=e.message;}
  }
  function init(){
    $("originalManager").ontoggle=()=>{if($("originalManager").open)load();};
    $("originalKind").onchange=()=>load();
    $("originalSearch").onsubmit=e=>{e.preventDefault();load();};
    $("originalJobsMore").onclick=()=>action(async()=>{
      const turn=generation;
      const data=await api(base()+"/jobs?"+new URLSearchParams({q:search,after:jobCursor}));
      if(turn===generation)showJobs(data,true);
    });
    $("originalMore").onclick=()=>action(()=>load(true));
  }
  return {reset,init,load};
})();
