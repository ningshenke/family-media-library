const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const card='[...document.querySelectorAll("#videoList .book")].find(c=>c.querySelector("h2")?.textContent==="星港典藏")';
  const button=(box,name)=>'[...('+box+').querySelectorAll("button")].find(b=>b.textContent==='+JSON.stringify(name)+')';
  await until(card+' && !document.body.hasAttribute("aria-busy")',"多版本影片");
  await evaluate(button(card,"收藏影片")+'.click()');
  await until(card+' && '+button(card,"取消收藏影片")+' && !document.body.hasAttribute("aria-busy")',"影片已收藏");
  await evaluate('document.getElementById("favoriteVideosOnly").click()');
  await evaluate(card+'.querySelector("button.primary").click()');
  await until('document.getElementById("movie")?.videoWidth>0 && !document.body.hasAttribute("aria-busy")',"版本播放");
  await evaluate('var s=document.getElementById("watchVersion");s.selectedIndex=0;s.dispatchEvent(new Event("change"))');
  await until('Math.abs(document.getElementById("movie")?.duration-6)<.25 && !document.body.hasAttribute("aria-busy")',"院线版");
  await evaluate('var s=document.getElementById("watchVersion");s.selectedIndex=1;s.dispatchEvent(new Event("change"))');
  await until('Math.abs(document.getElementById("movie")?.duration-7)<.25 && document.getElementById("movie").videoWidth>0',"导演版");
},{login:true,openVideos:true}).catch(e=>{console.error(e.message);process.exitCode=1});
