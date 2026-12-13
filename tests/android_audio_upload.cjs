const {run}=require("./webview_session.cjs");
const mode=process.argv[6];
run(async({evaluate,until,credentials})=>{
  const music=mode.endsWith("Music");
  if(mode.startsWith("pick")){
    const view=music?"music":"audioBooks";
    await evaluate('document.querySelector("button[data-view='+view+']").click()');
    await until('document.querySelector("#audioUpload")?.hidden===false && !document.body.hasAttribute("aria-busy")',"music uploads");
    await evaluate('document.querySelector("#audioUpload").open=true;document.querySelector("#audioFolder").value='+JSON.stringify(credentials.group)+';document.querySelector("#audioFiles").click()');
  }else{
    await until('JSON.stringify(Array.from(document.querySelector("#audioFiles").files,f=>f.name).sort())==='+JSON.stringify(JSON.stringify(credentials.names.sort())),"picked audio files");
    await evaluate('document.getElementById("sendAudio").click()');
    await until('[...document.querySelectorAll("#audioList article")].some(c=>c.querySelector("h2").textContent==='+JSON.stringify(credentials.group)+')',"phone album indexed");
    await evaluate('[...document.querySelectorAll("#audioList article")].find(c=>c.querySelector("h2").textContent==='+JSON.stringify(credentials.group)+').querySelector(".playSound").click()');
    await until('document.hidden',"native playback");
  }
},{login:mode==="pickMusic",openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
