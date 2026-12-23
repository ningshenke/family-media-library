"use strict";

// Only the APK's network-disabled view of the old address runs this code.
// Native code transports one server page at a time and never gets the old login.
const movedGroups=(()=>{
  let scan,review;
  const retry=()=>{throw Error("整理设置已变化，请重新核对。");};
  const normalize=name=>name.trim().normalize("NFKC").toLocaleLowerCase();
  function satisfies(server){
    const current=copyGroups.baseline(server);
    return e=>copyGroups.desired(e)!==undefined && current(e)===copyGroups.desired(e) &&
      (!e.create || server.groups.some(g=>g.id===e.create && g.category===e.category));
  }
  function describe(prior,server){
    const matches=satisfies(server);
    const pending=(prior.pending || []).filter(e=>!matches(e));
    if(pending.some(e=>e.cover) && !server.coverEdits)
      throw Error("请先更新新地址的服务端，再同步分组封面。");
    if(pending.some(e=>e.convert) && !server.issueConversion)
      throw Error("请先更新新地址的服务端，再同步合集转换。");
    if(pending.some(e=>e.create && e.append) && !server.issueCreation)
      throw Error("请先更新新地址的服务端，再同步新建漫画合集。");
    if(pending.some(e=>e.comic) && !server.issueTransfers)
      throw Error("请先更新新地址的服务端，再同步跨合集移动。");
    if(pending.some(e=>e.transfer) && !server.folderMoves)
      throw Error("请先更新新地址的服务端，再同步文件夹移动。");
    if(pending.some(e=>e.append) && !server.issueRosters)
      throw Error("请先更新新地址的服务端，再同步合集成员。");
    if(pending.some(e=>e.sequence) && !server.issueOrder)
      throw Error("请先更新新地址的服务端，再同步漫画话序。");
    if(pending.some(e=>e.remove || e.rename) && !server.managed)
      throw Error("请先更新新地址的服务端，再同步分组改名和移除。");
    const data=copyGroups.project({...server,base:prior.base,items:server.items.map(item=>({...item})),pending});
    const valid=copyGroups.applicable(data);
    const rows=pending.map(e=>({
      name:(e.tag?"标签 · ":"")+e.name,
      detail:copyGroups.compare(data,e,valid),
      skip:!valid(e),
      rename:(e.create || e.rename) && valid(e) && copyGroups.collides(data,e)?String(e.create || e.rename):"",
    }));
    const info={stamp:prior.stamp,revision:server.revision,rows,
      matched:(prior.pending?.length || 0)-pending.length,
      changed:!!pending.length && prior.base!==server.revision,
      tags:pending.some(e=>e.tag || e.remove && e.category==="tag")};
    review={prior,server,data,info};
    return info;
  }
  async function begin(account,input){
    review=scan=null;
    const prior=await copyGroups.read(account);
    if(!prior || (!prior.items.length && !prior.pending?.length))return {empty:true};
    if(input.stamp && input.stamp!==prior.stamp)retry();
    const refs=prior.items.map(({kind,id})=>({kind,id}));
    const keys=new Set(refs.map(r=>r.kind+"/"+r.id));
    for(const e of prior.pending || []){
      if(e.transfer){
        for(const f of e.entries){
          const key=f.kind+"/"+f.id;
          if(!keys.has(key)){keys.add(key);refs.push(f);}
        }
        continue;
      }
      if(e.sequence){
        for(const id of e.append?copyGroups.rosterIds(e):e.moves.map(([id])=>id))if(!keys.has("books/"+id)){
          keys.add("books/"+id);refs.push({kind:"books",id});
        }
        continue;
      }
      const f=e.selected || e.file || e.anchor;
      if(!f && (e.convert || e.cover || e.remove || e.rename))continue;
      if(!f)retry();
      const key=f.kind+"/"+f.id;
      if(!keys.has(key)){refs.push(f);keys.add(key);}
    }
    scan={account,prior,refs,pages:[]};
    return {items:refs.slice(0,256)};
  }
  async function page(account,input){
    if(!scan || scan.account!==account)retry();
    const {prior,refs,pages}=scan;
    pages.push(input.reply);
    const start=pages.length*256;
    if(start<refs.length)return {items:refs.slice(start,start+256)};
    scan=null;
    const server=await copyGroups.snapshot(account,async()=>pages.shift(),refs,true);
    if(!server.editable || server.items.some(r=>typeof r.individual!=="boolean"))
      throw Error("请将家庭库服务端升级至 0.255.61 或更新版本。");
    if((await copyGroups.read(account))?.stamp!==prior.stamp)retry();
    return describe(prior,server);
  }
  async function stage(account,input){
    if(review?.prior.owner!==account || review.info.stamp!==input.stamp ||
       review.info.revision!==input.revision)retry();
    const {data,info,server}=review;
    review=null;
    const names=new Map(),used=new Map(server.groups.map(g=>[g.category+"/"+normalize(g.name),g.id]));
    const valid=copyGroups.applicable(data);
    for(const entry of data.pending){
      if(!(entry.create || entry.rename) || !valid(entry))continue;
      const id=entry.create || entry.rename;
      const name=(input.names[String(id)] ?? entry.name).trim();
      const key=entry.category+"/"+normalize(name);
      if(!name || name.length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name) || (used.has(key) && used.get(key)!==entry.rename))
        throw Error("请输入未使用的分组名称，最多 60 个字符。");
      names.set(id,name);
      used.set(key,id);
    }
    const pending=copyGroups.choices(data,names);
    if(!pending.length || pending.length>200)retry();
    // Keep every unacknowledged edit, including any the user agreed to skip,
    // until an independent read confirms the write.
    const staged=await copyGroups.update(account,info.stamp,live=>{
      for(const e of live.pending){
        if(names.has(e.cover || e.create || e.rename || e.tag))e.name=names.get(e.cover || e.create || e.rename || e.tag);
        if(names.has(e.group))e.groupName=names.get(e.group);
      }
      return copyGroups.project({...live,attempted:true});
    });
    return {stamp:staged.stamp,changes:pending.map(copyGroups.wire)};
  }
  async function finish(account,input){
    if(review?.prior.owner!==account || review.info.stamp!==input.stamp ||
       review.info.revision!==input.revision)retry();
    const {server,prior}=review;
    review=null;
    if(input.changes){
      const matches=satisfies(server);
      for(const change of input.changes){
        // Roster and cross-collection requests only carry the original
        // versions and slots. Readback needs the journal's complete counts.
        if(change.convert || change.collection || change.roster || change.relocate){
          const entry=prior.pending?.find(e=>change.convert?e.convert===change.convert:
            change.collection?e.append && e.create===change.collection:
            change.roster?e.append && e.sequence===change.roster:
            e.comic && e.transfer===change.relocate && e.into===change.into);
          if(!entry)retry();
          const wire=copyGroups.wire(entry);
          if(!Object.keys(wire).every(k=>JSON.stringify(wire[k])===JSON.stringify(change[k])) ||
             !matches(entry))retry();
        }else if(!matches(change))retry();
      }
    }
    await copyGroups.update(account,input.stamp,()=>server);
    return {};
  }
  return (op,account,input)=>{
    if(op==="groupBegin")return begin(account,input);
    if(op==="groupPage")return page(account,input);
    if(op==="groupStage")return stage(account,input);
    if(op==="groupFinish")return finish(account,input);
    retry();
  };
})();
