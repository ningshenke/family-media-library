const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const card='[...document.querySelectorAll("#videoList .book")].find(c=>c.querySelector("h2")?.textContent==="图形字幕")?.querySelector("button.primary")';
  await until(card+' && !document.body.hasAttribute("aria-busy")',"library");
  await evaluate(card+'.click()');
  const video='document.getElementById("movie")',select='document.querySelector("#videoSubtitles select")';
  await until(video+'?.readyState>=2 && '+select+'?.selectedOptions[0]?.textContent.includes("PGS")',"saved PGS track");
  const sample='(()=>{const c=document.createElement("canvas");c.width=128;c.height=72;const ctx=c.getContext("2d");ctx.drawImage('+video+',0,0,128,72);return ctx.getImageData(55,22,1,1).data[0]})()';
  async function seek(t,bright){
    await evaluate(video+'.pause();'+video+'.currentTime='+t);
    await until(video+'.readyState>=2 && !'+video+'.seeking && Math.abs('+video+'.currentTime-'+t+')<.06 && '+sample+(bright?'>160':'<20'),"subtitle pixels at "+t);
  }
  await seek(.2,false);await seek(1.05,true);
  await evaluate(select+'.value="";'+select+'.dispatchEvent(new Event("change"))');
  await until('!document.getElementById("videoMode").textContent.includes("图形字幕") && '+video+'.readyState>=2 && '+video+'.currentTime>.9 && '+sample+'<20',"clean frame after disabling");
  await evaluate(select+'.value=[...'+select+'.options].find(o=>o.textContent.includes("PGS")).value;'+select+'.dispatchEvent(new Event("change"))');
  await until('document.getElementById("videoMode").textContent.includes("图形字幕") && '+video+'.readyState>=2 && '+video+'.currentTime>.9 && '+sample+'>160',"restored picture at the same time");
  await seek(2.1,false);await evaluate('document.getElementById("backVideo").click()');
},{login:true,openVideos:true}).catch(e=>{console.error(e.message);process.exitCode=1});
