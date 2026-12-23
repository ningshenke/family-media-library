"use strict";

// Share the text navigator's explicit-turn interface with the online reader.
// The server supplies order and page counts only. Titles always come from
// visible, completed downloads on this device.
const readingList=(()=>{
  const path="/me/organizer/reading";
  const key=account=>"offlineReadingRun:"+account;
  const live=account=>account && owner===account && sameLogin();
  const load=account=>readerDeviceSession.readPreference(key(account));
  let active=null,modal=null;
  const same=(a,b)=>a && b && a.items.length===b.items.length &&
    a.items.every(([id,pages],i)=>b.items[i][0]===id && b.items[i][1]===pages);
  function change(account,prior,edit){
    return readerDeviceSession.updatePreference(key(account),row=>{
      if(!live(account) || row?.stamp!==prior?.stamp)
        throw Error("本机连读记录已变化，请重新打开。");
      return {...edit(row),owner:account,stamp:uid()};
    });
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
  // Never rebase onto an edited selection. If only the current book differs
  // and both devices moved, keep the two choices until the user decides.
  async function sync(account){
    const prior=await load(account);
    if(!live(account))return;
    let remote;
    try{remote=await call(path);}
    catch(e){if(e.status===404 || e.status===405)return prior;throw e;}
    if(!live(account) || remote.owner!==account)return;
    const local=prior?.list;
    if(!same(local,remote.list)){
      if(!local && !remote.list)return;
      close();
      return change(account,prior,()=>({...remote,cursor:uid(),replaced:!!prior?.dirty}));
    }
    if(!prior.dirty || local.start===remote.list.start){
      if(!prior.dirty && prior.revision===remote.revision)return prior;
      if(local.start!==remote.list.start)close();
      return change(account,prior,()=>({...remote,cursor:local.start===remote.list.start?prior.cursor:uid()}));
    }
    if(prior.revision!==remote.revision){
      if(prior.peer?.revision===remote.revision)return prior;
      return change(account,prior,row=>({...row,peer:{revision:remote.revision,start:remote.list.start}}));
    }
    const index=local.start,book=local.items[index][0];
    // Do not publish a pending visit to an item hidden since it was read.
    const groups=copyGroups.view(await copyGroups.read(account));
    const entry=groups.entry({id:book});
    if(!live(account) || !entry || entry.hidden || entry.available===false)return prior;
    let result;
    try{result=await call(path,"POST",{owner:account,revision:prior.revision,change:{op:"advance",index,book}});}
    catch(e){
      // A second client may have written between GET and POST. Never retry
      // a write against a new revision without an explicit decision.
      if(e.status===409)reconnect.request();
      throw e;
    }
    if(!live(account))return;
    return change(account,prior,row=>({list:row.list,cursor:row.cursor,revision:result.revision}));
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
  function render(row,books){
    const box=$("savedRun");
    box.replaceChildren();
    box.hidden=!row?.list && !row?.replaced;
    if(box.hidden)return;
    if(row.replaced){
      box.append(node("span","原列表已变化，保留每本书的阅读进度。"),
        button("知道了",async()=>{await change(row.owner,row,r=>({...r,replaced:false}));await renderShelf();}));
    }
    if(!row.list)return;
    const {items,start}=row.list;
    const find=downloaded(books,localGroups.view());
    const summary=node("div");
    const describe=i=>{
      const {book,reason}=find(items[i]);
      return "第 "+(i+1)+" / "+items.length+" 项 · "+(book?.title || reason);
    };
    const open=button("上次连读",()=>picker());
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
    const [fresh,book,groups]=await Promise.all([load(account),one("books",account,id),copyGroups.read(account)]);
    if(!live(account))return;
    if(!fresh?.list || fresh.cursor!==row.cursor)throw Error("连读记录已更新，请重新打开列表。");
    if(!book || !downloaded([book],copyGroups.view(groups))(fresh.list.items[index]).book){
      return picker(index);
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
  async function picker(focus){
    close();
    const account=owner;
    const [row,books,groups]=await Promise.all([load(account),list("books",account),copyGroups.read(account)]);
    if(!live(account))return;
    if(!row?.list)throw Error("此连读列表已失效，请回到离线书房。");
    if($("readingSheet")?.open)$("readingSheet").close();
    const find=downloaded(books,copyGroups.view(groups));
    const dialog=modal=node("dialog");
    dialog.id="runPicker";
    dialog.setAttribute("aria-label","连读列表");
    dialog.onclose=()=>{if(modal===dialog)modal=null;dialog.remove();};
    const heading=node("div",null,"runHeading");
    heading.append(node("strong","连读列表"),button("关闭",close));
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
  return {sync,load,render,close,reset,attached,bind,neighbor,adjacent,controls,turn,picker};
})();
