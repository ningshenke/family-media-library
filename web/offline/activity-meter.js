"use strict";
const activityMeter = (() => {
  let identity = null, book = null, deadline = 0, speaker = () => false;
  let media = null, segment = null, database, sending, writes = Promise.resolve();
  let localError = "", syncError = "";
  function openStore() {
    if (!database) database = new Promise((resolve,reject) => {
      const req = indexedDB.open("reader-rs-activity",1);
      req.onupgradeneeded = () => req.result.createObjectStore("pending",{keyPath:"key",autoIncrement:true}).createIndex("owner","owner");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {database=null;reject(req.error);};
    });
    return database;
  }
  async function pending(mode, operation) {
    const db = await openStore();
    return new Promise((resolve,reject) => {
      const tx = db.transaction("pending",mode);
      const request = operation(tx.objectStore("pending"));
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  function store(owner,kind,work,start,end) {
    if (end <= start) return;
    writes = writes.then(() => pending("readwrite",s=>s.add({owner,kind,work,start,end})))
      .catch(()=>{localError="设备未能保存部分时长，请检查浏览器存储空间。";});
  }
  async function recordDownloaded(owner,kind,work,spans) {
    await pending("readwrite", store=>{
      for (const {start,end} of spans) store.add({owner,work,kind,start,end});
    });
  }
  function target(now) {
    if (!identity || localStorage.getItem("reader.session")!==identity.token) return null;
    if (media?.playing && (media.kind!=="video" || !document.hidden)) return media;
    if (book && !document.hidden && (now<deadline || speaker())) return {kind:"reading",work:book};
    return null;
  }
  function sample(force=false) {
    const now=Date.now(), mono=performance.now(), next=target(now);
    if (segment) {
      const age=mono-segment.mono;
      const same=next?.kind===segment.kind && next?.work===segment.work;
      if (!force && same && age<5000) return;
      // A suspended process or a wall clock adjustment supplies no playback evidence.
      if (age<=30000 && Math.abs((now-segment.start)-age)<2000) {
        const end=segment.kind==="reading" && !speaker() ? Math.min(now,deadline) : now;
        store(segment.owner,segment.kind,segment.work,segment.start,end);
      }
    }
    segment=next ? {kind:next.kind,work:next.work,start:now,mono,owner:identity.owner} : null;
  }
  function touch() {
    if (!book || document.hidden) return;
    const now=Date.now();
    if (deadline<=now) sample(true);
    deadline=now+120000;
    sample();
  }
  function setBook(id) {
    if (id===book) return;
    sample(true);
    book=id;deadline=Date.now()+120000;
    sample(true);
  }
  function attach(player,kind,work) {
    sample(true);
    const item={player,kind,work,playing:false};
    media=item;
    function change(playing) {
      if (media!==item || item.playing===playing) return;
      item.playing=playing;
      sample(true);
    }
    player.addEventListener("playing",()=>change(true));
    for (const name of ["pause","ended","waiting","seeking","emptied","error"]) player.addEventListener(name,()=>change(false));
    sample(true);
  }
  async function flush(complete=false) {
    const who=identity;
    if (!who || localStorage.getItem("reader.session")!==who.token) return;
    if (sending) {await sending;if (complete===true && identity===who) await flush();return;}
    sending=(async()=>{
      await writes;
      while (identity===who && localStorage.getItem("reader.session")===who.token) {
        const batch=await pending("readonly",s=>s.index("owner").getAll(who.owner,64));
        if (!batch.length) {syncError="";break;}
        const response=await fetch("/api/v1/me/activity",{method:"PUT",headers:{Authorization:"Bearer "+who.token,"Content-Type":"application/json"},
          body:JSON.stringify({owner:who.owner,entries:batch.map(({kind,work,start,end})=>({kind,work,start,end}))}),cache:"no-store",signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw Error("HTTP "+response.status);
        await pending("readwrite",s=>{for (const item of batch) s.delete(item.key);});
      }
    })().catch(()=>{syncError="部分时长保存在此设备，连接恢复后会继续同步。";}).finally(()=>{sending=null;});
    await sending;
  }
  function connect(owner,token) {
    if (identity?.owner===owner && identity?.token===token) return;
    sample(true);identity={owner,token};sample(true);flush();
  }
  function reset() {sample(true);identity=null;segment=null;book=null;media=null;syncError=localError="";}
  document.addEventListener("visibilitychange",()=>{sample(true);if (document.hidden) flush();});
  window.addEventListener("pagehide",()=>{sample(true);segment=null;flush();});
  document.addEventListener("reader-edition-activity",touch);
  window.addEventListener("online",flush);
  for (const event of ["pointerdown","keydown","scroll","wheel"]) document.addEventListener(event,touch,{capture:true,passive:true});
  setInterval(()=>{sample();flush();},5000);
  return {recordDownloaded,recordNarration:(owner,work,spans)=>recordDownloaded(owner,"reading",work,spans),connect,reset,setBook,attach,touch,sample,flush,speaking(fn){speaker=fn;},message:()=>localError||syncError};
})();
