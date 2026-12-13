const {run}=require("./webview_session.cjs");
const mode=process.argv[6],online=["online","room"].includes(mode);
run(async({evaluate,until})=>{
  if(mode==="online"){
    await evaluate('document.querySelector("button[data-view=audioBooks]").click()');
    await until('document.querySelector("#audioList article .playSound") && !document.body.hasAttribute("aria-busy")',"audiobook");
    await evaluate('document.querySelector("#audioList article .playSound").click()');return;
  }
  if(mode==="room"){
    await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');return;
  }
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"offline login");
  if(!await evaluate('!document.querySelector("#media").hidden'))await evaluate('document.querySelector("#mediaOpen").click()');
  if(mode==="download"){
    for(const [kind,title] of [["music","归途"],["audiobook","第一章"]]){
      await evaluate('document.querySelector("#mediaKind").value='+JSON.stringify(kind)+';document.querySelector("#mediaKind").dispatchEvent(new Event("change"))');
      await until('document.querySelector("#mediaMatches label")?.textContent.includes('+JSON.stringify(title)+')',"download match");
      await evaluate('document.querySelector("#mediaMatches input").click()');
    }
    await evaluate('document.querySelector("#mediaDownload").click()');
    await until('document.querySelector("#mediaStatus").textContent.includes("可断网播放")',"download ready");return;
  }
  const title=mode==="music"?"归途":"第一章";
  const btn='[...document.querySelectorAll("#mediaSaved li")].find(n=>n.querySelector("strong").textContent==='+JSON.stringify(title)+')?.querySelector("button")';
  await until(btn+'?.textContent==="后台收听"',"native offline audio");await evaluate(btn+'.click()');
},{login:mode==="online",openVideos:false,path:online?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
