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
    return {row,rows,account,managed:sets.managed};
  }
  const live=account=>account && owner===account && sameLogin();
  let active=null,modal=null;
  const same=(a,b)=>a && b && a.items.length===b.items.length &&
    a.items.every(([id,pages],i)=>b.items[i][0]===id && b.items[i][1]===pages);
  function verify(account,row,prior){
    if(!live(account) || row?.stamp!==prior?.stamp)
      throw Error("本机连读记录已变化，请重新打开。");
  }
  const management=offlineListManagement({names,live,verify,path:path+"/lists",same});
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
  // A pending edit is based on one server projection. Never interpret old
  // ordinals against a newer projection, even if the book count matches.
  async function reconcile(account,prior,remote){
    if(!remote.editable)return prior;
    if(prior.revision!==remote.revision){
      // A reply may have been lost after a successful commit.
      if(!prior.renamed || remote.name===prior.name){
        if(!prior.list && !remote.list)return {...remote,cursor:prior.cursor};
        if(same(prior.list,remote.list))return merge(account,{...prior,draft:false,other:null},remote);
      }
      if(prior.other?.revision===remote.revision)return prior;
      return {...prior,other:remote};
    }
    if(prior.other || prior.issue)return prior;
    const base=remote.list?.items || [],added=[];
    const indices=new Map(base.map(([id],i)=>[id,i]));
    const order=(prior.list?.items || []).map(([id])=>indices.has(id)?indices.get(id):base.length+added.push(id)-1);
    const book=prior.pointDirty?prior.list.items[prior.list.start][0]:null;
    const request={op:"syncOrder",id:prior.id,revision:prior.revision,order,added,book};
    if(prior.renamed)request.name=prior.name;
    try{
      const fresh=await load(account,prior.id);
      verify(account,fresh,prior);
      const row=await call(path+"/lists","POST",{owner:account,change:request});
      if(row.id!==prior.id || (prior.list || row.list) && !same(prior.list,row.list))throw Error("请重新同步连读清单。");
      return {...row,editable:true,owner:account,cursor:prior.cursor};
    }catch(e){
      if(e.status!==409)throw e;
      // The server checks visibility again inside the write transaction.
      // Keep the draft if an addition is no longer accessible.
      const data=await call(path+"/lists?copies=true");
      if(data.owner!==account)throw Error("账号已切换。");
      const fresh=data.lists.find(r=>r.id===prior.id);
      if(prior.renamed && fresh?.revision===prior.revision)
        return {...prior,issue:"同步失败，请检查同名清单或不可用的读物，修改后重试。"};
      return {...prior,other:fresh || {deleted:true}};
    }
  }
  async function storeDraft(row,next){
    const account=row.owner;
    const changed=await change(account,row,old=>({
      ...old,list:next,cursor:uid(),dirty:true,draft:true,issue:null,
      pointDirty:old.draft?old.pointDirty:!!old.dirty
    }));
    return async()=>{
      if(!live(account))return;
      await renderShelf();
      tell(changed.other?"已保留本机修改，请核对清单。":"清单已保存到本机，联网后同步。");
      if(!changed.other)reconnect.request(true);
    };
  }
  async function resolveDraft(row,name){
    const account=row.owner;
    const current=await load(account,row.id);
    verify(account,current,row);
    if(name==="")throw Error("请填写新清单名称。");
    const data=await call(path+"/lists?copies=true");
    if(!live(account) || data.owner!==account || !data.offlineEdit)throw Error("请连接支持清单整理的服务端。");
    const server=data.lists.find(r=>r.id===row.id);
    if(server?.revision!==row.other.revision){
      reconnect.request(true);
      throw Error("服务器清单又有变化，请同步后重新核对。");
    }
    let created;
    if(name){
      const books=row.list.items.map(([id])=>id);
      const change={op:"saveCopy",name,books,book:books[row.list.start]};
      try{created=await call(path+"/lists","POST",{owner:account,change});}
      catch(e){
        if(e.status===409 && data.lists.some(r=>r.name===name))throw Error("已有同名清单，请更换名称。");
        if(e.status===409)throw Error("部分书已隐藏或不可用，请恢复可见后重试。");
        throw e;
      }
    }
    await readerDeviceSession.updatePreference(names(account),sets=>{
      verify(account,sets?.rows.find(r=>r.id===row.id),row);
      const clean=r=>({...r,owner:account,editable:true,stamp:uid(),cursor:uid()});
      const rows=sets.rows.filter(r=>r.id!==row.id && r.id!==created?.id);
      if(server)rows.unshift(clean(server));
      if(created)rows.unshift(clean(created));
      return {...sets,rows,stamp:uid(),selected:created?.id || server?.id};
    });
    return async()=>{
      if(!live(account))return;
      await renderShelf();tell(created?"已另存「"+created.name+"」，服务器原清单保持不变。":"已放弃本机整理。");
    };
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
    const managed=data.offlineManage===true;
    let changed=managed!==!!before.managed;
    for(const remote of data.lists){
      if(!live(account))return;
      const prior=old.get(remote.id);
      const entry={...remote,owner:account,editable:data.offlineEdit===true};
      let next;
      if(!managed && (prior?.renamed || prior?.creating || prior?.removing))next=prior;
      else if(prior?.removing)next=await management.discard(account,prior,entry);
      else if(prior?.creating)next=management.recovered(prior,entry);
      else next=prior?.draft?await reconcile(account,prior,entry):await merge(account,prior,entry);
      if(next && next.editable!==entry.editable)next={...next,editable:entry.editable};
      if(next!==prior)changed=true;
      if(next)rows.push(next===prior?prior:{...next,stamp:uid()});
      old.delete(remote.id);
    }
    for(const prior of old.values()){
      if(!live(account))return;
      let next=null;
      if(prior.creating)next=managed?await management.publish(account,prior,before):prior;
      else if(prior.draft && !prior.removing)
        next=prior.other?.deleted?prior:{...prior,other:{deleted:true}};
      if(next!==prior)changed=true;
      if(next)rows.push(next===prior?prior:{...next,stamp:uid()});
    }
    if(!changed || !live(account))return;
    if([...old.values()].some(r=>!r.creating && (!r.other?.deleted || r.removing)))close();
    await readerDeviceSession.updatePreference(names(account),current=>{
      verify(account,current,before);
      return {rows,managed,selected:current?.selected,stamp:uid()};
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
    return {dirty:rows.some(r=>r.dirty || r.removing),conflicts:rows.filter(r=>r.peer || r.other || r.issue || r.cancelled).length};
  }
  async function choose(row,mine){
    await change(row.owner,row,local=>({
      revision:local.peer.revision,editable:local.editable,dirty:mine,cursor:uid(),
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
  function render({row,rows,account,managed},books){
    const box=$("savedRun");
    box.replaceChildren();
    const find=downloaded(books,localGroups.view());
    const canCreate=managed && books.some(b=>b.navigation?.count>0 && find([b.id,b.navigation.count]).book);
    box.hidden=!row && !canCreate;
    if(box.hidden)return;
    const bar=node("div",null,"runDirectory");
    if(rows.some(r=>r.id)){
      const pick=node("select");
      pick.id="runSelect";
      pick.setAttribute("aria-label","选择连读清单");
      for(const r of rows){
        const status=r.removing?" · 待移除":r.issue || r.cancelled?" · 需处理":r.other?" · 核对清单":r.peer?" · 核对位置":r.dirty?" · 待同步":"";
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
      bar.append(pick);
    }
    function tool(label,open){
      const b=button(label,open);
      b.setAttribute("aria-haspopup","dialog");bar.append(b);
      return b;
    }
    function alert(message,label,action){
      const note=node("div",null,"runAlert");
      note.append(node("p",message),button(label,action));box.append(note);
    }
    if(canCreate)tool("新建清单",()=>offlineListEdits.add({},offlineListEdits.available(books,find,{}),
      (list,name)=>management.create(account,list,name))).className="newRun";
    if(managed && row?.id && !row.peer && !row.other && !row.removing)
      tool("管理",()=>offlineListEdits.manage(row,management));
    if(bar.childElementCount)box.append(bar);
    if(!row)return;
    if(!managed && (row.creating || row.renamed || row.removing))
      box.append(node("small","请连接支持离线清单管理的服务端后同步。"));
    if(row.removing && !managed)return;
    if(row.removing){
      alert("「"+row.name+"」将在联网同步后移除，下载和单本进度保留。","撤销移除",()=>management.restore(row));
      return;
    }
    if(row.issue && managed)alert(row.issue,"重试同步",()=>management.retry(row));
    if(row.cancelled)alert("清单已变化，已取消移除。请核对当前内容。","知道了",async()=>{
      await change(account,row,r=>({...r,cancelled:false}));await renderShelf();
    });
    if(row.replaced){
      box.append(node("span","原列表已变化，保留每本书的阅读进度。"),
        button("知道了",async()=>{await change(row.owner,row,r=>({...r,replaced:false}));await renderShelf();}));
    }
    function editButtons(parent,n){
      if(!row.id || !row.editable || row.peer || (!managed && (row.creating || row.renamed)))return;
      const write=next=>storeDraft(row,next);
      const tools=node("div",null,"runEditTools");
      if(n)tools.append(button("整理清单",()=>offlineListEdits.arrange(row,find,write)));
      const choices=offlineListEdits.available(books,find,row);
      if(choices.length)tools.append(button("加书",()=>offlineListEdits.add(row,choices,write)));
      for(const b of tools.children)b.setAttribute("aria-haspopup","dialog");
      if(tools.childElementCount)parent.append(tools);
    }
    if(!row.list){
      if(row.id)box.append(node("small","清单中暂无可见读物。"+(row.dirty?" · 等待同步":"")));
      if(row.other)alert("服务器上的清单已变化。","核对清单",()=>offlineListEdits.compare(row,find,name=>resolveDraft(row,name)));
      editButtons(box,0);
      return;
    }
    const {items,start}=row.list;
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
      if(!row.draft && items.some(item=>find(item).missing))footer.append(fillButton(row));
      summary.append(footer);
      if(row.other){
        summary.append(node("p",row.other.deleted?"服务器已移除清单，本机整理仍保留。":"两端清单有变化，已保留本机整理。"),
          button("核对清单",()=>offlineListEdits.compare(row,find,name=>resolveDraft(row,name))));
      }
      if(row.draft && !row.editable)summary.append(node("small","服务端升级后可同步本机清单。"));
      editButtons(summary,n);
    }
    box.append(summary);
  }
  function close(){
    offlineListEdits.close();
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
        active=await change(account,fresh,local=>({...local,list:active.list,dirty:true,pointDirty:true,cursor:uid()}));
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
    if(!row.peer && !row.draft && items.some(item=>find(item).missing))dialog.append(fillButton(row));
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
