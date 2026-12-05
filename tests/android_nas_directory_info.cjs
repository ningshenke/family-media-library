const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  await until('!document.querySelector("#familySearchForm").hidden && '+idle,"library search");
  await evaluate('document.querySelector("#familyQuery").value="雨后码头";document.querySelector("#familySearchForm").requestSubmit()');
  const hit='[...document.querySelectorAll("#familyGroups button")].find(b=>b.textContent==="雨后码头")';
  await until(hit+" && "+idle,"show under its NFO title"); await evaluate(hit+".click()");
  await until('document.querySelector("#nasWorkInfo").textContent.includes("一道渡口的故事") && '+idle,"series description");
  await evaluate('let s=document.querySelector("#nasSeason");s.value="1";s.dispatchEvent(new Event("change"))');
  await until('document.querySelector("#nasWorkInfo").textContent.includes("第一次出航。") && '+idle,"season description");
  await evaluate('[...document.querySelectorAll("#nasParts li")].find(row=>row.textContent.includes("第10集.mp4")).querySelector("button").click()');
  await until('document.querySelector("#nasPlayer video")?.videoWidth===160 && document.querySelector("#nasPlayer").textContent.includes("桥下灯火")',"decoded episode and its own metadata");
  await evaluate('document.querySelector("#nasPlayer video").pause()');
  console.log("PASS Android WebView searched by show title, selected its season and displayed the decoded episode with its own NFO");
},{login:true,openVideos:false}).catch(e=>{console.error(e.message);process.exitCode=1;});
