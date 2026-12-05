const {run}=require("./webview_session.cjs");
const action=process.argv[6], title=process.argv[7];
run(async({evaluate,until,credentials})=>{
  const click=id=>evaluate("document.getElementById("+JSON.stringify(id)+").click()");
  if(action==="partial")await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"offline owner");
  if(await evaluate('document.querySelector("#media").hidden'))await click("mediaOpen");
  if(action==="partial"){
    for(const [kind,name] of [["video","星港"],["music","海风"],["audiobook","渡口"],["nas","江畔朗读"]]){
      await evaluate('document.querySelector("#mediaKind").value='+JSON.stringify(kind)+';document.querySelector("#mediaQuery").value='+JSON.stringify(name)+';document.querySelector("#mediaSearch").requestSubmit()');
      const match='[...document.querySelectorAll("#mediaMatches label")].find(n=>n.textContent.includes('+JSON.stringify(name)+'))';
      await until(match,"selected "+name);await evaluate(match+'.querySelector("input").click()');
    }
    await click("mediaDownload");
    await until('document.querySelector("#mediaStatus").textContent.includes("4 项未完成")',"four interrupted transfers");
    if(!await evaluate('(async()=>{const r=await mediaStore.rows("items",owner);return r.length===4 && r.every(m=>m.bytes===2097152 && m.size>m.bytes)})()'))
      throw Error("Expected 2 MiB per original download");
  }else if(action==="verify"){
    const got=await evaluate('(async()=>{const hashes={};for(const m of await mediaStore.rows("items",owner)){const p=await mediaStore.playback(owner,m.key);hashes[m.title]=sha256(await p.blob.arrayBuffer());}return hashes;})()');
    for(const [name,hash] of Object.entries(credentials.hashes))if(got[name]!==hash)throw Error("Restored bytes differ: "+name);
    const choice='[...document.querySelectorAll("#mediaSaved li")].find(n=>n.textContent.includes("星港")).querySelector("button")';
    await evaluate(choice+'.click()');
    await until('document.querySelector("#mediaNow video")?.videoWidth>0',"cold offline decoding");
    await evaluate('const film=document.querySelector("#mediaNow video");film.pause();film.currentTime=9');
    await until('!film.seeking && Math.abs(film.currentTime-9)<.2',"seek restored film");
  }else{
    const condition=action==="waiting"?"m.bytes===4194304 && m.size>m.bytes":"m.size>0 && m.bytes===m.size";
    await until('(async()=>{const m=(await mediaStore.rows("items",owner)).find(i=>i.title==='+JSON.stringify(title)+');return m && '+condition+';})()',action+" "+title);
    await until('document.querySelector("#mediaPause").hidden',"transfers idle");
  }
},{openVideos:false,login:action==="partial",path:action==="partial"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
