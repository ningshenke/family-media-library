const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const el=id=>"document.getElementById("+JSON.stringify(id)+")";
  await until('document.querySelector("#videoList .filmDetail") && !document.body.hasAttribute("aria-busy")',"movie details");
  await evaluate('document.querySelector("#videoList .filmDetail").click()');
  await until('[...document.querySelectorAll("#filmWork button")].some(b=>b.textContent==="编辑影片资料")',"movie editor");
  await evaluate('[...document.querySelectorAll("#filmWork button")].find(b=>b.textContent==="编辑影片资料").click()');
  await until(el("videoMetadata")+".open","metadata dialog");
  await evaluate(el("filmLookup")+".querySelector('summary').click();"+el("filmLookupQuery")+".value='千与千寻';"+el("filmLookupForm")+".requestSubmit()");
  await until(el("filmCandidates")+".querySelector('a[href$=\"/Q155653\"]')!==null","actual animated film");
  await evaluate(el("filmCandidates")+".querySelector('a[href$=\"/Q155653\"]').closest('li').querySelector('button').click()");
  await evaluate("for(const input of "+el("filmCompareFields")+".querySelectorAll('input')){const should=input.dataset.field!=='filmSynopsis' && !input.disabled;if(input.checked!==should)input.click();}"+el("filmCopyFields")+".click()");
  await evaluate(el("filmSave")+".click()");
  await until("!"+el("videoMetadata")+".open && !document.body.hasAttribute('aria-busy')","confirmed fields saved");
}).catch(e=>{console.error(e.message);process.exitCode=1});
