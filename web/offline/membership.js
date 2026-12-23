"use strict";

// Only the chosen group changes. Keeping the file identity in each row
// lets same-title editions and chapters be selected independently.
const membershipEditor=(()=>{
  const dialog=()=>$("memberDialog");
  function reset(){
    dialog().close();
    $("memberAdmin").hidden=true;
    $("memberRename").value=$("memberCurrent").textContent="";
    $("memberOpen").onclick=null;
    $("memberOpen").hidden=true;
    $("memberRows").replaceChildren();
    $("memberGroup").replaceChildren();
    $("memberName").value=$("memberFind").value="";
  }
  function bind(data,view,files,conflict){
    const trigger=$("memberOpen");
    trigger.hidden=!data?.editable || (!files.length && !(data.managed && data.groups.some(g=>!g.manual))) || conflict;
    trigger.disabled=!!data?.partial;
    trigger.onclick=()=>{
      if(!busy && !trigger.hidden && owner===data.owner && sameLogin())show(data,view,files);
    };
  }
  function show(data,view,files){
    const box=dialog(),tabs=$("memberTabs"),select=$("memberGroup"),create=$("memberName");
    const list=$("memberRows"),filter=$("memberSubset"),query=$("memberFind");
    const more=$("memberMore"),save=$("memberSave"),all=$("memberAll");
    const valid=()=>owner===data.owner && sameLogin() && viewName==="shelf";
    const byName=(a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true});
    const norm=s=>s.trim().normalize("NFKC").toLocaleLowerCase();
    const removed=(data.pending || []).filter(e=>e.remove).map(e=>({
      id:e.remove,name:e.name,category:e.category,removing:true
    }));
    const groups=[...removed,...view.labels.values()].sort(byName);
    const manage=$("memberManage"),admin=$("memberAdmin"),rename=$("memberRename");
    const back=$("memberCancel"),apply=$("memberApply"),drop=$("memberRemove"),error=$("memberError");
    function mode(editing){
      admin.hidden=!editing;
      box.classList.toggle("managing",editing);
      $("memberTitle").textContent=editing?"管理分组":"整理分组";
      if(!editing){
        rename.value=$("memberCurrent").textContent=error.textContent="";
        delete drop.dataset.confirm;
      }
    }
    mode(false);
    const initial=view.labels.get(Number(view.choice));
    const order=files.slice().sort(byName);
    let kind,target,rows=[],shown=[],limit;
    const edits=()=>rows.filter(r=>r.inside!==r.checked);
    function update(){
      const changes=edits(),added=changes.filter(r=>r.checked).length;
      const name=create.value.trim();
      const duplicate=!target && (groups.some(g=>g.category===kind && norm(g.name)===norm(name)) ||
        copyGroups.collides(data,{category:kind,name}));
      manage.disabled=!!changes.length;
      manage.title=manage.disabled?"请先保存或撤销成员选择。":"";
      const over=changes.length+Number(!target)>200;
      const outside=changes.length && changes.filter(r=>!r.match).length;
      $("memberSummary").textContent=duplicate?"已有同名分组，请重新命名。":over?"每批最多 200 项，新建分组计一项。":
        changes.length?"加入 "+added+" · 移出 "+(changes.length-added)+(outside?" · 筛选外 "+outside:""):
        "已选 "+rows.filter(r=>r.checked).length+" 项";
      save.textContent=target?"保存更改":"新建并加入";
      save.disabled=over || !changes.length || (!target && !name) || duplicate;
      all.disabled=!shown.length;
      all.textContent=shown.length && shown.every(r=>r.checked)?"取消全选":"全选结果";
    }
    function draw(){
      const lines=document.createDocumentFragment();
      for(const row of shown.slice(0,limit)){
        const {entry:file,inside}=row;
        const line=node("label",null,"visibilityRow"),label=node("span"),input=node("input");
        const badge=node("small");
        label.append(node("strong",file.name),node("small",file.info));
        input.type="checkbox";
        input.checked=row.checked;
        function state(){
          badge.textContent=inside?(row.checked?"已加入":"将移出"):row.checked?"将加入":"";
          line.classList.toggle("leaving",inside && !row.checked);
        }
        input.onchange=()=>{row.checked=input.checked;state();update();};
        state();
        line.append(input,label,badge);lines.append(line);
      }
      if(!shown.length)lines.append(node("p","没有匹配的本机文件。"));
      list.replaceChildren(lines);
      more.hidden=shown.length<=limit;
      more.textContent="再显示 "+Math.min(60,Math.max(0,shown.length-limit))+" 项";
      update();
    }
    function search(){
      const q=norm(query.value),mode=filter.value;
      for(const r of rows){
        const include=mode==="hidden"?r.entry.hidden:!r.entry.hidden && (mode!=="inside" || r.inside);
        r.match=include && (!q || r.words.includes(q));
      }
      shown=rows.filter(r=>r.match);
      limit=60;draw();
      $("memberScroll").scrollTop=0;
    }
    function choose(){
      target=groups.find(g=>g.id===Number(select.value));
      manage.hidden=!target || !data.managed || !!target.removing;
      box.classList.toggle("removing",!!target?.removing);
      const noun=kind==="tag"?"标签":"虚拟文件夹";
      create.hidden=!!target;create.value="";create.placeholder="新"+noun+"名称";
      if(target?.removing){
        rows=[];list.replaceChildren();
        $("memberHint").textContent="联网同步后，将从本人账号的全部设备移除「"+target.name+"」。下载和原件保留。";
        save.disabled=false;save.textContent="撤销移除";
        return;
      }
      $("memberHint").textContent=target?.hidden?"这是隐藏标签。加入后会隐藏，移出后可能恢复显示。":
        (target?"勾选加入，取消勾选移出。":"输入名称，再勾选要加入的文件。")+
        (kind==="folder"?"保留原件和其他分组。漫画合集请到「我的文件」调整。":"只影响本人账号。");
      rows=order.map(entry=>{
        const inside=!!target && entry.groups.includes(target.id);
        return {entry,inside,checked:inside,words:norm(entry.name+" "+entry.info)};
      });
      query.value="";filter.value=view.choice==="hidden"?"hidden":"visible";
      filter.querySelector('[value="inside"]').disabled=!target;
      search();
    }
    function leave(){
      return !edits().length && (target || !create.value.trim()) || confirm("切换分组会放弃未保存的选择，继续吗？");
    }
    function category(next,first){
      if(!first && (next===kind || !leave()))return;
      kind=next;
      for(const b of tabs.children)b.setAttribute("aria-pressed",String(b.dataset.kind===kind));
      const options=groups.filter(g=>g.category===kind && !g.manual);
      const noun=kind==="tag"?"标签":"虚拟文件夹";
      select.replaceChildren(new Option("＋ 新建"+noun,""));
      for(const g of options)select.add(new Option(g.name+(g.removing?" · 待移除":g.hidden?" · 已隐藏":""),String(g.id)));
      if(first && initial && !initial.manual)select.value=String(initial.id);
      else if(options.length)select.selectedIndex=1;
      choose();
    }
    function ready(){
      delete drop.dataset.confirm;
      drop.textContent="移除分组";
      apply.disabled=!rename.value.trim() || rename.value.trim()===target.name;
      error.textContent="";
    }
    manage.onclick=()=>{
      if(busy || !valid() || !target || manage.disabled)return;
      mode(true);
      const noun=kind==="tag"?"标签":"虚拟文件夹";
      $("memberCurrent").textContent=noun+" · "+target.name;
      rename.value=target.name;
      $("memberEffect").textContent=(target.draft?"本机新建的分组尚未同步。":
        "改名或移除对本人账号的所有设备生效，包含未下载的文件。")+
        (target.hidden?"移除隐藏标签后，仅由它隐藏的文件会恢复显示。":"")+
        "移除分组保留原件、下载、进度和其他分组。";
      ready();rename.focus();rename.select();
    };
    rename.oninput=ready;
    rename.onkeydown=e=>{
      if(e.key==="Enter" && !e.isComposing && !apply.disabled){e.preventDefault();apply.click();}
    };
    back.onclick=()=>{mode(false);manage.focus();};
    box.oncancel=e=>{
      if(busy)e.preventDefault();
      else if(!admin.hidden){e.preventDefault();back.click();}
    };
    async function changeGroup(op){
      if(!valid() || !box.open || !target)return;
      const next=rename.value.trim();
      try{
        await copyGroups.manage(data.owner,data.stamp,target.id,op,next);
      }catch(e){
        if(!valid())return;
        if(op==="undo" || e.message.includes("已变化")){
          box.close();await renderShelf();throw e;
        }
        error.textContent=e.message || "未能保存分组。";
        return;
      }
      box.close();
      if(!valid())return;
      localGroups.defer();
      await renderShelf();
      if(!valid())return;
      tell(op==="undo"?"已撤销移除。":op==="rename"?"已改名为「"+next+"」。":
        target.draft?"已移除未同步的本机分组。":"已在本机移除。同步前可到「整理分组」选择待移除的分组撤销。");
      if(copyVisibility.pending())reconnect.request(navigator.onLine);
    }
    apply.onclick=()=>run(()=>changeGroup("rename"));
    drop.onclick=()=>{
      if(!drop.dataset.confirm){
        drop.dataset.confirm="1";
        drop.textContent="确认移除";
        error.textContent=(target.draft?"未同步的本机分组将立即移除，无法撤销。":
          "同步前可撤销。同步后会移除整个分组，包括它尚未同步的成员更改。")+
          "确认移除「"+target.name+"」？";
        return;
      }
      run(()=>changeGroup("remove"));
    };
    async function commit(){
      if(!valid() || !box.open || save.disabled)return;
      if(target?.removing)return changeGroup("undo");
      const changes=edits(),name=target?.name || create.value.trim();
      const group=target?.id ?? copyGroups.newId();
      const outside=changes.filter(r=>!r.match).length;
      if((outside || target?.hidden) && !confirm(["确认修改「"+name+"」的 "+changes.length+" 项？",
        outside?"包含当前筛选外的 "+outside+" 项。":"",
        target?.hidden?"这个隐藏标签会改变文件的可见性。":""].filter(Boolean).join("\n")))return;
      const batch=changes.map(r=>({group,member:r.checked,file:r.entry.file,name:r.entry.name,
        groupName:name,category:kind}));
      if(!target)batch.unshift({create:group,name,category:kind,anchor:batch[0].file});
      try{
        await copyGroups.edit(data.owner,data.stamp,batch);
      }catch(e){
        if(!valid())return;
        if(e.message.includes("已变化")){
          box.close();await renderShelf();throw e;
        }
        $("memberSummary").textContent=e.message || "本机无法保存，请检查剩余空间。";
        return;
      }
      box.close();
      if(!valid())return;
      localGroups.defer();
      await renderShelf();
      if(!valid())return;
      tell("已在本机更新「"+name+"」的 "+changes.length+" 项。");
      if(copyVisibility.pending())reconnect.request(navigator.onLine);
    }
    select.onchange=()=>{if(leave())choose();else select.value=target?String(target.id):"";};
    all.onclick=()=>{
      const check=!shown.every(r=>r.checked);
      for(const row of shown)row.checked=check;
      draw();
    };
    more.onclick=()=>{limit+=60;draw();};
    save.onclick=()=>run(commit);
    query.oninput=filter.onchange=search;
    create.oninput=update;
    $("memberClose").onclick=()=>box.close();
    for(const b of tabs.children)b.onclick=()=>category(b.dataset.kind,false);
    box.onclose=()=>{
      if(box.open)return;
      mode(false);
      box.classList.remove("removing");
      manage.onclick=rename.oninput=rename.onkeydown=back.onclick=drop.onclick=apply.onclick=box.oncancel=null;
      list.replaceChildren();select.replaceChildren();create.value=query.value="";
      select.onchange=query.oninput=create.oninput=filter.onchange=all.onclick=more.onclick=save.onclick=null;
      for(const b of tabs.children)b.onclick=null;
    };
    category(initial?.category || "tag",true);
    box.showModal();
  }
  return {bind,reset};
})();
