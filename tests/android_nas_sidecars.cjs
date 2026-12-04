const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  await until('!document.getElementById("videos").hidden && '+idle,"video library");
  await evaluate('document.querySelector("#videos .nasOpen").click()');
  await until('document.querySelector("#nasChoice option") && '+idle,"NAS catalog");
  await evaluate('document.getElementById("nasQuery").value=".wav";document.getElementById("nasFilter").requestSubmit()');
  await until('document.querySelector("#nasFiles button")?.textContent.endsWith(".wav") && '+idle,"NAS audio file");
  await evaluate('document.querySelector("#nasFiles button").click()');
  const audio='document.querySelector("#nasPlayer audio")';
  const select='document.querySelector("#nasPlayer select[aria-label]")';
  await until(audio+'?.readyState>=2 && '+select+'?.options.length===3',"decoded audio with two timestamped lines");
  await evaluate(audio+'.pause();'+select+'.value="4000";'+select+'.dispatchEvent(new Event("change"))');
  await until('Math.abs('+audio+'.currentTime-4)<.2 && document.querySelector("#nasPlayer section p")?.textContent==="荷叶"',"Android selected lyric and playback time");
  console.log("PASS Android WebView decoded NAS audio, followed its current lyric and sought to four seconds");
},{login:true,openVideos:true}).catch(e=>{console.error(e.message);process.exitCode=1;});
