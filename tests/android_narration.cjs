const {run}=require("./webview_session.cjs");
const mode=process.argv[6] || "start";
run(async ({evaluate,until,credentials})=>{
  if(mode==="recover"){
    await until('document.getElementById("collection")?.hidden===false && document.getElementById("resumeNarration")?.hidden===false && !document.body.hasAttribute("aria-busy")',"last narrated book");
    await evaluate('document.querySelector("#resumeNarration").click()');
  }
  if(mode!=="start"){
    const [page,offset]=credentials.position;
    await until('!document.querySelector("#reader").hidden && !document.body.hasAttribute("aria-busy") && reading?.page==='+page+' && reading.offset==='+offset+' && reading.savedOffset==='+offset+' && document.querySelector("#text").textContent.includes("江水")',"persisted sentence in rendered text");
    if(mode==="recover")return;
  }
  if(mode==="start")await evaluate('document.querySelector("#books .primary").click()');
  await until('!document.querySelector("#reader").hidden && !document.body.hasAttribute("aria-busy")',"text reader");
  await evaluate('document.querySelector("#speechTools").open=true');
  await until('[...document.querySelector("#speechEngine").options].some(o=>o.value==="android")',"system speech");
  await evaluate('{let engine=document.querySelector("#speechEngine");engine.value="android";engine.dispatchEvent(new Event("change"))}');
  await until('[...document.querySelector("#speechVoice").options].some(o=>o.value)',"installed system voice");
  await evaluate('{let v=document.querySelector("#speechVoice");v.value=([...v.options].find(o=>/cmn|zh-CN/i.test(o.textContent))||v.options[0]).value;document.querySelector("#speechRate").value="1";v.dispatchEvent(new Event("change"))}');
  await until('!document.querySelector("#speechBackground").hidden && !document.body.hasAttribute("aria-busy")',"background speech button");
  await evaluate('document.querySelector("#speechBackground").click()');
  await until('document.hidden',"native playback screen");
},{openVideos:false,login:mode==="start"}).catch(e=>{console.error(e.message);process.exitCode=1});
