"use strict";

// Each entry points at an existing catalog ID. No upload or management paths
// are needed even for a household administrator.
(() => {
  const dialog=$("organizer"), editor=$("orgEdit"), items=$("orgItems");
  const categories={tag:"标签",folder:"虚拟文件夹"};
  const kinds={books:"书籍",comics:"漫画",videos:"影视",music:"音乐",audiobooks:"有声书"};
  const icons={books:"library",comics:"shelf",videos:"videos",music:"music",audiobooks:"headset"};
  const paths={books:id=>"/books/"+id+"/cover",videos:id=>"/videos/"+id+"/poster",
    music:id=>"/audio-tracks/"+id+"/cover",audiobooks:id=>"/audio-covers/"+id};
  const covers=Object.fromEntries(Object.entries(paths).map(([kind,path])=>
    [kind,mediaThumbnails(path,".orgArt")]));
  const groupThumbs=mediaThumbnails(id=>"/me/organizer/covers/"+id.replace(".","/"),".orgGroupArt");
  const candidates=Object.fromEntries(Object.entries({...paths,audiobooks:paths.music}).map(([kind,path])=>
    [kind,mediaThumbnails(path,".orgCandidateArt")]));
  const clearArt=()=>[groupThumbs,...Object.values(covers),...Object.values(candidates)].forEach(source=>source.clear());
  const key=f=>f.kind+"/"+f.id;
  const ref=({kind,id})=>({kind,id});
  const selected=new Map();
  let snapshot=null;
  let data, groups, visible=[], page=0, space="all", group=null, dirty=false, readingFile=false;
  let pending=false, saving=false, generation=0, timer, read;
  const note=(txt="")=>$("orgMessage").textContent=txt;
  function control(label,run,cls="quiet",image){
    const btn=element("button",label,cls);
    btn.type="button";
    if(image)btn.prepend(room.icon(image));
    btn.onclick=()=>{if(!pending)run();};
    return btn;
  }
  // Keep the same form nodes (and the current query) through rotation.
  // Small screens scroll filters away with the files. The page switcher,
  // tabs and selection actions remain reachable at either end of the list.
  const scroll=$("orgScroll"),filters=$("orgFilters");
  const compact=matchMedia("(max-width:900px), (max-height:600px)");
  function topLink(){
    const away=dialog.open && compact.matches && scroll.scrollTop>48;
    $("orgHeading").hidden=away;
    $("orgTop").hidden=!away;
  }
  function placeFilters(){
    const focus=filters.contains(document.activeElement)?document.activeElement:null;
    const y=scroll.scrollTop;
    const prior=items.getBoundingClientRect().top;
    if(compact.matches)scroll.prepend(filters);
    else scroll.before(filters);
    if(y>0)scroll.scrollTop=y+items.getBoundingClientRect().top-prior;
    if(focus)focus.focus({preventScroll:true});
    topLink();
  }
  compact.addEventListener("change",placeFilters);
  placeFilters();
  scroll.addEventListener("scroll",topLink,{passive:true});
  $("orgTop").onclick=()=>{
    scroll.scrollTop=0;
    $("orgTabs").querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    topLink();
  };
  function describeFile(f){
    f.type=f.comic || ["cbz","comic-dir"].includes(f.format)?"comics":f.kind;
    f.labels=f.groups.map(id=>groups.get(id));
    f.reasons=f.labels.filter(g=>g.hidden);
    f.omitted=f.hidden || f.reasons.length>0;
  }
  function accept(next){
    data=next;
    groups=new Map(data.groups.map(g=>[g.id,g]));
    data.files.forEach(describeFile);
    if(groups.get(group)?.category!==space)group=null;
    page=next.page;
  }
  // A newer query supersedes a pending read. A write must finish first so its
  // revision cannot be lost when the user changes pages or filter text.
  const manual=g=>Number.isInteger(g?.issues);
  function changesVisibility(change){
    if(!change)return false;
    if(change.op==="intake")return groups.get(change.group)?.hidden || manual(groups.get(change.group));
    if(change.op==="organize")return change.groups.some(({group})=>groups.get(group)?.hidden || manual(groups.get(group)));
    if(["hide","hideTag","comicFolder","moveIssue"].includes(change.op) || manual(groups.get(change.group)))return true;
    // Consult the old group before removal. A hidden tag being deleted can
    // reveal many files even when its current page contains no visible cards.
    return (change.op==="membership" || change.op==="remove") && groups.get(change.group)?.hidden;
  }
  function update(change,after,{top=false,delay=0,preserve=false,restore,refresh=false,message=""}={}){
    if(saving || !dialog.open)return;
    stopPositions();
    clearTimeout(timer);
    read?.abort();
    const skipFilters=top && preserve && scroll.scrollTop>48;
    const now=++generation;
    pending=true;
    saving=!!change;
    dialog.setAttribute("aria-busy","true");
    $("orgFields").inert=saving;
    $("orgError").textContent="";
    $("orgOrder").disabled=$("orgQuery").disabled=$("orgKind").disabled=saving;
    items.inert=$("orgPages").inert=$("orgBatch").inert=true;
    note(change?"正在保存…":"正在载入…");
    if(!change)read=new AbortController();
    const signal=change?undefined:read.signal;
    const request=async()=>{
      const params=new URLSearchParams({space,page,positions:true,order:$("orgOrder").value,kind:$("orgKind").value,q:$("orgQuery").value.trim()});
      if(group)params.set("group",group);
      // A PDF can switch between books and comics. Return the whole folder
      // in reading order, but keep the user's old filters if the write fails.
      const intake=change?.op==="intake";
      const regroup=change?.op==="comicFolder" || intake;
      const seriesOrder=regroup && (!intake || manual(groups.get(change.group)));
      if(regroup){
        params.set("page","0");
        if(seriesOrder)params.set("order","series");
        params.set("kind","");params.set("q","");
      }
      try{
        const next=restore?.loaded || await api("/me/organizer?"+params,change?"PUT":"GET",
          change?{owner:data.owner,revision:data.revision,change}:undefined,signal);
        if(now!==generation || !dialog.open)return;
        if(!Number.isInteger(next.page))throw Error("请更新家庭库服务后重新打开我的文件。");
        const conflict=!change && data && (data.owner!==next.owner || data.revision!==next.revision);
        const changed=(preserve || change?.op==="layout") && data?.snapshot!==next.snapshot;
        const scrollBefore=scroll.scrollTop;
        const cleared=(conflict || changed) && (preserve || change?.op==="layout") && countSelected();
        if(conflict || changesVisibility(change))dirty=true;
        if(regroup){
          $("orgKind").value=$("orgQuery").value="";
          if(seriesOrder)$("orgOrder").value="series";
        }
        accept(next);
        if(conflict || changed || !preserve && change?.op!=="layout")clearSelection();
        after?.();
        editor.close();
        render(top);
        if(refresh && !changed && !conflict)scroll.scrollTop=scrollBefore;
        if(skipFilters && compact.matches && visible.length){
          scroll.scrollTop=items.getBoundingClientRect().top-scroll.getBoundingClientRect().top-5;
        }
        if(restore && restore.group===group && restore.page===page){
          const i=restore.focus ? visible.findIndex(f=>f.kind===restore.kind && f.id===restore.focus) : -1;
          if(i<0)$("orgScroll").scrollTop=restore.scroll;
          else{
            const button=items.children[i].querySelector(".orgOpen");
            // An inert list cannot receive focus when returning from playback.
            items.inert=false;
            if(restore.loaded && !restore.details){
              const card=items.children[i];
              const rect=card.getBoundingClientRect();
              const offset=Math.max(4-rect.height,Math.min(scroll.clientHeight-44,restore.offset));
              scroll.scrollTop+=rect.top-scroll.getBoundingClientRect().top-offset;
            }else button.scrollIntoView({block:"center"});
            button.focus({preventScroll:true});
            if(restore.details){
              const more=items.children[i].querySelector(".orgMore");
              queueMicrotask(()=>{
                if(!pending && dialog.open && !editor.open && now===generation && more.isConnected){
                  more.focus({preventScroll:true});
                  more.click();
                }
              });
            }
          }
        }
        note(cleared?"文件或分组已变化，已载入最新结果并取消跨页选择。":message);
        if(change || conflict){
          try{await copyGroups.afterEdit(next.owner,next.revision,api);}
          catch{if(now===generation && dialog.open)note("在线整理已保存。请在离线书房点同步，更新本机分组。");}
        }
      }catch(e){
        if(now!==generation)return;
        if(!change && !refresh){
          clearArt();
          clearSelection();visible=[];
          items.replaceChildren();$("orgPages").replaceChildren();
          $("orgQuick").hidden=$("orgDirectory").hidden=true;
          $("orgCount").textContent="";
          batch();
        }
        note(refresh?"刷新失败，已保留列表和勾选。"+e.message:e.message);
        if(editor.open)$("orgError").textContent=e.message;
      }finally{
        if(now===generation){
          pending=saving=false;
          $("orgFields").inert=false;
          $("orgOrder").disabled=$("orgQuery").disabled=$("orgKind").disabled=false;
          items.inert=$("orgPages").inert=$("orgBatch").inert=false;
          dialog.removeAttribute("aria-busy");
          planPositions();
          rememberPlace();
        }
      }
    };
    if(delay)timer=setTimeout(request,delay);else request();
  }

  // Group creation and assigning the selection use the same editor on mobile.
  function edit(title,label,build){
    const fields=$("orgFields");
    fields.replaceChildren();
    $("orgEditTitle").textContent=title;
    $("orgSave").disabled=false;
    $("orgSave").textContent=label;
    $("orgError").textContent="";
    const heading=$("orgEditTitle");
    heading.removeAttribute("tabindex");heading.removeAttribute("autofocus");
    const submit=build(fields);
    if(fields.querySelector(".orgIntake")){
      heading.tabIndex=-1;
      heading.autofocus=true;
    }
    $("orgForm").onsubmit=e=>{e.preventDefault();if(!pending)submit();};
    editor.showModal();
    if(fields.querySelector(".runArrange,.orgIntake"))return;
    (fields.querySelector('.orgModes [aria-pressed="true"]') || fields.querySelector("input,select"))?.focus();
  }
  function nameField(fields,value=""){
    const input=element("input","");
    input.maxLength=60;
    input.placeholder="名称";
    input.setAttribute("aria-label","名称");
    input.required=true;
    input.value=value;
    fields.append(input);
    return input;
  }
  function groupName(category,g){
    edit((g?"重命名":"新建")+categories[category],"保存",fields=>{
      const name=nameField(fields,g?.name);
      return ()=>update(g ? {op:"rename",group:g.id,name:name.value} :
        {op:"create",category,name:name.value},()=>{$("orgFind").value="";});
    });
  }
  function remove(g){
    edit("移除"+categories[g.category],"确认移除",fields=>{
      fields.append(element("p","移除「"+g.name+"」和其中的分组记录，保留原文件、其他分组与使用进度。"+
        (g.hidden?"仅由此标签隐藏的文件将重新显示。":"")));
      return ()=>update({op:"remove",group:g.id});
    });
  }
  // One draft spans both categories. The server resolves the selection once;
  // unmarked groups never change, even if some items have different labels.
  function organize(category,files,count){
    const limit=data.groupEditLimit;
    const draft=new Map();
    const counts=new Map();
    if(!snapshot)for(const f of selected.values())for(const id of f.groups)
      counts.set(id,(counts.get(id)||0)+1);
    const marked=g=>g.id ?? g.category+"/"+g.name;
    const title=g=>categories[g.category]+"「"+g.name+"」";
    const label=edit=>(edit.g.id==null?"新建并加入":edit.add?"加入":"移出")+title(edit.g);
    edit("整理 "+count+" 项","确定",fields=>{
      const panel=element("div","","orgAssign"),tabs=element("div","","orgModes");
      const query=element("input","");
      query.type="search";query.maxLength=60;query.autocomplete="off";
      const results=element("div","","orgOptions"),summary=element("div","","orgDraft");
      const hint=element("p",""),alert=element("p","","orgCaution");
      hint.setAttribute("aria-live","polite");alert.setAttribute("role","status");
      const save=$("orgSave");
      const scope=element("p",snapshot?scopeText():"只调整选中的分组，保留原件和其他分组。");
      fields.append(panel);
      panel.append(scope,tabs,query,results,hint,summary,alert);
      function review(){
        const changes=[...draft.values()];
        summary.replaceChildren();
        const warnings=[];
        let added=0;
        for(const entry of changes){
          const {g,add}=entry;
          const chip=control((add?"+ ":"− ")+(g.id==null?"新建 ":"")+title(g)+" ×",()=>{
            draft.delete(marked(g));render();query.focus();
          },"orgChoice"+(add?"":" orgLeave"));
          chip.setAttribute("aria-label","取消"+label(entry));
          summary.append(chip);
          if(add)added++;
          if(g.hidden)warnings.push(add?"加入隐藏标签后，所选文件将进入隐藏区。":"移出隐藏标签后，未被其他方式隐藏的文件会重新显示。");
          if(manual(g))warnings.push(add?"新分话将追加到合集末尾，每个文件只能属于一个手动合集。":"移出合集会重新排列其余分话。");
        }
        alert.textContent=[...new Set(warnings)].join("");
        alert.hidden=!warnings.length;
        summary.hidden=!changes.length;
        hint.textContent=changes.length?"加入 "+added+" 组 · 移出 "+(changes.length-added)+" 组，点下方名称可撤销":
          "可同时选择多个标签和文件夹";
        save.disabled=!changes.length;
      }
      function set(g,add){
        const id=marked(g);
        if(draft.get(id)?.add===add)draft.delete(id);
        else{
          if(draft.size>=limit && !draft.has(id)){
            $("orgError").textContent="一次最多调整 "+limit+" 个分组。";
            return;
          }
          draft.set(id,{g,add});
        }
        $("orgError").textContent="";
        review();
        summary.scrollTop=summary.scrollHeight;
      }
      function render(){
        for(const button of tabs.children)
          button.setAttribute("aria-pressed",button.dataset.category===category);
        query.placeholder="搜索或新建"+categories[category];
        query.setAttribute("aria-label",query.placeholder);
        results.replaceChildren();
        const name=query.value.trim(),term=name.toLowerCase();
        const options=data.groups.filter(g=>g.category===category && g.name.toLowerCase().includes(term));
        if(name && !options.some(g=>g.name.toLowerCase()===term)){
          const g={name,category};
          const create=control("＋ 新建"+title(g),()=>{
            set(g,true);
            if(!draft.has(marked(g)))return;
            query.value="";query.blur();render();
          },"orgNew");
          create.disabled=draft.has(marked(g));
          results.append(create);
        }
        if(!options.length && !name)
          results.append(element("p","还没有"+categories[category]+"，在上面输入名称即可新建。","orgNone"));
        for(const g of options){
          const row=element("div","","orgTarget");
          const info=element("div",""),badges=[];
          if(g.hidden)badges.push("已隐藏");
          if(manual(g))badges.push("漫画合集");
          const members=snapshot?null:(counts.get(g.id)||0);
          if(members)badges.push(members===count?"已全部加入":"已有 "+members+" 项");
          info.append(element("strong",g.name));
          if(badges.length)info.append(element("small",badges.join(" · ")));
          const action=(text,add)=>{
            const button=control(text,()=>{set(g,add);refresh();},"orgToggle");
            button.setAttribute("aria-label",text+title(g));
            return button;
          };
          const join=action("加入",true),leave=action("移出",false);
          join.disabled=members===count;
          leave.disabled=members===0;
          function refresh(){
            const intent=draft.get(g.id);
            join.setAttribute("aria-pressed",intent?.add===true);
            leave.setAttribute("aria-pressed",intent?.add===false);
          }
          refresh();row.append(info,join,leave);
          results.append(row);
        }
        results.scrollTop=0;
        review();
      }
      for(const kind of Object.keys(categories)){
        const tab=control(categories[kind],()=>{
          category=kind;query.value="";render();
        });
        tab.dataset.category=kind;
        tabs.append(tab);
      }
      query.oninput=render;
      query.onkeydown=e=>{
        if(e.key==="Enter" && !e.isComposing){e.preventDefault();query.blur();}
      };
      render();
      return ()=>{
        if(!draft.size)return;
        const groups=[...draft.values()].map(({g,add})=>g.id==null?
          {category:g.category,name:g.name}:{group:g.id,add});
        update({op:"organize",files,groups});
      };
    });
  }
  // A move is a single organizer write. The source is removed only if the
  // destination membership (and any manual comic numbering) can also commit.
  function moveTo(source,files,count){
    edit("移到文件夹 · "+count+" 项","确认移动",fields=>{
      const panel=element("div","","orgAssign");
      const query=element("input");
      query.type="search";query.maxLength=60;query.autocomplete="off";
      query.placeholder="搜索或新建虚拟文件夹";
      query.setAttribute("aria-label","选择目标文件夹");
      const list=element("div","","orgOptions");
      const summary=element("p","","orgTransfer"),warning=element("p","","orgCaution");
      summary.setAttribute("role","status");
      function pick(g){
        target=g;
        $("orgError").textContent="";
        $("orgSave").disabled=!target;
        summary.textContent=target?"从「"+source.name+"」移到"+(g.id?"":"新建的")+"「"+g.name+"」":"请选择一个目标文件夹";
        warning.textContent=(manual(source)?"原漫画合集会重新排列其余分话。":"")+
          (manual(g)?"新分话将排在目标合集末尾。":"");
        warning.hidden=!warning.textContent;
        for(const button of list.children)if(button.tagName==="BUTTON")
          button.setAttribute("aria-pressed",button===g?.button);
      }
      let target;
      function draw(){
        list.replaceChildren();
        const name=query.value.trim(),term=name.toLowerCase();
        const folders=data.groups.filter(g=>g.category==="folder");
        function option(g){
          const button=control((g.id?"":"＋ 新建「")+g.name+(g.id?"":"」"),
            ()=>{pick({...g,button});query.blur();},"orgDestination");
          if(manual(g))button.append(element("small","漫画合集"));
          list.append(button);
        }
        if(name && !folders.some(g=>g.name.toLowerCase()===term))option({name});
        for(const g of folders)if(g.id!==source.id && g.name.toLowerCase().includes(term))option(g);
        if(!list.childElementCount)list.append(element("p",name?"请选择其他文件夹。":"输入名称可新建文件夹。","orgNone"));
        list.scrollTop=0;pick(null);
      }
      const from=element("p",(snapshot?scopeText():"从「"+source.name+"」移出。")+"保留原件、标签和其他文件夹。");
      panel.append(from,query,list,summary,warning);
      fields.append(panel);
      query.oninput=draw;
      query.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();query.blur();}};
      draw();
      return ()=>{
        if(!target)return;
        const destination=target.id?{group:target.id,add:true}:{category:"folder",name:target.name};
        update({op:"organize",files,groups:[{group:source.id,add:false},destination]},
          null,{message:"已将 "+count+" 项移到「"+target.name+"」。"});
      };
    });
  }
  function assign(category,files,count){
    if(data.groupEditLimit)return organize(category,files,count);
    const label=categories[category], options=data.groups.filter(g=>g.category===category);
    edit((category==="tag"?"添加标签":"加入虚拟文件夹")+" · "+count+" 项","确定",fields=>{
      if(snapshot)fields.append(element("p",scopeText()));
      const select=element("select","");
      select.setAttribute("aria-label","选择"+label);
      for(const g of options)select.add(new Option(g.name+(g.hidden?"（已隐藏）":manual(g)?"（漫画合集）":""),g.id));
      select.add(new Option("新建"+label,""));
      fields.append(select);
      const input=nameField(fields);
      const hint=element("p","");
      fields.append(hint);
      select.onchange=()=>{
        input.disabled=input.hidden=!!select.value;
        const target=groups.get(Number(select.value));
        hint.textContent=target?.hidden?"加入后这些文件会进入隐藏区。":
          manual(target)?"新分话会追加到合集末尾。每个文件只能指定一套手动合集，可同时放入多个普通文件夹。":
            "同一个文件可加入多个"+label+"。";
      };
      select.onchange();
      return ()=>update(select.value?{op:"membership",group:Number(select.value),files,add:true}:
        {op:"create",category,name:input.value,files});
    });
  }
  function toggleComic(g){
    const enabled=!manual(g);
    edit(enabled?"设为漫画合集":"取消漫画合集",enabled?"确认归组":"取消归组",fields=>{
      fields.append(element("strong",g.name));
      if(enabled){
        fields.append(element("p","整个文件夹至少需要两个本地 PDF、CBZ 或图片目录。初始按标题中的数字排序，之后可以逐话改序。"),
          element("p","只替换你看到的自动分组。隐藏和筛选不会缩小归组范围。文件仍留在原处，阅读进度不变。"));
      }else{
        fields.append(element("p","清除手动话序，恢复按原目录和文件名自动识别。保留这个虚拟文件夹、原件、隐藏设置和阅读进度。"));
      }
      return ()=>update({op:"comicFolder",group:g.id,enabled},null,{
        top:true,message:enabled?"已归组。点文件下方的话号调整顺序。":"已恢复自动识别。"
      });
    });
  }
  function moveIssue(g,f){
    edit("调整话序","移动",fields=>{
      fields.append(element("strong",f.title));
      const row=element("label","移到第几话","orgStart");
      const input=element("input","");
      input.type="number";input.inputMode="numeric";input.required=true;
      input.min=1;input.max=g.issues;input.value=f.issue;
      row.append(input);
      fields.append(row,element("p","当前第 "+f.issue+" 话，共 "+g.issues+" 话。其间的分话会依次顺移，隐藏或暂时不可用的文件也占用话号。"));
      return ()=>{
        if(input.valueAsNumber===f.issue){editor.close();return;}
        const position=input.valueAsNumber;
        update({op:"moveIssue",group:g.id,item:f.id,position},null,{message:"已移到第 "+position+" 话。按系列排序可查看话序。"});
      };
    });
  }
  function toggleTag(g){
    update({op:"hideTag",group:g.id,hidden:!g.hidden});
  }
  function changeSpace(next,id=null){
    // A new tab supersedes pending reads, including the initial list.
    // update() aborts the old request and ignores late responses.
    if(saving || !dialog.open)return;
    if(space!==next)$("orgFind").value="";
    space=next;group=id;page=0;
    clearSelection();$("orgQuery").value=$("orgKind").value="";
    update(null,null,{top:true});
  }
  function renderGroups(current,index){
    const area=$("orgGroup");
    area.replaceChildren();
    if(current){
      area.append(control(current.name,()=>changeSpace(space),"orgBack","left"),
        control("重命名",()=>groupName(space,current)));
      if(data.groupIntake)area.insertBefore(control("添加文件",()=>pickGroupFiles({
        group:current,owner:data.owner,revision:data.revision,edit,control,ref,key,kinds,manual:manual(current),update
      }),"orgIntakeOpen","plus"),area.lastChild);
      if(data.groupCovers?.[current.id])
        area.insertBefore(control("封面",()=>chooseCover(current),"orgCoverOpen"),area.lastChild);
      if(space==="tag")area.append(control(current.hidden?"恢复标签":"隐藏标签",()=>toggleTag(current)));
      if(space==="folder" && data.manualComics)
        area.append(control(manual(current)?"取消漫画合集":"设为漫画合集",()=>toggleComic(current),"quiet orgComic"));
      area.append(control("移除",()=>remove(current)));
      const title=sequenceTitle(data.readable,data.playable,false);
      if(title)area.append(control(title,playback,"primary orgPlay","play"));
      if(data.groupDownloads && data.total && !current.hidden)
        area.append(control("下载本组",downloadChoice,"orgDownload"));
    }else if(index){
      area.append(element("span",space==="tag"?"给不同类型的文件加上同一标签":"同一文件可以放进多个文件夹"),
        control("新建"+categories[space],()=>groupName(space),"primary","plus"));
    }else if(space==="all"){
      if(data.readingRun?.saved)area.append(control("上次连读",resumeReading,"orgResumeRun","library"));
      if(data.readingLists)area.append(control("连读清单",namedDirectory,"orgNamedRuns","shelf"));
    }else if(space==="hidden"){
      area.append(element("span","单独隐藏和标签隐藏分别生效。点击标签可整体恢复。"));
      for(const g of data.groups.filter(g=>g.hidden))
        area.append(control("恢复标签 · "+g.name,()=>toggleTag(g),"orgPill"));
    }
    area.hidden=!area.childElementCount;
  }
  function jacket(g,info){
    const f=info?.member, stack=element("span","","orgJacket");
    stack.setAttribute("aria-hidden","true");
    stack.dataset.tone=g.id%5;
    const art=element("span","","orgGroupArt");
    art.append(room.icon(icons[f?.kind] || (g.category==="folder"?"folder":"bookmark")));
    if(f){
      art.append(element("span",f.title));
      groupThumbs.observe(art,g.id+"."+f.stamp);
    }
    stack.append(art);
    return stack;
  }
  function chooseCover(g){
    const info=data.groupCovers[g.id];
    edit("分组封面","保存封面",fields=>{
      const panel=element("div","","orgJacketEditor"),intro=element("div","","orgJacketIntro");
      const summary={icon:"仅显示图标",auto:"自动选取",pick:"已指定",paused:"指定文件暂不可见，恢复后会自动用回"};
      const words=element("span","");
      words.append(element("strong",g.name),element("small","当前 · "+summary[info.mode]+(info.member?" · "+info.member.title:"")));
      intro.append(jacket(g,info),words);
      const modes=element("div","","orgModes"),tip=element("p","","muted");
      const list=element("section","","orgJacketFiles"),find=element("input","");
      find.type="search";find.placeholder="搜索组内文件";
      find.setAttribute("aria-label",find.placeholder);
      find.onkeydown=e=>{if(e.key==="Enter")e.preventDefault();};
      const pages=element("div","","orgPickPages"),rows=element("div","","orgJacketRows");
      const status=element("span","");
      status.setAttribute("role","status");
      const prev=control("上一页",()=>load(number-1)),next=control("下一页",()=>load(number+1));
      pages.append(prev,status,next);
      list.append(find,pages,rows);
      panel.append(intro,modes,tip,list);
      fields.append(panel);
      let mode,chosen=info.mode==="pick"?info.member:null,number=0,task,delay;
      const save=$("orgSave");
      function reset(){
        clearTimeout(delay);
        task?.abort();
        for(const source of Object.values(candidates))source.detach(rows);
        rows.replaceChildren();
      }
      editor.addEventListener("close",()=>{
        reset();
        groupThumbs.detach(panel);
      },{once:true});
      function mark(){
        for(const b of modes.children)b.setAttribute("aria-pressed",mode===b.dataset.mode);
        for(const b of rows.children)b.setAttribute("aria-pressed",!!chosen && b.dataset.file===key(chosen));
        tip.textContent=mode==="auto"?"优先使用漫画首话或有封面的文件。":
          mode==="icon"?"只显示分组图标，不显示文件内容。":
          chosen?"已选 · "+chosen.title:"选择一项作为封面，隐藏的文件不会出现在这里。";
        save.disabled=mode==="pick" && !chosen;
      }
      function load(page,wait=0){
        reset();
        prev.disabled=next.disabled=true;
        status.textContent="正在查找…";
        task=new AbortController();
        const {signal}=task;
        const params=new URLSearchParams({space,group:g.id,order:"series",page,q:find.value.trim()});
        delay=setTimeout(async()=>{
          try{
            const result=await api("/me/organizer?"+params,"GET",undefined,signal);
            if(signal.aborted || !editor.open)return;
            if(result.owner!==data?.owner || result.revision!==data.revision || !result.groupCovers?.[g.id])
              throw Error("分组已变化，请关闭并刷新。");
            number=result.page;
            const count=Math.ceil(result.total/result.pageSize);
            status.textContent=count?(number+1)+" / "+count+" 页 · "+result.total+" 项":"没有可选文件";
            prev.disabled=!number;next.disabled=number+1>=count;
            for(const f of result.files){
              describeFile(f);
              if(f.omitted)continue;
              const button=control("",()=>{chosen=f;mark();},"orgPickItem");
              button.dataset.file=key(f);
              const art=element("span","","orgCandidateArt"),text=element("span","");
              art.append(room.icon(icons[f.type]));
              text.append(element("strong",f.title),element("small",description(f)));
              button.append(art,text);
              rows.append(button);
              candidates[f.kind].observe(art,f.id);
            }
            rows.scrollTop=0;
            mark();
          }catch(e){if(!signal.aborted)status.textContent=e.message;}
        },wait);
      }
      find.oninput=()=>load(0,210);
      function switchTo(value){
        mode=value;
        list.hidden=mode!=="pick";
        if(list.hidden)reset();else load(0);
        mark();
      }
      for(const [value,label] of [["auto","自动选取"],["pick","指定文件"],["icon","仅图标"]]){
        const b=control(label,()=>switchTo(value));
        b.dataset.mode=value;
        modes.append(b);
      }
      switchTo(info.mode==="paused"?"pick":info.mode);
      return ()=>{
        if(!save.disabled)update({op:"groupCover",group:g.id,mode,file:mode==="pick"?ref(chosen):undefined},
          null,{preserve:true,message:"分组封面已保存。"});
      };
    });
  }
  function groupCards(){
    groupThumbs.clear();
    items.replaceChildren();
    const find=$("orgFind");
    const normalize=s=>s.trim().normalize("NFKC").toLowerCase();
    const query=normalize(find.value);
    const list=data.groups.filter(g=>g.category===space);
    const hits=query?list.filter(g=>normalize(g.name).includes(query)):list;
    find.placeholder="查找"+categories[space];
    find.setAttribute("aria-label",find.placeholder);
    $("orgMatches").textContent=query?hits.length+" / "+list.length:"共 "+list.length+" 个";
    for(const g of hits){
      const count=g.count;
      const tile=control("",()=>changeSpace(space,g.id),"orgFolder");
      const text=element("span","","orgJacketName");
      text.append(element("strong",g.name),element("small",g.hidden?"已隐藏":manual(g)?"漫画合集 · "+count+" 话":count+" 项"));
      tile.append(jacket(g,data.groupCovers?.[g.id]),text);
      tile.setAttribute("aria-label",g.name+" "+text.lastChild.textContent);
      items.append(tile);
    }
    if(!list.length)empty("尚无"+categories[space],"在全部文件中勾选一项或多项即可添加。");
    else if(!hits.length)empty("没有匹配的"+categories[space],"换个关键词，或清空搜索查看全部。");
  }
  $("orgFind").oninput=()=>{
    if(data && !pending && !group && categories[space]){
      groupCards();
      scroll.scrollTop=0;
      rememberPlace();
    }
  };
  function empty(title,hint){
    const box=element("div","","orgEmpty");
    box.append(room.icon("folder"),element("strong",title),element("span",hint));
    items.append(box);
  }
  // With a snapshot, the small map holds exceptions instead of inclusions.
  // Neither mode needs to fetch titles from the other pages.
  function clearSelection(){
    selected.clear();
    snapshot=null;
  }
  const checked=f=>snapshot ? !selected.has(key(f)) : selected.has(key(f));
  const countSelected=()=>snapshot ? data.total-selected.size : selected.size;
  function choose(files,value){
    const include=snapshot ? !value : value;
    const extra=files.filter(f=>!selected.has(key(f))).length;
    if(include && selected.size+extra>200){
      note(snapshot?"全选后最多排除 200 项，可缩小筛选范围。":"逐项勾选最多 200 项，也可以全选结果。");
      render();
      return;
    }
    note();
    for(const f of files)if(include)selected.set(key(f),f);else selected.delete(key(f));
    if(!countSelected())clearSelection();
    batch();
  }
  function scopeText(){
    const scope=[groups.get(group)?.name || (space==="hidden"?"隐藏区":"全部文件"),
      kinds[$("orgKind").value] || "全部类型"];
    if($("orgQuery").value.trim())scope.push("搜索「"+$("orgQuery").value.trim()+"」");
    return scope.join(" · ")+"，共 "+data.total+" 项"+
      (selected.size?"，已排除 "+selected.size+" 项":"")+"。";
  }
  function batch(){
    const foot=$("orgBatch"),across=$("orgAll");
    foot.replaceChildren();
    const count=countSelected();
    foot.hidden=!count;
    for(const button of items.querySelectorAll(".orgOpen")){
      const active=button.closest(".orgCard").querySelector("input").checked;
      button.setAttribute("aria-label",(count ? active?"取消选择 ":"选中 ":"打开 ")+button.dataset.title);
    }
    const all=visible.length && visible.every(checked);
    $("orgSelect").textContent=all?"取消本页":"选中本页";
    $("orgSelect").disabled=!visible.length;
    across.hidden=!visible.length || !data?.snapshot || data.total<=data.pageSize;
    across.textContent=snapshot && !selected.size?"取消全选":"全选结果";
    const resume=$("orgGroup").querySelector(".orgResumeRun,.orgNamedRuns");
    if(resume)$("orgGroup").hidden=!!count;
    const intake=$("orgGroup").querySelector(".orgIntakeOpen");
    if(intake)intake.hidden=!!count;
    const play=$("orgGroup").querySelector(".orgPlay");
    if(play)play.hidden=!!count;
    const download=$("orgGroup").querySelector(".orgDownload");
    if(download)download.hidden=!!count;
    if(!count)return;
    const picked=[...selected.values()],refs=picked.map(ref);
    const files=snapshot?{snapshot,except:refs}:refs;
    const change=(label,operation)=>{
      if(!snapshot)return update(operation);
      edit(label+" · "+count+" 项","确认"+label,fields=>{
        fields.append(element("p",scopeText()));
        fields.append(element("p",operation.op==="membership"?"仅移出当前分组，保留原件和其他分组。":
          operation.hidden?"仅从自己的日常浏览、首页和搜索隐藏，可到隐藏区恢复。":
          "仅取消单独隐藏。仍带有隐藏标签的文件会留在隐藏区。"));
        return ()=>update(operation);
      });
    };
    foot.append(control("取消 ("+count+")",()=>{clearSelection();render();}),
      control("加标签",()=>assign("tag",files,count),"primary"),
      control("加入文件夹",()=>assign("folder",files,count)));
    if(group){
      if(space==="folder" && data.groupEditLimit>=2)
        foot.append(control("移到文件夹",()=>moveTo(groups.get(group),files,count),"quiet orgTransferOpen"));
      const label=space==="tag"?"移除标签":"移出文件夹";
      foot.append(control(label,()=>change(label,{op:"membership",group,files,add:false})));
    }
    const media=picked.filter(f=>f.kind==="music" || f.kind==="videos" || f.kind==="audiobooks").length;
    const books=picked.filter(f=>f.kind==="books").length;
    const title=sequenceTitle(snapshot?data.readable>books:books,snapshot?data.playable>media:media,true);
    if(space!=="hidden" && title)foot.append(control(title,playback,"orgPlay"));
    const bookCount=snapshot?data.readable-books:books;
    if(space!=="hidden" && bookCount && data.readingListEditing)
      foot.append(control("加入连读清单",()=>appendBooks(selectionScope(),bookCount),"quiet orgAppendRun"));
    if(space!=="hidden" && data.groupDownloads)foot.append(control("下载所选",downloadChoice,"orgDownload"));
    const individual=picked.filter(f=>f.hidden).length;
    if(space!=="hidden")foot.append(control("隐藏",()=>change("隐藏",{op:"hide",hidden:true,files})));
    else if(snapshot?data.individualHidden>individual:individual)
      foot.append(control("取消单独隐藏",()=>change("取消单独隐藏",{op:"hide",hidden:false,files})));
  }
  function description(f){
    const size=f.kind==="books"?f.amount+" 页":f.amount>=1048576
      ?(f.amount/1048576).toFixed(1)+" MB":Math.ceil(f.amount/1024)+" KB";
    return [kinds[f.type],f.format.split("/").pop().toUpperCase(),size].join(" · ");
  }
  // Only the open details sheet or an actual details list needs fresh
  // positions. Leave filters, focus, covers and the selection DOM untouched.
  let inspected=null,playing=null,pointTimer,pointRequest;
  const offlineHint="进度暂未更新，连接恢复后会自动重试。";
  function stopPositions(){
    clearTimeout(pointTimer);
    pointRequest?.abort();
    pointRequest=null;
  }
  function showingPositions(){
    return dialog.open && !pending && !document.hidden && visible.length &&
      (editor.open ? inspected?.place.isConnected : data.layout==="details");
  }
  function planPositions(delay=20000){
    clearTimeout(pointTimer);
    if(!pointRequest && showingPositions())pointTimer=setTimeout(syncPositions,delay);
  }
  function positionHint(failed){
    const place=editor.open?$("orgError"):$("orgMessage");
    if(!place.textContent || place.textContent===offlineHint)
      place.textContent=failed?offlineHint:"";
  }
  async function syncPositions(){
    if(!showingPositions() || pointRequest)return;
    const controller=pointRequest=new AbortController(),session=token;
    const timeout=setTimeout(()=>controller.abort(),8000);
    const active=()=>pointRequest===controller && session===token && showingPositions();
    try{
      const points=await api("/me/organizer/positions","POST",{
        owner:data.owner,revision:data.revision,hidden:space==="hidden",items:visible.map(ref)
      },controller.signal);
      if(!active() || points.length!==visible.length)return;
      for(const [i,f] of visible.entries())f.resume=points[i];
      paintPositions();
      positionHint(false);
    }catch(error){
      if(!active())return;
      if(error.status===409){
        // A file disappeared or a different device changed the organization.
        // Never close an assignment draft to refresh a background list.
        if(editor.open)editor.close();
        update(null,()=>{dirty=true;},{refresh:true,preserve:true,message:"文件或分组已变化，已重新载入。"});
      }else if(error.status!==401)positionHint(true);
    }finally{
      clearTimeout(timeout);
      if(pointRequest===controller){
        pointRequest=null;
        planPositions();
      }
    }
  }
  function wakePositions(){
    if(!showingPositions())return;
    // Do not accept a response sampled before the background transition.
    stopPositions();
    planPositions(120);
  }
  document.addEventListener("visibilitychange",()=>document.hidden?stopPositions():wakePositions());
  window.addEventListener("focus",wakePositions);
  window.addEventListener("online",wakePositions);
  window.addEventListener("pageshow",wakePositions);
  window.addEventListener("pagehide",stopPositions);

  function setPosition(host,f,tag){
    const text=position(f),node=host.querySelector(".orgPosition");
    if(!text)node?.remove();
    else if(!node)host.append(element(tag,text,"orgPosition"));
    else if(node.textContent!==text)node.textContent=text;
  }
  function paintPositions(){
    if(!dialog.open || pending || !data)return;
    if(data.layout==="details"){
      const lines=items.querySelectorAll(".orgText");
      lines.forEach((line,i)=>setPosition(line,visible[i],"small"));
    }
    if(editor.open && inspected?.place.isConnected)setPosition(inspected.place,inspected.file,"strong");
  }
  function playerChanged(state){
    const prior=playing;
    playing=state && state.chapter && !state.failed && state.duration>0 ? {
      kind:state.music?"music":"audiobooks",id:state.chapter,work:state.work,
      time:(state.playing?"本机正在播放 ":"本机已暂停 ")+clockTime(state.position)+" / "+clockTime(state.duration)
    } : null;
    const changed=prior?.id!==playing?.id || prior?.work!==playing?.work;
    if(dialog.open && (changed || prior?.time!==playing?.time) &&
       visible.some(f=>f.id===playing?.id || f.id===prior?.id))paintPositions();
    if(changed && prior)planPositions(750);
  }
  function position(f){
    if(playing && f.id===playing.id && f.kind===playing.kind && f.parent===playing.work)return playing.time;
    const saved=f.resume;
    if(!saved)return "";
    if(f.kind==="books")return "读到第 "+(saved.displayPage+1)+" 页";
    return "上次播放 "+clockTime(saved.positionMs)+(saved.durationMs?" / "+clockTime(saved.durationMs):"");
  }
  function details(f,subtitle,box){
    edit("文件详情",box.checked?"取消选择":"选中此项",fields=>{
      const facts=element("section","","orgFacts");
      facts.append(element("small",description(f)),element("h3",f.title));
      if(subtitle)facts.append(element("p",subtitle));
      const place=element("div","","orgPoint");
      inspected={file:f,place};
      setPosition(place,f,"strong");
      facts.append(place);
      for(const category of Object.keys(categories)){
        const matches=f.labels.filter(g=>g.category===category);
        if(!matches.length)continue;
        const row=element("div","","orgMemberships");
        row.append(element("b",categories[category]));
        for(const g of matches)row.append(element("span",g.name+(g.hidden?"（已隐藏）":"")));
        facts.append(row);
      }
      if(f.omitted){
        const causes=[f.hidden?"单独隐藏":"",f.reasons.length?"标签隐藏":""].filter(Boolean);
        facts.append(element("p","隐藏原因为"+causes.join("和")+"。解除所有隐藏后即可打开。","orgCaution"));
      }else{
        facts.append(control(f.kind==="books"?"打开阅读":"打开播放",()=>{
          editor.close();launch(f);
        },"orgLaunch"));
        if(group && data.groupCovers?.[group])facts.append(control("设为分组封面",()=>
          update({op:"groupCover",group,mode:"pick",file:ref(f)},null,{preserve:true,message:"分组封面已保存。"})));
      }
      fields.append(facts);
      return ()=>{editor.close();box.click();};
    });
    planPositions(0);
    rememberPlace();
  }

  // A hold changes the footer height. Its release can land on a different
  // file or action, so consume the generated click at the dialog boundary.
  function touchSelection(){
    let press,held=false,touch=false;
    function cancel(){
      clearTimeout(press?.timer);
      press=null;
    }
    dialog.addEventListener("pointerdown",e=>{
      cancel();
      held=false;
      touch=e.pointerType==="touch";
      const open=e.target.closest(".orgOpen");
      if(!touch || !open || !e.isPrimary || pending)return;
      const now=generation;
      press={x:e.clientX,y:e.clientY,timer:setTimeout(()=>{
        cancel();
        if(pending || now!==generation || !dialog.open || editor.open || !open.isConnected)return;
        held=true;
        open.closest(".orgCard").querySelector("input").click();
      },520)};
    },true);
    dialog.addEventListener("pointermove",e=>{
      if(press && Math.hypot(e.clientX-press.x,e.clientY-press.y)>9)cancel();
    },true);
    for(const type of ["pointerup","pointercancel","lostpointercapture","close"])
      dialog.addEventListener(type,cancel,true);
    scroll.addEventListener("scroll",cancel,{passive:true});
    window.addEventListener("blur",cancel);
    window.addEventListener("resize",cancel);
    items.addEventListener("contextmenu",e=>{
      const open=e.target.closest(".orgOpen");
      if(!open)return;
      e.preventDefault();
      if(!touch && !held)open.closest(".orgCard").querySelector(".orgMore").click();
    });
    dialog.addEventListener("click",e=>{
      if(!held || !e.detail)return;
      e.stopPropagation();e.preventDefault();
      held=false;
    },true);
  }
  touchSelection();

  function card(f){
    const card=element("div","","orgCard");
    card.dataset.kind=f.type;
    const box=element("input","");
    box.type="checkbox";
    box.checked=checked(f);
    box.setAttribute("aria-label","选择 "+f.title);
    box.onchange=()=>{
      choose([f],box.checked);
      // The first selected file can be immediately above the new footer.
      // Keep the touched control visible without losing the current row.
      if(!box.checked || !box.isConnected)return;
      const overlap=pick.getBoundingClientRect().bottom-scroll.getBoundingClientRect().bottom;
      if(overlap>0)scroll.scrollTop+=Math.ceil(overlap);
    };
    const pick=element("label","","orgPick");
    pick.append(box);
    const open=control("",()=>countSelected()?box.click():launch(f),"orgOpen");
    open.dataset.title=f.title;
    const art=element("span","","orgArt"),text=element("span","","orgText");
    art.append(room.icon(icons[f.type]),element("small",kinds[f.type]));
    if(f.type==="books"){
      const hues=["#285c55","#834837","#405579","#715172","#806139","#335262"];
      card.style.setProperty("--tone",hues[Array.from(f.id).reduce((n,c)=>n+c.charCodeAt(0),0)%hues.length]);
      art.append(element("span",f.title,"orgSpine"));
    }
    const title=element("strong",f.title);
    title.title=f.title;
    const work=f.comic || (f.kind==="books" || !f.subtitle ? f.work : null);
    const subtitle=[...new Set([work,f.subtitle].filter(Boolean))].join(" · ");
    text.append(title);
    if(subtitle || data.layout!=="details")
      text.append(element("small",subtitle || (data.layout==="grid"?f.format.split("/").pop().toUpperCase():kinds[f.type])));
    if(data.layout==="details"){
      text.append(element("small",description(f)));
      setPosition(text,f,"small");
    }
    open.append(art,text);
    const more=control("",()=>details(f,subtitle,box),"quiet orgMore","dots");
    more.title="文件详情";
    more.setAttribute("aria-label","文件详情 "+f.title);
    more.setAttribute("aria-haspopup","dialog");
    const summary=element("div","","orgSummary");
    summary.append(open,more);
    card.append(summary,pick);
    covers[f.kind].observe(art,f.kind==="audiobooks"?f.parent:f.id);
    if(f.labels.length || f.hidden){
      const labels=element("div","","orgLabels");
      if(f.hidden)labels.append(control("取消单独隐藏",()=>update({op:"hide",hidden:false,files:[ref(f)]}),"orgPill"));
      const current=groups.get(group);
      if(manual(current) && f.issue){
        const move=control("第 "+f.issue+" 话 · 改序",()=>moveIssue(current,f),"orgPill orgMove");
        move.setAttribute("aria-label",f.title+"，第 "+f.issue+" 话，调整话序");
        labels.append(move);
      }
      for(const g of f.labels){
        if(g===current && manual(g))continue;
        const pill=control((g.hidden?"隐藏 · ":g.category==="tag"?"# ":"")+g.name,
          ()=>changeSpace(g.category,g.id),"orgPill",g.category==="folder"?"folder":null);
        if(g.hidden){
          pill.classList.add("orgReason");
          pill.textContent="移除隐藏标签 · "+g.name;
          pill.onclick=()=>update({op:"membership",group:g.id,files:[ref(f)],add:false});
        }
        labels.append(pill);
      }
      card.append(labels);
    }
    items.append(card);
  }
  function render(top=false){
    clearArt();
    items.replaceChildren();
    $("orgPages").replaceChildren();
    const index=!!categories[space] && !group;
    const current=groups.get(group);
    renderGroups(current,index);
    for(const b of $("orgTabs").children)b.setAttribute("aria-pressed",b.dataset.space===space);
    for(const b of $("orgViews").children)b.setAttribute("aria-pressed",b.dataset.layout===data.layout);
    $("orgDirectory").hidden=!index;
    $("orgQuick").hidden=index || data.total<=data.pageSize;
    $("orgStrip").hidden=$("orgTools").hidden=index;
    if(top)$("orgScroll").scrollTop=0;
    if(index){
      visible=[];
      items.className="orgFolders";
      groupCards();batch();return;
    }
    const query=$("orgQuery").value.trim().toLowerCase(),kind=$("orgKind").value;
    const count=Math.ceil(data.total/data.pageSize);
    visible=data.files;
    items.className="org-"+data.layout;
    $("orgCount").textContent=data.total+" 项"+(count>1?" · 第 "+(page+1)+" / "+count+" 页":"");
    for(const f of visible)card(f);
    if(!visible.length){
      if(current?.hidden)empty("这个标签已隐藏","到隐藏区查看，或点击上方的恢复标签。");
      else if(query || kind)empty("没有匹配的文件","试试其他名称或文件类型。");
      else if(space==="hidden")empty("隐藏区为空","在全部文件勾选后可隐藏，也可以隐藏整个标签。");
      else empty("这里还没有文件",current?data.groupIntake?"点上方「添加文件」从家庭库中选择。":"在全部文件勾选后加入这个分组。":"已隐藏的文件可以在隐藏区找到。");
    }
    if(count>1){
      const go=to=>{
        if(!pending && Number.isInteger(to) && to>=0 && to<count && to!==page){
          page=to;
          update(null,null,{top:true,preserve:true});
        }
      };
      const number=$("orgNumber");
      $("orgPrev").disabled=page===0;
      $("orgNext").disabled=page+1===count;
      $("orgPrev").onclick=()=>go(page-1);
      $("orgNext").onclick=()=>go(page+1);
      number.textContent=(page+1)+(count>=1000?"/":" / ")+count;
      number.setAttribute("aria-label","第 "+(page+1)+" 页，共 "+count+" 页，跳页");
      number.onclick=()=>{
        if(pending)return;
        edit("跳到指定页","跳转",fields=>{
          const input=element("input","");
          input.type="number";input.inputMode="numeric";input.required=true;
          input.min=1;input.max=count;input.value=page+1;
          input.setAttribute("aria-label","页码");
          fields.append(element("p","共 "+count+" 页 · "+data.total+" 项"),input);
          return ()=>{
            const to=input.valueAsNumber-1;
            editor.close();
            go(to);
          };
        });
        $("orgFields").querySelector("input").select();
      };
      const before=control("上一页",()=>go(page-1),"");
      const next=control("下一页",()=>go(page+1),"");
      before.disabled=page===0;
      next.disabled=page+1===count;
      const jump=element("form","");
      const target=element("input","");
      target.type="number";target.inputMode="numeric";target.min=1;target.max=count;
      target.required=true;target.value=page+1;
      target.setAttribute("aria-label","跳到指定页");
      const submit=element("button","跳转");
      jump.append(target,submit);
      jump.onsubmit=e=>{e.preventDefault();go(target.valueAsNumber-1);};
      $("orgPages").append(before,jump,next);
    }
    batch();
  }

  function sequenceTitle(books,media,picked){
    if(books && media)return "连读 / 播放";
    if(books)return picked?"连读所选":"按组连读";
    if(media)return picked?"播放所选":"按组播放";
  }
  // Keep this in the same dialog: native Back and Escape return to the
  // confirmation step, including the original scope and starting number.
  let leavePicker=null;
  function chooseStart(scope,kind,at,pageSize,trigger,valid,pick){
    if(leavePicker || !valid())return;
    const form=$("orgForm"),panel=element("section","","orgPicker");
    const header=element("div","","orgPickHead");
    const heading=element("h2",kind==="spoken"?"选择起始章节":kind==="videos"?"选择起始影片":"选择起始读物");
    heading.id="orgPickTitle";
    const back=control("返回",()=>close());
    header.append(heading,back);
    const input=element("input");
    input.type="search";input.autocomplete="off";input.maxLength=120;
    input.placeholder=kind==="spoken"?"搜索书名或章名":kind==="videos"?"搜索片名或剧集":"搜索书名、系列或作者";
    input.setAttribute("aria-label",input.placeholder);
    const status=element("p");
    status.setAttribute("role","status");
    const recent=element("div","","orgRecent"),list=element("div","","orgPickRows");
    const pager=element("div","","orgPickPages"),range=element("span");
    const prev=control("上一页",()=>load(page-1)),next=control("下一页",()=>load(page+1));
    pager.append(prev,range,next);
    panel.append(header,input,status,recent,list,pager);
    let page=0,delay,request,result;
    function close(row){
      if(leavePicker!==close)return;
      leavePicker=null;
      clearTimeout(delay);request?.abort();
      editor.setAttribute("aria-labelledby","orgEditTitle");
      panel.remove();
      form.hidden=false;
      if(row && valid() && editor.open)pick(row);
      if(editor.open)trigger.focus();
    }
    function choice(row,last=false){
      const btn=control("",()=>close(row),"quiet orgPickItem");
      const num=element("span",String(row.index+1),"orgPickNumber");
      const text=element("span");
      text.append(element("strong",row.title));
      const position=row.position==null?"":kind==="books"?"有阅读记录":clockTime(row.position);
      const info=[last?"最近进度":"",row.detail,position].filter(Boolean).join(" · ");
      if(info)text.append(element("small",info));
      btn.append(num,text);
      if(!last && row.index===at){
        btn.setAttribute("aria-current","true");
        btn.append(element("span","起点"));
      }
      return btn;
    }
    function load(target,wait=0){
      clearTimeout(delay);request?.abort();
      const run=request=new AbortController();
      page=target;result=null;
      const q=input.value.trim();
      list.replaceChildren();recent.replaceChildren();pager.hidden=true;
      status.textContent="正在查找…";
      const current=()=>valid() && editor.open && panel.isConnected && !run.signal.aborted;
      delay=setTimeout(async()=>{
        if(!current())return;
        try{
          const data=await api("/me/organizer/starts","POST",{scope,kind,q,page:target},run.signal);
          if(!current())return;
          result=data;
          const offset=page*data.pageSize;
          status.textContent=!data.total?"没有匹配项，请换个关键词。":
            (q?"找到 "+data.total+" 项":"共 "+data.total+" 项")+" · 序号按原列表计算";
          if(data.recent)recent.append(choice(data.recent,true));
          list.replaceChildren(...data.rows.map(row=>choice(row)));
          list.scrollTop=0;
          pager.hidden=data.total<=data.pageSize;
          prev.disabled=!page;
          next.disabled=offset+data.rows.length>=data.total;
          range.textContent=(page+1)+" / "+Math.ceil(data.total/data.pageSize);
          if(!q)list.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
          if(!panel.contains(document.activeElement))back.focus();
        }catch(error){
          if(current())status.textContent=error.message;
        }
      },wait);
    }
    input.oninput=e=>{
      if(!e.isComposing)load(0,200);
      else{clearTimeout(delay);request?.abort();result=null;list.replaceChildren();recent.replaceChildren();pager.hidden=true;}
    };
    input.oncompositionend=()=>load(0,200);
    input.onkeydown=e=>{
      if(e.key==="Enter" && !e.isComposing && e.keyCode!==229){
        e.preventDefault();
        if(result?.total===1)close(result.rows[0]);
        else list.querySelector("button")?.focus();
      }
    };
    leavePicker=close;
    form.hidden=true;
    editor.append(panel);
    editor.setAttribute("aria-labelledby",heading.id);
    back.focus();
    load(Number.isInteger(at) && at>0?Math.floor(at/pageSize):0);
  }

  function selectionScope(){
    return {
      owner:data.owner,snapshot:data.snapshot,
      view:{space,group,page,kind:$("orgKind").value,order:$("orgOrder").value,q:$("orgQuery").value.trim()},
      exclude:!!snapshot || !countSelected(),items:[...selected.values()].map(ref)
    };
  }
  // Older Android packages own their offline HTML. Browsers may still have
  // the previous offline shell installed after a server upgrade.
  let checkingShell=false;
  async function downloadShell(){
    if(navigator.userAgent.includes("ReaderRSOfflinePDF/")){
      if(!navigator.userAgent.includes("FamilyGroupDownloads/1"))
        throw Error("请更新家庭库 APK 后再用分组下载。");
      return;
    }
    const worker=navigator.serviceWorker;
    if(!worker?.controller)return;
    const ready=async()=> (await (await fetch("/offline/",{cache:"no-store"})).text()).includes('id="groupDownload"');
    if(await ready())return;
    note("正在更新离线书房…");
    const reg=await worker.getRegistration("/");
    await reg?.update();
    for(let i=0;i<60;i++){
      if(await ready())return;
      if(!reg?.installing && !reg?.waiting && i>=5)break;
      await new Promise(r=>setTimeout(r,200));
    }
    throw Error("离线书房还未更新，请稍后再试。");
  }
  async function downloadChoice(){
    if(!data.groupDownloads || pending || space==="hidden" || (!group && !countSelected()))return;
    if(checkingShell)return;
    const turn=generation,scope=selectionScope();
    checkingShell=true;
    try{await downloadShell();}
    catch(e){if(turn===generation)note(e.name==="TypeError"?"无法检查离线书房，请重试。":e.message);return;}
    finally{checkingShell=false;}
    if(turn!==generation || !dialog.open || pending)return;
    if(JSON.stringify(scope)!==JSON.stringify(selectionScope())){
      note("选择已变化，请重新确认。");return;
    }
    // Pass only the selection in this tab. Nothing sensitive goes in the URL.
    try{
      const nonce=crypto.getRandomValues(new Uint32Array(4)).join("-");
      sessionStorage.setItem("family.downloadSelection",JSON.stringify({nonce,scope}));
      location.assign("/offline/?selection="+nonce);
    }catch{note("浏览器无法传递下载选择，请检查站点存储设置。");}
  }
  // Offer a deliberate return. Do not reveal cached names or open a book
  // merely because another device has used a list.
  const listPath="/me/organizer/reading/lists";
  function saveChanges(owner,valid,change){
    if(!valid() || !editor.open || busy || saving)return;
    action(async()=>{
      saving=true;
      $("orgSave").disabled=$("orgCancel").disabled=$("orgFields").inert=true;
      try{
        const saved=await api(listPath,"POST",{owner,change});
        if(!valid() || !editor.open)return;
        editor.close();
        if((change.op==="append" || change.op==="create") && countSelected()){
          clearSelection();
          render();
        }
        if(change.op==="append"){
          note("「"+saved.name+"」新增 "+saved.added+" 项"+(saved.skipped?"，跳过重复 "+saved.skipped+" 项":"")+"。");
        }else if(change.op==="order"){
          note("已更新「"+saved.name+"」，共 "+saved.total+" 项可见读物。");
        }else note(saved.removed?"清单已移除。":"已保存「"+saved.name+"」，可在全部文件的连读清单里打开。");
      }catch(error){
        if(valid() && editor.open)$("orgError").textContent=error.message;
      }finally{
        $("orgCancel").disabled=$("orgSave").disabled=$("orgFields").inert=false;
        saving=false;
      }
    });
  }
  function changeList(title,label,description,operation,inputValue){
    const turn=generation,account=token,owner=data.owner;
    const valid=()=>turn===generation && account===token && dialog.open;
    edit(title,label,fields=>{
      const name=inputValue!==undefined?nameField(fields,inputValue):null;
      fields.append(element("p",description));
      return ()=>saveChanges(owner,valid,name?{...operation,name:name.value}:operation);
    });
  }
  function arrangeList(owner,valid,{id,revision}){
    if(!valid() || !editor.open || busy || saving)return;
    action(async()=>{
      const change={op:"inspect",id,revision};
      let info;
      try{info=await api(listPath,"POST",{owner,change});}
      catch(error){if(valid() && editor.open)$("orgError").textContent=error.message;return;}
      if(!valid() || !editor.open)return;
      edit("整理连读清单","保存更改",fields=>{
        const draft=mountReadingOrder(fields,info,control,element,$("orgSave"),$("orgError"),editor);
        return ()=>saveChanges(owner,valid,{op:"order",id,revision,order:draft()});
      });
    });
  }
  function appendBooks(scope,count){
    if(busy || saving)return;
    const turn=generation,account=token,owner=data.owner;
    const valid=()=>turn===generation && account===token && dialog.open;
    const preview=editor.open;
    action(async()=>{
      let response;
      try{response=await api(listPath);}
      catch(error){
        if(valid())(preview?$("orgError"):$("orgMessage")).textContent=error.message;
        return;
      }
      if(!valid() || (preview && !editor.open) || response.owner!==owner)return;
      edit("加入连读清单",response.lists.length?"确认加入":"新建清单",fields=>{
        const target=element("select");
        target.setAttribute("aria-label","选择已有清单");
        for(const row of response.lists)target.add(new Option(row.name+" · "+row.total+" 项",row.id));
        const name=response.lists.length?null:nameField(fields);
        if(!name)fields.append(target);
        fields.append(element("p","按当前顺序加入 "+count+" 项读物，自动跳过重复项。原有清单的续读位置保持不变。"));
        return ()=>{
          if(name)return saveChanges(owner,valid,{op:"create",name:name.value,scope,index:0});
          const row=response.lists.find(r=>r.id===target.value);
          if(row)saveChanges(owner,valid,{op:"append",scope,id:row.id,revision:row.revision});
        };
      });
    });
  }
  function saveNamed(change){
    changeList("保存为连读清单","保存","保存当前顺序和起点。以后修改标签或文件夹时，清单里的书和顺序保持不变。",change,"");
  }
  function namedDirectory(){
    if(busy || saving)return;
    const turn=generation,account=token,owner=data.owner;
    const valid=()=>turn===generation && account===token && dialog.open;
    action(async()=>{
      note("正在核对连读清单…");
      let response;
      try{response=await api(listPath);}
      catch(error){if(valid())note(error.message);return;}
      if(!valid() || response.owner!==owner)return;
      note();
      edit("连读清单","完成",fields=>{
        const rows=element("div","","namedReadingRows");
        if(!response.lists.length)rows.append(element("p","选中想读的书，点「连读」后选择「保存为清单」。也可在「上次连读」里保存。"));
        for(const item of response.lists){
          const {id,revision,name,total,start}=item;
          const card=element("section","","namedReadingRow");
          const open=control("",()=>{
            if(!valid() || busy || saving || !total)return;
            editor.close();
            launch({kind:"books"},{named:{owner,id,revision},label:name,start});
          },"quiet namedRead");
          open.disabled=!total;
          open.append(element("strong",name),element("span",total?
            "第 "+(start+1)+" / "+total+" 项 · "+item.title:"暂无可见读物"));
          const tools=element("div");
          const rename=control("重命名",()=>changeList("重命名清单","保存",
            "保留清单中的顺序和阅读位置。",{op:"rename",id,revision},name));
          const remove=control("移除",()=>changeList("移除清单","确认移除",
            "从本账号的所有设备移除「"+name+"」。保留书籍原件、下载副本、单本进度和笔记。",
            {op:"remove",id,revision}));
          if(data.readingListEditing && total){
            tools.append(control("整理",()=>arrangeList(owner,valid,item),"quiet orgArrangeRun"));
          }
          tools.append(rename,remove);
          card.append(open,tools);
          rows.append(card);
        }
        fields.append(rows);
        return ()=>editor.close();
      });
    });
  }
  function resumeReading(){
    const turn=generation,account=token,owner=data.owner,revision=data.readingRun.revision;
    const valid=()=>turn===generation && account===token && dialog.open;
    const request=op=>api("/me/organizer/reading","POST",{owner,revision,change:{op}});
    function clear(){
      edit("清除上次连读","确认清除",fields=>{
        fields.append(element("p","同一账号的设备都将移除这个连读入口。各本书的阅读进度、书签和分组会保留。"));
        return ()=>{
          if(!valid() || busy)return;
          action(async()=>{
            $("orgSave").disabled=true;
            saving=true;
            try{
              const status=await request("forget");
              if(!valid())return;
              data.readingRun=status;
              editor.close();
              renderGroups(null,false);
              note("已清除上次连读，单本进度已保留。");
            }catch(error){
              if(valid())$("orgError").textContent=error.message;
            }finally{
              if(valid())saving=false;
            }
          });
        };
      });
    }
    action(async()=>{
      note("正在核对连读列表…");
      let run;
      try{run=await request("resume");}
      catch(error){if(valid())note(error.message);return;}
      if(!valid())return;
      note();
      edit("上次连读",run?"接着读":"清除记录",fields=>{
        if(!run){
          fields.append(element("p","读物、分组或顺序已变化。请重新选择连读范围，或清除这条记录。"));
          return clear;
        }
        const line=element("strong",run.title,"orgRunTitle");
        const meta=element("p",run.label+" · 第 "+(run.start+1)+" / "+run.total+" 项");
        fields.append(line,meta,element("p","将按上次的顺序继续，从这本书最近保存的位置打开。"));
        if(data.readingLists)fields.append(control("保存为清单",()=>saveNamed({op:"save",revision}),"quiet orgNameRun"));
        fields.append(control("清除记录",clear,"quiet orgForgetRun"));
        return ()=>{
          if(!valid() || busy)return;
          editor.close();
          launch({kind:"books"},{scope:run.scope,label:run.label,start:run.start},run);
        };
      });
    });
  }

  function playback(){
    const turn=generation,account=token,picked=countSelected(),scope=selectionScope();
    const label=groups.get(group)?.name || "所选文件";
    const valid=()=>turn===generation && account===token && dialog.open;
    action(async()=>{
      note("正在核对文件顺序…");
      let plan;
      try{plan=await preview(scope,0);}
      catch(error){if(valid())note(error.message);return;}
      if(!valid())return;
      if(picked!==countSelected() || scope.items.length!==selected.size ||
         !scope.items.every(f=>selected.has(key(f)))){
        note("选择已变化，请重新确认。");return;
      }
      note();
      const title=sequenceTitle(plan.books,plan.music || plan.spoken || plan.videos,picked);
      if(!title){note("请选择书籍、漫画、有声书、歌曲或影片。");return;}
      edit(title,"开始播放",fields=>{
        const order=$("orgOrder").selectedOptions[0].textContent;
        fields.append(element("p",label+" · "+order+" · "+(picked?"已选 "+picked+" 项":"当前全部结果")));
        const type=element("select");
        type.setAttribute("aria-label",plan.books && !plan.music && !plan.spoken && !plan.videos?"连读内容":"播放内容");
        if(plan.videos)type.add(new Option("影视 · "+plan.videos+" 部","videos"));
        if(plan.music)type.add(new Option("音乐 · "+plan.music+" 首","music"));
        if(plan.spoken)type.add(new Option("有声书 · "+plan.spoken+" 章","spoken"));
        const first=element("strong"),hint=element("p");
        if(plan.books)type.add(new Option("书籍与漫画 · "+plan.books+" 项","books"));
        const start=element("input");
        start.type="number";start.inputMode="numeric";start.min=1;
        const line=element("label","从第几项开始","orgStart");
        line.append(start);
        const trigger=control("查找起点",()=>{
          chooseStart(scope,type.value,start.validity.valid?start.valueAsNumber-1:0,plan.startPageSize,trigger,valid,row=>{
            start.value=row.index+1;
            explain(row);
          });
        },"quiet orgFindStart","search");
        const summary=element("div","","orgStartSummary");
        first.setAttribute("role","status");
        summary.append(first,trigger);
        fields.append(type,line,summary,hint);
        const saveList=control("保存为清单",()=>{
          if(!valid() || busy || type.value!=="books" || !start.reportValidity() || $("orgSave").disabled)return;
          cancel();
          saveNamed({op:"create",scope,index:start.valueAsNumber-1});
        },"quiet orgNameRun");
        const appendList=control("加入已有清单",()=>appendBooks(scope,plan.books),"quiet orgAppendRun");
        if(data.readingLists && plan.books){
          const buttons=element("div","","orgRunActions");
          buttons.append(saveList);
          if(data.readingListEditing)buttons.append(appendList);
          fields.append(buttons);
        }
        let timer,request;
        const cancel=()=>{clearTimeout(timer);request?.abort();};
        editor.addEventListener("close",cancel,{once:true});
        function explain(selected){
          cancel();
          const at=start.valueAsNumber-1,kind=type.value;
          const spoken=kind==="spoken",over=spoken && plan.spoken>plan.spokenLimit;
          const save=$("orgSave");
          save.disabled=true;
          $("orgError").textContent="";
          if(!start.validity.valid){
            first.textContent="请输入 1 到 "+start.max+" 的整数";
            return;
          }
          const find=p=>(spoken?p.listenWindow:kind==="books"?p.reading:p.nearby)?.find(r=>r.index===at);
          const showTitle=item=>{
            const name=spoken?[item.album || item.detail,item.title].filter(Boolean).join(" · "):item.title;
            first.textContent="从《"+name+"》开始";
            save.disabled=over;
          };
          const local=selected || find(plan);
          if(local)return showTitle(local);
          first.textContent="正在核对第 "+(at+1)+" 项…";
          const run=request=new AbortController();
          const current=()=>!run.signal.aborted && editor.open && fields.contains(start) && valid();
          timer=setTimeout(async()=>{
            if(!current())return;
            try{
              const item=find(await preview(scope,at,run.signal));
              if(!current())return;
              if(!item)throw Error("找不到这一项，请重新选择。");
              showTitle(item);
            }catch(error){
              if(current()){first.textContent="";$("orgError").textContent=error.message;}
            }
          },180);
        }
        start.oninput=()=>explain();
        type.onchange=()=>{
          cancel();
          const books=type.value==="books",spoken=type.value==="spoken",music=type.value==="music";
          saveList.hidden=appendList.hidden=!books;
          line.hidden=start.disabled=music;
          start.required=!music;
          trigger.hidden=music || plan[type.value]<2;
          $("orgError").textContent="";
          $("orgSave").textContent=spoken?"开始连听":books?"开始连读":"开始播放";
          if(!music){
            start.max=plan[type.value];
            start.value=1;
            explain();
            if(books)hint.textContent="每项接着上次的位置打开。读到末尾再翻一屏，或点列表切换。";
            else if(spoken)hint.textContent=plan.spoken>plan.spokenLimit?"一次最多连听 "+plan.spokenLimit+" 章，请缩小范围。":
                "按当前顺序跨作品连听，分别保存每本书的进度。音乐队列保持不变。";
            else hint.textContent="按列表顺序连播影片，保留每部的观看位置。可在播放器中切换影片或关闭连播。";
            return;
          }
          const tooMany=plan.music>plan.musicLimit;
          first.textContent="从《"+plan.firstSong+"》开始";
          hint.textContent=tooMany?"音乐队列最多 "+plan.musicLimit+" 首，请缩小范围。":
            "将替换当前播放队列，按顺序播放选中的歌曲。歌单和收藏保持不变。";
          $("orgSave").disabled=tooMany;
        };
        type.onchange();
        return ()=>{
          if(busy || !valid() || leavePicker || $("orgSave").disabled)return;
          if(type.value==="books"){
            editor.close();
            launch({kind:"books"},{scope,label,start:start.valueAsNumber-1});
          }else if(type.value==="videos"){
            editor.close();
            launch({kind:"videos"},{scope,label,auto:true,start:start.valueAsNumber-1});
          }else action(async()=>{
            $("orgSave").disabled=true;
            try{
              listening.minimize();
              if(type.value==="spoken")await listening.openSpoken({scope,index:start.valueAsNumber-1},"files");
              else await listening.openQueue({organizer:{scope,queueRevision:plan.queueRevision}},"files");
              if(valid())editor.close();
            }catch(error){
              if(valid())$("orgError").textContent=error.message;
            }finally{if(valid())$("orgSave").disabled=false;}
          });
        };
      });
    });
  }
  const preview=(scope,index,signal)=>api("/me/organizer/playback","POST",{scope,index},signal);
  async function playAt(program,index){
    const point=origin;
    if(!returning("videos") || point.program!==program)return;
    const plan=await preview(program.scope,index);
    if(origin!==point || !returning("videos"))return;
    const current=plan.nearby.find(row=>row.index===index);
    if(!current)throw Error("影片已移出当前列表，请返回我的文件。");
    await openVideo(current,true,true,false,null,{program,plan,current});
    if(origin===point && watching?.id===current.id){
      point.page=Math.floor(current.row/point.pageSize);
      point.focus=current.id;
    }
  }

  async function refreshRoom(){
    const panel=document.body.dataset.panel;
    if(panel==="videos")return showVideos();
    if(panel==="audioBooks")return listening.show();
    if(panel==="collection")return loadCollection();
    // Return from results to a fresh catalog instead of exposing stale matches.
    if(panel==="familyResults"){familySearch.reset();return loadCollection();}
  }
  // A return address lives only for the current reader/player session. It
  // contains the view and filter, never a cached copy of the catalog.
  let origin=null;
  const returning=kind=>origin?.kind===kind && origin.session===token;
  // Persist only a navigation target. A fresh login, the hidden space,
  // batch selections and edits never participate in automatic recovery.
  const tabKey="family.filePlace.v1";
  const stamp=()=>sha256("family-file-place-v1:"+token);
  let channel=null,asked=false,interacted=false,scrollTimer;
  const engaged=()=>{interacted=true;};
  for(const event of ["pointerdown","keydown"])window.addEventListener(event,engaged,{once:true,capture:true});
  function place(){
    if(!dialog.open || pending || !user || !token || !data || space==="hidden" ||
      groups.get(group)?.hidden || typeof sha256!=="function")return "";
    const top=scroll.getBoundingClientRect().top;
    const detail=editor.open && inspected?.place.isConnected ? inspected.file : null;
    const index=detail?visible.indexOf(detail):visible.findIndex((_,i)=>
      items.children[i].getBoundingClientRect().bottom>top+4);
    const row=index>=0?items.children[index]:null;
    return JSON.stringify({
      stamp:stamp(),owner:data.owner,space,group,page,scroll:Math.round(scroll.scrollTop),
      filter:$("orgKind").value,order:$("orgOrder").value,query:$("orgQuery").value.trim(),
      find:$("orgFind").value,anchor:row?ref(visible[index]):null,
      offset:row?Math.round(row.getBoundingClientRect().top-top):0,details:!!detail
    });
  }
  function rememberPlace(){
    clearTimeout(scrollTimer);
    if(!channel || dialog.open && pending)return;
    try{channel.postMessage(place());}catch{}
  }
  scroll.addEventListener("scroll",()=>{
    if(!channel || pending)return;
    clearTimeout(scrollTimer);
    scrollTimer=setTimeout(rememberPlace,120);
  },{passive:true});
  document.addEventListener("visibilitychange",()=>{if(document.hidden)rememberPlace();});
  window.addEventListener("pagehide",event=>{
    if(channel || event.persisted)return;
    try{
      const value=place();
      if(value)sessionStorage.setItem(tabKey,value);
      else sessionStorage.removeItem(tabKey);
    }catch{}
  });
  function canResume(){
    return !!initialShelfSession && initialShelfSession===token && user && !interacted &&
      !dialog.open && !document.querySelector("dialog[open]") && document.body.dataset.panel==="collection";
  }
  async function reopen(raw){
    if(!raw || raw.length>4096 || !canResume())return;
    try{
      const p=JSON.parse(raw);
      if(p?.stamp!==stamp() || !["all","tag","folder"].includes(p.space) ||
         typeof p.query!=="string" || typeof p.find!=="string" || p.find.length>60 ||
         !Number.isFinite(p.scroll) || !Number.isFinite(p.offset))return;
      const view={space:p.space,group:p.group,page:p.page,kind:p.filter,order:p.order,q:p.query,positions:true};
      const current=token;
      const next=await api("/me/organizer/restore","POST",{owner:p.owner,view,anchor:p.anchor});
      if(!canResume() || token!==current || next.owner!==p.owner)return;
      const currentGroup=next.groups.find(g=>g.id===p.group && g.category===p.space);
      if(currentGroup?.hidden)return;
      const sameFolder=p.group==null || !!currentGroup;
      const target=sameFolder && p.anchor && next.files.find(f=>f.kind===p.anchor.kind && f.id===p.anchor.id);
      const moved=!sameFolder || p.anchor && !target;
      $("orgFind").value=p.find;
      show({space:p.space,group:p.group,page:next.page,filter:p.filter,order:p.order,query:p.query,
        scroll:moved?0:p.scroll,offset:p.offset,focus:target?.id,kind:target?.kind,
        details:!!target && p.details===true,loaded:next},
        moved?"上次的文件或分组已不可见，已载入当前列表。":"");
    }catch{
      // The home shelf is already loaded. A stale task must not block it.
    }
  }
  function resumePlace(){
    if(!canResume() || typeof sha256!=="function")return;
    if(channel && !asked){
      asked=true;
      channel.postMessage("resume:"+stamp());
    }
    try{
      const saved=sessionStorage.getItem(tabKey);
      sessionStorage.removeItem(tabKey);
      if(saved && performance.getEntriesByType("navigation")[0]?.type==="reload")reopen(saved);
    }catch{}
  }
  window.addEventListener("message",e=>{
    if(channel || e.source || e.data!=="family-files-place-v1" || !e.ports[0])return;
    channel=e.ports[0];
    channel.onmessage=event=>{if(asked)reopen(event.data);};
    if(dialog.open)rememberPlace();else resumePlace();
  });
  window.fileOrganizer={
    returning,playAt,playerChanged,wakePositions,resumePlace,
    readingList:()=>returning("books") && origin.program ? origin : null,
    forget(){origin=null;},
    async back(){
      const point=origin;
      origin=null;
      // Reading or playback may have advanced, so refresh the underlying home.
      await loadCollection();
      if(point?.session===token && user)show(point);
    }
  };
  function launch(f,program=null,restored=null){
    if(f.omitted){note("请先取消单独隐藏或恢复相应标签。");return;}
    if(busy || pending)return;
    if(f.kind==="music" || f.kind==="audiobooks"){
      // Both the HTML player and the native Android activity can return to the
      // current dialog. Keep its selection and scroll position while listening.
      action(async()=>{
        try{
          listening.minimize();
          await listening.openSearch({...f,type:f.kind==="music"?"track":"chapter"},"files");
        }catch(e){note(e.message);}
      });
      return;
    }
    const point={kind:f.kind,session:token,space,group,page,program,pageSize:data.pageSize,
      filter:$("orgKind").value,order:$("orgOrder").value,query:$("orgQuery").value,scroll:$("orgScroll").scrollTop};
    if(program && f.kind==="books"){
      point.runRevision=program.named?.revision ?? data.readingRun?.revision;
      if(restored){
        const v=program.scope.view;
        Object.assign(point,{space:v.space,group:v.group,filter:v.kind,order:v.order,query:v.q,
          page:Math.floor(restored.row/data.pageSize),scroll:0});
      }
    }
    readingFile=true;
    dialog.close();
    action(async()=>{
      await bookNavigator.finish();
      await leaveVideo();
      if(dirty || document.body.dataset.panel!=="collection"){
        await loadCollection("shelf");
      }
      if(point.session!==token || !user)return;
      origin=point;
      try{
        if(program){
          if(f.kind==="books")return await readingList.visit(program.start);
          await playAt(program,program.start);
          if(origin===point && !watching){origin=null;show(point,"已取消准备影片。");}
          return;
        }
        if(f.kind==="videos")return await openVideo(f,false,false,false);
        // The home snapshot intentionally omits older, unshelved titles.
        const cached=library.find(b=>b.id===f.id);
        const book=cached && cached.title===f.title && cached.format===f.format
          ? cached : await visibleBook(f.id);
        if(point.session!==token || !user)return;
        if(!book)throw Error("文件已移出或隐藏，请刷新。");
        await openBook(book);
      }catch(e){
        origin=null;
        if(point.session===token && user && document.body.dataset.panel==="collection")
          show(point,e.message);
        else throw e;
      }
    });
  }
  function show(point,message=""){
    generation++;
    pending=saving=readingFile=dirty=false;
    space=point?.space || "all";group=point?.group ?? null;page=point?.page || 0;
    $("orgKind").value=point?.filter || "";
    $("orgOrder").value=point?.order || "series";
    $("orgQuery").value=point?.query || "";
    $("orgQuick").hidden=$("orgDirectory").hidden=true;
    $("orgTools").hidden=$("orgStrip").hidden=true;
    dialog.showModal();
    update(null,null,{restore:point,message});
  }
  $("openOrganizer").onclick=()=>{
    if(!user || dialog.open || busy)return;
    origin=null;
    show();
  };
  dialog.oncancel=editor.oncancel=e=>{
    if(leavePicker){e.preventDefault();leavePicker();}
    else if(saving)e.preventDefault();
  };
  editor.onclose=()=>{
    if(editor.open)return;
    inspected=null;
    leavePicker?.();
    planPositions();
    rememberPlace();
  };
  $("orgCancel").onclick=()=>{if(leavePicker)leavePicker();else if(!pending)editor.close();};
  $("orgClose").onclick=()=>{if(!saving)dialog.close();};
  document.addEventListener("visibilitychange",()=>{
    if(!dialog.open || editor.open || group || !categories[space] || pending)return;
    if(document.hidden){
      groupThumbs.clear();
      for(const art of items.querySelectorAll(".orgGroupArt"))art.replaceChildren();
    }else update(null,null,{preserve:true,refresh:true});
  });
  $("orgRefresh").onclick=()=>{
    if(!pending)update(null,()=>{dirty=true;},{preserve:true,refresh:true});
  };
  dialog.onclose=()=>{
    rememberPlace();
    stopPositions();
    inspected=null;
    generation++;pending=saving=false;
    $("orgFields").inert=false;
    clearTimeout(timer);read?.abort();
    $("orgOrder").disabled=$("orgQuery").disabled=$("orgKind").disabled=false;
    items.inert=$("orgPages").inert=$("orgBatch").inert=false;
    dialog.removeAttribute("aria-busy");
    clearArt();clearSelection();visible=[];groups=data=null;
    for(const id of ["orgGroup","orgItems","orgPages","orgBatch","orgFields"])$(id).replaceChildren();
    $("orgBatch").hidden=true;
    $("orgFind").value=$("orgQuery").value="";
    scroll.scrollTop=0;
    topLink();
    if(dirty && !readingFile && user && token)action(refreshRoom);
  };
  for(const b of $("orgTabs").children)b.onclick=()=>changeSpace(b.dataset.space);
  for(const b of $("orgViews").children)b.onclick=()=>{
    if(!pending && data && b.dataset.layout!==data.layout)update({op:"layout",layout:b.dataset.layout});
  };
  function filter(delay){
    if(saving)return;
    page=0;clearSelection();
    update(null,null,{top:true,delay});
  }
  $("orgOrder").onchange=$("orgKind").onchange=()=>filter(0);
  $("orgQuery").oninput=e=>{if(!e.isComposing)filter(170);};
  $("orgQuery").oncompositionend=()=>filter(170);
  $("orgAll").onclick=()=>{
    if(pending || !data?.snapshot)return;
    const cancel=snapshot && !selected.size;
    clearSelection();
    if(!cancel)snapshot=data.snapshot;
    note();
    render();
  };
  resumePlace();
  $("orgSelect").onclick=()=>{
    if(pending)return;
    choose(visible,!visible.every(checked));
    render();
  };
})();
