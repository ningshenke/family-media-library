async page=>{
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("books").waitFor();await idle();
  await el("books").locator(".book").filter({has:page.getByRole("heading",{name:"测试航记",exact:true})}).locator("button.volumeName").click();
  await el("reader").waitFor();await idle();
  let calls=0;
  page.on("request",r=>{if(r.method()==="POST" && r.url().endsWith("/chapter-summary"))calls++;});
  await el("toggleTools").click();
  await el("pageNotes").locator("summary").click();await el("summaryChapter").click();await el("chapterSummaryDialog").waitFor();
  if(!(await el("summaryTarget").innerText()).includes("sample") || !(await el("summaryQuote").innerText()).includes("𠮷在岸边"))throw Error("Missing destination or first part");
  let pages=1;
  while(await el("summaryNext").isEnabled()){
    await el("summaryNext").click();pages++;
    await page.waitForFunction(n=>document.querySelector("#summaryPart").textContent.startsWith("原文第 "+n+" / "),pages);
  }
  const tail=(await el("summaryQuote").textContent()).trimEnd();
  if(pages<5 || calls || !tail.endsWith("灯塔亮起，小船抵达月湾。"))throw Error("Chapter preview boundaries: "+JSON.stringify({pages,calls,ending:tail.slice(-36)}));
  await el("summarySubmit").click();await el("summaryStop").click();
  await el("summaryMessage").getByText(/已停止后续发送/).waitFor();
  if(calls!==1)throw Error("Stop sent another part");
  await el("summarySubmit").click();await el("summarySave").waitFor({timeout:45000});
  const answer=await el("summaryAnswer").innerText();
  if(!answer.includes("小船抵达月湾") || answer.includes("黄雨伞"))throw Error("Missing ending or adjacent chapter in summary");
  const total=calls;
  await el("summarySave").click();await el("noteEditor").waitFor();
  if(!(await el("noteQuote").innerText()).startsWith("段名·启航"))throw Error("Incorrect chapter-start note");
  await el("noteForm").getByRole("button",{name:"保存笔记"}).click();await el("noteEditor").waitFor({state:"hidden"});await idle();
  if(!await el("readerActions").isVisible())await el("toggleTools").click();
  if(!(await el("pageNotes").evaluate(e=>e.open)))await el("pageNotes").locator("summary").click();
  await el("summaryChapter").click();await el("summarySave").waitFor();
  if(calls!==total || await el("summaryAnswer").innerText()!==answer)throw Error("Cached summary was not restored");
  await el("summaryClose").click();await el("toolLeave").click();await idle();
  await el("books").locator(".book").filter({has:page.getByRole("heading",{name:"波光手记",exact:true})}).locator("button.volumeName").click();
  await el("reader").waitFor();await idle();await el("toggleTools").click();await el("openEdition").click();await el("editionStage").locator("iframe").waitFor();await idle();
  if(!await el("editionSummary").isVisible())await el("editionOptions").click();
  await el("editionSummary").click();await el("chapterSummaryDialog").waitFor();
  const published=await el("summaryQuote").innerText();
  if(!published.includes("帆船离开东港") || published.includes("礁石"))throw Error("EPUB summary crossed spine sections");
  await el("summarySubmit").click();await el("summaryAnswer").getByText(/帆船离开东港/).waitFor();
  return {chapter:true};
}
