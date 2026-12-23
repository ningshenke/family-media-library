"use strict";

// A number is a position, not a file identity. Match against the last
// visible directory and never substitute a new occupant or another edition.
function issueBatchMatch(guide,requested,items,local){
  const original=new Map(),current=new Map();
  const version=sha256(items.map(x=>(x.series.number??"")+":"+x.id+"\n").join(""));
  if(!guide.bindings && version!==guide.version)throw Error("目录已变化，请先同步再选择。");
  guide.numbers.forEach((n,index)=>{
    if(!requested.has(n))return;
    if(!original.has(n))original.set(n,new Set());
    original.get(n).add(guide.bindings?.[index] ?? index);
  });
  for(const item of items){
    const n=item.series.number;
    if(!requested.has(n))continue;
    if(!current.has(n))current.set(n,[]);
    current.get(n).push(item);
  }
  const rows=[];
  let changed=0,downloaded=0;
  for(const [number,keys] of original){
    const copies=current.get(number) || [];
    if(copies.some(c=>local.has(c.id))){downloaded++;continue;}
    const options=copies.filter(c=>c.pages>0 && (c.format==="pdf" || comicFormat(c.format)) &&
      keys.has(guide.bindings?sha256(guide.key+":"+c.id):c.series.order));
    if(!options.length){changed++;continue;}
    rows.push({number,options,manual:keys.size!==1 || copies.length!==1});
  }
  return {rows,changed,downloaded};
}

function issueBatchSpace(files,{available,allowance}){
  let bytes=0,unknown=0;
  for(const file of files){
    if(!Number.isSafeInteger(file.bytes) || file.bytes<0)unknown++;
    else bytes+=file.bytes;
  }
  const low=(allowance!=null && bytes>allowance) || (available!=null && bytes>available);
  const info=[];
  if(bytes || !unknown)info.push("原件约 "+size(bytes));
  if(unknown)info.push(unknown+" 话大小未知");
  if(available!=null)info.push("可用约 "+size(available));
  if(allowance!=null)info.push("额度剩余 "+size(allowance));
  if(low)info.push("可能不足，建议减少选择");
  return {text:info.join(" · "),low};
}

// Keep only issue numbers and opaque identities. The current visible
// directory supplies every label when a member returns to this device.
function issueSelection(guide,items,draft){
  const visible=new Set(items.map(b=>b.series.number));
  const fingerprints=new Map();
  guide.numbers.forEach((number,i)=>{
    if(!visible.has(number))return;
    if(!guide.bindings)fingerprints.set(number,guide.version);
    else{
      const prev=fingerprints.get(number);
      // Fixed length bindings; compare the entire set for a duplicate issue.
      fingerprints.set(number,(prev || "")+guide.bindings[i]);
    }
  });
  const selected=new Set(),versions=new Map();
  let removed=0;
  for(const [number,identity,pick] of draft?.rows || []){
    if(!visible.has(number) || fingerprints.get(number)!==identity){removed++;continue;}
    selected.add(number);
    if(pick!==false)versions.set(number,pick);
  }
  const anchor=selected.has(draft?.anchor)?draft.anchor:selected.values().next().value;
  function snapshot(choices,anchor){
    const rows=[];
    for(const n of selected){
      const id=choices.get(n);
      const pick=id===undefined?(versions.has(n)?versions.get(n):false):id?sha256(guide.key+":"+id):id;
      rows.push([n,fingerprints.get(n),pick]);
    }
    return {rows,anchor};
  }
  return {selected,versions,removed,anchor,snapshot};
}

