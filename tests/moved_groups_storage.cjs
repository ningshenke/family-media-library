// Run both installed scripts with a deterministic, isolated preference store.
// Android UI and HTTP are exercised separately in moved_groups.py.
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const assert=require("node:assert/strict");
let db;
const owner="account";
const context=vm.createContext({crypto:require("node:crypto").webcrypto,AbortController,setTimeout,clearTimeout,
  readerDeviceSession:{
    readPreference:async key=>key==="copyGroups:"+owner?structuredClone(db):null,
    async updatePreference(key,fn){
      assert.equal(key,"copyGroups:"+owner);
      const result=fn(structuredClone(db));
      db=structuredClone(result);
      return result;
    }
  }
});
for(const f of ["web/offline/group-cache.js","apps/android/app/src/main/assets/relocation/groups.js"]){
  vm.runInContext(fs.readFileSync(path.join(__dirname,"..",f),"utf8"),context,{filename:f});
}
const [api,bridge]=vm.runInContext("[copyGroups,movedGroups]",context);
const move=(op,input={})=>bridge("group"+op,owner,input);
const file=n=>({kind:"books",id:"copy-"+n});
const id=api.newId();
const create={create:id,anchor:file(1),category:"tag",name:"读过"};
const link={group:id,member:true,file:file(1),name:"北风",groupName:create.name};
const single={file:file(2),hidden:true,name:"晚霞"};
const hide={tag:id,hidden:true,name:create.name,anchor:file(1)};
const existing={id:3,category:"tag",name:create.name,hidden:false,manual:false};
const record=n=>({...file(n),individual:false,hidden:false,groups:[],available:true});
const original=()=>({owner,revision:"old",stamp:"first",editable:true,groups:[],
  items:Array.from({length:260},(_,n)=>record(n+1))});

async function scan(groups,revision,options={}){
  let r=await move("Begin",{stamp:options.expected}),count=0;
  while(r.items){
    const items=r.items.map(f=>{
      const n=Number(f.id.slice(5));
      const row=record(n);
      if(options.links?.[n-1])row.groups=options.links[n-1];
      if(options.rosters)row.rosterFile=true;
      if(options.convert && n<=3){
        row.groups=[15];row.convertSlots=[[15,n]];
      }
      if(options.sequence?.[n-1]){
        row.sequence={group:15,number:options.sequence[n-1],total:3,version:options.version};
        row.groups=[15];
      }
      if(options.pair?.[n]){
        const [group,number]=options.pair[n],meta=groups.find(g=>g.id===group).roster;
        row.sequence={group,number,total:meta.total,version:meta.version};
        row.groups=[group];
      }
      if(n===1 && options.applied){row.groups=[id];row.hidden=true;}
      if(n===2 && options.missing)row.available=false;
      if(options.coverEdits && row.available)row.coverFor=n===options.picked?[10]:[];
      return row;
    });
    const page={owner,revision,folderMoves:!!options.folderMoves,issueOrder:!!options.sequence,groupManagement:!!options.managed,groups:[],items};
    if(options.rosters)page.issueRosters=true;
    if(options.convert)page.issueConversion=true;
    if(options.creation)page.issueCreation=true;
    if(options.pair)page.issueTransfers=true;
    if(options.coverEdits)page.coverEdits=true;
    if(count===0)page.directory=groups;
    if(count===1 && options.stale)page.revision="other";
    r=await move("Page",{reply:page});
    count++;
  }
  assert.equal(count,2);
  return r;
}

