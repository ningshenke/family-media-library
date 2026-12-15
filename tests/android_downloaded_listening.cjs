const {run}=require("./webview_session.cjs");
const mode=process.argv[6];
run(async({evaluate,until})=>{
  const el=id=>"document.getElementById("+JSON.stringify(id)+")";
  const click=id=>evaluate(el(id)+".click()");
  if(mode==="login"){
    await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');return;
  }
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"离线账号");
  if(!await evaluate("!"+el("media")+".hidden"))await click("mediaOpen");
  if(mode==="empty"){
    await until(el("mediaSpace")+".textContent.startsWith('0 项下载') && !"+el("mediaSaved")+".childElementCount && "+el("mediaResumeListening")+".hidden","新账号独立下载");
    return;
  }
  if(mode==="download"){
    for(const [kind,count] of [["audiobook",2],["music",1]]){
      await evaluate(el("mediaKind")+".value="+JSON.stringify(kind)+";"+el("mediaKind")+".dispatchEvent(new Event('change'))");
      await until(el("mediaMatches")+".querySelectorAll('input').length==="+count,"下载目录");
      await evaluate(el("mediaMatches")+".querySelectorAll('input').forEach(i=>i.click())");
    }
    await click("mediaDownload");
    await until(el("mediaStatus")+".textContent.includes('可断网播放')","音频已缓存");
    return;
  }
  if(mode==="sync"){
    await click("mediaSync");
    await until("!"+el("mediaSpace")+".textContent.includes('待同步')","离线收听进度上送");
    await evaluate("activityMeter.flush(true)");
    return;
  }
  if(mode==="checkpoint" || mode==="points"){
    const expr='mediaStore.rows("points",owner).then(rows=>rows.find(p=>p.kind==="audiobook"))';
    if(mode==="checkpoint")await until(expr+'.then(p=>p && p.positionMs>=110000 && p.dirty)',"本机持久进度");
    console.log(JSON.stringify(await evaluate(expr)));
    return;
  }
  if(mode==="resume"){
    const featured="!"+el("mediaFeature")+".hidden && "+el("mediaFeature")+".textContent.includes('第二章')";
    await until("("+featured+") || (!"+el("mediaResumeListening")+".hidden && "+el("mediaResumeListening")+".textContent.includes('第二章'))","继续上次收听");
    if(await evaluate(featured))await evaluate(el("mediaFeature")+".querySelector('button').click()");
    else await click("mediaResumeListening");
    return;
  }
  if(mode==="logout"){
    await click("signOut");
    await until(el("media")+".hidden && !localStorage.getItem('reader.session')","退出离线账号");
    return;
  }
  const title=mode==="music"?"归途":"第一章";
  const row='[...document.querySelectorAll("#mediaSaved li")].find(r=>r.querySelector("strong").textContent==='+JSON.stringify(title)+')';
  const button=row+'?.querySelector("button")';
  await until(button+'?.textContent==="后台收听"',"原生离线收听入口");
  await evaluate(button+'.click()');
},{login:mode==="login",openVideos:false,path:mode==="login"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1;});
