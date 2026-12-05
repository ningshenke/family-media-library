"use strict";

const originalManager=(()=>{
  let cursor="", jobCursor="", search="", generation=0;
  const kind=()=>$("originalKind").value;
  const base=()=>"/originals/"+kind();
  const parent=path=>path.split("/").slice(0,-1).join("/");
  let selection=null;
  function openIdentity(mediaKind, file, rename=false, missing=false){
    selection={mediaKind,file,rename,replace:null,after:"",loading:false,saving:false};
    $("fileIdentityTarget").readOnly=false;
    $("pairMatches").inert=false;
    $("pairMatches").hidden=!(missing && ["music","audiobooks"].includes(mediaKind));
    $("pairChoices").replaceChildren();$("pairMore").hidden=true;
    $("pairNotice").textContent="";$("pairReview").hidden=true;
    $("pairFind").disabled=$("pairMore").disabled=false;
    $("fileIdentityBrowse").hidden=rename;
    $("fileIdentityBrowse").disabled=false;
    $("fileIdentityHeading").textContent=rename?"重命名原件":"核对文件配对";
    $("fileIdentityPath").textContent="入库位置 · "+file.path;
    $("fileIdentityId").value=file.id;
    $("fileIdentityLabel").textContent=rename?"新名称":"当前库内相对路径";
    $("fileIdentityTarget").placeholder=rename?"":"例如：归档/新文件名";
    $("fileIdentityTarget").value=rename?file.path.split("/").at(-1):file.path;
    $("fileIdentityHint").textContent=rename
      ?(file.group?"按原清单重命名这组漫画。":"保留扩展名，改名后可凭原条目 ID 继续阅读或播放。")
      :"在磁盘上改名或移动过的原件，填写现在的路径。服务将核对完整文件内容，配对成功后沿用原 ID 和个人记录。";
    $("fileIdentityConfirm").textContent=rename?"保存新名称":"核对并配对";
    $("fileIdentityConfirm").disabled=false;
    $("fileIdentityResult").textContent="";
    $("fileIdentity").showModal();
  }
  function clearChoice(){
    if(!selection?.replace)return;
    selection.replace=null;
    $("pairReview").hidden=true;
    $("fileIdentityConfirm").textContent="核对并配对";
  }
  function selectTarget(active,path,replace){
    if(selection!==active || active.saving)return;
    clearChoice();
    $("fileIdentityTarget").value=path;
    $("fileIdentityResult").textContent="";
    if(replace){
      active.replace=replace;
      $("pairReview").textContent="将 "+path+" 配给 "+active.file.id+"。当前条目 "+replace.id+" 会进入「失效影音整理」，再次配对后可播放。两边分别保留原有的收藏、歌单和续听位置。";
      $("pairReview").hidden=false;
      $("fileIdentityConfirm").textContent="确认改配给旧条目";
    }
  }
  async function browseTarget(){
    const active=selection;
    if(!active || active.rename || active.saving || active.loading)return;
    await uploadDirectories.open(active.mediaKind,parent($("fileIdentityTarget").value),
      (path,entry)=>selectTarget(active,path,entry.replace),active.file);
  }
  async function findChoices(more){
    const active=selection;
    if(!active || active.loading || active.saving)return;
    active.loading=true;
    $("fileIdentityConfirm").disabled=true;
    if(!more){clearChoice();active.after="";$("pairChoices").replaceChildren();$("pairMore").hidden=true;}
    $("pairFind").disabled=$("pairMore").disabled=true;
    $("pairNotice").textContent="正在查找扫描时内容相同的原件…";
    try{
      const query=new URLSearchParams({id:active.file.id,path:active.file.path,after:active.after});
      const data=await api("/originals/"+active.mediaKind+"/pair-candidates?"+query);
      if(selection!==active)return;
      for(const item of data.items){
        const row=element("li","");
        row.append(element("strong",item.title),element("p",item.collection+" · "+item.path,"meta"),
          element("p","当前条目 ID · "+item.id,"meta"),button("选择这份原件",()=>{
            selectTarget(active,item.path,{id:item.id,revision:item.revision,sourceRevision:data.sourceRevision});
          }));
        $("pairChoices").append(row);
      }
      active.after=data.items.at(-1)?.path||"";
      $("pairMore").hidden=!data.more;
      $("pairNotice").textContent=$("pairChoices").childElementCount?"请按路径、专辑或书名选择原件。":"当前库中没有已扫描且内容相同的原件，可直接填写新路径。";
    }catch(e){if(selection===active)$("pairNotice").textContent=e.message;}
    finally{if(selection===active){active.loading=false;$("fileIdentityConfirm").disabled=false;$("pairFind").disabled=$("pairMore").disabled=false;}}
  }
  async function submitIdentity(){
    const active=selection;
    if(!active || active.loading || active.saving || $("fileIdentityConfirm").disabled)return;
    active.saving=true;
    $("fileIdentityBrowse").disabled=true;
    $("fileIdentityTarget").readOnly=true;
    $("pairMatches").inert=true;
    const {mediaKind,file,rename}=active;
    const target=$("fileIdentityTarget").value;
    const body={id:file.id,path:file.path};
    const root="/originals/"+mediaKind;
    $("fileIdentityConfirm").disabled=true;
    $("fileIdentityResult").textContent=rename?"正在更新文件位置…":"正在核对原件内容…";
    try{
      const result=rename?await api(root,"POST",{...body,operation:"rename",name:target})
        :await api(root+"/pair","POST",{...body,target,replace:active.replace});
      if(selection!==active)return;
      $("fileIdentityResult").textContent=rename?"原件已改名。":"文件配对已核实。SHA-256 · "+result.sha256;
      $("pairMatches").hidden=$("pairReview").hidden=true;
      await Promise.all([load(),missingMedia.load()]);
    }catch(e){
      if(selection===active){
        active.saving=false;
        $("fileIdentityBrowse").disabled=false;
        $("fileIdentityTarget").readOnly=false;
        $("pairMatches").inert=false;
        $("fileIdentityResult").textContent=e.message;
        $("fileIdentityConfirm").disabled=false;
      }
    }
  }
  function reset(){
    selection=null;
    if($("fileIdentity").open)$("fileIdentity").close();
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
    if(!f.group)li.append(button("核对文件配对",()=>openIdentity(kind(),f)));
    if(f.group)li.append(element("p","条目 ID · "+f.id,"meta"));
    if(f.reason){li.append(element("span",f.reason,"meta"));return li;}
    if(f.group)li.append(element("p","目录漫画 · "+f.memberCount+" 份图页或分卷压缩包。其他文件保留在原目录。","meta"));
    li.append(button("重命名",()=>openIdentity(kind(),f,true)));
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
    li.append(element("p","条目 ID · "+j.item,"meta"));
    const cmd=(operation,message,directory)=>perform("/original-jobs/"+j.id,{operation,directory},message);
    if(j.state==="pending" && ["restore","move"].includes(j.operation))li.append(element("p","目标位置 · "+j.target,"meta"));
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
    $("fileIdentityBrowse").onclick=()=>action(browseTarget);
    $("pairFind").onclick=()=>findChoices(false);
    $("pairMore").onclick=()=>findChoices(true);
    $("fileIdentityTarget").oninput=clearChoice;
    $("fileIdentityClose").onclick=()=>$("fileIdentity").close();
    $("fileIdentity").onclose=()=>{selection=null;};
    $("fileIdentityForm").onsubmit=e=>{e.preventDefault();submitIdentity();};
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
  return {reset,init,load,openIdentity};
})();
