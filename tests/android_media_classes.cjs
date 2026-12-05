const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const box='document.querySelector("#mediaClassBox")',panel='document.querySelector("#mediaClassPlan")';
  await evaluate('document.querySelector("#manageTab").click();'+box+'.open=true');
  await until('document.querySelector("#mediaClassHistory button") && !document.querySelector("#mediaClassScope button").disabled',"preview history");
  await evaluate('document.querySelector("#mediaClassKind").value="audiobooks";document.querySelector("#mediaClassScope").requestSubmit()');
  await until(panel+'.textContent.includes("故事/第一章.wav")',"relative chapter path");
  const button=name=>'[...'+panel+'.querySelectorAll("button")].find(b=>b.textContent==='+JSON.stringify(name)+')';
  await evaluate(button("发送本批文件名")+'.click()');
  await until(panel+'.querySelector("input[type=checkbox]")',"returned suggestion");
  await evaluate(panel+'.querySelector("input[type=checkbox]").click();'+button("采纳所选")+'.click()');
  await until(panel+'.textContent.includes("音乐（已采纳）")',"approved classification");
},{openVideos:false}).catch(error=>{console.error(error.message);process.exitCode=1;});
