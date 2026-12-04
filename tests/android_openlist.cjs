const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  await until('document.querySelector("#videos") && !document.querySelector("#videos").hidden && !document.body.hasAttribute("aria-busy")',"video library");
  await evaluate('document.querySelector("#videos .nasOpen").click()');
  const button=name=>'[...document.querySelectorAll("#nasFiles button")].find(b=>b.textContent==='+JSON.stringify(name)+')';
  await until(button("专辑"),"NAS folder");
  await evaluate(button("专辑")+'.click()');
  await until(button("江畔朗读.wav"),"NAS audio");
  await evaluate(button("江畔朗读.wav")+'.click()');
  const audio='document.querySelector("#nasPlayer audio")';
  await until(audio+'?.readyState>=2 && '+audio+'.currentTime>3',"loaded remote audio at saved position");
  await evaluate(audio+'.pause();'+audio+'.currentTime=5.25');
  await until('Math.abs('+audio+'.currentTime-5.25)<.1 && !'+audio+'.seeking',"seek in NAS audio");
  console.log("Remote audio decoded and sought by the Android WebView");
}).catch(error=>{console.error(error.message);process.exitCode=1;});
