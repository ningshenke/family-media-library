const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const open='[...document.querySelectorAll("#videoList .book")].find(c=>c.querySelector("h2")?.textContent==="兼容影片")?.querySelector("button.primary")';
  await until(open+' && !document.body.hasAttribute("aria-busy")',"测试影片");
  await evaluate(open+".click()");
  const movie='document.getElementById("movie")';
  await until(movie+'?.videoWidth>0 && document.getElementById("videoMode").textContent.includes("H.264")',"解码画面");
  await evaluate(movie+'.muted=true;'+movie+'.currentTime=1;'+movie+'.play()');
  await until(movie+'.currentTime>1.4 && !'+movie+'.paused',"画面连续播放");
  await evaluate(movie+'.pause();'+movie+'.currentTime=5.5');
  await until('!'+movie+'.seeking && Math.abs('+movie+'.currentTime-5.5)<.3',"跳到指定时间");
  await evaluate('document.getElementById("backVideo").click()');
},{login:true,openVideos:true}).catch(e=>{console.error(e.message);process.exitCode=1});
