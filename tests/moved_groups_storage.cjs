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
      if(n<=3 && options.sequence){
        row.sequence={group:15,number:options.sequence[n-1],total:3,version:options.version};
        row.groups=[15];
      }
      if(n===1 && options.applied){row.groups=[id];row.hidden=true;}
      if(n===2 && options.missing)row.available=false;
      return row;
    });
    const page={owner,revision,issueOrder:!!options.sequence,groupManagement:!!options.managed,groups:[],items};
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
  console.log("PASS group rename collision, stale removal, capability check and empty device");
  console.log("PASS 260 files, stale page, rename, unavailable copy, lost ack, readback, adoption, concurrent edit");
})().catch(err=>{console.error(err);process.exitCode=1;});
