const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  await until('!document.querySelector("#familySearchForm").hidden && '+idle,"library search");
  await evaluate('document.querySelector("#familyQuery").value="江岸故事 渡轮靠岸 S02E02";document.querySelector("#familySearchForm").requestSubmit()');
  const hit='[...document.querySelectorAll("#familyGroups button")].find(b=>b.textContent==="渡轮靠岸")';
  await until(hit+" && "+idle,"episode under its metadata title");await evaluate(hit+".click()");
  await until('document.querySelector("#nasPlayer video")?.videoWidth===160',"decoded episode");
  await evaluate('document.querySelector("#nasPlayer video").pause();document.querySelector("#nasViewWork").click()');
  await until('document.querySelector("#nasWorkTitle").textContent==="江岸故事" && '+idle,"parent show");
  await evaluate('const s=document.querySelector("#nasSeason");s.value="2";s.dispatchEvent(new Event("change"))');
  await until('document.querySelectorAll("#nasParts li").length===3 && document.querySelector("#nasParts").textContent.includes("渡轮靠岸") && '+idle,"custom season and both versions");
  console.log("PASS shipped Android app opened a compound search result, decoded the episode and selected its custom season");
},{login:true,openVideos:false}).catch(e=>{console.error(e.message);process.exitCode=1});
