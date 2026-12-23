"use strict";

// A local draft belongs only to this modal and one destination. Hand-picked
// IDs survive searches. "All results" pins a single server-side query instead.
function pickGroupFiles({group,owner,revision,edit,control,ref,key,kinds,manual,update}){
  const editor=$("orgEdit"),save=$("orgSave"),error=$("orgError");
  const picks=new Map();
  let page,all,request,timer,review=false,loading=false;
  const scope=()=>({kind:kind.value,q:query.value.trim()});
  const count=()=>all?all.total-picks.size:picks.size;
  const selected=f=>all?!picks.has(key(f)):picks.has(key(f));
  const query=element("input");
  query.type="search";query.maxLength=200;query.autocomplete="off";
  query.placeholder="搜索文件、作者或分组";
  query.setAttribute("aria-label","查找要添加的文件");
  const kind=element("select");
  kind.setAttribute("aria-label","可选文件类型");
  kind.add(new Option("全部类型",""));
  for(const [value,label] of Object.entries(kinds)){
    if(!manual || ["books","comics"].includes(value))kind.add(new Option(label,value));
  }
  const panel=element("div","","orgIntake");
  const head=element("div","","intakeHead");
  const title=element("strong",(manual?"漫画合集":group.category==="tag"?"标签":"虚拟文件夹")+" · "+group.name);
  const hint=element("p",group.hidden?"这是隐藏标签，加入的文件会从你的首页、浏览和搜索中隐藏。":
    manual?"只列出可加入的本地 PDF、CBZ 和图片目录，按选择顺序追加话号。":"只列出还未加入的可见文件，切换筛选保留勾选。");
  if(group.hidden)hint.className="orgCaution";
  const normalHint=hint.textContent;
  head.append(title,hint);
  const filters=element("div","","intakeFilters");
  filters.append(query,kind);
  const tools=element("div","","intakeTools"),status=element("span");
  status.setAttribute("role","status");
  const rows=element("div","","intakeRows");
  const pager=element("div","","intakePages");
  const prev=control("上一页",()=>load(page.page-1));
  const range=element("span"),next=control("下一页",()=>load(page.page+1));
  pager.append(prev,range,next);
  const pickPage=control("选本页",()=>choose(page.files,!page.files.every(selected)));
  const pickAll=control("全选结果",()=>{
    if(!all && picks.size)return;
    all=all?null:page;
    picks.clear();error.textContent="";
    redraw();
  });
  const clear=control("清空",()=>{
    all=null;picks.clear();error.textContent="";
    redraw();
  });
  tools.append(status,pickPage,pickAll,clear);
  const summary=element("div","","intakeReview");
  const revise=control("返回继续选择",()=>show(false));
  summary.append(revise,element("p",""));
  panel.append(head,filters,tools,summary,rows,pager);

  function details(f){
    const type=f.comic || ["cbz","comic-dir"].includes(f.format)?"comics":f.kind;
    const label=element("span");
    label.append(element("strong",f.title),element("small",
      [...new Set([kinds[type],f.comic || f.work,f.subtitle].filter(Boolean))].join(" · ")));
    return label;
  }
  function choose(files,value){
    const insert=all?!value:value;
    if(insert && picks.size+files.filter(f=>!picks.has(key(f))).length>200){
      error.textContent=all?"最多排除 200 项。":"手动最多选择 200 项。可先清空选择，再按筛选结果全选。";
    }else{
      for(const f of files)if(insert)picks.set(key(f),f);else picks.delete(key(f));
      if(!count()){all=null;picks.clear();}
      error.textContent="";
    }
    sync();
  }
  function sync(){
    const n=count();
    save.disabled=loading || !n;
    save.textContent=review?(group.hidden?"加入并隐藏":"确认添加")+" "+n+" 项":n?"核对 "+n+" 项":"核对所选";
    if(review)return;
    query.disabled=kind.disabled=!!all;
    status.textContent=loading?"查找中…":page?"可选 "+page.total+" 项":"";
    pickPage.disabled=!page?.files.length || loading;
    pickPage.textContent=page?.files.length && page.files.every(selected)?"取消本页":"选本页";
    pickAll.textContent=all?"取消全选":"全选结果";
    pickAll.hidden=!all && (!page || page.total<=page.pageSize || !!n);
    clear.hidden=!!all || !n;
    for(const [i,box] of [...rows.querySelectorAll("input")].entries())
      box.checked=selected(page.files[i]);
  }
  function redraw(){
    rows.replaceChildren();
    if(page){
      for(const f of page.files){
        const line=element("label"),box=element("input");
        box.type="checkbox";
        box.onchange=()=>choose([f],box.checked);
        line.append(box,details(f));
        rows.append(line);
      }
      if(!page.files.length)rows.append(element("p",query.value || kind.value?
        "没有匹配的文件，换个筛选条件试试。":"暂时没有可添加的文件。","orgNone"));
    }
    pager.hidden=!page || page.total<=page.pageSize;
    if(!pager.hidden){
      const pages=Math.ceil(page.total/page.pageSize);
      range.textContent=(page.page+1)+" / "+pages;
      prev.disabled=page.page===0;
      next.disabled=page.page+1===pages;
    }
    rows.scrollTop=0;
    sync();
  }
  function show(check){
    review=check;
    filters.hidden=tools.hidden=check;
    hint.textContent=check && !group.hidden?(manual?"新分话按"+(all?"系列":"勾选")+"顺序追加到合集末尾。":
      "保留文件原位置、进度和其他分组。"):normalHint;
    summary.hidden=!check;
    error.textContent="";
    $("orgEditTitle").textContent=check?"核对所选":"添加文件";
    if(!check){redraw();save.focus();return;}
    pager.hidden=true;
    const info=summary.lastChild;
    rows.replaceChildren();
    if(all){
      const selectedScope=[kinds[kind.value] || "全部类型",query.value.trim()?"搜索「"+query.value.trim()+"」":null];
      info.textContent=selectedScope.filter(Boolean).join(" · ")+"，共 "+all.total+" 项，排除 "+picks.size+" 项。"+
        (manual?"按系列顺序追加。":"");
      rows.append(element("strong",picks.size?"以下文件不会加入":"将加入全部匹配结果，包含未翻到的页面。"));
    }else info.textContent="共 "+picks.size+" 项，包含之前筛选时勾选的文件。";
    for(const f of picks.values())rows.append(details(f));
    rows.scrollTop=0;
    sync();
    revise.focus();
  }

  function load(at,delay=0){
    clearTimeout(timer);request?.abort();
    const controller=new AbortController();
    const {signal}=controller;
    request=controller;
    loading=true;
    page=null;error.textContent="";
    redraw();
    timer=setTimeout(async()=>{
      try{
        const result=await api("/me/organizer/candidates","POST",
          {owner,revision,group:group.id,filter:scope(),page:at},signal);
        if(signal.aborted || !editor.open || !panel.isConnected)return;
        if(all && all.snapshot!==result.snapshot){
          all=null;picks.clear();
          error.textContent="结果已改变，全选已取消，请重新核对。";
        }
        if(result.page && !result.files.length){load(0);return;}
        page=result;
        loading=false;redraw();
      }catch(e){
        if(signal.aborted || !editor.open || !panel.isConnected)return;
        status.textContent="载入失败";
        error.textContent=e.message;
        rows.append(control("重试",()=>load(at)));
      }
    },delay);
  }
  query.onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing){e.preventDefault();query.blur();}
  };
  query.oninput=e=>{if(!e.isComposing)load(0,180);};
  query.oncompositionend=()=>load(0,180);
  kind.onchange=()=>load(0);
  const back=e=>{
    if(review && !$("orgFields").inert){e.preventDefault();show(false);}
  };
  editor.addEventListener("cancel",back);
  editor.addEventListener("close",()=>{
    clearTimeout(timer);request?.abort();
    editor.removeEventListener("cancel",back);
  },{once:true});
  edit("添加文件","核对所选",fields=>{
    fields.append(panel);
    summary.hidden=true;
    load(0);
    return ()=>{
      if(loading || !count())return;
      if(!review){show(true);return;}
      const refs=[...picks.values()].map(ref);
      const files=all?{snapshot:all.snapshot,except:refs}:refs;
      update({op:"intake",group:group.id,filter:scope(),files},null,{
        top:true,message:"已添加 "+count()+" 项到「"+group.name+"」。"+(group.hidden?"请在隐藏区查看。":"")
      });
    };
  });
}