(async()=>{
  db=original();
  await api.edit(owner,db.stamp,[create,link,hide,single]);
  const initial=structuredClone(db);
  await assert.rejects(scan([existing],"new",{stale:true}),/变更/);
  assert.deepEqual(db,initial);
  const review=await scan([existing],"new",{missing:true});
  assert.equal(review.rows.length,4);
  assert.equal(review.rows[0].rename,String(id));
  assert(review.rows[3].skip && review.rows[3].detail.includes("不可用"));
  await assert.rejects(move("Stage",{...review,names:{}}),/名称/);
  assert.deepEqual(db,initial);
  await scan([existing],"new",{missing:true});
  const staged=await move("Stage",{...review,names:{[id]:"再读"}});
  assert.equal(staged.changes.length,3);
  assert.equal(staged.changes[0].name,"再读");
  assert.equal(staged.changes[1].group,id);
  assert.equal(staged.changes[2].tag,id);
  assert.equal(db.pending.length,4);
  const rejected=await scan([existing],"saved",{expected:staged.stamp});
  await assert.rejects(move("Finish",{...rejected,changes:staged.changes}),/变化/);
  assert.equal(db.pending.length,4);
  const applied=[existing,{...existing,id,name:"再读",hidden:true}];
  const next=await scan(applied,"saved",{missing:true,applied:true});
  assert.equal(next.matched,3);
  assert.equal(next.rows.length,1);
  assert(next.rows[0].skip);
  await move("Finish",next);
  assert(!db.pending && db.items[0].hidden && !db.items[1].hidden);
  assert.deepEqual(db.items[0].groups,[id]);
  db=initial;
  const adopt=await scan([],"other");
  db.stamp="other-tab";
  await assert.rejects(move("Finish",adopt),/变化/);
  assert.equal(db.pending.length,4);
  const latest=await scan([],"other");
  await move("Finish",latest);
  assert(!db.pending && db.groups.length===0 && !db.items.some(r=>r.hidden));
  db={...original(),managed:true,groups:[existing,{...existing,id:5,name:"星光"}]};
  await api.manage(owner,db.stamp,3,"rename","河流");
  await api.manage(owner,db.stamp,5,"remove");
  await assert.rejects(scan([existing],"new"),/更新新地址/);
  const other=[{...existing,name:"更名"},{...existing,id:5,name:"留下"},{...existing,id:7,name:"河流"}];
  const mismatch=await scan(other,"new",{managed:true});
  assert(mismatch.rows[0].rename==="3" && mismatch.rows[1].skip && mismatch.rows[1].detail.includes("暂停移除"));
  const renamed=await move("Stage",{...mismatch,names:{"3":"山川"}});
  assert.equal(renamed.changes.length,1);
  assert.equal(renamed.changes[0].rename,3);
  assert.equal(renamed.changes[0].name,"山川");
  const later=await scan([{...existing,name:"山川"},...other.slice(1)],"latest",{managed:true});
  await move("Finish",{...later,changes:renamed.changes});
  assert(!db.pending && db.groups[1].name==="留下");
  // Even if the last local download is removed, group-only changes
  // must survive the address change and be verified against the server.
  db.items=[];
  await api.manage(owner,db.stamp,5,"remove");
  const empty=await move("Begin");
  assert.equal(empty.items.length,0);
  const report=await move("Page",{reply:{owner,revision:"latest",groupManagement:true,
    directory:db.groups,groups:[],items:[]}});
  assert(!report.rows[0].skip);
  const removed=await move("Stage",{...report,names:{}});
  assert.equal(removed.changes[0].remove,5);
  await move("Begin");
  const confirmed=await move("Page",{reply:{owner,revision:"final",groupManagement:true,
    directory:db.groups.filter(r=>r.id!==5),groups:[],items:[]}});
  await move("Finish",{...confirmed,changes:removed.changes});
  assert(!db.pending && !db.groups.some(r=>r.id===5));
  db={...original(),managed:true,groups:[existing,{...existing,id:5,name:"星光"}]};
  await api.edit(owner,db.stamp,[{...link,group:3},{...hide,tag:3}]);
  await api.manage(owner,db.stamp,3,"rename","明天");
  assert(db.items[0].hidden && api.view(db).labels.get(3).name==="明天");
  await api.manage(owner,db.stamp,3,"remove");
  assert.equal(db.pending.length,1);
  assert.equal(db.pending[0].name,"明天");
  assert(!db.items[0].hidden && !api.view(db).labels.has(3));
  assert.equal(JSON.stringify(api.wire(db.pending[0])),JSON.stringify({remove:3}));
  await assert.rejects(api.manage(owner,db.stamp,5,"rename","明天"),/同名/);
  await api.manage(owner,db.stamp,3,"undo");
  assert(db.items[0].hidden && api.view(db).labels.get(3).name==="明天");
  assert.equal(db.pending.length,3);
  assert.equal(db.pending.find(e=>e.group).groupName,"明天");
  console.log("PASS restore hidden tag, staged rename and pending links on undo");
  const collection={...existing,id:15,category:"folder",name:"山行",manual:true};
  const source={sequence:[1,2,3],version:"original"};
  db=original();
  await move("Finish",await scan([collection],"old",source));
  const originalList=structuredClone(db);
  const tagLink={...link,group:3};
  db.groups.push(existing);
  await api.edit(owner,db.stamp,[tagLink,{...hide,tag:3}]);
  await api.order(owner,db.stamp,15,[["copy-2",2,1]]);
  assert.equal(db.pending.length,3);
  assert(db.items[0].hidden && api.view(db).orders.has(15));
  await api.order(owner,db.stamp,15,[]);
  assert.equal(db.pending.length,2);
  assert(db.items[0].hidden && !api.view(db).orders.has(15));
  db=originalList;
  const initialOrder=db.stamp;
  const moves=[["copy-3",3,1],["copy-2",3,2]];
  await assert.rejects(api.order(owner,initialOrder,15,[moves[0],["copy-2",2,1]]),/变化/);
  await api.order(owner,initialOrder,15,moves);
  await assert.rejects(api.order(owner,initialOrder,15,[]),/变化/);
  await assert.rejects(scan([collection],"new"),/更新新地址/);
  const changed=await scan([collection],"different",{sequence:[2,3,1],version:"other"});
  assert(changed.rows[0].skip && changed.rows[0].detail.includes("暂停调序"));
  const titled=[{...collection,name:"踏青"}];
  const same=await scan(titled,"new",source);
  assert(!same.rows[0].skip && same.changed);
  const arranged=await move("Stage",{...same,names:{}});
  assert.equal(JSON.stringify(arranged.changes),JSON.stringify([{sequence:15,version:source.version,moves}]));
  const partial=await scan(titled,"incomplete",{sequence:[2,3,1],version:"other"});
  await assert.rejects(move("Finish",{...partial,changes:arranged.changes}),/变化/);
  assert(db.pending && db.attempted);
  const done=await scan(titled,"applied",{sequence:[3,2,1],version:"done"});
  assert.equal(done.matched,1);
  await move("Finish",{...done,changes:arranged.changes});
  assert(!db.pending && db.items[0].sequence.number===3);
  console.log("PASS offline comic moves, stale tab, downgrade, rename, changed order and full readback");
  const rosterDir=version=>[{...collection,roster:{version,total:3,key:"a".repeat(64)}}];
  const rosterSource={sequence:[1,2,3],version:"b".repeat(64),rosters:true};
  const rosterTarget={sequence:[1,null,2,3],version:"c".repeat(64),rosters:true};
  db=original();
  await move("Finish",await scan(rosterDir(rosterSource.version),"old",rosterSource));
  await api.roster(owner,db.stamp,15,[{id:"copy-2",member:false}]);
  await api.roster(owner,db.stamp,15,[{id:"copy-4",member:true}]);
  assert.equal(api.remaining(db),198);
  assert.equal(api.view(db).entry(file(3)).sequence.number,2);
  assert.equal(api.view(db).entry(file(4)).sequence.number,3);
  assert.equal(api.view(db).entry(file(2)).sequence,null);
  await assert.rejects(api.order(owner,db.stamp,15,moves),/同步/);
  await assert.rejects(scan([collection],"old",source),/更新新地址/);
  // Both edits must travel even when the corresponding downloads were removed.
  db.items=db.items.filter(r=>r.id!=="copy-4" && r.id!=="copy-2");
  const reviewed=await scan(rosterDir(rosterSource.version),"old",rosterSource);
  assert(!reviewed.rows[0].skip);
  const stagedRoster=await move("Stage",{...reviewed,names:{}});
  assert.deepEqual(structuredClone(stagedRoster.changes),[{roster:15,version:rosterSource.version,
    detach:[["copy-2",2]],append:["copy-4"]}]);
  const unchangedRoster=await scan(rosterDir(rosterSource.version),"different",rosterSource);
  await assert.rejects(move("Finish",{...unchangedRoster,changes:stagedRoster.changes}),/变化/);
  assert(db.pending && db.attempted);
  const completed=await scan(rosterDir(rosterTarget.version),"new",rosterTarget);
  assert.equal(completed.matched,1);
  await move("Finish",{...completed,changes:stagedRoster.changes});
  assert(!db.pending && db.items.find(r=>r.id==="copy-4").sequence.number===3);
  console.log("PASS offline roster edits, order interlock, removed copies, downgrade and address change");
  {
    const meta={version:"b".repeat(64),key:"a".repeat(64),total:3,blocked:null};
    const folder={...collection,manual:false,conversion:meta};
    const series={...folder,manual:true,roster:meta};
    const before={rosters:true,sequence:[],convert:true};
    const after={...before,sequence:[1,2,3],version:meta.version};
    db=original();
    await move("Finish",await scan([folder],"initial",before));
    await api.convert(owner,db.stamp,15);
    assert.equal(api.remaining(db),199);
    assert.equal(api.view(db).entry(file(2)).sequence.number,2);
    assert.equal(api.view(db).labels.get(15).manual,true);
    await assert.rejects(api.edit(owner,db.stamp,[{group:15,file:file(1),member:false}]),/转换/);
    await assert.rejects(api.manage(owner,db.stamp,15,"remove"),/转换/);
    await assert.rejects(api.order(owner,db.stamp,15,[]),/转换/);
    await assert.rejects(scan([folder],"old",{...before,convert:false}),/更新新地址/);
    const blocked=await scan([{...folder,conversion:{...meta,blocked:"assigned"}}],"changed",before);
    assert(blocked.rows[0].skip);
    const review=await scan([folder],"initial",before);
    const staged=await move("Stage",{...review,names:{}});
    assert.deepEqual(structuredClone(staged.changes),[{convert:15,enabled:true,version:meta.version}]);
    const wrong=await scan([{...series,roster:{...meta,version:"d".repeat(64)}}],"wrong",after);
    await assert.rejects(move("Finish",{...wrong,changes:staged.changes}),/变化/);
    assert(db.pending && db.attempted);
    const ready=await scan([series],"applied",after);
    await move("Finish",{...ready,changes:staged.changes});
    await api.convert(owner,db.stamp,15);
    assert(!api.view(db).entry(file(1)).sequence && !api.view(db).labels.get(15).manual);
    await api.convert(owner,db.stamp,15);
    assert.equal(api.view(db).entry(file(1)).sequence.number,1);
    await api.convert(owner,db.stamp,15);
    const disable=await move("Stage",{...await scan([series],"applied",after),names:{}});
    await move("Finish",{...await scan([folder],"back",before),changes:disable.changes});
    assert(!db.pending && !db.groups[0].manual);
    console.log("PASS folder conversion, overlap guards, downgrade, both directions and address recovery");
  }
  {
    const opts={rosters:true,sequence:[],creation:true};
    const group=api.newId(),name="远游",chapters=["copy-2","copy-1"];
    const edits=chapters.map(id=>({id,member:true}));
    db=original();
    await move("Finish",await scan([],"old",opts));
    const save=(items,title=name)=>api.roster(owner,db.stamp,group,items,title);
    await assert.rejects(save(edits.slice(1)),/至少/);
    await assert.rejects(save(edits,"远\\游"),/斜杠/);
    await assert.rejects(save(db.items.slice(0,200).map(r=>({id:r.id,member:true}))),/200/);
    await save(edits);
    assert.equal(api.remaining(db),197);
    assert.equal(api.view(db).entry(file(2)).sequence.number,1);
    await assert.rejects(api.roster(owner,db.stamp,group,[{id:file(2).id,member:false}]),/至少/);
    await assert.rejects(api.roster(owner,db.stamp,api.newId(),edits,"旅行"),/另一套/);
    await api.roster(owner,db.stamp,group,[{id:file(3).id,member:true}]);
    assert.equal(api.view(db).entry(file(3)).sequence.number,3);
    await api.roster(owner,db.stamp,group,[{id:file(3).id,member:false}]);
    await assert.rejects(scan([],"old",{...opts,creation:false}),/更新新地址/);
    const collision=await scan([{...collection,id:group,manual:false}],"new",opts);
    assert(collision.rows[0].skip);
    const reviewed=await scan([],"old",opts);
    const staged=await move("Stage",{...reviewed,names:{}});
    assert.deepEqual(structuredClone(staged.changes),[{collection:group,name,chapters}]);
    const made=[{...collection,id:group,name,roster:{version:"c".repeat(64),total:2,key:"a".repeat(64)}}];
    const wrong=await scan(made,"new",{...opts,pair:{1:[group,1],2:[group,2]}});
    await assert.rejects(move("Finish",{...wrong,changes:staged.changes}),/变化/);
    assert(db.pending && db.attempted);
    const done=await scan(made,"new",{...opts,pair:{1:[group,2],2:[group,1]}});
    assert.equal(done.matched,1);
    await move("Finish",{...done,changes:staged.changes});
    assert(!db.pending && db.items.find(f=>f.id==="copy-1").sequence.number===2);
    console.log("PASS new series guards, local edits, downgrade, collision, wrong order and address recovery");
  }
  {
    const pair=(after=false)=>[
      {...collection,roster:{version:(after?"c":"a").repeat(64),total:after?1:3,key:"a".repeat(64)}},
      {...collection,id:16,name:"远游",roster:{version:(after?"d":"b").repeat(64),total:after?4:2,key:"b".repeat(64)}}
    ];
    const beforeMove={folderMoves:true,rosters:true,sequence:[],pair:{1:[15,1],2:[15,2],3:[15,3]}};
    const afterMove={...beforeMove,pair:{1:[16,4],2:[15,1],3:[16,3]}};
    db=original();
    await move("Finish",await scan(pair(),"old",beforeMove));
    const sendIssues={source:15,into:16,entries:[file(3),file(1)],comic:true};
    await api.transfer(owner,db.stamp,sendIssues);
    assert.equal(api.remaining(db),198);
    assert.equal(api.view(db).entry(file(1)).sequence.number,4);
    await assert.rejects(api.order(owner,db.stamp,16,[]),/同步/);
    await assert.rejects(api.roster(owner,db.stamp,15,null),/撤销/);
    await assert.rejects(api.transfer(owner,db.stamp,sendIssues),/撤销/);
    await assert.rejects(scan(pair(),"old",{...beforeMove,pair:null}),/更新新地址/);
    const changedDest=pair();
    changedDest[1].roster.version="e".repeat(64);
    const paused=await scan(changedDest,"new",beforeMove);
    assert(paused.rows[0].skip && paused.rows[0].detail.includes("暂停整批移动"));
    db.items=db.items.filter(f=>f.id!=="copy-3");
    const reviewedMove=await scan(pair(),"old",beforeMove);
    const moved=await move("Stage",{...reviewedMove,names:{}});
    assert.deepEqual(structuredClone(moved.changes),[{relocate:15,into:16,version:"a".repeat(64),
      targetVersion:"b".repeat(64),issues:[["copy-3",3],["copy-1",1]]}]);
    const wrong=await scan(pair(true),"new",{...afterMove,pair:{1:[16,3],2:[15,1],3:[16,4]}});
    await assert.rejects(move("Finish",{...wrong,changes:moved.changes}),/变化/);
    assert(db.pending && db.attempted);
    const acknowledged=await scan(pair(true),"new",afterMove);
    assert.equal(acknowledged.matched,1);
    await move("Finish",{...acknowledged,changes:moved.changes});
    assert(!db.pending && db.items.find(f=>f.id==="copy-3").sequence.number===3);
    console.log("PASS cross-collection guards, downgrade, lost copy, stale target and exact readback");
  }
  const src={...existing,category:"folder",id:10,name:"途中"};
  const dst={...src,id:11,name:"车上"};
  const library=[src,dst,existing];
  const from={managed:true,folderMoves:true,links:[[10,3],[10,11],[10]]};
  db=original();
  await move("Finish",await scan(library,"before",from));
  const home=structuredClone(db);
  const request={source:10,into:11,entries:[file(1),file(2)]};
  const allCopies=db.items.slice(0,200).map(({kind,id})=>({kind,id}));
  for(const r of db.items)r.groups=[10];
  await assert.rejects(api.transfer(owner,db.stamp,{source:10,name:"新建",entries:allCopies}),/200/);
  await api.transfer(owner,db.stamp,{...request,entries:allCopies});
  assert.equal(api.remaining(db),0);
  await assert.rejects(api.edit(owner,db.stamp,[single]),/200/);
  await assert.rejects(api.transfer(owner,home.stamp,{undo:db.pending[0].key}),/变化/);
  // A download can be cleared before reconnect. Keep the pending IDs, but
  // do not put the downloaded files back or keep the whole old inventory.
  db.items=[];
  const refs=await move("Begin");
  assert.deepEqual(Array.from(refs.items,r=>r.id),allCopies.map(r=>r.id));
  assert.equal(refs.items[0].kind,"books");
  db=structuredClone(home);
  await api.transfer(owner,db.stamp,request);
  assert.deepEqual(db.items[0].groups,[3,11]);
  assert.deepEqual(db.items[1].groups,[11]);
  await assert.rejects(api.manage(owner,db.stamp,11,"remove"),/撤销/);
  await assert.rejects(api.edit(owner,db.stamp,[{...link,group:10}]),/撤销/);
  await api.edit(owner,db.stamp,[{...hide,tag:3}]);
  await api.transfer(owner,db.stamp,{undo:db.pending[0].key});
  assert.deepEqual(db.items[0].groups,[10,3]);
  assert.deepEqual(db.items[1].groups,[10,11]);
  assert(db.items[0].hidden && db.pending.length===1);
  db=structuredClone(home);
  await api.transfer(owner,db.stamp,request);
  await assert.rejects(scan(library,"new"),/更新新地址/);
  for(const options of [{missing:true},{links:[[10,3],[10]]},{links:[[10,3],[11]]}]){
    const review=await scan(library,"other",{...from,...options});
    assert(review.rows[0].skip);
  }
  const recycled=await scan([src,{...dst,id:12},existing],"replaced",{...from,links:[[10,3],[10,12]]});
  assert(recycled.rows[0].skip);
  const retyped=await scan([src,{...dst,manual:true},existing],"manual",from);
  assert(retyped.rows[0].skip);
  const reviewMove=await scan(library,"compatible",from);
  assert(!reviewMove.rows[0].skip);
  const sent=await move("Stage",{...reviewMove,names:{}});
  assert.equal(sent.changes.length,1);
  const half=await scan(library,"half",{...from,links:[[3,11],[10,11]]});
  await assert.rejects(move("Finish",{...half,changes:sent.changes}),/变化/);
  const moved=await scan(library,"after",{...from,links:[[3,11],[11]]});
  assert.equal(moved.matched,1);
  await move("Finish",{...moved,changes:sent.changes});
  assert(!db.pending);
  db=structuredClone(home);
  await api.transfer(owner,db.stamp,{...request,into:null,name:"休闲"});
  const created=db.pending[0].into;
  assert(api.view(db).labels.get(created).draft);
  const colliding=[...library,{...src,id:45,name:"休闲"}];
  const clash=await scan(colliding,"changed",from);
  assert.equal(clash.rows[0].rename,String(created));
  const chosen=await move("Stage",{...clash,names:{[created]:"茶室"}});
  assert.equal(chosen.changes[0].name,"茶室");
  const verify=await scan([...colliding,{...src,id:created,name:"茶室"}],"ok",
    {...from,links:[[created,3],[11,created]]});
  await move("Finish",{...verify,changes:chosen.changes});
  assert(!db.pending && db.items[1].groups.includes(11));
  const covers=library.map(g=>({...g,iconOnly:false,coverMode:"auto"}));
  const options={...from,coverEdits:true};
  db=original();
  await move("Finish",await scan(covers,"before",options));
  const base=structuredClone(db);
  await api.cover(owner,db.stamp,10,"pick",file(1));
  await assert.rejects(api.cover(owner,base.stamp,10,"auto"),/变化/);
  await api.edit(owner,db.stamp,[{...hide,tag:3}]);
  assert(!db.pending.some(e=>e.cover));
  await assert.rejects(api.cover(owner,db.stamp,10,"pick",file(1)),/文件或分组/);
  db=structuredClone(base);
  await api.cover(owner,db.stamp,10,"pick",file(1));
  await api.transfer(owner,db.stamp,request);
  assert(!db.pending.some(e=>e.cover));
  await api.cover(owner,db.stamp,11,"pick",file(1));
  await api.transfer(owner,db.stamp,{undo:db.pending[0].key});
  assert.equal(db.pending.length,0);
  await api.transfer(owner,db.stamp,request);
  await api.cover(owner,db.stamp,11,"pick",file(1));
  const pair=await scan(covers,"other",options);
  assert.equal(pair.rows.length,2);
  assert(pair.rows.every(r=>!r.skip));
  const invalid=await scan(covers,"invalid",{...options,missing:true});
  assert(invalid.rows.every(r=>r.skip));
  db=structuredClone(base);
  await api.cover(owner,db.stamp,10,"icon");
  await api.cover(owner,db.stamp,10,"pick",file(2));
  assert.equal(db.pending.length,1);
  await assert.rejects(scan(library,"other",from),/更新新地址/);
  const expired=await scan(covers,"other",{...options,missing:true});
  assert(expired.rows[0].skip);
  const replaced=await scan(covers.map(g=>g.id===10?{...g,id:12}:g),"other",{...options,links:[[12],[12],[12]]});
  assert(replaced.rows[0].skip);
  db.items.splice(1,1);
  const picked=await scan(covers,"other",options);
  assert(!picked.rows[0].skip);
  const command=await move("Stage",{...picked,names:{}});
  assert.deepEqual(structuredClone(command.changes),[{cover:10,mode:"pick",selected:file(2)}]);
  const server=covers.map(g=>g.id===10?{...g,coverMode:"pick"}:g);
  const otherPick=await scan(server,"other",{...options,picked:1});
  assert.equal(otherPick.matched,0);
  await assert.rejects(move("Finish",{...otherPick,changes:command.changes}),/变化/);
  const readback=await scan(server,"saved",{...options,picked:2});
  assert.equal(readback.matched,1);
  await move("Finish",{...readback,changes:command.changes});
  assert(!db.pending);
  // Offline multi-group review must agree with the queue after inverses,
  // hidden reasons and displaced cover picks are accounted for.
  db=structuredClone(base);
  const selectFiles=(...ns)=>ns.map(n=>({file:file(n),name:"同名"}));
  const change=(group,member)=>({group,member});
  const add=group=>change(group,true),remove=group=>change(group,false);
  await api.cover(owner,db.stamp,10,"pick",file(1));
  await api.edit(owner,db.stamp,[single]);
  const previous=structuredClone(db);
  const editMany=[remove(10),add(11),add(3)];
  const both=selectFiles(1,2);
  const preview=api.groupBatch(db,both,editMany);
  assert.equal(preview.added,2);
  assert.equal(preview.removed,2);
  assert.equal(preview.canceled,1);
  assert.deepEqual(db,previous);
  await api.saveBatch(owner,db.stamp,both,editMany);
  assert.equal(db.pending.length,5);
  assert.deepEqual(db.items[0].groups,[3,11]);
  assert.deepEqual(db.items[1].groups,[11,3]);
  assert(db.items[1].hidden);
  await assert.rejects(api.undoBatch(owner,previous.stamp),/变化/);
  await api.undoBatch(owner,db.stamp);
  assert.deepEqual(db.items,previous.items);
  assert.deepEqual(db.pending,previous.pending);
  assert(!db.batchUndo);
  await assert.rejects(api.saveBatch(owner,db.stamp,both,[add(10),remove(10)]),/重复/);
  await assert.rejects(api.saveBatch(owner,db.stamp,both,[remove(10),add(999)]),/分组/);
  await assert.rejects(api.saveBatch(owner,db.stamp,both,[add(11),{...add(-30),create:true,name:src.name,category:"folder"}]),/同名/);
  assert.deepEqual(db.pending,previous.pending);
  await api.edit(owner,db.stamp,[{...hide,tag:3}]);
  const hiddenBatch=api.groupBatch(db,both,[remove(3)]);
  assert.equal(hiddenBatch.restore,1);
  assert(hiddenBatch.next.items[1].hidden);
  db=structuredClone(base);
  await api.transfer(owner,db.stamp,request);
  await assert.rejects(api.saveBatch(owner,db.stamp,both,[add(3),add(10)]),/移动/);
  assert.equal(db.pending.length,1);
  db=structuredClone(base);
  const first200=selectFiles(...Array.from({length:200},(_,i)=>i+1));
  const draft={...add(-50001),create:true,category:"folder",name:"山海"};
  await assert.rejects(api.saveBatch(owner,db.stamp,first200,[draft]),/超过/);
  assert.deepEqual(db,base);
  await api.saveBatch(owner,db.stamp,first200.slice(0,199),[draft]);
  assert.equal(api.remaining(db),0);
  await assert.rejects(api.saveBatch(owner,db.stamp,both,[remove(10)]),/200/);
  assert(db.batchUndo);
  await api.undoBatch(owner,db.stamp);
  assert.deepEqual(db.groups,base.groups);
  assert(!db.pending.length);
  await api.saveBatch(owner,db.stamp,both,[remove(10),add(11)]);
  await api.edit(owner,db.stamp,[single]);
  assert(!db.batchUndo);
  await assert.rejects(api.undoBatch(owner,db.stamp),/无法撤销/);
  const retry=db.pending;
  db.attempted=true;
  let puts=0;
  await api.refresh(owner,async(path,method,{items})=>{
    if(method==="PUT"){puts++;throw Error("unexpected replay");}
    return {owner,revision:"confirmed",directory:covers,groups:[],items:items.map(f=>({
      ...record(Number(f.id.slice(5))),groups:f.id===file(1).id?[3,11]:[11],
      individual:f.id===file(2).id,hidden:f.id===file(2).id
    }))};
  },[file(1),file(2)],[],true,db);
  assert.equal(puts,0);
  assert(retry.length && !db.pending);
  console.log("PASS offline multi-group projection, exact undo, stale stamp, queue limit and no replay");
  console.log("PASS covers, local hide and move, combined review, downgrade, lost download, exact ID readback");
  console.log("PASS folder transfer duplicates, undo, hiding, stale pairs, downgrade, atomic readback and naming");
  console.log("PASS group rename collision, stale removal, capability check and empty device");
  console.log("PASS 260 files, stale page, rename, unavailable copy, lost ack, readback, adoption, concurrent edit");
})().catch(err=>{console.error(err);process.exitCode=1;});