function issueBatch({panel,here,guide,items,missed,grid,back,close,draft,changedDraft}){
  const account=here.owner,key=guide.key;
  const root=node("div",null,"issueBatchBody");
  panel.classList.add("issueBatch");
  panel.append(root);
  const state=issueSelection(guide,items,draft);
  const {selected,versions}=state,choices=new Map();
  const live=()=>root.isConnected && panel.open && owner===account && sameLogin();
  const info=node("p",null,"batchFeedback");
  info.setAttribute("role","status");
  const header=panel.querySelector(".seriesHead");
  const title=header.querySelector("h2");
  const count=node("strong",null,"batchCount");
  header.lastElementChild.before(count);
  let anchor=state.anchor;
  const scope=missed?"漏读":"未下载",source=missed?"missed":"missing";
  const bar=node("div",null,"batchDraft");
  const status=node("span");
  status.setAttribute("role","status");
  const clear=button("清空选择",()=>{
    selected.clear();versions.clear();choices.clear();anchor=undefined;
    selectIssues();
    return persist();
  });
  bar.append(status,clear);
  let saving=Promise.resolve(),seq=0;
  const stamp=()=>draft?.stamp;
  function report(message){
    status.textContent=message;
    clear.hidden=!selected.size && !draft;
  }
  function persist(){
    const value=state.snapshot(choices,anchor);
    const edit=++seq;
    report("正在保存…");
    saving=saving.then(async()=>{
      draft=await seriesQueue.saveDraft(account,key,source,stamp(),value);
      if(account===owner && sameLogin())changedDraft(key,source,!!draft);
      if(edit===seq)report(draft?"已存本机 · 保留 30 天":"选择已清空");
    }).catch(e=>{
      if(edit===seq)report(e.name==="QuotaExceededError"?"本机空间不足，选择未保存":e.message || "选择未保存");
    });
    return saving;
  }

  function selectIssues(){
    title.textContent="补下载 · "+scope;
    const tools=node("div",null,"batchRange");
    const input=label=>{
      const el=node("input");
      el.type="text";el.inputMode="numeric";el.autocomplete="off";
      el.placeholder=label;el.setAttribute("aria-label",label);el.maxLength=12;
      return el;
    };
    const first=input("起始话"),last=input("结束话");
    const chooseRange=button("选范围",()=>{
      const start=comicIssueNumber(first.value),end=comicIssueNumber(last.value);
      if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end<start){
        info.textContent="请按从小到大的顺序填写话号。";return;
      }
      const hits=items.filter(b=>b.series.number>=start && b.series.number<=end);
      if(!hits.length){info.textContent="这个范围没有可补下载的分话。";return;}
      for(const b of hits)selected.add(b.series.number);
      anchor=hits[0].series.number;
      showGroup(hits[0].id);
      update();
      info.textContent="范围内可补 "+hits.length+" 话，已加入选择。";
      return persist();
    });
    const all=button("全选",()=>{
      if(selected.size===items.length){
        selected.clear();versions.clear();choices.clear();anchor=undefined;
      }else for(const b of items)selected.add(b.series.number);
      update();
      return persist();
    });
    tools.append(first,node("span","至"),last,chooseRange,all);
    const go=button("核对所选",()=>review());
    go.className="primary";
    const footer=node("div",null,"batchFooter");
    footer.append(button("返回选话",back),go);
    function mark(el,n){
      const on=selected.has(n);
      el.setAttribute("aria-pressed",String(on));
      el.querySelector("small").textContent=on?"✓ 已选":el.dataset.note;
    }
    function update(){
      for(const el of section.querySelectorAll("[data-number]"))mark(el,Number(el.dataset.number));
      count.textContent="已选 "+selected.size+" / "+items.length;
      go.disabled=!selected.size;
      all.textContent=selected.size===items.length?"清空":"全选";
      info.textContent=selected.size?"可跨段选择，联网核对大小和版本。":"只列"+scope+"且本机没有的分话。";
    }
    const {section,showGroup}=grid(items,b=>{
      const n=b.series.number;
      const tile=button(b.series.label,()=>{
        if(!selected.delete(n))selected.add(n);
        else {choices.delete(n);versions.delete(n);}
        anchor=n;
        update();
        return persist();
      });
      tile.dataset.number=n;
      tile.dataset.note=b.copies>1?"多份":b.flag==="f"?"已读":b.flag==="n"?"未读":"在读";
      tile.append(node("small"));
      mark(tile,n);
      if(n===anchor)tile.dataset.anchor="";
      return tile;
    },items.find(b=>b.series.number===anchor)?.id);
    root.replaceChildren(tools,section,info,bar,footer);
    update();
  }

  async function fetchSelection(){
    if(!navigator.onLine)throw Error("联网后再核对，已保留选择。");
    const identity=await identify();
    if(identity.owner!==account || !live())return;
    const [catalog,books,batch,space]=await Promise.all([
      call("/comic-series?offline=1"),list("books",account),seriesQueue.current(account),
      downloadBudget.previewSpace(account)
    ]);
    if(!live())return;
    if(batch)throw Error("已有漫画下载任务，请先继续或结束队列。");
    const view=localGroups.view();
    const group=offlineSeries.groups(catalog).find(g=>g.items[0]?.series.key===key);
    if(view.choice || !view.issueGuides.has(key) || !group ||
       !books.some(b=>b.id===here.id && b.gen===here.gen) || !group.items.some(b=>b.id===here.id))
      throw Error("合集或下载已变化，请同步后重新打开。");
    return {...issueBatchMatch(guide,selected,group.items,new Set(books.map(b=>b.id))),space};
  }

  // Retain explicit choices, including a deliberate skip, across a failed
  // request. Any new version must be reviewed again before joining the queue.
  async function review(previous){
    if(!live())return;
    const controls=root.querySelectorAll("input,select");
    for(const el of controls)el.disabled=true;
    info.textContent="正在核对目录和空间…";
    try{
      await saving;
      if(!live())return;
      const result=await fetchSelection();
      if(!result || !live())return;
      const {rows,changed,downloaded,space}=result;
      for(const {number,options,manual} of rows){
        if(!choices.has(number) && versions.has(number)){
          const hash=versions.get(number);
          const file=hash && options.find(c=>sha256(key+":"+c.id)===hash);
          choices.set(number,hash===null?null:file?.id || "");
        }
        const pick=choices.get(number);
        if(pick===null || options.some(c=>c.id===pick))continue;
        if(pick!==undefined || manual)choices.set(number,"");
        else choices.set(number,options[0].id);
      }
      const files=()=>rows.map(r=>r.options.find(c=>c.id===choices.get(r.number))).filter(Boolean);
      const unresolved=()=>rows.filter(r=>choices.get(r.number)==="");
      const ready=files();
      if(previous && !unresolved().length && ready.length && previous.length===ready.length &&
         ready.every((c,i)=>c.id===previous[i].id && c.series.number===previous[i].series.number &&
          c.format===previous[i].format && c.pages===previous[i].pages && c.bytes===previous[i].bytes)){
        if(!live())return;
        await seriesQueue.start(null,ready,{key,scope:source,stamp:stamp()});
        if(owner===account && sameLogin())changedDraft(key,source,false);
        if(live()){close();await shelf();}
        return;
      }
      title.textContent="确认补下载";
      const note=node("p",null,"batchNotice");
      const notices=[];
      if(previous)notices.push("目录有变化，请重新确认");
      if(changed)notices.push(changed+" 话已变化或不可用，已排除");
      if(downloaded)notices.push(downloaded+" 话本机已有");
      note.textContent=notices.join(" · ") || "按话序下载，实际占用以保存的文件为准。";
      const listBox=node("div",null,"batchVersions");
      const footer=node("div",null,"batchFooter");
      const returnButton=button("调整选择",selectIssues);
      const start=button("确认下载",()=>review(files()));
      start.className="primary";
      const next=button("待选版本",()=>render(unresolved()[0]?.number));
      footer.append(returnButton,next,start);
      const text=c=>(c.format==="comic-dir"?"图片":c.format.toUpperCase())+" · "+c.pages+" 页"+
        (c.bytes!=null?" · "+size(c.bytes):"");
      function update(){
        const picked=files(),waiting=unresolved().length;
        count.textContent="共 "+picked.length+" 话";
        const estimate=issueBatchSpace(picked,space);
        info.textContent=estimate.text;
        info.classList.toggle("error",estimate.low);
        next.hidden=!waiting;
        next.textContent="待选 "+waiting+" 话";
        start.disabled=!picked.length || !!waiting;
      }
      function render(focus){
        const startIndex=Math.max(0,rows.findIndex(r=>r.number===focus));
        const offset=Math.floor(startIndex/24)*24;
        const content=node("div",null,"batchPage");
        for(const r of rows.slice(offset,offset+24)){
          const label=node("label");
          const select=node("select");
          select.setAttribute("aria-label","第 "+r.number+" 话的版本");
          if(r.manual || choices.get(r.number)==="")select.add(new Option("请选择版本",""));
          for(const [i,c] of r.options.entries())select.add(new Option(
            (r.options.length>1?(i+1)+" · ":"")+text(c),c.id));
          select.add(new Option("跳过本话","skip"));
          select.value=choices.get(r.number) ?? "skip";
          select.onchange=()=>{
            choices.set(r.number,select.value==="skip"?null:select.value);
            anchor=r.number;
            update();
            persist();
          };
          label.append(node("span","第 "+r.number+" 话"),select);
          content.append(label);
        }
        listBox.replaceChildren(content);
        if(rows.length>24){
          const nav=node("div",null,"batchPager");
          const prev=button("上一组",()=>render(rows[offset-24].number));
          const more=button("下一组",()=>render(rows[offset+24].number));
          prev.disabled=!offset;more.disabled=offset+24>=rows.length;
          nav.append(prev,node("span",1+offset/24+" / "+Math.ceil(rows.length/24)),more);
          listBox.prepend(nav);
        }
        if(focus!=null)requestAnimationFrame(()=>{
          const control=content.children[startIndex-offset]?.querySelector("select");
          if(control?.isConnected){control.focus({preventScroll:true});control.scrollIntoView({block:"nearest"});}
        });
      }
      root.replaceChildren(note,listBox,info,bar,footer);
      render(unresolved()[0]?.number);update();
    }catch(e){
      if(live())info.textContent=temporaryConnectionError(e)?"联网后再核对，已保留选择。":e.message;
    }finally{
      for(const el of controls)el.disabled=false;
    }
  }
  selectIssues();
  if(draft){
    const until=new Date(draft.updated+30*86400000);
    report("已恢复 "+selected.size+" 话 · "+(until.getMonth()+1)+" 月 "+until.getDate()+" 日到期");
    if(state.removed)info.textContent=state.removed+" 话已变化或不在此范围，已略过。";
  }else report("勾选后自动保存到本机 30 天");
  panel.showModal();
}
