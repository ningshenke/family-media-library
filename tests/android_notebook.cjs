const {run}=require("./webview_session.cjs");
run(async ({evaluate,until})=>{
  await evaluate('document.querySelector("#showNotes").click()');
  await until('document.querySelector("#noteBook").options.length>=2 && !document.body.hasAttribute("aria-busy")',"notebook catalog");
  await evaluate('const books=document.querySelector("#noteBook");books.value=[...books.options].find(o=>o.textContent.includes("渡口")).value;books.dispatchEvent(new Event("change"))');
  await until('document.querySelector("#reviewExcerpt").textContent==="在网页写下的书评" && !document.body.hasAttribute("aria-busy")',"review from browser");
  await evaluate('document.querySelector("#editReview").click();document.querySelector("#reviewBody").value="手机续写书评";document.querySelector("#reviewForm button[type=submit]").click()');
  await until('document.querySelector("#reviewExcerpt").textContent==="手机续写书评" && !document.body.hasAttribute("aria-busy")',"mobile revision");
  await evaluate('document.querySelector("#exportNotes").click()');
  await until('document.querySelector("#noteExport").open && document.querySelector("#exportText").value.includes("手机续写书评")',"filtered Markdown");
  await evaluate('document.querySelector("#copyNotes").click()');
  await until('document.querySelector("#exportStatus").textContent.includes("已复制")',"copy to clipboard");
},{openVideos:false}).catch(error=>{console.error(error.message);process.exitCode=1;});
