"use strict";

// A personal list can be created without a connection. Allocate its final
// identity here so that a lost acknowledgement never becomes a second list.
function offlineListManagement({names,live,verify,path,same}){
  const folded=name=>name.replace(/[A-Z]/g,c=>c.toLowerCase()); // SQLite NOCASE
  function check(rows,id,name){
    name=name.trim();
    if(!name || [...name].length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name))
      throw Error("请输入 1 到 60 个字符的清单名称。");
    if(rows.some(r=>r.id!==id && folded(r.name)===folded(name)))
      throw Error("已有同名清单，请换个名称。");
    return name;
  }
  async function commit(account,prior,edit,msg){
    await readerDeviceSession.updatePreference(names(account),sets=>{
      if(!live(account) || !sets?.managed)throw Error("请联网同步后重新打开。");
      const rows=sets.rows.slice();
      const i=prior?rows.findIndex(r=>r.id===prior.id):-1;
      verify(account,rows[i],prior);
      const row=edit(rows);
      if(row){
        const entry={...row,stamp:uid()};
        if(prior)rows[i]=entry;else rows.unshift(entry);
      }else rows.splice(i,1);
      return {...sets,rows,selected:row?.id,stamp:uid()};
    });
    return async()=>{
      if(!live(account))return;
      await renderShelf();
      tell(msg);
      reconnect.request(true);
    };
  }
  function create(account,list,name){
    return commit(account,null,rows=>({
      owner:account,id:uid(),name:check(rows,null,name),list,cursor:uid(),
      creating:true,editable:true,draft:true,dirty:true
    }),"清单已保存在本机，联网后同步。");
  }
  function rename(row,name){
    return commit(row.owner,row,rows=>({
      ...row,name:check(rows,row.id,name),renamed:true,draft:true,dirty:true,
      pointDirty:row.draft?row.pointDirty:!!row.dirty,issue:null
    }),"已在本机改名，联网后同步。");
  }
  function remove(row){
    return commit(row.owner,row,()=>row.creating?null:{...row,removing:true},
      row.creating?"已移除本机草稿。":"已安排移除，联网同步前可撤销。");
  }
  async function restore(row){
    const after=await commit(row.owner,row,()=>({...row,removing:false}),"已撤销移除。");
    await after();
  }
  async function retry(row){
    const after=await commit(row.owner,row,()=>({...row,issue:null,attempted:false}),"已安排重试。");
    await after();
  }
  function recovered(prior,remote){
    if(prior.attempted && prior.name===remote.name && same(prior.list,remote.list) &&
       prior.list.start===remote.list.start)return {...remote,cursor:prior.cursor};
    // Another device edited the list after creation. Never create it again.
    return {...prior,creating:false,attempted:false,issue:null,other:remote};
  }
  async function publish(account,prior,before){
    if(prior.issue)return prior;
    if(prior.attempted)return {...prior,issue:"服务器没有这份清单。它可能已被移除，请确认是否重新创建。"};
    // Persist the attempt before contacting the server. If the process dies,
    // the next directory read either confirms this ID or asks before retrying.
    const marked=await readerDeviceSession.updatePreference(names(account),current=>{
      verify(account,current,before);
      const rows=current.rows.slice(),i=rows.findIndex(r=>r.id===prior.id);
      verify(account,rows[i],prior);
      rows[i]={...prior,attempted:true,stamp:uid()};
      return {...current,rows,stamp:uid()};
    });
    before.stamp=marked.stamp;
    const books=prior.list.items.map(([id])=>id);
    const change={op:"saveCopy",id:prior.id,name:prior.name,books,book:books[prior.list.start]};
    try{
      const result=await call(path,"POST",{owner:account,change});
      if(result.id!==prior.id)throw Error("服务器返回了不同的清单编号，请重新同步。");
      return {...result,owner:account,editable:true,cursor:prior.cursor};
    }catch(e){
      if(e.status!==409)throw e;
      const directory=await call(path+"?copies=true");
      if(!live(account) || directory.owner!==account)throw Error("账号已切换。");
      const found=directory.lists.find(r=>r.id===prior.id);
      if(found)return recovered({...prior,attempted:true},{...found,editable:true,owner:account});
      const duplicate=directory.lists.some(r=>folded(r.name)===folded(prior.name));
      return {...prior,attempted:false,issue:duplicate?"服务器已有同名清单，请给本机清单改名。":
        "部分读物可能已隐藏或不可用，请核对后重试。"};
    }
  }
  async function discard(account,prior,remote){
    if(prior.revision!==remote.revision){
      // Retain any pending edits, too. Both versions remain inspectable.
      if(prior.dirty)return {...prior,removing:false,draft:true,other:remote};
      return {...remote,cursor:uid(),cancelled:true};
    }
    verify(account,(await readerDeviceSession.readPreference(names(account)))?.rows.find(r=>r.id===prior.id),prior);
    const change={op:"remove",id:prior.id,revision:prior.revision};
    try{
      await call(path,"POST",{owner:account,change});
      return null;
    }catch(e){
      if(e.status!==409)throw e;
      reconnect.request();
      return {...prior,removing:false,cancelled:true};
    }
  }
  return {create,rename,remove,restore,retry,publish,recovered,discard};
}
