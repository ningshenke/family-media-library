const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  const click=id=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
  await click("manageTab");await until('!document.querySelector("#manage").hidden',"management");
  await evaluate('document.querySelector("#missingMedia summary").click()');
  await evaluate('document.querySelector("#missingQuery").value='+JSON.stringify(credentials.missing)+';document.querySelector("#missingSearch").requestSubmit()');
  const row='[...document.querySelectorAll("#missingList li")].find(r=>r.querySelector("input")?.value==='+JSON.stringify(credentials.missing)+')';
  await until(row,'missing original');
  await evaluate(row+'.querySelector("button").click()');
  await click("pairFind");
  const chosen='[...document.querySelectorAll("#pairChoices li")].find(r=>r.textContent.includes('+JSON.stringify(credentials.target)+'))';
  await until(chosen,'indexed copies');await evaluate(chosen+'.querySelector("button").click()');
  await until('!document.querySelector("#pairReview").hidden && document.querySelector("#fileIdentityConfirm").textContent==="确认改配给旧条目"','review');
  await click("fileIdentityConfirm");await until('document.querySelector("#fileIdentityResult").textContent.includes("SHA-256")','paired file');
  console.log("PASS Android selected a matching file and restored the missing chapter");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
