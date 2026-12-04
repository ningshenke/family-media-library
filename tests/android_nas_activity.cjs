const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  await until('document.querySelector("#collection") && (!document.querySelector("#collection").hidden || (!document.querySelector("#account").hidden && typeof needsSetup!=="undefined" && needsSetup===false)) && '+idle,"online library");
  if(await evaluate('document.querySelector("#collection").hidden')){
    await evaluate('document.querySelector("#name").value='+JSON.stringify(credentials.name)+';document.querySelector("#password").value='+JSON.stringify(credentials.password)+';document.querySelector("#enter").click()');
  }
  await until('!document.querySelector("#collection").hidden && '+idle,"signed-in shelf");
  await evaluate('document.querySelector("button[data-view=videos]").click()');
  await until('!document.querySelector("#videos").hidden && '+idle,"film library");
  await evaluate('document.querySelector("#videos .nasOpen").click()');
  await until('document.querySelector("#nasChoice option") && '+idle,"household library");
  await evaluate('document.querySelector("#nasQuery").value="江畔朗读.wav";document.querySelector("#nasFilter").requestSubmit()');
  await until('document.querySelector("#nasFiles button")?.textContent==="江畔朗读.wav" && '+idle,"track");
  await evaluate('document.querySelector("#nasFiles button").click()');
  const handoff='[...document.querySelectorAll("#nasPlayer button")].find(b=>b.textContent==="后台收听")';
  await until('document.querySelector("#nasPlayer audio")?.readyState>=2 && '+handoff+' && '+idle,"native handoff");
  await evaluate(handoff+'.click()');
},{login:false,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
