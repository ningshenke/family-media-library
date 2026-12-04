const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const el=id=>"document.getElementById("+JSON.stringify(id)+")";
  const click=id=>evaluate(el(id)+".click()");
  await evaluate('document.querySelector("button[data-view=library]").click()');
  await until("!"+el("batchBooksOpen")+".hidden && !document.body.hasAttribute('aria-busy')","shared library");
  await click("batchBooksOpen");
  await evaluate(el("batchQuery")+".value='舟/';"+el("batchSearch")+".requestSubmit()");
  await until(el("batchMatches")+".querySelectorAll('input').length===2","both volumes");
  await click("batchSelectPage");await click("batchEdit");
  await evaluate(el("batchField")+".value='publisher'");await click("batchAddField");
  await evaluate(el("batchRows")+".querySelector('input').value='家庭藏书室';"+el("batchChanges")+".requestSubmit()");
  await until("!"+el("batchPreview")+".hidden && "+el("batchDiff")+".children.length===2 && !document.body.hasAttribute('aria-busy')","individual changes");
  await click("batchApply");
  await until("!"+el("batchBooks")+".open && "+el("status")+".textContent.includes('已更新 2 本')","applied edits");
},{openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
