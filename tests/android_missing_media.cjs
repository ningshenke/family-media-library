const {run}=require("./webview_session.cjs");

run(async({evaluate,until})=>{
  const el=id=>'document.getElementById('+JSON.stringify(id)+')';
  await evaluate(el("manageTab")+".click()");
  await until("!"+el("manage")+".hidden && !document.body.hasAttribute('aria-busy')","管理页");
  await evaluate(el("missingMedia")+".querySelector('summary').click()");
  await evaluate(el("missingKind")+".value='music';"+el("missingKind")+".dispatchEvent(new Event('change'))");
  await evaluate(el("missingState")+".value='archived';"+el("missingState")+".dispatchEvent(new Event('change'))");
  await until(el("missingList")+".textContent.includes('渡口')","已归档歌曲");
  await evaluate(el("missingList")+".querySelector('input').click();"+el("missingApply")+".click()");
  await until(el("missingMessage")+".textContent==='已移回待整理。'","恢复待整理记录");
},{login:true,openVideos:false}).catch(e=>{console.error(e.message);process.exitCode=1});
