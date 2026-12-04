const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  const book='[...document.querySelectorAll("#books .book")].find(b=>b.querySelector("h2,h3,h4")?.textContent==="测试航记")';
  await until(book+" && "+idle,"fixture book");
  await evaluate('[...'+book+'.querySelectorAll("button")].find(b=>/^(继续)?阅读$/.test(b.textContent)).click()');
  await until('[...document.querySelector("#toc").options].some(o=>o.textContent.includes("果篮")) && '+idle,"personal chapter list");
  await evaluate('const sel=document.querySelector("#toc");sel.value=[...sel.options].find(o=>o.textContent.includes("果篮")).value;sel.dispatchEvent(new Event("change"))');
  await until('document.querySelector("#chapter").textContent.includes("果篮") && '+idle,"short chapter");
  await evaluate('document.querySelector("#pageNotes").open=true;document.querySelector("#summaryChapter").click()');
  await until('document.querySelector("#chapterSummaryDialog").open && document.querySelector("#summaryQuote").textContent.includes("满满一篮苹果") && !document.querySelector("#summaryQuote").textContent.includes("黄雨伞")',"exact short chapter preview");
  await evaluate('document.querySelector("#summarySubmit").click()');
  await until('!document.querySelector("#summarySave").hidden && document.querySelector("#summaryAnswer").textContent.includes("苹果")',"short chapter response");
  await evaluate('document.querySelector("#summarySave").click()');
  await until('document.querySelector("#noteEditor").open && document.querySelector("#noteQuote").textContent.includes("果篮")',"chapter note");
  await evaluate('document.querySelector("#noteForm").requestSubmit()');
  await until('!document.querySelector("#noteEditor").open && '+idle,"saved chapter note");
},{openVideos:false}).catch(err=>{console.error(err.message);process.exitCode=1;});
