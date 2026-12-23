"use strict";

// The online organizer, the offline shelf and Android's local audio bridge
// share the same IndexedDB record. Store neither paths nor content here.
const copyGroups=(()=>{
  // Only the random commit stamp leaves IndexedDB. Each tab reads its own
  // signed-in account again after the transaction has committed.
  const notification="reader.copyGroups.changed";
  function announce(stamp){
    try{localStorage.setItem(notification,stamp);}catch{}
  }
  const key=account=>"copyGroups:"+account;
  const mediaKind={music:"music",video:"videos",audiobook:"audiobooks"};
  const ref=item=>({kind:item.library?null:mediaKind[item.kind] || "books",id:item.id});
  const id=item=>item.kind+"/"+item.id;
  const read=async account=>{
    const value=await readerDeviceSession.readPreference(key(account));
    return value?.owner===account && Array.isArray(value.items) ? value:null;
  };
  // Keep the server's individual and tag flags intact. All local readers,
  // including the Android audio bridge, see the same projected hidden bit.
  const stamp=()=>crypto.getRandomValues(new Uint32Array(4)).join("-");
  // Each file has one individual flag and an independent boolean for every
  // (file,group) pair. Never replace a server membership list with a stale one.
  // Numbers are slots in the whole manual series, including hidden and
  // undownloaded issues. Apply the same insert-and-shift as the Rust reader.
  function shifted(number,moves){
    for(const [,from,to] of moves){
      if(number===from)number=to;
      else if(from<number && number<=to)number--;
      else if(to<=number && number<from)number++;
    }
    return number;
  }
  function orderState(files,e){
    // A lost response is settled only when all moved books are found at
    // their final positions, including shifts caused by later moves.
    const at=new Map();
    for(const [book,from,to] of e.moves){
      for(const [id,n] of at)at.set(id,shifted(n,[[book,from,to]]));
      at.set(book,to);
    }
    let same=true,applied=true;
    for(const [book,n] of at){
      const s=files.get("books/"+book)?.sequence;
      if(s?.group!==e.sequence)return undefined;
      if(s.version!==e.version)same=false;
      if(s.number!==n)applied=false;
    }
    return applied?true:same?false:undefined;
  }
  // Preserve absolute positions for all other chapters, including files
  // outside this device. Only the server sees the complete member list.
  const rosterIds=e=>[...e.detach.map(([id])=>id),...e.append];
  function rosterState(files,groups,e){
    const group=groups.get(e.sequence),meta=group?.roster;
    if(e.create){
      // An ID alone cannot acknowledge a lost response. Check every slot.
      const fresh=!group || group.draft;
      if(!fresh && (!group.manual || meta?.total!==e.append.length))return undefined;
      for(const [i,id] of e.append.entries()){
        const row=files.get("books/"+id),s=row?.sequence;
        if(!row?.rosterFile || (fresh?!!s:s?.group!==e.create || s.number!==i+1 || s.version!==meta.version))
          return undefined;
      }
      return !fresh;
    }
    if(!group?.manual || !meta)return undefined;
    const unchanged=meta.version===e.version;
    const total=e.total-e.detach.length+e.append.length;
    if(!unchanged && total!==meta.total)return undefined;
    for(const [id,number] of e.detach){
      const row=files.get("books/"+id),s=row?.sequence;
      if(!row?.rosterFile)return undefined;
      if(unchanged?(s?.group!==e.sequence || s.number!==number || s.version!==e.version):!!s)return undefined;
    }
    for(const [i,id] of e.append.entries()){
      const row=files.get("books/"+id),s=row?.sequence;
      if(!row?.rosterFile)return undefined;
      if(unchanged?!!s:(s?.group!==e.sequence || s.number!==total-e.append.length+i+1))return undefined;
    }
    return !unchanged;
  }
  function checkSeriesName(name){
    if(!name || [...name].length>60 || /[\/\\\x00-\x1f\x7f-\x9f]/u.test(name))
      throw Error("请输入 1 到 60 个字符的合集名，不能含斜杠或控制字符。");
  }
  const converting=data=>data.pending?.find(e=>e.convert);
  const convertLock="请先同步或撤销合集转换。";
  function conversionState(g,e){
    if(g?.category!=="folder" || !g.conversion || g.draft)return undefined;
    if(g.manual===e.enabled){
      const actual=g.manual?g.roster?.version:g.conversion.version;
      return actual===e.expected?true:undefined;
    }
    if(g.name!==e.name || e.enabled && g.conversion.blocked)return undefined;
    const before=g.manual?g.roster?.version:g.conversion.version;
    return before===e.version?false:undefined;
  }
  function conversionPlan(data,group){
    const pending=data.pending || [],old=converting(data);
    const g=data.groups.find(g=>g.id===group),meta=g?.conversion;
    if(!data.issueConversion || !meta || g.draft || data.partial || data.attempted || conflict(data))
      throw Error("请先同步并核对文件夹。");
    if(old?.convert===group)return pending.filter(e=>e!==old);
    if(old)throw Error(convertLock);
    if(pending.some(e=>e.sequence || e.comic || touches(e,group) || !e.cover && destination(e)===group))
      throw Error("请先同步或撤销分话和本文件夹的更改。");
    if(!g.manual && meta.blocked)throw Error(({
      name:"文件夹名称含斜杠，请先改名并同步。",
      format:"包含不可用文件或其他格式。请只保留本地 PDF、CBZ 或图片目录。",
      assigned:"有分话已属于其他手工合集。请先移出并同步。",
      few:"请先加入至少两话并同步。"
    })[meta.blocked] || "此文件夹暂时无法转换。");
    if(size(pending)>=200)throw Error("整理设置已满，请先同步。");
    return [...pending,{convert:group,enabled:!g.manual,name:g.name,total:meta.total,
      version:g.manual?g.roster.version:meta.version,expected:meta.version}];
  }
  function convert(account,expected,group){
    return update(account,expected,data=>localProjection({...data,base:data.revision,pending:conversionPlan(data,group)}));
  }
  function rosterPlan(data,group,changes,name){
    if(converting(data))throw Error(convertLock);
    const g=data.groups.find(g=>g.id===group);
    const old=data.pending?.find(e=>e.sequence===group);
    if(data.pending?.some(e=>e.comic && touches(e,group)))throw Error("请先同步或撤销跨合集移动。");
    const creating=name!==undefined || !!old?.create;
    if(!data.issueRosters || data.partial || data.attempted || conflict(data) || old && !old.append ||
       (creating?(!data.issueCreation || !data.editable || (old?!g?.draft:!!g)):(!g?.manual || !g.roster)))throw Error("请先同步并核对合集和话序。");
    const pending=(data.pending || []).filter(e=>e!==old);
    if(!changes)return {pending};
    if(creating){
      name=old?.name ?? name.trim();
      checkSeriesName(name);
      if(collides(data,{category:"folder",name}) || pending.some(e=>e.category==="folder" &&
        (e.rename || e.remove || e.create) && norm(e.name)===norm(name)))
        throw Error("已有同名文件夹或合集，请重新命名。");
    }
    const locked=new Set(pending.filter(e=>e.append).flatMap(rosterIds));
    const detach=new Map(old?.detach),append=new Set(old?.append);
    const files=new Map(data.items.filter(r=>r.kind==="books").map(r=>[r.id,r]));
    for(const {id,member} of changes){
      const row=files.get(id);
      if(!row?.rosterFile || locked.has(id) || row.sequence && row.sequence.group!==group)
        throw Error("分话已变化或属于另一套合集。");
      if(row.sequence){
        if(member)detach.delete(id);else detach.set(id,row.sequence.number);
      }else if(member)append.add(id);else append.delete(id);
    }
    if(creating && append.size<2)throw Error("新合集至少需要两话。");
    if(append.size || detach.size){
      const entry={sequence:group,moves:[],version:g?.roster.version ?? "",total:g?.roster.total ?? 0,
        detach:[...detach],append:[...append],...(creating?{create:group,category:"folder",name}:{name:"合集成员 · "+g.name})};
      if(baseline(data)(entry)!==false)throw Error("合集已变化，请同步后再调整。");
      pending.push(entry);
    }
    if(size(pending)>200)throw Error("最多暂存 200 项整理设置，请减少选择或先同步。");
    return {pending};
  }
  function roster(account,expected,group,changes,name){
    return update(account,expected,data=>localProjection({...data,base:data.revision,...rosterPlan(data,group,changes,name)}));
  }
  function rosterSlots(files,rosters){
    if(!rosters.size)return;
    // Work on view copies, retaining the original slot for undo and retry.
    for(const [key,row] of files){
      if(row.kind!=="books")continue;
      const prior=row.sequence;
      const change=prior?rosters.get(prior.group):undefined;
      if(!change)continue;
      const number=prior.number-change.detach.filter(([,n])=>n<prior.number).length;
      const total=change.total-change.detach.length+change.append.length;
      const removed=change.detach.some(([id])=>id===row.id);
      files.set(key,{...row,sequence:removed?null:{...prior,total,number}});
    }
    for(const e of rosters.values()){
      const total=e.total-e.detach.length+e.append.length;
      for(const [i,id] of e.append.entries()){
        const key="books/"+id,row=files.get(key);
        if(row)files.set(key,{...row,sequence:{group:e.sequence,number:total-e.append.length+i+1,total,version:e.version}});
      }
    }
  }
  function order(account,expected,group,moves){
    return update(account,expected,data=>{
      if(converting(data))throw Error(convertLock);
      const g=data.groups.find(g=>g.id===group);
      if(data.pending?.some(e=>e.sequence===group && e.append || e.comic && touches(e,group)) || !data.issueOrder || !g?.manual || data.partial || conflict(data) || data.attempted)
        throw Error("请先同步并核对分组设置。");
      const remaining=(data.pending || []).filter(e=>e.sequence!==group);
      if(size(remaining)+moves.length>200)throw Error("最多暂存 200 项整理设置，请先同步。");
      if(moves.length){
        const files=new Map(data.items.map(r=>[id(r),r]));
        const version=files.get("books/"+moves[0][0])?.sequence?.version;
        const done=[];
        for(const move of moves){
          const [book,from,to]=move,s=files.get("books/"+book)?.sequence;
          if(!version || s?.group!==group || s.version!==version || shifted(s.number,done)!==from ||
            !Number.isSafeInteger(to) || to<1 || to>s.total)throw Error("分话已变化，请重新选择。");
          done.push(move);
        }
        const entry={sequence:group,moves,version,name:"漫画话序 · "+g.name};
        if(!orderState(files,entry))remaining.push(entry);
      }
      return project({...data,base:data.revision,pending:remaining});
    });
  }
  // The two sides of a move must be accepted, retried or discarded together.
  // A write whose reply went missing is complete only if *every* selected
  // file has left the source and is now in the exact destination folder.
  const folder=g=>g?.category==="folder" && !g.manual;
  const touches=(e,g)=>e.transfer && (e.transfer===g || e.into===g);
  function relocationState(files,groups,e){
    const from=groups.get(e.transfer),to=groups.get(e.into);
    const a=from?.roster,b=to?.roster,c=e.comic;
    if(!from?.manual || !to?.manual || !a || !b)return undefined;
    const before=a.version===c.version && b.version===c.targetVersion;
    const count=e.entries.length;
    if(a.total!==c.total-(before?0:count) || b.total!==c.targetTotal+(before?0:count))return undefined;
    // One changed side, or a move to another collection, is never an acknowledgement.
    if(!before && (a.version===c.version || b.version===c.targetVersion))return undefined;
    for(const [i,file] of e.entries.entries()){
      const row=files.get(id(file)),slot=row?.sequence,links=row?.serverGroups || row?.groups;
      if(!row?.rosterFile || !slot || !links)return undefined;
      const target=before?e.transfer:e.into;
      if(slot.group!==target || !links.includes(target) || links.includes(before?e.into:e.transfer) ||
         slot.number!==(before?c.numbers[i]:c.targetTotal+i+1) ||
         slot.version!==(before?a.version:b.version))return undefined;
    }
    return !before;
  }
  function relocation(data,source,into,entries,pending){
    const {labels,rosters,orders}=view(data);
    const from=labels.get(source),to=labels.get(into);
    if(!data.issueTransfers || !from?.manual || !to?.manual || source===into ||
       !entries.length || new Set(entries.map(id)).size!==entries.length ||
       entries.some(f=>f.kind!=="books"))throw Error("请选择分话和另一套漫画合集。");
    if([source,into].some(g=>rosters.has(g) || orders.has(g)))throw Error("请先同步或撤销这两套合集的调整。");
    const files=new Map(data.items.map(r=>[id(r),r]));
    const comic={version:from.roster.version,total:from.roster.total,
      targetVersion:to.roster.version,targetTotal:to.roster.total,
      numbers:entries.map(f=>files.get(id(f))?.sequence?.number)};
    const entry={transfer:source,into,entries,comic,name:to.name,sourceName:from.name,category:"folder",key:stamp()};
    if(baseline(data)(entry)!==false)throw Error("分话或合集已变化，请重新同步。");
    pending.push(entry);
  }
  function transferState(files,groups,e){
    if(e.comic)return relocationState(files,groups,e);
    const from=groups.get(e.transfer),to=groups.get(e.into);
    if(!folder(from) || from.draft || (to && !folder(to)) || (!to && !e.create))return undefined;
    let done=!!to && !to.draft,ready=!e.create || !to || to.draft;
    for(const [n,file] of e.entries.entries()){
      const r=files.get(id(file)),links=r?.serverGroups || r?.groups;
      if(!links)return undefined;
      if(links.includes(e.transfer) || !links.includes(e.into))done=false;
      if(!links.includes(e.transfer) || r.available===false ||
        (e.duplicates?.[n] && !links.includes(e.into)))ready=false;
    }
    return done?true:ready?false:undefined;
  }
  function transfer(account,expected,request){
    return update(account,expected,data=>{
      const locked=converting(data);
      if(locked && (request.comic || locked.convert===request.source || locked.convert===request.into))throw Error(convertLock);
      if(!data.folderMoves || data.partial || conflict(data) || data.attempted)
        throw Error("请先同步并核对分组设置。");
      const pending=(data.pending || []).slice();
      if(request.undo){
        const n=pending.findIndex(e=>e.transfer && e.key===request.undo);
        if(n<0)throw Error("这次移动已变化，请重新选择。");
        pending.splice(n,1);
      }else if(request.comic){
        relocation(data,request.source,request.into,request.entries,pending);
      }else{
        const {source,entries}=request;
        const labels=view(data).labels,from=labels.get(source),to=labels.get(request.into);
        const name=to?.name || request.name?.trim();
        if(!folder(from) || from.draft || (request.into && (!folder(to) || to.draft)) ||
           source===request.into || !entries.length || new Set(entries.map(id)).size!==entries.length)
          throw Error("请检查来源、目标及所选文件。");
        if(!to && (!name || [...name].length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name)))
          throw Error("请输入 1 到 60 个字符的文件夹名称。");
        if(!to && (collides(data,{category:"folder",name}) ||
           [...labels.values()].some(g=>g.category==="folder" && norm(g.name)===norm(name))))
          throw Error("已有同名文件夹，请换个名称。");
        const into=to?.id ?? newId();
        const files=new Map(data.items.map(r=>[id(r),r]));
        const selected=new Set(entries.map(id));
        if(pending.some(e=>e.group && (e.group===source || e.group===into) && selected.has(id(e.file)) ||
          (touches(e,source) || touches(e,into)) && e.entries.some(f=>selected.has(id(f)))))
          throw Error("所选文件已有相关成员更改，请先同步或撤销。");
        const entry={transfer:source,into,entries,name,category:"folder",sourceName:from.name,key:stamp(),
          duplicates:entries.map(f=>!!files.get(id(f))?.groups.includes(into))};
        if(!to)entry.create=into;
        if(baseline(data)(entry)!==false)throw Error("来源或文件已变化，请先同步。");
        pending.push(entry);
      }
      if(size(pending)>200)throw Error("待同步的整理设置超过 200 项，请减少选择或先同步。");
      return localProjection({...data,base:data.revision,pending});
    });
  }
  // A remote pick outside this device's inventory has a mode but no ID.
  // Only an exact membership match acknowledges our pick after a lost PUT.
  function coverState(files,groups,e){
    const g=groups.get(e.cover);
    if(!g || (!g.draft && !g.coverMode))return undefined;
    if(e.mode!=="pick")return (g.coverMode || "auto")===e.mode;
    const row=files.get(id(e.selected));
    if(!row || row.hidden || row.available===false || !row.groups.includes(e.cover) ||
       !Array.isArray(row.coverFor))return undefined;
    return g.coverMode==="pick" && row.coverFor.includes(e.cover);
  }
  function cover(account,expected,group,mode,selected){
    return update(account,expected,data=>{
      if(!data.coverEdits || conflict(data) || data.partial || data.attempted)
        throw Error("请先同步并核对分组设置。");
      const pending=(data.pending || []).filter(e=>e.cover!==group);
      const g=view(data).labels.get(group);
      if(!g || !["undo","auto","icon","pick"].includes(mode))throw Error("请重新选择分组。");
      if(mode!=="undo"){
        const e={cover:group,name:g.name,mode};
        if(mode==="pick"){
          if(!selected)throw Error("请选择组内可见的下载。");
          e.selected={kind:selected.kind,id:selected.id};
        }
        const matches=baseline(data)(e);
        if(matches===undefined)throw Error("文件或分组已变化，请重新选择。");
        if(!matches)pending.push(e);
      }
      if(size(pending)>200)throw Error("最多暂存 200 项整理设置，请先同步。");
      return project({...data,base:data.revision,pending});
    });
  }
  // A later, explicit local hide or move takes precedence over an unsent
  // pick. Never prune a remote conflict: the user must review it first.
  function localProjection(data){
    project(data);
    if(!data.attempted && !conflict(data) && data.pending.some(e=>e.cover)){
      const current=baseline(data);
      data.pending=data.pending.filter(e=>!e.cover || current(e)!==undefined);
    }
    return data;
  }
  const target=e=>e.convert?"convert/"+e.convert:e.cover?"cover/"+e.cover:e.transfer?"move/"+e.key:e.sequence?"sequence/"+e.sequence:e.rename?"rename/"+e.rename:e.remove?"remove/"+e.remove:e.create?"new/"+e.create:e.group?"member/"+e.group+"/"+id(e.file):
    e.file?id(e.file):"tag/"+e.tag;
  const desired=e=>e.convert || e.cover || e.transfer || e.sequence?true:e.rename?e.name:e.remove?false:e.create?true:e.group?e.member:e.hidden;
  const manages=e=>!!(e.rename || e.remove);
  const destination=e=>e.convert || e.cover || e.sequence || e.create || e.rename || e.remove || e.group || e.tag;
  const organizing=data=>data?.pending?.some(e=>e.convert || e.cover || e.transfer || e.sequence || e.group || e.create || manages(e));
  function baseline(data,creates=[]){
    const files=new Map(data.items.map(r=>[id(r),r]));
    const groups=new Map(data.groups.map(g=>[g.id,g]));
    for(const e of creates)if(e.create && !groups.has(e.create))
      groups.set(e.create,{category:e.category,draft:true,hidden:false});
    return e=>{
      if(e.convert)return conversionState(groups.get(e.convert),e);
      if(e.cover)return coverState(files,groups,e);
      if(e.transfer)return transferState(files,groups,e);
      if(e.append)return rosterState(files,groups,e);
      if(e.sequence)return orderState(files,e);
      if(manages(e)){
        const group=groups.get(destination(e));
        if(group?.manual)return undefined;
        return e.rename?group?.name:!!group;
      }
      if(e.create)return groups.has(e.create) && !groups.get(e.create).draft;
      if(e.tag)return groups.get(e.tag)?.hidden;
      const row=files.get(id(e.file));
      if(!e.group)return row?.individual;
      const group=groups.get(e.group);
      if(!row || !group || group.manual)return undefined;
      return (row.serverGroups || row.groups).includes(e.group);
    };
  }
  function project(data){
    // Recompute from the last known server state even on undo, conflict,
    // or an explicit decision to discard this device's whole batch.
    const groups=new Map(data.groups.filter(g=>!g.draft).map(g=>[g.id,g]));
    const files=new Map(data.items.map(r=>[id(r),r]));
    const flags=new Map(),removed=new Set();
    for(const r of data.items){
      if(r.serverGroups){r.groups=r.serverGroups;delete r.serverGroups;}
    }
    for(const e of data.pending || []){
      if(e.append && !conflict(data)){
        if(e.create)groups.set(e.create,{id:e.create,category:"folder",manual:true,draft:true,
          name:e.name,hidden:false,roster:{version:"",total:0}});
        for(const book of rosterIds(e)){
          const r=files.get("books/"+book);
          if(!r)continue;
          r.serverGroups??=r.groups;
          r.groups=e.append.includes(book)?[...r.groups,e.sequence]:r.groups.filter(id=>id!==e.sequence);
        }
      }
      if(e.convert || e.sequence || e.cover)continue;
      if(e.transfer){
        // During conflict review show the actual server folders. A stale
        // projection must not make a source disappear on this device.
        if(conflict(data))continue;
        if(e.create)groups.set(e.into,{id:e.into,name:e.name,category:"folder",draft:true,hidden:false});
        for(const f of e.entries){
          const r=files.get(id(f));
          if(!r)continue;
          r.serverGroups??=r.groups;
          r.groups=[...new Set([...r.groups.filter(g=>g!==e.transfer),e.into])];
        }
        continue;
      }
      if(manages(e)){
        // When a remote change invalidates a deletion, immediately reinstate
        // the server's memberships and all its hiding reasons during review.
        if(e.remove && !conflict(data))removed.add(e.remove);
      }else if(e.create){
        if(!groups.has(e.create))groups.set(e.create,{id:e.create,name:e.name,category:e.category,
          hidden:false,draft:true,manual:false});
      }else if(e.group){
        const r=files.get(id(e.file)),g=groups.get(e.group);
        if(!r || !g || g.manual)continue;
        r.serverGroups??=r.groups;
        const links=new Set(r.groups);
        if(e.member)links.add(e.group);else links.delete(e.group);
        r.groups=[...links];
      }else flags.set(target(e),e.hidden);
    }
    data.groups=[...groups.values()];
    for(const r of data.items){
      if(removed.size && r.groups.some(g=>removed.has(g))){
        r.serverGroups??=r.groups;
        r.groups=r.groups.filter(g=>!removed.has(g));
      }
      if(typeof r.individual!=="boolean")continue;
      r.hidden=(flags.get(id(r)) ?? r.individual) ||
        r.groups.some(g=>flags.get("tag/"+g) ?? groups.get(g)?.hidden);
    }
    return data;
  }
  function newId(){
    const [hi,lo]=crypto.getRandomValues(new Uint32Array(2));
    return -(2**52+(hi&0xfffff)*2**32+lo);
  }
  function wire({convert,enabled,cover,mode,selected,file,tag,hidden,group,member,create,category,name,rename,remove,sequence,version,moves,transfer,into,entries,detach,append,comic}){
    if(convert)return {convert,enabled,version};
    if(cover)return {cover,mode,...(selected?{selected}:{})};
    if(comic)return {relocate:transfer,into,version:comic.version,targetVersion:comic.targetVersion,
      issues:entries.map((f,i)=>[f.id,comic.numbers[i]])};
    if(transfer)return {transfer,into,entries,...(create?{name}:{})};
    if(create && append)return {collection:create,name,chapters:append};
    if(append)return {roster:sequence,version,detach,append};
    if(sequence)return {sequence,version,moves};
    if(rename)return {rename,name};
    if(remove)return {remove};
    if(create)return {create,category,name};
    if(group)return {file,group,member};
    return file?{file,hidden}:{tag,hidden};
  }
  const conflict=data=>!!data?.pending?.length &&
    (data.base!==data.revision || !!data.rejected);
  async function update(account,expected,change){
    const result=await readerDeviceSession.updatePreference(key(account),live=>{
      if(!live || live.owner!==account || expected!==live.stamp)
        throw Error("本机分组已变化，请重新选择。");
      const before=live.batchUndo;
      const next={...change(live),stamp:stamp()};
      // An undo is valid only until the next change or sync attempt.
      if(next.batchUndo===before)delete next.batchUndo;
      return next;
    });
    announce(result.stamp);
    return result;
  }
  function edit(account,expected,changes){
    return update(account,expected,data=>mergeEdits(data,changes));
  }
  function mergeEdits(data,changes){
    if(conflict(data) || data.partial)throw Error("请先同步并核对整理设置。");
    const original=baseline(data,changes),pending=new Map((data.pending || []).map(e=>[target(e),e]));
    for(const e of changes){
      if(e.group && converting(data)?.convert===e.group)throw Error(convertLock);
      if(e.group && [...pending.values()].some(m=>touches(m,e.group) &&
        (m.create===e.group || m.entries.some(f=>id(f)===id(e.file)))))
        throw Error("这个文件有待同步的移动，请先同步或撤销。");
      const k=target(e);
      if(typeof original(e)!=="boolean" || ((e.create || e.group) && !data.editable))throw Error("请联网同步后再整理。");
      // Once a write might be in flight, keep an explicit inverse until
      // the server confirms the outcome. An offline undo can cancel it.
      if(!data.attempted && original(e)===desired(e))pending.delete(k);
      else pending.set(k,e);
    }
    if(size([...pending.values()])>200)throw Error("最多暂存 200 项整理设置，请先同步。");
    return localProjection({...data,base:data.revision,pending:[...pending.values()]});
  }
  // Preview and commit share the same calculation. Recompute from the live
  // copy in IndexedDB so another tab cannot change the reviewed memberships.
  function groupBatch(data,selection,actions){
    if(!data.editable || conflict(data) || data.partial || data.attempted)
      throw Error("请先同步并核对整理设置。");
    if(!selection.length || !actions.length || new Set(selection.map(e=>id(e.file))).size!==selection.length)
      throw Error("请重新选择文件和分组。");
    const files=new Map(data.items.map(r=>[id(r),r])),groups=view(data).labels;
    const seen=new Set(),created=new Set(),changes=[],details=[];
    const rows=selection.map(({file,name})=>{
      const row=files.get(id(file));
      if(!row || typeof row.individual!=="boolean" || row.available===false)
        throw Error("所选文件已变化，请先同步。");
      return {row,name,add:[],remove:[]};
    });
    let added=0,removed=0;
    for(const action of actions){
      const {group,member}=action;
      if(!Number.isSafeInteger(group) || !group || seen.has(group) || typeof member!=="boolean")
        throw Error("分组选择重复或无效。");
      seen.add(group);
      let g=groups.get(group);
      if(action.create){
        const category=action.category,name=action.name.trim();
        const key=category+"/"+norm(name);
        if(group>=0 || !member || !["tag","folder"].includes(category) || !name ||
           [...name].length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name))
          throw Error("请输入 1 到 60 个字符的分组名称。");
        if(g || created.has(key) || collides(data,{category,name}) ||
           [...groups.values()].some(p=>p.category===category && norm(p.name)===norm(name)))
          throw Error("已有同名分组，请换个名称。");
        created.add(key);
        g={id:group,name,category};
        changes.push({create:group,category,name,anchor:selection[0].file});
      }
      if(!g || g.manual)throw Error("分组已变化，请重新选择。");
      let count=0;
      for(const item of rows){
        const {row,name}=item;
        if(row.groups.includes(group)===member)continue;
        const file={kind:row.kind,id:row.id};
        changes.push({file,group,member,name,groupName:g.name,category:g.category});
        if(member){item.add.push(g);added++;}else{item.remove.push(g);removed++;}
        count++;
        if(changes.length>200)throw Error("本批超过 200 项。请减少文件或分组，每个新分组另计一项。");
      }
      if(count)details.push({g,member,count,create:!!action.create});
    }
    if(!details.length)throw Error("所选文件的分组没有变化。");
    const next=mergeEdits({...data,items:data.items.map(r=>({...r}))},changes);
    const result=new Map(next.items.map(r=>[id(r),r]));
    const affected=rows.filter(r=>r.add.length || r.remove.length);
    let hide=0,restore=0;
    for(const r of affected){
      const hidden=result.get(id(r.row)).hidden;
      if(hidden===r.row.hidden)continue;
      r.effect=hidden?"将隐藏":"将恢复显示";
      if(hidden)hide++;else restore++;
    }
    const covers=new Set(next.pending.map(e=>e.cover).filter(Boolean));
    const canceled=(data.pending || []).filter(e=>e.cover && !covers.has(e.cover)).length;
    return {next,affected,details,added,removed,hide,restore,canceled,used:size(next.pending)};
  }
  function saveBatch(account,expected,selection,actions){
    return update(account,expected,data=>{
      const {next,affected,details}=groupBatch(data,selection,actions);
      // Retain just the previous queue, including picks displaced by a hide
      // or removal. Never restore an inventory snapshot over newer files.
      next.batchUndo={pending:data.pending || [],files:affected.length,groups:details.length};
      return next;
    });
  }
  function undoBatch(account,expected){
    return update(account,expected,data=>{
      if(!data.batchUndo || data.attempted || conflict(data) || data.partial)
        throw Error("整理设置已变化，无法撤销。");
      return project({...data,base:data.revision,pending:data.batchUndo.pending});
    });
  }
  const size=pending=>pending.reduce((n,e)=>n+(e.append?e.append.length+e.detach.length+Number(!!e.create):e.transfer?e.entries.length+Number(!!e.create):Math.max(1,e.moves?.length || e.saved?.length || 0)),0);
  function manage(account,expected,group,op,value){
    return update(account,expected,data=>{
      if(converting(data)?.convert===group)throw Error(convertLock);
      const raw=data.groups.find(g=>g.id===group);
      if(!data.managed || !raw || raw.manual || conflict(data) || data.partial)
        throw Error("请先联网同步并核对分组。");
      const same=e=>destination(e)===group;
      const all=data.pending || [],prior=all.filter(same);
      if(all.some(e=>touches(e,group)))throw Error("这个文件夹有待同步的移动，请先同步或撤销。");
      const deleting=prior.find(e=>e.remove);
      if(data.attempted && prior.length)throw Error("上次提交结果还未确认，请先联网同步。");
      let pending=all.filter(e=>!same(e));
      if(op==="undo" && deleting){
        pending.push(...(deleting.saved || []));
      }else if(op==="remove" && !deleting){
        // A group created and then removed before any send never leaves
        // this device. For a real group, keep its unsent edits for undo.
        if(!raw.draft)pending.push({remove:group,name:prior.find(e=>e.rename)?.name || raw.name,
          category:raw.category,saved:prior});
      }else if(op==="rename" && !deleting){
        const name=value.trim(),category=raw.category;
        if(!name || [...name].length>60 || /[\x00-\x1f\x7f-\x9f]/u.test(name))
          throw Error("请输入 1 到 60 个字符的名称。");
        if(collides(data,{rename:group,name,category}) || all.some(e=>
          (e.rename || e.create || e.remove) && !same(e) && e.category===category && norm(e.name)===norm(name)))
          throw Error("已有同名分组，或该名称尚待同步，请换个名称。");
        // Keep group creation ahead of the related membership and tag edits.
        if(!raw.draft && name!==raw.name)pending.push({rename:group,category,name,previous:raw.name});
        for(const e of prior)if(!e.rename)pending.push(e.group?{...e,groupName:name}:{...e,name});
      }else throw Error("本机分组已变化，请重新选择。");
      if(size(pending)>200)throw Error("最多暂存 200 项整理设置，请先同步。");
      return localProjection({...data,base:data.revision,pending});
    });
  }
  const unavailable=(data,e)=>e.file && data.items.some(r=>
    r.id===e.file.id && r.kind===e.file.kind && r.available===false);
  function applicable(data){
    const current=baseline(data);
    const valid=e=>!(e.remove && conflict(data)) && !unavailable(data,e) && current(e)!==undefined;
    // Review shows the server's folders, but covers are written after the
    // transfers that survive review. Test those final memberships separately.
    if(!conflict(data) || !data.pending.some(e=>e.cover))return valid;
    const pending=data.pending.filter(e=>!e.cover && valid(e));
    const planned=project({...data,items:data.items.map(r=>({...r})),pending,
      base:data.revision,rejected:false});
    const final=baseline(planned);
    return e=>e.cover?final(e)!==undefined:valid(e);
  }
  const norm=s=>s.normalize("NFKC").toLocaleLowerCase().trim();
  function collides(data,e){
    return data.groups.some(g=>!g.draft && g.id!==e.rename && g.category===e.category && norm(g.name)===norm(e.name));
  }
  function compare(data,e,valid=applicable(data)){
    if(unavailable(data,e))return "文件已不可用，无法更新这项设置。";
    const group=data.groups.find(g=>g.id===destination(e));
    if(e.convert){
      const label=e.enabled?"设为漫画合集":"恢复普通文件夹";
      return label+" · "+e.total+" 项。"+(valid(e)?"分组归属与顺序未变。":"名称、分话或顺序已变，暂停转换。");
    }
    if(e.cover){
      const labels={auto:"自动选取",icon:"仅图标",pick:"指定文件"};
      if(!valid(e))return group?"指定的封面文件已隐藏、失效或移出该组。":"原分组已移除，无法设置封面。";
      if(!group)return "新文件夹封面 · "+labels[e.mode];
      return "本机封面 · "+labels[e.mode]+"，服务器 · "+labels[group.coverMode || "auto"]+
        (group.name!==e.name?"，已改名为「"+group.name+"」":"")+"。";
    }
    if(e.transfer){
      const label=g=>data.groups.find(r=>r.id===g)?.name;
      if(e.comic)return "从「"+(label(e.transfer) || e.sourceName)+"」移到「"+(label(e.into) || e.name)+"」 · "+e.entries.length+" 话。"+
        (valid(e)?"两套话序均未变化，可保留本机移动。":"合集、成员或话序已变化，已暂停整批移动。请按新目录重新选择。");
      const detail="从「"+(label(e.transfer) || e.sourceName)+"」移到「"+(label(e.into) || e.name)+"」 · "+e.entries.length+" 项。";
      return detail+(baseline(data)(e)===undefined?
        "文件夹或成员已变化，整批移动暂停，请按新目录重新选择。":"保留本机将从原文件夹移出，其他分组和隐藏设置保留。");
    }
    if(e.create && e.append){
      if(!valid(e))return "分话已失效、被其他合集使用或话序不符，无法新建这套合集。";
      return "新建漫画合集 · "+e.append.length+" 话"+(collides(data,e)?"，服务器已有同名文件夹或合集，请改名。":"");
    }
    if(e.append){
      return "追加 "+e.append.length+" 话，移出 "+e.detach.length+" 话。"+(valid(e)?
        "合集与原话号未变化，可以保留本机选择。":"成员、话序或文件已变化。已暂停整批修改，请按新目录重新选择。");
    }
    if(e.sequence){
      const changed=baseline(data)(e)===undefined;
      const steps=e.moves.map(([,from,to])=>from+" → "+to).join("、");
      return "本机移动 "+steps+"。"+(changed?
        "整套话序、成员或可用性已变化。已暂停调序，请按新目录重新调整。":
        "整套话序未变化，保留本机后将按上述步骤移动。");
    }
    if(e.remove)return (group?"移除「"+group.name+"」":"分组已移除")+
      (conflict(data)?" · 已暂停移除，核对后如仍需移除请重新选择。":" · 移除不会删除原件。")+
      (group?.hidden?"该标签已隐藏，移除后部分文件会重新显示。":"");
    if(e.rename)return "本机将「"+e.previous+"」改为「"+e.name+"」 · "+
      (!group?"原分组已删除":group.manual?"已改为漫画合集":"服务器名称「"+group.name+"」")+
      (collides(data,e)?"，已有同名分组，请换个名称。":"");
    if(e.create){
      return collides(data,e)?"服务器已有同名分组，请为本机分组改名。":"本机新建"+(e.category==="tag"?"标签":"虚拟文件夹");
    }
    if(e.group){
      const item=data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind);
      const linked=(item?.serverGroups || item?.groups || []).includes(e.group);
      return (e.member?"加入":"移出")+"「"+e.groupName+"」 · "+
        (!group?"分组已删除":group.manual?"已改为漫画合集":group.draft?"新建分组":linked?"服务器已加入":"服务器未加入")+
        (group && group.name!==e.groupName?" · 已改名为「"+group.name+"」":"");
    }
    const remote=e.tag?group?.hidden:data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind)?.individual;
    const current=typeof remote!=="boolean"?"找不到原标签":remote?"隐藏":"未隐藏";
    return "本机"+(e.hidden?"隐藏":"恢复")+" · 服务器"+current+
      (group && group.name!==e.name?" · 已改名为「"+group.name+"」":"");
  }
  function choices(data,renames){
    const pending=data.pending.filter(applicable(data));
    for(const e of pending){
      if(!e.remove && !e.group && renames.has(destination(e)))e.name=renames.get(destination(e));
      if(e.append && e.create)checkSeriesName(e.name);
      if(renames.has(e.group))e.groupName=renames.get(e.group);
    }
    return pending;
  }
  function resolve(account,expected,keep,renames=new Map()){
    return update(account,expected,data=>{
      if(!conflict(data) || data.partial)throw Error("请先同步并核对整理设置。");
      // The review dialog explicitly lists skipped, no-longer-editable
      // targets. Never attach a removed group's files to its namesake.
      const pending=keep?choices(data,renames):[];
      return project({...data,base:data.revision,attempted:false,rejected:false,pending});
    });
  }
  async function submit(account,send,prior){
    const batch=await update(account,prior.stamp,data=>({...data,attempted:true}));
    const changes=batch.pending.map(wire);
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),8000);
    try{
      const response=await send("/me/organizer/copies","PUT",
        {owner:account,revision:batch.base,changes},abort.signal);
      if(response.owner!==account || typeof response.revision!=="string" || response.revision===batch.base)
        throw Error("未能核对整理设置，请重新同步。");
    }catch(e){
      if(e.status===400 || e.status===409)batch.rejected=true;
      else throw e;
    }finally{clearTimeout(timer);}
    // Read back all causes, including tags edited on another device. A
    // timed-out successful write is also acknowledged through this path.
    return batch;
  }
  function view(data,choice=""){
    const files=new Map(data?.items.map(r=>[id(r),r]));
    const labels=new Map(data?.groups.map(g=>[g.id,{...g}]));
    const single=new Map();
    for(const e of data?.pending || []){
      if(e.rename && !conflict(data) && labels.has(e.rename))labels.get(e.rename).name=e.name;
      else if(e.remove && !conflict(data))labels.delete(e.remove);
      else if(e.file && !e.group)single.set(id(e.file),e.hidden);
      else if(labels.has(e.tag))labels.get(e.tag).hidden=e.hidden;
    }
    const individual=r=>single.get(id(r)) ?? r.individual;
    const entry=item=>files.get(id(ref(item)));
    const visible=item=>{
      const r=entry(item);
      if(choice==="hidden")return !!r?.hidden;
      if(r?.hidden)return false;
      return !choice || !!r?.groups.includes(Number(choice));
    };
    const orders=new Map((data?.pending || []).filter(e=>e.sequence && !e.append).map(e=>[e.sequence,e]));
    const rosters=new Map((conflict(data)?[]:data?.pending || []).filter(e=>e.append).map(e=>[e.sequence,e]));
    // A single journal entry projects into two complete orders. It stays
    // indivisible for undo, conflict review, retries and address changes.
    if(!conflict(data))for(const e of data?.pending || []){
      const c=e.comic;
      if(!c)continue;
      rosters.set(e.transfer,{sequence:e.transfer,total:c.total,version:c.version,transfer:e.key,
        detach:e.entries.map((f,i)=>[f.id,c.numbers[i]]),append:[]});
      rosters.set(e.into,{sequence:e.into,total:c.targetTotal,version:c.targetVersion,transfer:e.key,
        detach:[],append:e.entries.map(f=>f.id)});
    }
    rosterSlots(files,rosters);
    const change=data && !conflict(data) && converting(data);
    if(change){
      // Only project onto view copies. The server's original sequence
      // and memberships must survive a cold start followed by undo.
      const group=change.convert,g=labels.get(group);
      if(g?.conversion){
        const order={convert:group,sequence:group,version:change.version,append:[],detach:[]};
        g.converting=true;
        g.manual=change.enabled;
        if(g.manual)g.roster=g.conversion;
        else delete g.roster;
        for(const [key,r] of files){
          if(r.kind!=="books" || !r.groups.includes(group))continue;
          if(g.manual){
            const number=r.convertSlots?.find(([gid])=>gid===group)?.[1];
            if(!number)continue;
            files.set(key,{...r,sequence:{group,number,total:g.roster.total,version:order.version}});
            order.append.push(r.id);
          }else{
            order.detach.push([r.id,r.sequence?.number]);
            files.set(key,{...r,sequence:undefined});
          }
        }
        rosters.set(group,order);
      }
    }
    const orderable=!change && data?.issueOrder && !data.partial && !conflict(data) && !data.attempted;
    const covers=new Map();
    if(!conflict(data))for(const e of data?.pending || [])if(e.cover)covers.set(e.cover,e);
    const canCover=!!data?.coverEdits && !conflict(data) && !data.partial && !data.attempted;
    // A pending hide or reorder can change the set of remotely visible
    // issues. Use only this device until the whole directory is reconciled.
    const guides=data && !data.partial && !data.pending?.length && !conflict(data) ? data.issueGuides : null;
    const issueGuides=new Map((guides || []).map(g=>[g.key,g]));
    return {visible,choice,labels,entry,individual,issueGuides,orders,rosters,orderable,covers,canCover,revision:data?.revision,stamp:data?.stamp};
  }
  function sameFiles(data,refs){
    return data?.items.length===refs.length && refs.every((r,n)=>id(r)===id(data.items[n]));
  }
  function retainPending(refs,prior){
    // A removed local download must not silently drop an unsent choice.
    // Retain just its identity until the batch is settled.
    const known=new Set(refs.map(id));
    for(const e of prior?.pending || []){
      const files=e.append?rosterIds(e).map(id=>({id,kind:"books"})):e.transfer?e.entries:e.sequence?e.moves.map(([id])=>({id,kind:"books"})):[e.selected || e.file || e.anchor];
      for(const file of files)if(file && !known.has(id(file))){refs.push(file);known.add(id(file));}
    }
  }
  async function snapshot(account,send,refs,check){
    const groups=new Map(),items=[],guides=new Map();
    let revision,directory,managed=false,issueOrder=true,issueRosters=true,issueTransfers=true,issueCreation=true,issueConversion=true,folderMoves=true,coverEdits=true;
    for(let i=0;i<Math.max(1,refs.length);i+=256){
      const batch=refs.slice(i,i+256);
      const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),6000);
      let next;
      try{
        // Older services ignore this query and keep returning plain groups.
        const path="/me/organizer/copies?visibility=1&sequence=1&rosters=1&conversion=1&transfers=1&covers=1&coverEdits=1"+(check?"&availability=1":"")+(!i?"&directory=1&manage=1":"")+(batch.some(r=>r.kind==="books")?"&comics=1&issueGuides=1&issueKeys=1":"");
        next=await send(path,"POST",{owner:account,items:batch,revision},abort.signal);
      }finally{clearTimeout(timer);}
      if(next.owner!==account || typeof next.revision!=="string" ||
        (revision!==undefined && next.revision!==revision) || next.items.length!==batch.length ||
        next.items.some((item,n)=>id(item)!==id(batch[n]) || typeof item.hidden!=="boolean" ||
          !Array.isArray(item.groups)))throw Error("下载分组已变更，请重新同步。");
      if(Array.isArray(next.issueGuides))for(const g of next.issueGuides){
        if(!/^[a-f0-9]{64}$/.test(g?.key) || !/^[a-f0-9]{64}$/.test(g.version) ||
           !Array.isArray(g.numbers) || g.numbers.length>32768 || typeof g.states!=="string" ||
           g.states.length!==g.numbers.length || !/^[nrpf]+$/.test(g.states) ||
           g.numbers.some(n=>n!==null && (!Number.isSafeInteger(n) || n<0)))continue;
        if(g.bindings && (!Array.isArray(g.bindings) || g.bindings.length!==g.numbers.length ||
          g.bindings.some(k=>typeof k!=="string" || !/^[a-f0-9]{64}$/.test(k))))delete g.bindings;
        const old=guides.get(g.key);
        if(!guides.has(g.key))guides.set(g.key,g);
        else if(old?.version!==g.version || old.states!==g.states)guides.set(g.key,null);
      }
      if(next.issueOrder!==true)issueOrder=false;
      if(next.issueRosters!==true)issueRosters=false;
      if(next.issueConversion!==true)issueConversion=false;
      if(i && issueConversion && directory){
        const prior=new Map(directory.map(g=>[g.id,g.conversion]));
        for(const g of next.groups)if(g.category==="folder" && (g.conversion?.version!==prior.get(g.id)?.version ||
          g.conversion?.blocked!==prior.get(g.id)?.blocked))throw Error("转换顺序已变化，请重新同步。");
      }
      if(next.issueCreation!==true)issueCreation=false;
      if(next.issueTransfers!==true)issueTransfers=false;
      if(next.folderMoves!==true)folderMoves=false;
      if(next.coverEdits!==true)coverEdits=false;
      if(i===0 && Array.isArray(next.directory)){
        if(next.directory.some(g=>!Number.isSafeInteger(g.id) || !g.id || typeof g.name!=="string" ||
          !["tag","folder"].includes(g.category) || typeof g.hidden!=="boolean" || typeof g.manual!=="boolean"))
          throw Error("分组目录无效，请重新同步。");
        directory=next.directory;
        managed=next.groupManagement===true;
      }
      revision=next.revision;
      for(const group of next.groups)groups.set(group.id,group);
      items.push(...next.items);
    }
    if(directory){
      const known=new Set(directory.map(g=>g.id));
      if(items.some(r=>r.groups.some(g=>!known.has(g))))throw Error("分组目录不完整，请重新同步。");
    }
    issueRosters=issueRosters && issueOrder && !!directory && directory.every(g=>!g.manual ||
      Number.isSafeInteger(g.roster?.total) && g.roster.total>=0 && /^[a-f0-9]{64}$/.test(g.roster.version) &&
      /^[a-f0-9]{64}$/.test(g.roster.key));
    issueConversion=issueConversion && issueRosters && directory.every(g=>g.category!=="folder" ||
      Number.isSafeInteger(g.conversion?.total) && g.conversion.total>=0 &&
      /^[a-f0-9]{64}$/.test(g.conversion.version) && /^[a-f0-9]{64}$/.test(g.conversion.key));
    coverEdits=coverEdits && !!directory && directory.every(g=>["auto","pick","icon"].includes(g.coverMode) &&
      g.iconOnly===(g.coverMode==="icon"));
    return {owner:account,revision,items,issueGuides:[...guides.values()].filter(Boolean),managed,issueOrder,issueRosters,issueConversion,issueCreation:issueCreation && issueRosters && !!directory,issueTransfers:issueTransfers && issueRosters && folderMoves,folderMoves,coverEdits,editable:!!directory,groups:directory || [...groups.values()],stamp:stamp()};
  }
  function reconcile(result,prior){
    const {revision,items}=result;
    if(prior?.pending?.length){
      if(prior.pending.some(e=>e.cover) && !result.coverEdits)throw Error("请升级服务器再同步分组封面。");
      if(converting(prior) && !result.issueConversion)throw Error("请更新服务器再同步合集转换。");
      if(prior.pending.some(e=>e.create && e.append) && !result.issueCreation)throw Error("请更新服务器再同步新建漫画合集。");
      if(prior.pending.some(e=>e.comic) && !result.issueTransfers)throw Error("请更新服务器再同步跨合集移动。");
      if(prior.pending.some(e=>e.transfer) && !result.folderMoves)throw Error("请升级服务器再同步文件夹移动。");
      if(prior.pending.some(e=>e.append) && !result.issueRosters)throw Error("请更新服务器再同步合集成员。");
      if(prior.pending.some(e=>e.sequence) && !result.issueOrder)throw Error("请升级服务器再同步话序。");
      if((prior.pending.some(manages) && !result.managed) || (organizing(prior) && !result.editable) || items.some(r=>typeof r.individual!=="boolean") ||
        result.groups.some(g=>typeof g.hidden!=="boolean"))throw Error("请更新服务器再同步整理设置。");
      const raw=baseline(result);
      const pending=prior.pending.filter(e=>prior.base===revision || raw(e)!==desired(e));
      if(pending.length){
        Object.assign(result,{pending,base:prior.base,rejected:prior.rejected && prior.base===revision,attempted:prior.attempted});
        project(result);
      }
    }
    return result;
  }
  async function save(account,send,refs,prior){
    const result=reconcile(await snapshot(account,send,refs,!!prior?.pending?.length),prior);
    const {revision}=result;
    // A slow response cannot replace a newer edit, even across tabs.
    const saved=await readerDeviceSession.updatePreference(key(account),live=>
      (live?.stamp===prior?.stamp)?result:live);
    if(saved===result && (JSON.stringify(prior?.issueGuides)!==JSON.stringify(result.issueGuides) ||
      prior?.revision!==revision || prior?.editable!==result.editable || prior?.managed!==result.managed || prior?.issueConversion!==result.issueConversion || prior?.issueCreation!==result.issueCreation || prior?.issueTransfers!==result.issueTransfers || prior?.issueRosters!==result.issueRosters || prior?.issueOrder!==result.issueOrder || prior?.folderMoves!==result.folderMoves || prior?.coverEdits!==result.coverEdits || prior?.partial || prior?.rejected ||
      prior?.pending?.length!==result.pending?.length || !sameFiles(prior,refs))){
      announce(result.stamp);
    }
    return saved;
  }
  async function refresh(account,send,books,media,force,prior){
    const refs=[...books.map(b=>({kind:"books",id:b.id})),...media.filter(m=>
      !m.library && mediaKind[m.kind]).map(ref)];
    retainPending(refs,prior);
    // With a pending destructive edit, read the directory first. This
    // catches a server downgrade or a changed revision before issuing a PUT.
    // A concurrent edit after this check is still rejected by the write.
    // A missing response also needs a read before retry, including ordinary
    // membership edits. A newer revision may already contain our entire batch.
    if(prior?.pending?.length && (prior.attempted || prior.pending.some(e=>e.convert || e.sequence || e.transfer || e.cover)) &&
       !conflict(prior) && (force || !prior.attempted)){
      const probe=[];
      retainPending(probe,prior);
      const latest=await snapshot(account,send,probe,true);
      if(!latest.coverEdits && prior.pending.some(e=>e.cover))throw Error("请升级服务器再同步分组封面。");
      if(converting(prior) && !latest.issueConversion)throw Error("请更新服务器再同步合集转换。");
      if(!latest.issueCreation && prior.pending.some(e=>e.create && e.append))throw Error("请更新服务器再同步新建漫画合集。");
      if(!latest.issueTransfers && prior.pending.some(e=>e.comic))throw Error("请更新服务器再同步跨合集移动。");
      if(!latest.folderMoves && prior.pending.some(e=>e.transfer))throw Error("请升级服务器再同步文件夹移动。");
      if(!latest.issueRosters && prior.pending.some(e=>e.append))throw Error("请更新服务器再同步合集成员。");
      if(!latest.issueOrder && prior.pending.some(e=>e.sequence))throw Error("请升级服务器再同步话序。");
      if(latest.revision!==prior.base)return save(account,send,refs,prior);
    }
    if(prior?.pending?.some(manages) && !conflict(prior) && (force || !prior.attempted)){
      const latest=await snapshot(account,send,refs.slice(0,1),true);
      if(!latest.managed)throw Error("请更新服务器再同步整理设置。");
      if(latest.revision!==prior.base)return save(account,send,refs,prior);
    }
    if(prior?.pending?.length && !conflict(prior) && (force || !prior.attempted)){
      prior=await submit(account,send,prior);
      force=true;
    }
    if(!refs.length && !prior?.items.length && !prior?.managed)return prior;
    if(!force && !prior?.partial && sameFiles(prior,refs))return prior;
    return save(account,send,refs,prior);
  }
  async function afterEdit(account,revision,send){
    // A download in another tab may have committed first. Re-read the
    // server once for the new set of IDs, never replay the user's edit.
    let prior=await read(account);
    for(let attempt=0;attempt<2;attempt++){
      if((!prior?.items.length && !prior?.managed) || prior.revision===revision)return;
      prior=await save(account,send,prior.items.map(({kind,id})=>({kind,id})),prior);
    }
    if(prior?.items.length && prior.revision!==revision)throw Error("请在离线书房同步分组。");
  }
  // A pending hide also pauses the transfer while its server write is
  // unresolved. A pending restore cannot bypass a server-side hold.
  async function holdPending(account,rows){
    const data=await read(account);
    if(!data?.pending?.length)return;
    const hidden=new Set(data.pending.filter(e=>e.hidden).map(target));
    const active=view(data);
    for(const e of data.pending){
      if(e.member && active.labels.get(e.group)?.hidden)hidden.add(id(e.file));
    }
    for(const row of rows){
      if(hidden.has(id(row)) || row.groups?.some(g=>hidden.has("tag/"+g)))row.hidden=true;
    }
  }
  // A queue can outlive the picker, and a large file can take hours. Check
  // one immutable ID without treating this reply as a full inventory refresh.
  async function checkFile(account,send,item,signal,stamp){
    const file=ref(item);
    if(!file.kind || (item.kind && !mediaKind[item.kind]))throw Error("无法确认文件类型。");
    const state=await send("/me/organizer/copies","POST",{owner:account,items:[file]},signal);
    const row=state?.items?.[0];
    if(state?.owner!==account || typeof state.revision!=="string" ||
       !Array.isArray(state.items) || state.items.length!==1 || row?.kind!==file.kind ||
       row.id!==file.id || typeof row.hidden!=="boolean")throw Error("无法核对文件隐藏状态，请重试。");
    if(row.hidden){
      // If the connection drops before the full refresh, remember this
      // restriction without promoting the rest of a stale snapshot.
      const saved=await readerDeviceSession.updatePreference(key(account),live=>{
        if(signal.aborted || live?.stamp!==stamp || (live && live.owner!==account))return live;
        const items=live?.items || [];
        const at=items.findIndex(r=>id(r)===id(file));
        if(at>=0 && items[at].hidden)return live;
        const mask={...file,hidden:true,groups:[]};
        if(at<0)items.push(mask);else items[at]=mask;
        return {...live,owner:account,items,groups:live?.groups || [],partial:true,
          stamp:crypto.getRandomValues(new Uint32Array(4)).join("-")};
      });
      if(saved?.partial && saved.stamp!==stamp)announce(saved.stamp);
    }
    if(!row.hidden)await holdPending(account,[row]);
    return {hidden:row.hidden,revision:state.revision};
  }
  return {read,refresh,afterEdit,view,checkFile,holdPending,notification,edit,groupBatch,saveBatch,undoBatch,manage,cover,transfer,order,shifted,convert,conversionPlan,roster,rosterPlan,rosterIds,resolve,conflict,newId,organizing,
    applicable,collides,compare,choices,wire,snapshot,update,project,baseline,desired,
    remaining:data=>Math.max(0,200-size(data.pending || []))};
})();
