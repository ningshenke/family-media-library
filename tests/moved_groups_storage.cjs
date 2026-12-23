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
      if(n===1 && options.applied){row.groups=[id];row.hidden=true;}
      if(n===2 && options.missing)row.available=false;
      return row;
    });
    const page={owner,revision,groups:[],items};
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
  console.log("PASS 260 files, stale page, rename, unavailable copy, lost ack, readback, adoption, concurrent edit");
})().catch(err=>{console.error(err);process.exitCode=1;});
