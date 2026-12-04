const {run}=require("./webview_session.cjs");
const mode=process.argv[6];
run(async({evaluate,until})=>{
  if(mode==="login"){
    await evaluate('document.querySelector("button[data-view=videos]").click()');
    await until('!document.querySelector("#videos").hidden && !document.body.hasAttribute("aria-busy")',"video library");
    await evaluate('document.querySelector("#videos .nasOpen").click()');
    await until('!document.querySelector("#nasLibrary").hidden',"household storage");
    await evaluate('document.querySelector("#nasLibrary a").click()');return;
  }
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"offline identity");
  if(await evaluate('document.querySelector("#media").hidden'))await evaluate('document.querySelector("#mediaOpen").click()');
  if(mode==="download"){
    await evaluate('document.querySelector("#mediaKind").value="nas";document.querySelector("#mediaQuery").value="江畔";document.querySelector("#mediaSearch").requestSubmit()');
    await until('document.querySelectorAll("#mediaMatches input").length===2',"track");
    await evaluate('document.querySelectorAll("#mediaMatches input").forEach(i=>i.click());document.querySelector("#mediaDownload").click()');
    await until('document.querySelector("#mediaStatus").textContent.includes("可断网播放")',"cached");
  }else if(mode==="play"){
    const button='[...document.querySelectorAll("#mediaSaved li")].find(li=>li.textContent.includes("江畔朗读.wav"))?.querySelector("button")';
    await until(button+'?.textContent==="后台收听"',"downloaded audio handoff");await evaluate(button+'.click()');
  }else{
    await evaluate('document.querySelector("#mediaSync").click()');
  }
},{login:mode==="login",openVideos:false,path:mode==="login"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
