"use strict";
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const assert=require("node:assert/strict");
const context=vm.createContext({crypto:require("node:crypto").webcrypto,AbortController,setTimeout,clearTimeout,
  document:{getElementById:()=>({addEventListener(){}})}});
for(const f of ["group-cache.js","series.js"]){
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../web/offline",f),"utf8"),context,{filename:f});
}
const [api,summary]=vm.runInContext("[copyGroups,localIssueSummary]",context);
const key="a".repeat(64),version="b".repeat(64);
const guide={key,version,numbers:[null,1,1,3,4,7,9,11],states:"nnnnnrpn"};
const books=[0,1,2,4,5,7].map(order=>({id:String(order),series:{key,order,number:guide.numbers[order]}}));
const items=books.map(b=>({...b,kind:"books",groups:b.id==="2"?[]:[8],hidden:false}));
const data={items,groups:[],issueGuides:[guide]};
const states=new Map(books.map(b=>[b.id,{page:null,state:"new"}]));
const result=(snapshot=data,scope="",current=null)=>summary(books,states,api.view(snapshot,scope),current);
const gaps=(...args)=>[...result(...args).missed];
assert.deepEqual(gaps(),[1,3,4]);
assert.equal(result().missedItems.length,4);
assert.deepEqual(gaps(data,"8"),[1,4]);
assert.deepEqual(gaps(data,"","7"),[1,3,4]);
states.set("2",{page:0,state:"reading",conflict:true});
assert.deepEqual(gaps(data,"8"),[4]); // read another copy outside the folder
assert.deepEqual(gaps({...data,partial:true}),[]);
states.set("5",{page:null,state:"reading"});
states.set("7",{page:null,state:"finished"});
assert.deepEqual(gaps({...data,pending:[{sequence:4}]}),[4]);
assert.deepEqual(gaps({...data,issueGuides:[]}),[4]);
assert.deepEqual(gaps(data,"hidden"),[]);
const ended={...data,issueGuides:[{...guide,states:"nnnnfrpn"}]};
assert.deepEqual(gaps(ended),[3]);
books[3].shelfDraft={mark:null};
assert.deepEqual(gaps(ended),[3,4]); // clearing a manual finished mark
assert.deepEqual(gaps({...data,items:items.slice(1)}),[4]);
states.set("7",{page:null,state:"new"});
assert.deepEqual(gaps(data,"","7"),[3,4]);
assert.deepEqual(gaps({...data,issueGuides:[]}, "","7"),[4]);

async function snapshot(second){
  const refs=Array.from({length:257},(_,n)=>({kind:"books",id:String(n)}));
  return api.snapshot("owner",async(url,method,req)=>{
    assert.ok(url.includes("issueGuides=1"));
    return {owner:"owner",revision:"1",groups:[],items:req.items.map(f=>({...f,groups:[],hidden:false})),
      issueGuides:[req.items.length===1?second:guide]};
  },refs,false);
}
(async()=>{
  assert.equal((await snapshot(guide)).issueGuides.length,1);
  for(const changed of [{states:"nnnnnrpf"},{version:"e".repeat(64)}])
    assert.equal((await snapshot({...guide,...changed})).issueGuides.length,0);
  console.log("PASS local edits, page zero, live reader, duplicate copies, scoped results, inconsistent snapshots");
})().catch(e=>{console.error(e);process.exitCode=1;});
