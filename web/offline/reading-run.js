"use strict";

// Share the text navigator's explicit-turn interface with the online reader.
// The server supplies order and page counts only. Titles always come from
// visible, completed downloads on this device.
const readingList=(()=>{
  const path="/me/organizer/reading";
  const key=account=>"offlineReadingRun:"+account;
  const names=account=>"offlineNamedRuns:"+account;
  const recent=account=>readerDeviceSession.readPreference(key(account));
  const saved=async account=>(await readerDeviceSession.readPreference(names(account))) || {rows:[]};
  const load=async(account,id)=>id?(await saved(account)).rows.find(row=>row.id===id):recent(account);
  async function shelfState(account){
    const [last,sets]=await Promise.all([recent(account),saved(account)]);
    const rows=last?.list || last?.replaced ? [last,...sets.rows] : sets.rows;
    const row=rows.find(r=>r.id===sets.selected) || rows[0];
    return {row,rows};
  }
  const live=account=>account && owner===account && sameLogin();
  let active=null,modal=null;
  const same=(a,b)=>a && b && a.items.length===b.items.length &&
    a.items.every(([id,pages],i)=>b.items[i][0]===id && b.items[i][1]===pages);
  function verify(account,row,prior){
    if(!live(account) || row?.stamp!==prior?.stamp)
      throw Error("本机连读记录已变化，请重新打开。");
  }
  async function change(account,prior,edit){
    const update=row=>{
      verify(account,row,prior);
      return {...edit(row),owner:account,id:row?.id,name:row?.name,stamp:uid()};
    };
    if(!prior?.id)return readerDeviceSession.updatePreference(key(account),update);
    const next=await readerDeviceSession.updatePreference(names(account),data=>{
      const rows=data?.rows.slice() || [],i=rows.findIndex(row=>row.id===prior.id);
      rows[i]=update(rows[i]);
      return {...data,rows,stamp:uid()};
    });
    return next.rows.find(row=>row.id===prior.id);
  }
  function downloaded(books,groups){
    const copies=new Map(books.map(b=>[b.id,b]));
    return ([id,pages])=>{
      const book=copies.get(id);
      if(!book)return {reason:"未下载",missing:true};
      const entry=groups.entry(book);
      if(!entry || entry.hidden || entry.available===false)return {reason:"暂不可用"};
      if(book.plan.count!==pages)return {reason:"仅下载部分",missing:true};
      return {book};
    };
  }
  // Compare each list only with its own revision. A new name or another
  // list's position never redirects a queued write to the latest run.
  async function merge(account,prior,remote){
    const local=prior?.list;
    if(!same(local,remote.list)){
      if(!local && !remote.list && !remote.id)return prior;
      if(!local && !remote.list && prior?.revision===remote.revision)return prior;
      if(local)close();
      if(remote.id && prior?.dirty && remote.list){
        const book=local.items[local.start][0];
        const start=remote.list.items.findIndex(([id])=>id===book);
        if(start===remote.list.start)return {...remote,cursor:uid()};
        if(start>=0){
          return {...remote,revision:prior.revision,cursor:uid(),dirty:true,
            list:{...remote.list,start},peer:{revision:remote.revision,start:remote.list.start}};
        }
      }
      return {...remote,cursor:uid(),replaced:!!prior?.dirty};
    }
    if(!prior.dirty || local.start===remote.list.start){
      if(!prior.dirty && prior.revision===remote.revision)return prior;
      if(local.start!==remote.list.start)close();
      return {...remote,cursor:local.start===remote.list.start?prior.cursor:uid()};
    }
    if(prior.revision!==remote.revision){
      if(prior.peer?.revision===remote.revision)return prior;
      return {...prior,name:remote.name,peer:{revision:remote.revision,start:remote.list.start}};
    }
    const index=local.start,book=local.items[index][0];
    const groups=copyGroups.view(await copyGroups.read(account));
    const entry=groups.entry({id:book});
    if(!live(account) || !entry || entry.hidden || entry.available===false)return prior;
    const change={op:"advance",index,book},revision=prior.revision;
    let result;
    try{
      result=remote.id?await call(path+"/lists","POST",{owner:account,change:{...change,id:remote.id,revision}}):
        await call(path,"POST",{owner:account,revision,change});
    }catch(e){
      if(e.status===409)reconnect.request();
      throw e;
    }
    return {...remote,list:local,cursor:prior.cursor,revision:result.revision};
  }
  async function syncNamed(account){
    const before=await saved(account);
    if(!live(account))return;
    let data;
    try{data=await call(path+"/lists?copies=true");}
    catch(e){if(e.status===404 || e.status===405)return;throw e;}
    if(!live(account) || data.owner!==account || !Array.isArray(data.lists))return;
    const old=new Map(before.rows.map(row=>[row.id,row]));
    const rows=[];
    let changed=before.rows.length!==data.lists.length;
    for(const remote of data.lists){
      if(!live(account))return;
      const prior=old.get(remote.id);
      const next=await merge(account,prior,{...remote,owner:account});
      if(next!==prior)changed=true;
      rows.push(next===prior?prior:{...next,stamp:uid()});
      old.delete(remote.id);
    }
    if(!changed || !live(account))return;
    if(old.size)close();
    await readerDeviceSession.updatePreference(names(account),current=>{
      verify(account,current,before);
      return {rows,selected:current?.selected,stamp:uid()};
    });
  }
  async function sync(account){
    const prior=await recent(account);
    if(!live(account))return;
    let remote;
    try{remote=await call(path);}
    catch(e){if(e.status===404 || e.status===405)return prior;throw e;}
    if(!live(account) || remote.owner!==account)return;
    const next=await merge(account,prior,remote);
    if(next!==prior)await change(account,prior,()=>next);
    await syncNamed(account);
    const {rows}=await shelfState(account);
    return {dirty:rows.some(r=>r.dirty),conflicts:rows.filter(r=>r.peer).length};
  }
  async function choose(row,mine){
    await change(row.owner,row,local=>({
      revision:local.peer.revision,dirty:mine,cursor:uid(),
      list:{...local.list,start:mine?local.list.start:local.peer.start}
    }));
    await shelf();
    if(mine)await synchronize();
  }
  function fillButton(row){
    const fill=button("补齐下载",async()=>{
      close();
      await groupDownloads.complete(row);
    });
    fill.className="fillReadingRun";
    fill.setAttribute("aria-haspopup","dialog");
    return fill;
  }
  function render({row,rows},books){
    const box=$("savedRun");
    box.replaceChildren();
    box.hidden=!row;
    if(box.hidden)return;
    if(rows.some(r=>r.id)){
      const pick=node("select");
      pick.id="runSelect";
      pick.setAttribute("aria-label","选择连读清单");
      for(const r of rows){
        const status=r.peer?" · 核对位置":r.dirty?" · 待同步":"";
        pick.add(new Option((r.name || "上次连读")+status,r.id || "",false,r===row));
      }
      pick.onchange=()=>run(async()=>{
        const id=pick.value;
        await readerDeviceSession.updatePreference(names(row.owner),current=>{
          if(!live(row.owner) || !current || (id && !current.rows.some(r=>r.id===id)))
            throw Error("连读清单已更新，请同步后重新选择。");
          return {...current,selected:id || undefined};
        });
        await renderShelf();
      });
      box.append(pick);
    }
    if(row.replaced){
      box.append(node("span","原列表已变化，保留每本书的阅读进度。"),
        button("知道了",async()=>{await change(row.owner,row,r=>({...r,replaced:false}));await renderShelf();}));
    }
    if(!row.list){
      if(row.id)box.append(node("small","清单中暂无可见读物。"));
      return;
    }
    const {items,start}=row.list;
    const find=downloaded(books,localGroups.view());
    const summary=node("div");
    const describe=i=>{
      const {book,reason}=find(items[i]);
      return "第 "+(i+1)+" / "+items.length+" 项 · "+(book?.title || reason);
    };
    const open=button(row.id?"打开清单":"上次连读",()=>picker(undefined,row.id));
    open.setAttribute("aria-haspopup","dialog");
    const heading=node("div",null,"runHeading");
    heading.append(open,node("strong",describe(start)));
    summary.append(heading);
    if(row.peer){
      summary.append(node("p","另一台设备读到"+describe(row.peer.start)+"。选择要同步的连读位置。"),
        button("用本机位置",()=>choose(row,true)),button("用另一台的位置",()=>choose(row,false)));
    }else{
      const n=items.filter(item=>find(item).book).length;
      const footer=node("div",null,"runFooter");
      footer.append(node("small","本机可读 "+n+" 本"+(row.dirty?" · 等待同步":"")));
      if(items.some(item=>find(item).missing))footer.append(fillButton(row));
      summary.append(footer);
    }
    box.append(summary);
  }
  function close(){
    modal?.close();
    modal=null;
  }
  function reset(){
    close();
    active=null;
    $("runChapters")?.remove();
  }
  function attached(){
    return active && live(active.owner) && current?.id===active.list.items[active.list.start][0];
  }
  function neighbor(step){
    return attached() && active.list.items[active.list.start+step];
  }
  function bind(){
    $("runChapters")?.remove();
    if(!attached())return;
    $("readStrip").hidden=true;
    const label=(active.list.start+1)+" / "+active.list.items.length;
    const comic=comicFormat(current.format) || (current.format==="pdf" && !!current.series);
    $("seriesChapters").hidden=!comic;
    if(comic){
      $("seriesChapters").textContent="连读 "+label;
    }else{
      const jump=button("连读列表",()=>picker());
      jump.id="runChapters";
      jump.setAttribute("aria-haspopup","dialog");
      (!$("bookNavigator").hidden && $("leaveBook") ? $("leaveBook") : $("back")).after(jump);
    }
  }
  function controls(first,last){
    if(!attached())return false;
    for(const [id,edge,dir,label] of [["prev",first,-1,"上一"],["next",last,1,"下一"]]){
      const across=edge && neighbor(dir);
      $(id).disabled=edge && !across;
      $(id).textContent=label+(across?"项":"页");
    }
    return true;
  }
  async function visit(row,index){
    const account=row.owner;
    const [id]=row.list.items[index];
    if(attached() && active.cursor===row.cursor && current.id===id){close();return;}
    await bookNavigator.finish();
    const [fresh,book,groups]=await Promise.all([load(account,row.id),one("books",account,id),copyGroups.read(account)]);
    if(!live(account))return;
    if(!fresh?.list || fresh.cursor!==row.cursor)throw Error("连读记录已更新，请重新打开列表。");
    if(!book || !downloaded([book],copyGroups.view(groups))(fresh.list.items[index]).book){
      return picker(index,row.id);
    }
    close();
    const previous=active;
    active={...fresh,list:{...fresh.list,start:index}};
    try{
      await openBook(book,null,true,{kind:"copy",gen:book.gen,run:true});
      if(!live(account) || !attached())return;
      if(index!==fresh.list.start){
        active=await change(account,fresh,local=>({...local,list:active.list,dirty:true,cursor:uid()}));
        if(navigator.onLine)reconnect.request();
      }
    }catch(e){
      if(live(account) && current?.id!==id)active=previous;
      throw e;
    }
  }
  function adjacent(){
    if(!attached())return null;
    const entry=active;
    const steps=dir=>neighbor(dir) && {
      label:dir>0?"下一项":"上一项",
      select:()=>{if(entry===active)run(()=>turn(dir));}
    };
    steps.files=true;
    return steps;
  }
  function turn(step){
    if(neighbor(step))return visit(active,active.list.start+step);
  }
  async function picker(focus,listId=active?.id){
    close();
    const account=owner;
    const [row,books,groups]=await Promise.all([load(account,listId),list("books",account),copyGroups.read(account)]);
    if(!live(account))return;
    if(!row?.list)throw Error("此连读列表已失效，请回到离线书房。");
    if($("readingSheet")?.open)$("readingSheet").close();
    const find=downloaded(books,copyGroups.view(groups));
    const dialog=modal=node("dialog");
    dialog.id="runPicker";
    dialog.setAttribute("aria-label","连读列表");
    dialog.onclose=()=>{if(modal===dialog)modal=null;dialog.remove();};
    const heading=node("div",null,"runHeading");
    heading.append(node("strong",row.name || "连读列表"),button("关闭",close));
    const {items,start}=row.list;
    const info=node("p","第 "+(start+1)+" / "+items.length+" 项 · 只能打开本机完整下载的书");
    const rows=node("div",null,"runItems");
    dialog.append(heading,info,rows);
    if(!row.peer && items.some(item=>find(item).missing))dialog.append(fillButton(row));
    let anchor;
    function show(index){
      const from=Math.floor(index/40)*40;
      rows.replaceChildren();
      if(from)rows.append(button("前一组",()=>show(from-1)));
      for(let i=from;i<Math.min(items.length,from+40);++i){
        const {book,reason}=find(items[i]);
        const item=button((i+1)+"　"+(book?.title || reason),async()=>{
          try{await visit(row,i);}catch(e){if(dialog.open)info.textContent=e.message;else throw e;}
        });
        item.disabled=!book;
        if(i===start)item.setAttribute("aria-current","true");
        if(i===index)anchor=item;
        rows.append(item);
      }
      if(from+40<items.length)rows.append(button("后一组",()=>show(from+40)));
      anchor?.scrollIntoView({block:"center"});
    }
    document.body.append(dialog);
    dialog.showModal();
    show(focus??start);
  }
  return {sync,shelfState,render,close,reset,attached,bind,neighbor,adjacent,controls,turn,picker};
})();
