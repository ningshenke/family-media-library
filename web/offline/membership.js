"use strict";

// Only explicitly selected groups change. Keeping the file identity in each row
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
    trigger.hidden=!data?.editable || (!files.length && !data.batchUndo && !view.rosters.size && !(data.managed && data.groups.some(g=>!g.manual))) || conflict;
    trigger.disabled=!!data?.partial;
    trigger.onclick=()=>{
      if(!busy && !trigger.hidden && owner===data.owner && sameLogin())show(data,view,files);
    };
  }
  // Start with an empty selection. Ordinary member checkboxes mean "keep
  // in this folder"; a checked row here means "move out", even across filters.
  function moveFiles(data,view,source,files,valid){
    const box=dialog(),panel=$("memberTransfer"),list=$("transferList"),rows=$("transferRows");
    const back=$("transferBack"),save=$("transferSave"),more=$("transferMore"),all=$("transferAll");
    const query=$("transferFind"),scope=$("transferScope"),target=$("transferInto"),name=$("transferNew");
    const pending=$("transferPending"),error=$("transferError");
    const comic=!!source.manual,held=view.rosters.get(source.id)?.transfer;
    const groups=[...view.labels.values()].filter(g=>g.category==="folder" && !g.draft && !g.converting && g.id!==source.id &&
      (comic?g.manual && !view.rosters.has(g.id) && !view.orders.has(g.id):!g.manual))
      .sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
    const norm=s=>s.trim().normalize("NFKC").toLocaleLowerCase();
    const key=f=>f.kind+"/"+f.id;
    const waiting=data.pending || [],remaining=copyGroups.remaining(data);
    const locked=new Set();
    for(const e of waiting){
      if(e.group===source.id)locked.add(key(e.file));
      if(e.transfer===source.id || e.into===source.id)for(const f of e.entries)locked.add(key(f));
    }
    const items=files.filter(f=>f.groups.includes(source.id)).map(entry=>{
      const row=comic && view.entry(entry.file);
      return {entry,selected:false,words:norm(entry.name+" "+entry.info),number:row?.sequence?.number,
        locked:locked.has(key(entry.file)) || (comic && (!!held || !groups.length || !row?.rosterFile ||
          row.sequence?.group!==source.id))};
    });
    if(comic)items.sort((a,b)=>a.number-b.number);
    let pick=0;
    function mark(row,checked){
      if(checked && !row.selected)row.pick=++pick;
      row.selected=checked;
    }
    const chosen=()=>{
      const picked=items.filter(r=>r.selected);
      return comic?picked.sort((a,b)=>a.pick-b.pick):picked;
    };
    const dest=()=>groups.find(g=>g.id===Number(target.value));
    let review=false,shown=[],limit=60;
    function refresh(){
      const picked=chosen(),n=picked.length;
      const dst=dest(),create=!comic && !dst && review;
      const duplicate=create && !!name.value.trim() && (
        copyGroups.collides(data,{category:"folder",name:name.value}) ||
        [...view.labels.values()].some(g=>g.category==="folder" && norm(g.name)===norm(name.value)));
      const over=n+Number(create)>remaining;
      error.textContent=duplicate?"已有同名文件夹，请换个名称。":over?
        "还能暂存 "+remaining+" 项，新建文件夹计一项。请减少选择或先同步。":"";
      save.disabled=!n || over || duplicate || (create && !name.value.trim()) || (comic && !dst);
      const outside=n-shown.filter(r=>r.selected).length;
      $("transferCount").textContent="已选 "+n+" 项"+(outside?" · 筛选外 "+outside:"");
      const active=shown.filter(r=>!r.locked);
      all.disabled=!active.length;
      all.textContent=active.length && active.every(r=>r.selected)?"取消全选":"全选结果";
      name.hidden=!create;
      save.textContent=review?"确认移动 "+n+" 项":"选择目标"+(n?" · "+n:"");
      const hidden=picked.filter(r=>r.entry.hidden).length;
      const existing=dst && review?picked.filter(r=>r.entry.groups.includes(dst.id)).length:0;
      if(comic){
        $("transferPreview").textContent=dst?"移出后原合集剩 "+(source.roster.total-n)+" 话，按勾选顺序从第 "+
          (dst.roster.total+1)+" 话追加。"+(hidden?"其中 "+hidden+" 话继续隐藏。":""):"";
        return;
      }
      $("transferPreview").textContent="从原文件夹移出 "+n+" 项，加入目标 "+(n-existing)+" 项。"+
        (existing?"目标已有 "+existing+" 项，不会重复。":"")+(hidden?"其中 "+hidden+" 项仍隐藏。":"");
    }
    function draw(){
      const q=norm(query.value);
      shown=review?chosen():items.filter(r=>(scope.value==="chosen"?r.selected:
        r.entry.hidden===(scope.value==="hidden")) && r.words.includes(q));
      const lines=document.createDocumentFragment();
      for(const row of shown.slice(0,limit)){
        const {entry}=row,line=node(review?"div":"label",null,"visibilityRow"),label=node("span");
        if(!review){
          const input=node("input");
          input.type="checkbox";input.checked=row.selected;input.disabled=row.locked;
          input.onchange=()=>{
            mark(row,input.checked);
            if(scope.value==="chosen")draw();else refresh();
          };
          line.append(input);
        }
        label.append(node("strong",entry.name),node("small",entry.info));
        line.append(label);
        if(row.locked)line.append(node("small","待同步"));
        else if(review && comic)line.append(node("small","→ 第 "+(dest().roster.total+lines.childElementCount+1)+" 话"));
        else if(review && entry.groups.includes(Number(target.value)))line.append(node("small","已有"));
        lines.append(line);
      }
      if(!shown.length)lines.append(node("p",!items.length?(comic?"本机没有这套合集的下载。":"此文件夹在本机没有下载。"):"没有匹配的本机文件。"));
      rows.replaceChildren(lines);
      more.hidden=shown.length<=limit;
      more.textContent="再显示 "+Math.min(60,Math.max(0,shown.length-limit))+" 项";
      refresh();
    }
    function step(confirming){
      review=confirming;
      panel.classList.toggle("reviewing",review);
      $("memberTitle").textContent=review?"核对移动":comic?"移动分话":"移动文件";
      $("transferTarget").hidden=!review;
      back.textContent=review?"返回选择":"返回";
      limit=60;list.scrollTop=box.scrollTop=0;
      draw();
      if(review)target.focus();else back.focus();
    }
    function exit(){
      panel.hidden=true;
      box.classList.remove("transferring");
      panel.classList.remove("reviewing");
      $("memberTitle").textContent="整理分组";
      for(const el of [back,all,more,save,target,name,query,scope])el.onclick=el.oninput=el.onchange=null;
      rows.replaceChildren();target.replaceChildren();pending.replaceChildren();
      name.value=query.value=error.textContent=$("transferSource").textContent=$("transferPreview").textContent="";
    }
    async function commit(request,message){
      if(!valid() || !box.open || panel.hidden)return;
      try{
        await copyGroups.transfer(data.owner,data.stamp,{...request,comic});
      }catch(e){
        if(!valid())return;
        error.textContent=e.message || "本机保存失败。";
        error.scrollIntoView({block:"nearest"});
        return;
      }
      box.close();
      if(!valid())return;
      localGroups.defer();
      await renderShelf();
      if(!valid())return;
      tell(message);
      if(copyVisibility.pending())reconnect.request(navigator.onLine);
    }
    box.classList.add("transferring");
    panel.hidden=false;
    $("transferSource").textContent=source.name;
    $("transferHint").textContent=comic?(held?"先同步或撤销本次移动。":!groups.length?
      "没有可用的目标合集。请先同步其他调整，或联网新建一套漫画合集。":"按勾选顺序追加。原件、下载、标签和进度保留。"):locked.size?"待同步的文件请先同步或撤销移动。其他分组和原件保留。":
      "原件、下载、进度和其他分组保留。";
    for(const e of waiting.filter(e=>e.transfer===source.id || e.into===source.id)){
      const line=node("div");
      const summary=e.sourceName+" → "+e.name+" · "+e.entries.length+" 项";
      line.append(node("span",summary),button("撤销移动",()=>commit({undo:e.key},"已撤销这批移动。")));
      pending.append(line);
    }
    for(const g of groups)target.add(new Option(g.name,String(g.id)));
    if(!comic)target.add(new Option("＋ 新建文件夹",""));
    scope.value=view.choice==="hidden"?"hidden":"visible";
    scope.onchange=query.oninput=()=>{limit=60;list.scrollTop=0;draw();};
    more.onclick=()=>{limit+=60;draw();};
    all.onclick=()=>{
      const selected=shown.some(r=>!r.locked && !r.selected);
      for(const r of shown)if(!r.locked)mark(r,selected);
      draw();
    };
    target.onchange=()=>{list.scrollTop=0;draw();};
    name.oninput=refresh;
    back.onclick=()=>{
      if(review)return step(false);
      exit();$("memberMove").focus();
    };
    save.onclick=()=>{
      if(save.disabled || !valid())return;
      if(!review)return step(true);
      const entries=chosen().map(r=>r.entry.file),title=dest()?.name || name.value.trim();
      run(()=>commit({source:source.id,entries,into:dest()?.id,name:title},
        "已在本机移到「"+title+"」 · "+entries.length+(comic?" 话。同步前可在任一合集撤销。":" 项。同步前可在来源文件夹撤销。")));
    };
    step(false);
    return exit;
  }
  // Select files first. Group actions are explicit requests, never a toggle
  // inferred from the first file in a mixed selection.
  function batchEditor(data,view,files,valid){
    const box=dialog(),panel=$("memberBatch"),rows=$("bulkRows"),find=$("bulkFind"),scope=$("bulkScope");
    const all=$("bulkAll"),tag=$("bulkTag"),folder=$("bulkFolder"),more=$("bulkMore"),next=$("bulkNext");
    const hint=$("bulkHint"),error=$("bulkError"),undo=$("bulkUndo"),back=$("bulkBack");
    const labels={tag:"标签",folder:"虚拟文件夹"};
    const noun=g=>labels[g.category]+"「"+g.name+"」";
    const norm=s=>s.trim().normalize("NFKC").toLocaleLowerCase();
    const selected=new Set(),actions=new Map();
    const unavailable=new Set(data.items.filter(r=>r.available===false).map(r=>r.kind+"/"+r.id));
    const eligible=f=>!unavailable.has(f.file.kind+"/"+f.file.id);
    const targets=[...view.labels.values()].filter(g=>!g.manual && !g.converting)
      .sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
    const filters=[{query:"",scope:view.choice==="hidden"?"hidden":"visible"},{query:"",scope:"all"}];
    const options=[
      [["visible","全部可见"],["chosen","已选文件"],["hidden","隐藏区"]],
      [["all","全部分组"],["tag","标签"],["folder","虚拟文件夹"],["chosen","已选分组"]]
    ];
    const entries=files.map(f=>({f,words:norm(f.name+" "+f.info)}));
    let stage=0,shown=[],limit=0,counts,plan,confirmUndo=false;
    function summary(){
      const n=selected.size,m=actions.size;
      $("bulkCount").textContent=n+" 个文件"+(stage?" · "+m+" 个分组":"");
      $("bulkResults").textContent=shown.length+" 项";
      error.textContent="";
      if(stage===0){
        all.disabled=!shown.some(eligible);
        all.textContent=!all.disabled && shown.every(f=>!eligible(f) || selected.has(f))?"取消全选":"全选结果";
        next.disabled=n===0;
        hint.textContent=m?"保留了 "+m+" 个分组操作，修改文件后请重新核对。":"切换筛选会保留勾选。原件位置不变。";
        return;
      }
      if(stage===1){
        for(const b of [tag,folder])b.disabled=!find.value.trim();
        next.disabled=!m;
        hint.textContent="只改指定的分组。再次点同一操作可取消。";
        return;
      }
      const unchanged=n-plan.affected.length;
      hint.textContent=[plan.affected.length+" 个文件有变化",unchanged?unchanged+" 个不变":"",
        "保存后待同步 "+plan.used+"/200"].filter(Boolean).join(" · ");
    }
    function fileRow(f){
      const line=node("label",null,"visibilityRow"),input=node("input"),text=node("span");
      input.type="checkbox";input.checked=selected.has(f);input.disabled=!eligible(f);
      text.append(node("strong",f.name),node("small",f.info+(input.disabled?" · 暂不可用":"")));
      input.onchange=()=>{
        if(input.checked)selected.add(f);else selected.delete(f);
        if(scope.value==="chosen")search();else summary();
      };
      line.append(input,text);
      return line;
    }
    function groupRow(g){
      const line=node("div",null,"bulkGroup"),info=node("span");
      const count=counts.get(g.id) || 0;
      info.append(node("strong",g.name),node("small",[labels[g.category],g.hidden?"已隐藏":"",
        g.fresh?"本批新建":"已在组内 "+count+"/"+selected.size].filter(Boolean).join(" · ")));
      line.append(info);
      for(const member of [true,false]){
        if(g.fresh && !member)continue;
        const changed=member?selected.size-count:count;
        const pressed=actions.get(g.id)?.member===member;
        const name=g.fresh?"取消新建":member?"加入":"移出";
        const button=node("button",name);
        button.disabled=!pressed && !changed;
        button.setAttribute("aria-label",name+noun(g));
        if(!g.fresh)button.setAttribute("aria-pressed",pressed);
        button.dataset.op=member?"add":"remove";
        button.onclick=()=>{
          if(pressed){
            actions.delete(g.id);
            if(g.fresh)targets.splice(targets.indexOf(g),1);
          }else actions.set(g.id,{group:g.id,member});
          if(g.fresh || scope.value==="chosen")search();
          else{
            const replacement=groupRow(g);
            line.replaceWith(replacement);
            replacement.querySelector('[data-op="'+button.dataset.op+'"]').focus({preventScroll:true});
            summary();
          }
        };
        line.append(button);
      }
      return line;
    }
    function draw(){
      const content=document.createDocumentFragment();
      for(const entry of shown.slice(0,limit))content.append(stage?groupRow(entry):fileRow(entry));
      if(!shown.length)content.append(node("p",stage?"没有匹配的分组。输入名称即可新建。":"没有符合条件的文件。"));
      rows.replaceChildren(content);more.hidden=limit>=shown.length;
      summary();
    }
    function search(){
      const q=norm(find.value),which=scope.value;
      filters[stage]={query:find.value,scope:which};
      if(stage===0){
        shown=entries.filter(({f,words})=>(which==="chosen"?selected.has(f):f.hidden===(which==="hidden")) &&
          (!q || words.includes(q))).map(r=>r.f);
      }else{
        shown=targets.filter(g=>(which==="chosen"?actions.has(g.id):which==="all" || g.category===which) &&
          (!q || norm(g.name).includes(q)));
      }
      limit=50;draw();$("bulkScroll").scrollTop=0;
    }
    function create(category){
      const name=find.value.trim(),key=norm(name);
      if(!name || [...name].length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name)){
        error.textContent="请输入 1 到 60 个字符的名称。";return;
      }
      if(targets.some(g=>g.category===category && norm(g.name)===key) ||
         [...view.labels.values()].some(g=>g.category===category && norm(g.name)===key) ||
         copyGroups.collides(data,{category,name})){
        error.textContent="已有同名"+labels[category]+"，请直接选择或换个名称。";return;
      }
      const id=copyGroups.newId();
      targets.unshift({id,name,category,fresh:true});
      actions.set(id,{group:id,create:true,member:true,category,name});
      find.value="";scope.value="all";search();
    }
    function review(){
      const content=document.createDocumentFragment();
      content.append(node("strong","加入 "+plan.added+" 项 · 移出 "+plan.removed+" 项"));
      if(plan.hide || plan.restore || plan.canceled){
        content.append(node("p",[plan.hide?plan.hide+" 个文件将隐藏":"",plan.restore?plan.restore+" 个将恢复显示":"",
          plan.canceled?"取消 "+plan.canceled+" 个待同步的封面指定":""].filter(Boolean).join(" · "),"bulkImpact"));
      }
      for(const {g,member,count,create} of plan.details){
        const line=node("div",null,"bulkGroup");
        line.append(node("span",(create?"新建":"")+noun(g)+(g.hidden?" · 隐藏标签":"")),
          node("strong",(member?"加入 ":"移出 ")+count));
        content.append(line);
      }
      content.append(node("h3","文件变化"));
      for(const item of plan.affected){
        const info=node("div",null,"bulkFile");
        info.append(node("strong",item.name));
        if(item.effect)info.append(node("small",item.effect,"bulkImpact"));
        if(item.add.length)info.append(node("small","加入 "+item.add.map(noun).join("、")));
        if(item.remove.length)info.append(node("small","移出 "+item.remove.map(noun).join("、")));
        content.append(info);
      }
      rows.replaceChildren(content);more.hidden=true;
      $("bulkScroll").scrollTop=0;summary();
    }
    function step(to){
      stage=to;confirmUndo=false;undo.textContent="撤销上批";
      panel.dataset.stage=String(stage);
      $("memberTitle").textContent=["选择文件","选择分组","核对更改"][stage];
      $("bulkStep").textContent="第 "+(stage+1)+" 步";
      $("bulkQuery").hidden=$("bulkTools").hidden=stage===2;
      $("bulkHistory").hidden=stage!==0 || !data.batchUndo;
      if(data.batchUndo)$("bulkHistoryText").textContent="上批 "+data.batchUndo.files+" 个文件 · "+data.batchUndo.groups+" 个分组";
      all.hidden=stage!==0;tag.hidden=folder.hidden=stage!==1;
      next.textContent=["选择分组","核对更改","确认保存"][stage];
      next.disabled=false;
      back.textContent=stage?"上一步":"返回";
      if(stage===2)review();
      else{
        if(stage){
          counts=new Map();
          for(const f of selected)for(const id of f.groups)counts.set(id,(counts.get(id)||0)+1);
        }
        find.value=filters[stage].query;
        find.placeholder=stage?"搜索或输入新组名":"搜索本机文件";
        find.setAttribute("aria-label",find.placeholder);
        scope.replaceChildren(...options[stage].map(([v,name])=>new Option(name,v)));
        scope.value=filters[stage].scope;search();
      }
      box.scrollTop=0;back.focus({preventScroll:true});
    }
    function dispose(){
      box.classList.remove("batching");
      panel.hidden=true;rows.replaceChildren();scope.replaceChildren();
      find.value=hint.textContent=error.textContent=$("bulkHistoryText").textContent="";
      find.oninput=scope.onchange=back.onclick=all.onclick=tag.onclick=folder.onclick=more.onclick=next.onclick=undo.onclick=null;
      $("memberTitle").textContent="整理分组";
    }
    function leave(){return (!selected.size && !actions.size) || confirm("退出批量整理并放弃尚未保存的选择？");}
    async function commit(revert){
      if(!valid() || !box.open || panel.hidden)return;
      try{
        if(revert)await copyGroups.undoBatch(data.owner,data.stamp);
        else await copyGroups.saveBatch(data.owner,data.stamp,[...selected],[...actions.values()]);
      }catch(e){
        if(!valid())return;
        if(e.message.includes("本机分组已变化")){box.close();await renderShelf();throw e;}
        error.textContent=e.name==="QuotaExceededError"?"本机空间不足，请先腾出空间。":e.message;
        return;
      }
      box.close();
      if(!valid())return;
      localGroups.defer();await renderShelf();
      if(!valid())return;
      tell(revert?"已撤销上批整理。":"已在本机整理 "+plan.affected.length+" 个文件。下次整理或同步前可撤销。");
      if(copyVisibility.pending())reconnect.request(navigator.onLine);
    }
    all.onclick=()=>{
      const matches=shown.filter(eligible),check=!matches.every(f=>selected.has(f));
      for(const f of matches)if(check)selected.add(f);else selected.delete(f);
      if(scope.value==="chosen")search();else draw();
    };
    tag.onclick=()=>create("tag");folder.onclick=()=>create("folder");
    find.oninput=scope.onchange=search;
    more.onclick=()=>{limit+=50;draw();};
    undo.onclick=()=>{
      if(!confirmUndo){confirmUndo=true;undo.textContent="确认撤销";return;}
      run(()=>commit(true));
    };
    back.onclick=()=>{
      if(busy)return;
      if(stage)step(stage-1);
      else if(leave()){dispose();$("memberBatchOpen").focus();}
    };
    next.onclick=()=>{
      if(next.disabled || busy || !valid())return;
      if(stage===2){run(()=>commit(false));return;}
      if(stage===1){
        try{plan=copyGroups.groupBatch(data,[...selected],[...actions.values()]);}
        catch(e){error.textContent=e.message;return;}
      }
      step(stage+1);
    };
    box.classList.add("batching");panel.hidden=false;step(0);
    return {leave,dispose};
  }
  function show(data,view,files){
    const box=dialog(),tabs=$("memberTabs"),select=$("memberGroup"),create=$("memberName");
    const list=$("memberRows"),filter=$("memberSubset"),query=$("memberFind");
    const more=$("memberMore"),save=$("memberSave"),all=$("memberAll");
    const valid=()=>owner===data.owner && sameLogin() && viewName==="shelf";
    const byName=(a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true});
    const norm=s=>s.trim().normalize("NFKC").toLocaleLowerCase();
    const issueNumber=q=>{
      const m=/^(?:#\s*(\d+)|第\s*(\d+)\s*话)$/u.exec(q);
      return m?Number(m[1] || m[2]):null;
    };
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
    const move=$("memberMove"),undoRoster=$("rosterUndo"),convert=$("memberConvert");
    const conversion=data.pending?.find(e=>e.convert);
    const canRoster=data.issueRosters && !data.attempted && (data.issueCreation || groups.some(g=>g.manual));
    $("rosterTab").hidden=!canRoster;
    let pickOrder=0;
    const rosterChanges=()=>edits().sort((a,b)=>a.pick-b.pick).map(r=>({id:r.entry.file.id,member:r.checked}));
    function checkRow(row,checked){
      if(checked && !row.checked)row.pick=++pickOrder;
      row.checked=checked;
    }
    let kind,target,rows=[],shown=[],limit,exitMove,batch;
    const openBatch=$("memberBatchOpen");
    openBatch.hidden=!!data.attempted || !files.length && !data.batchUndo;
    openBatch.onclick=()=>{
      if(busy || !valid() || openBatch.disabled || !leave())return;
      batch=batchEditor(data,view,order,valid);
    };
    const edits=()=>rows.filter(r=>r.inside!==r.checked);
    function update(){
      const changes=edits(),added=changes.filter(r=>r.checked).length;
      const name=create.value.trim();
      const category=kind==="comic"?"folder":kind;
      const duplicate=!target && (groups.some(g=>g.category===category && norm(g.name)===norm(name)) ||
        copyGroups.collides(data,{category,name}));
      convert.disabled=openBatch.disabled=move.disabled=undoRoster.disabled=!!changes.length;
      move.title=changes.length?"请先保存或撤销成员选择。":"";
      manage.disabled=!!changes.length;
      manage.title=manage.disabled?"请先保存或撤销成员选择。":"";
      let rosterError="";
      if(kind==="comic" && !target){
        const ranks=new Map(changes.sort((a,b)=>a.pick-b.pick).map((r,i)=>[r,i+1]));
        for(const r of shown.slice(0,limit))r.badge.textContent=r.checked?"第 "+ranks.get(r)+" 话":"";
      }
      if(kind==="comic" && changes.length){
        try{copyGroups.rosterPlan(data,target?.id ?? -1,rosterChanges(),target?undefined:name);}
        catch(e){rosterError=e.message;}
      }
      const over=changes.length+Number(!target)>200;
      const outside=changes.length && changes.filter(r=>!r.match).length;
      $("memberSummary").textContent=rosterError?rosterError:duplicate?"已有同名分组，请重新命名。":over?"每批最多 200 项，新建分组计一项。":
        changes.length?"加入 "+added+" · 移出 "+(changes.length-added)+(outside?" · 筛选外 "+outside:""):
        "已选 "+rows.filter(r=>r.checked).length+" 项";
      save.textContent=target?"保存更改":"新建并加入";
      if(kind==="comic")save.textContent="核对分话";
      save.disabled=!!rosterError || over || !changes.length || (!target && !name) || duplicate;
      all.disabled=!shown.length;
      all.textContent=shown.length && shown.every(r=>r.checked)?"取消全选":"全选结果";
    }
    function draw(){
      const lines=document.createDocumentFragment();
      for(const row of shown.slice(0,limit)){
        const {entry:file,inside}=row;
        const line=node("label",null,"visibilityRow"),label=node("span"),input=node("input");
        const badge=node("small");
        label.append(node("strong",file.name),node("small",row.n?"第 "+row.n+" 话 · "+file.info:file.info));
        input.type="checkbox";
        input.checked=row.checked;
        function state(){
          badge.textContent=inside?(row.checked?"已加入":"将移出"):row.checked?"将加入":"";
          line.classList.toggle("leaving",inside && !row.checked);
        }
        input.onchange=()=>{
          checkRow(row,input.checked);
          state();update();
        };
        state();
        row.badge=badge;
        line.append(input,label,badge);lines.append(line);
      }
      if(!shown.length)lines.append(node("p",kind==="comic" && !target && !rows.length?"请先下载未加入手工合集的 PDF、CBZ 或图片目录。":"没有匹配的本机文件。"));
      list.replaceChildren(lines);
      more.hidden=shown.length<=limit;
      more.textContent="再显示 "+Math.min(60,Math.max(0,shown.length-limit))+" 项";
      update();
    }
    function search(){
      const q=norm(query.value),mode=filter.value;
      const number=kind==="comic" && target?issueNumber(q):null;
      for(const r of rows){
        const include=mode==="hidden"?r.entry.hidden:!r.entry.hidden && (mode!=="inside" || r.inside);
        r.match=include && (number===null?(!q || r.words.includes(q)):r.n===number);
      }
      shown=rows.filter(r=>r.match);
      limit=60;draw();
      $("memberScroll").scrollTop=0;
    }
    function choose(){
      target=groups.find(g=>g.id===Number(select.value));
      const moving=kind==="comic" && !!view.rosters.get(target?.id)?.transfer;
      move.textContent=moving?"查看移动":kind==="comic"?"移动分话":"移动文件";
      move.hidden=kind==="comic"?(!!conversion || !target || !data.issueTransfers || !!data.attempted || view.orders.has(target?.id) ||
        (!moving && (view.rosters.has(target?.id) || !groups.some(g=>g.manual && g.id!==target?.id)))):
        (!data.folderMoves || kind!=="folder" || !target || !!target.removing || !!data.attempted ||
        (target.draft && !data.pending?.some(e=>e.transfer && e.into===target.id)));
      manage.hidden=kind==="comic" || !target || !data.managed || !!target.removing;
      undoRoster.textContent=target?.draft?"撤销新建":"撤销增删";
      undoRoster.hidden=kind!=="comic" || moving || !view.rosters.has(target?.id);
      convert.hidden=!data.issueConversion || !target?.conversion || target.removing || !!data.attempted ||
        !!conversion && !target.converting;
      convert.textContent=target?.converting?"撤销转换":target?.manual?"转回文件夹":"设为合集";
      box.classList.toggle("removing",!!(target?.removing || target?.converting));
      box.classList.toggle("movingIssues",moving);
      const noun=kind==="comic"?"漫画合集":kind==="tag"?"标签":"虚拟文件夹";
      create.hidden=!!target;create.value="";create.placeholder="新"+noun+"名称";
      if(target?.converting){
        move.hidden=manage.hidden=undoRoster.hidden=true;
        openBatch.disabled=convert.disabled=false;
        rows=[];list.replaceChildren();
        $("memberHint").textContent=(target.manual?"已在本机设为漫画合集。":"已在本机恢复为普通文件夹。")+
          "同步后可继续编辑。"+(data.attempted?"请联网核对同步结果。":"");
        save.textContent="待同步";save.disabled=true;
        return;
      }
      if(target?.removing){
        openBatch.disabled=false;
        rows=[];list.replaceChildren();
        $("memberHint").textContent="联网同步后，将从本人账号的全部设备移除「"+target.name+"」。下载和原件保留。";
        save.disabled=false;save.textContent="撤销移除";
        return;
      }
      const manual=kind==="comic";
      box.classList.toggle("comicMembers",manual);
      const waiting=manual && (view.orders.has(target?.id) || moving);
      const locked=new Set();
      if(manual)for(const [id,e] of view.rosters)if(id!==target?.id){
        for(const book of copyGroups.rosterIds(e))locked.add(book);
      }
      $("memberHint").textContent=manual?(!target?"至少选两话，按勾选顺序排列。":moving?"跨合集移动待同步。点「查看移动」可撤销。":waiting?"话序待同步。请先同步或撤销调序，再增删分话。":
        "勾选按顺序追加，取消勾选移出并重排话号。保留原件和下载。"):target?.hidden?"这是隐藏标签。加入后会隐藏，移出后可能恢复显示。":
        (target?"勾选加入，取消勾选移出。":"输入名称，再勾选要加入的文件。")+
        (kind==="folder"?"保留原件和其他分组。"+(canRoster?"":"漫画合集请到「我的文件」调整。"):"只影响本人账号。");
      const eligible=entry=>{
        if(!manual)return true;
        const row=view.entry(entry.file);
        return !waiting && entry.file.kind==="books" && row?.rosterFile && !locked.has(row.id) &&
          (!row.sequence || row.sequence.group===target?.id);
      };
      rows=order.filter(eligible).map(entry=>{
        const inside=!!target && entry.groups.includes(target.id);
        const n=manual && view.entry(entry.file).sequence?.number;
        return {entry,inside,checked:inside,pick:0,n,words:norm(entry.name+" "+entry.info)};
      });
      if(manual)rows.sort((a,b)=>(a.n || Infinity)-(b.n || Infinity));
      query.placeholder=manual && target?"搜文件名或 #话号":"搜索本机文件";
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
      const manual=kind==="comic";
      const options=groups.filter(g=>manual?g.manual:g.category===kind && !g.manual);
      const noun=kind==="comic"?"漫画合集":kind==="tag"?"标签":"虚拟文件夹";
      select.replaceChildren(...(manual?[]:[new Option("＋ 新建"+noun,"")]));
      for(const g of options)select.add(new Option(g.name+(g.converting?" · 待同步":g.removing?" · 待移除":g.hidden?" · 已隐藏":""),String(g.id)));
      if(manual && data.issueCreation)select.add(new Option("＋ 新建漫画合集",""));
      if(first && initial && options.some(g=>g.id===initial.id))select.value=String(initial.id);
      else if(options.length)select.selectedIndex=manual?0:1;
      choose();
    }
    function ready(){
      delete drop.dataset.confirm;
      drop.textContent="移除分组";
      apply.disabled=!rename.value.trim() || rename.value.trim()===target.name;
      error.textContent="";
    }
    move.onclick=()=>{
      if(busy || !valid() || move.hidden || move.disabled)return;
      exitMove=moveFiles(data,view,target,order,valid);
    };
    manage.onclick=()=>{
      if(busy || !valid() || !target || manage.disabled)return;
      mode(true);
      const noun=kind==="comic"?"漫画合集":kind==="tag"?"标签":"虚拟文件夹";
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
      else if(!review.hidden){e.preventDefault();$("rosterBack").click();}
      else if(!$("memberBatch").hidden){e.preventDefault();$("bulkBack").click();}
      else if(!$("memberTransfer").hidden){e.preventDefault();$("transferBack").click();}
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
      if(kind!=="comic" && (outside || target?.hidden) && !confirm(["确认修改「"+name+"」的 "+changes.length+" 项？",
        outside?"包含当前筛选外的 "+outside+" 项。":"",
        target?.hidden?"这个隐藏标签会改变文件的可见性。":""].filter(Boolean).join("\n")))return;
      const batch=changes.map(r=>({group,member:r.checked,file:r.entry.file,name:r.entry.name,
        groupName:name,category:kind}));
      if(!target)batch.unshift({create:group,name,category:kind,anchor:batch[0].file});
      try{
        if(kind==="comic")await copyGroups.roster(data.owner,data.stamp,group,rosterChanges(),target?undefined:name);
        else await copyGroups.edit(data.owner,data.stamp,batch);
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
      for(const row of shown)checkRow(row,check);
      draw();
    };
    more.onclick=()=>{limit+=60;draw();};
    undoRoster.onclick=()=>{
      if(busy || !valid() || undoRoster.disabled || undoRoster.hidden || kind!=="comic")return;
      preview(true);
    };
    const review=$("rosterReview"),applyRoster=$("rosterApply"),reviewRows=$("rosterRows");
    const browse=$("rosterBrowse"),find=$("rosterFind"),range=$("rosterRange");
    const prev=$("rosterPrev"),next=$("rosterNext");
    // Search and paging affect this copy of the preview only. The commit
    // always uses the reviewed group version or the original checkbox edits.
    function reviewList(items,numbered,empty){
      const size=40;
      let results=items,offset=0;
      browse.hidden=items.length<=12;
      find.value="";
      find.placeholder=numbered?"搜文件名或 #话号，仅筛选预览":"搜文件名，仅筛选预览";
      find.setAttribute("aria-label",find.placeholder);
      function drawPage(){
        const end=Math.min(results.length,offset+size);
        range.textContent=results.length?(offset/size+1)+"/"+Math.ceil(results.length/size)+" 页 · "+results.length+" 项":"无匹配";
        prev.disabled=offset===0;
        next.disabled=end>=results.length;
        const rows=document.createDocumentFragment();
        for(const item of results.slice(offset,end)){
          const line=node("div");
          line.append(node("small",item.action),node("span",item.name));
          rows.append(line);
        }
        if(!results.length)rows.append(node("p",items.length?"本机可见清单中没有匹配项。":empty));
        reviewRows.replaceChildren(rows);
        reviewRows.scrollTop=0;
      }
      prev.onclick=()=>{offset=Math.max(0,offset-size);drawPage();};
      next.onclick=()=>{if(offset+size<results.length){offset+=size;drawPage();}};
      find.oninput=()=>{
        const q=norm(find.value),number=numbered?issueNumber(q):null;
        results=q?items.filter(item=>number===null?norm(item.name).includes(q):item.n===number):items;
        offset=0;drawPage();
      };
      find.onkeydown=e=>{
        if(e.key==="Enter"){e.preventDefault();find.blur();}
        if(e.key==="Escape" && find.value){e.preventDefault();find.value="";find.oninput();}
      };
      drawPage();
    }
    convert.onclick=()=>{
      if(busy || !valid() || convert.hidden || convert.disabled || edits().length)return;
      const group=target.id,undo=target.converting,enable=!target.manual;
      const action=undo?"撤销转换":enable?"设为漫画合集":"恢复普通文件夹";
      let problem="";
      try{copyGroups.conversionPlan(data,group);}
      catch(e){problem=e.message;}
      const local=files.filter(f=>f.groups.includes(group));
      const visible=local.filter(f=>!f.hidden);
      const slot=f=>{
        const r=view.entry(f.file);
        return enable?r?.convertSlots?.find(([id])=>id===group)?.[1]:r?.sequence?.number;
      };
      $("rosterTitle").textContent=action+" · "+target.name;
      $("rosterInfo").textContent=problem || (undo?"恢复转换前的文件夹类型和话序。":
        "整个文件夹共 "+target.conversion.total+" 项，本机下载 "+local.length+" 项。"+
        (enable?"按标题自然排序，未下载和隐藏分话也占话号。":"同步后取消手工话序，再转为合集时按标题重排。"))+
        "保留成员、隐藏设置、下载和进度。";
      reviewRows.replaceChildren();
      reviewRows.hidden=!!(problem || undo);
      if(!reviewRows.hidden){
        const entries=visible.map(f=>{
          const n=slot(f);
          return {n,name:f.name,action:n?"第 "+n+" 话":"原成员"};
        }).sort((a,b)=>a.n-b.n);
        reviewList(entries,true,"本机没有可见的已下载成员。");
      }
      box.classList.add("reviewing");
      review.hidden=false;
      applyRoster.disabled=!!problem;
      applyRoster.textContent=undo?"确认撤销":"确认转换";
      applyRoster.onclick=()=>{
        if(busy || !valid() || problem)return;
        closeReview();
        run(async()=>{
          await copyGroups.convert(data.owner,data.stamp,group);
          box.close();
          if(!valid())return;
          localGroups.defer();await renderShelf();
          if(valid())tell(undo?"已撤销合集转换。":"转换已保存在本机。联网后同步。");
          if(copyVisibility.pending())reconnect.request(navigator.onLine);
        });
      };
      box.scrollTop=reviewRows.scrollTop=0;
      $("rosterBack").focus();
    };
    function preview(undo){
      const changes=edits();
      const add=changes.filter(r=>r.checked).sort((a,b)=>a.pick-b.pick);
      const remove=changes.filter(r=>!r.checked);
      const original=new Set(view.rosters.get(target?.id)?.detach.map(([id])=>id));
      const outside=changes.filter(r=>!r.match).length;
      $("rosterTitle").textContent=(undo?undoRoster.textContent+" · ":target?"核对分话 · ":"新建合集 · ")+(target?.name || create.value.trim());
      $("rosterInfo").textContent=(undo?(target.draft?"撤销本机新建的合集，恢复此前的分组。":"撤销这套合集尚未同步的全部增删，恢复此前的顺序。"):
        !target?"按以下顺序新建 "+add.length+" 话。"+(outside?"其中 "+outside+" 话在筛选范围外。":""):
        "加入 "+add.length+" 话，移出 "+remove.length+" 话。"+(outside?"其中 "+outside+" 话在筛选范围外。":"")+
        "其余分话依次重排。")+"保留下载、原件和进度。";
      reviewRows.replaceChildren();
      let rank=0;
      if(!undo)reviewList([...remove,...add].map(r=>{
        const action=!target?"第 "+(++rank)+" 话":!r.checked?"移出":original.has(r.entry.file.id)?"还原":"追加 "+(++rank);
        return {action,name:r.entry.name,n:rank};
      }),!target,"没有更改。");
      reviewRows.hidden=undo;
      box.classList.add("reviewing");
      review.hidden=false;
      applyRoster.textContent=undo?"确认撤销":"确认保存";
      applyRoster.onclick=()=>{
        if(busy || !valid())return;
        closeReview();
        run(undo?revert:commit);
      };
      box.scrollTop=reviewRows.scrollTop=0;
      $("rosterBack").focus();
    }
    function closeReview(){
      box.classList.remove("reviewing");
      review.hidden=true;
      reviewRows.replaceChildren();
      $("rosterTitle").textContent=$("rosterInfo").textContent="";
      browse.hidden=true;find.value=range.textContent="";
      find.oninput=find.onkeydown=prev.onclick=next.onclick=null;
      applyRoster.disabled=false;applyRoster.onclick=null;
    }
    $("rosterBack").onclick=()=>{closeReview();save.focus();};
    async function revert(){
      await copyGroups.roster(data.owner,data.stamp,target.id,null);
      box.close();
      if(!valid())return;
      localGroups.defer();await renderShelf();
      if(valid())tell("已撤销本机的合集成员更改。");
    }
    save.onclick=()=>{
      if(busy || !valid() || save.disabled)return;
      if(kind==="comic")preview(false);else run(commit);
    };
    query.oninput=filter.onchange=search;
    create.oninput=update;
    $("memberClose").onclick=()=>{
      if(!busy && ($("memberBatch").hidden || batch?.leave()))box.close();
    };
    for(const b of tabs.children)b.onclick=()=>category(b.dataset.kind,false);
    box.onclose=()=>{
      if(box.open)return;
      closeReview();$("rosterBack").onclick=null;
      batch?.dispose();openBatch.onclick=$("memberClose").onclick=null;
      exitMove?.();convert.onclick=move.onclick=undoRoster.onclick=null;convert.hidden=move.hidden=undoRoster.hidden=true;
      mode(false);
      box.classList.remove("removing","comicMembers","movingIssues");
      manage.onclick=rename.oninput=rename.onkeydown=back.onclick=drop.onclick=apply.onclick=box.oncancel=null;
      list.replaceChildren();select.replaceChildren();create.value=query.value="";
      select.onchange=query.oninput=create.oninput=filter.onchange=all.onclick=more.onclick=save.onclick=null;
      for(const b of tabs.children)b.onclick=null;
    };
    category(canRoster && initial?.manual?"comic":initial?.category || "tag",true);
    box.showModal();
  }
  return {bind,reset};
})();
