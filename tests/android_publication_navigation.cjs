const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  const book='[...document.querySelectorAll("#books .book")].find(b=>b.querySelector("h2,h3,h4")?.textContent==="港口手记")';
  await until(book+" && "+idle,"book");
  await evaluate('[...'+book+'.querySelectorAll("button")].find(b=>/^(继续)?阅读$/.test(b.textContent)).click()');
  await until('!document.querySelector("#reader").hidden && '+idle,"reader");
  await evaluate('document.querySelector("#openEdition").click()');
  await until('typeof editionView!=="undefined" && editionView?.doc && editionView.toc.length===5 && '+idle,"publisher navigation");
  await evaluate('const s=document.querySelector("#editionNav");s.value="3";s.dispatchEvent(new Event("change"))');
  await until('editionView.at?.offset===editionView.toc[3].at.offset && '+idle,"third chapter location");
  await evaluate('document.querySelector("#editionSummary").click()');
  await until('document.querySelector("#chapterSummaryDialog").open && document.querySelector("#summaryQuote").textContent.trim()==="分账\\n账册里记着三枚铜钱。"',"exact chapter preview");
  await evaluate('document.querySelector("#summarySubmit").click()');
  await until('!document.querySelector("#summarySave").hidden && document.querySelector("#summaryAnswer").textContent.includes("铜钱")',"model answer");
},{openVideos:false}).catch(err=>{console.error(err.message);process.exitCode=1;});
