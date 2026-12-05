const {run}=require("./webview_session.cjs");
const mode=process.argv[6];
run(async({evaluate,until})=>{
  const el=id=>"document.getElementById("+JSON.stringify(id)+")";
  const click=async id=>evaluate(el(id)+".click()");
  const loaded=async()=>until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"离线账号");
  if(mode==="login"){
    await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');
    return;
  }
  await loaded();
  if(!await evaluate("!"+el("media")+".hidden"))await click("mediaOpen");
  if(mode==="download"){
    await evaluate(el("mediaKind")+".value='video';"+el("mediaKind")+".dispatchEvent(new Event('change'))");
    await until(el("mediaMatches")+".textContent.includes('星港')","影片");
    await evaluate(el("mediaMatches")+".querySelector('input').click()");
    await click("mediaDownload");
    await until(el("mediaStatus")+".textContent.includes('可断网播放')","视频已缓存");
  }else if(mode==="offline" || mode==="resume"){
    await until(el("mediaSaved")+".textContent.includes('星港')","离线冷启动的下载");
    await evaluate("[..."+el("mediaSaved")+".querySelectorAll('li')].find(li=>li.textContent.includes('星港')).querySelector('button').click()");
    const v="document.querySelector('#mediaNow video')";
    await until(v+"?.videoWidth>0 && "+v+".currentSrc.startsWith('blob:')","断网解码");
    if(mode==="resume"){
      await until(v+".currentTime>=3.9","恢复本机位置");
    }else{
      await evaluate(v+".pause();"+v+".currentTime=4");
      await until("!"+v+".seeking && Math.abs("+v+".currentTime-4)<.2","离线拖动");
    }
    await evaluate(el("mediaNow")+".querySelector('button').click()");
    await until(el("mediaSpace")+".textContent.includes('待同步')","本机进度");
  }else{
    await click("mediaSync");
    await until("!"+el("mediaSpace")+".textContent.includes('待同步')","重连同步");
  }
},{login:mode==="login",openVideos:false,path:mode==="login"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
