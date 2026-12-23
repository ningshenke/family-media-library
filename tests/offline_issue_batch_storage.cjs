"use strict";

const assert=require("node:assert/strict"),crypto=require("node:crypto");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const sha256=s=>crypto.createHash("sha256").update(s).digest("hex");
const ctx=vm.createContext({sha256,comicFormat:s=>s==="cbz",size:n=>n+" B"});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../web/offline/issue-batch.js"),"utf8"),ctx);
const {issueBatchMatch:match,issueBatchSpace:estimate}=ctx;
const key=sha256("collection");
const items=["cover","one","two","copy","three","four","seven","nine"].map((name,order)=>({
  id:sha256(name),series:{number:[null,1,2,2,3,4,7,9][order],order},pages:2,format:"cbz",bytes:60
}));
const guide={
  key,numbers:items.map(c=>c.series.number),bindings:items.map(c=>sha256(key+":"+c.id)),
  version:sha256(items.map(x=>(x.series.number??"")+":"+x.id+"\n").join(""))
};
const requested=new Set([1,2,3,4,7,9]);
const legacy={...guide,bindings:undefined};
const run=(data,files,local=new Set())=>match(data,requested,files,local);
assert.equal(run(legacy,items).rows.length,6);
const latest=items.map(c=>({...c,series:{...c.series}}));
latest[4].id=sha256("replacement");
latest[5].series.number=9;
latest[7].series.number=4;
latest[3].id=sha256("different-edition");
assert.throws(()=>run(legacy,latest),/请先同步/);
const current=run(guide,latest);
assert.equal(current.changed,3);
assert.deepEqual(Array.from(current.rows,r=>r.number),[1,2,7]);
assert.ok(current.rows[1].manual);
assert.deepEqual(Array.from(current.rows[1].options,c=>c.id),[items[2].id]);
const peer=run(guide,latest,new Set([items[1].id,items[2].id]));
assert.equal(peer.downloaded,2);
assert.equal(peer.rows.length,1);
assert.equal(peer.rows[0].number,7);
assert.equal(run(guide,items.filter((_,n)=>n!==3)).rows[1].manual,true);
const bounds={available:200,allowance:60};
assert.equal(estimate([items[1]],bounds).low,false);
assert.equal(estimate([items[1],items[2]],bounds).low,true);
assert.equal(estimate([items[1]],{available:30,allowance:null}).low,true);
assert.match(estimate([{bytes:null},items[1]],{}).text,/60 B · 1 话大小未知/);
console.log("PASS stable bulk matches, same-count swaps, changed editions, legacy rejection, device and member limits");

const selection=ctx.issueSelection;
const changes=(files)=>({
  key,numbers:files.map(b=>b.series.number),bindings:files.map(b=>sha256(key+":"+b.id))
});
function snapshot(meta){
  const state=selection(meta,items);
  for(const n of requested)state.selected.add(n);
  return state.snapshot(new Map([[1,null],[2,items[3].id],[4,""],[7,items[6].id]]),2);
}
const saved=snapshot(guide);
assert.ok(items.every(b=>!JSON.stringify(saved).includes(b.id)));
const restored=selection(guide,items,saved);
assert.deepEqual([...restored.selected],[...requested]);
assert.equal(restored.versions.get(2),guide.bindings[3]);
assert.equal(restored.versions.get(1),null);
assert.equal(restored.versions.get(4),"");
assert.equal(restored.versions.has(3),false);
assert.equal(restored.anchor,2);
assert.deepEqual(restored.snapshot(new Map(),2),saved);
const refreshed=selection(changes(latest),latest,saved);
assert.deepEqual([...refreshed.selected],[1,7]);
assert.equal(refreshed.anchor,1);
assert.equal(refreshed.removed,4);
assert.equal(refreshed.versions.get(7),guide.bindings[6]);
const restricted=selection(guide,items.filter(b=>b.series.number!==2),saved);
assert.equal(restricted.selected.has(2),false);
assert.equal(restricted.versions.has(2),false);
assert.equal(selection(legacy,items,snapshot(legacy)).selected.size,6);
assert.equal(selection({...legacy,version:sha256("changed")},items,snapshot(legacy)).selected.size,0);
console.log("PASS restore matching editions, deliberate skips and visible numbers, invalidate stale and legacy choices");
