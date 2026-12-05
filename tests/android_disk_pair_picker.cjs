const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  const click=id=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
  const child=async label=>{
    const button='[...document.querySelectorAll("#directoryChildren button")].find(b=>b.textContent==='+JSON.stringify(label)+')';
    await until(button,"available disk entry");await evaluate(button+'.click()');
  };
  await click("manageTab");await until('!document.querySelector("#manage").hidden',"manager");
  await evaluate('document.querySelector("#originalManager summary").click()');
  await evaluate('const kind=document.querySelector("#originalKind");kind.value="music";kind.dispatchEvent(new Event("change"))');
  const row='[...document.querySelectorAll("#originalFiles li")].find(r=>r.querySelector("p")?.textContent==='+JSON.stringify(credentials.source)+')';
  await until(row,'old song');await evaluate(row+'.querySelector("button").click()');
  await click("fileIdentityBrowse");
  await child("打开目录 · 上传收件箱");await child("打开目录 · 新归档");await child("打开目录 · 冬 & 雨");
  await child("选择 · 舟 #1.WAV");
  await until('document.querySelector("#fileIdentityTarget").value===".family-inbox/新归档/冬 & 雨/舟 #1.WAV"',"selected inbox song");
  await click("fileIdentityConfirm");
  await until('document.querySelector("#fileIdentityResult").textContent.includes("SHA-256")',"paired song");
  console.log("PASS Android browsed the mounted inbox and paired the unindexed song");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
