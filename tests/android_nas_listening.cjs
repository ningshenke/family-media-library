const {run}=require("./webview_session.cjs");
const handoff = process.argv[6] === "handoff";
const single = process.argv[6] === "single";
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  if (single) {
    await until('document.getElementById("collection") && !document.getElementById("collection").hidden && '+idle,"signed-in shelf");
    await evaluate('document.querySelector("button[data-view=videos]").click()');
  }
  if (!handoff) {
    await until('!document.getElementById("videos").hidden && '+idle,"video library");
    await evaluate('document.querySelector("#videos .nasOpen").click()');
    await until('document.querySelector("#nasChoice option") && '+idle,"household storage");
    await evaluate('document.getElementById("nasQuery").value="第2章.wav";document.getElementById("nasFilter").requestSubmit()');
    await until('document.querySelector("#nasFiles button")?.textContent==="第2章.wav" && '+idle,"first chapter");
    await evaluate('document.querySelector("#nasFiles button").click()');
  }
  const native='[...document.querySelectorAll("#nasPlayer button")].find(b=>b.textContent==="后台收听")';
  await until('document.querySelector("#nasPlayer audio")?.readyState>=2 && '+native+' && '+idle,"handoff button");
  if (single) await evaluate('document.getElementById("nasAutoNext").checked=false');
  if (handoff || single) await evaluate(native+'.click()');
},{login:!handoff && !single,openVideos:!handoff && !single}).catch(e=>{console.error(e.message);process.exitCode=1;});
