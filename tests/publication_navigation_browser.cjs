async page=>{
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const fruit="𠮷打开果篮，只留下两只红苹果。";
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();await el("books").waitFor();await idle();
  await el("books").locator(".book").filter({has:page.getByRole("heading",{name:"港口手记",exact:true})}).locator("button.volumeName").click();
  await el("reader").waitFor();await idle();await el("openChapters").click();await el("filterChapter").fill("清点");await el("chapterRows").locator("button").click();await idle();
  await page.waitForFunction(()=>document.querySelector("#chapter").textContent==="清点");
  await el("toggleTools").click();
  await el("pageNotes").locator("summary").click();await el("summaryChapter").click();await el("chapterSummaryDialog").waitFor();
  if((await el("summaryQuote").textContent()).trim()!=="清点\n"+fruit)throw Error("Text chapter preview differs");
  await el("summaryClose").click();await el("openEdition").click();await el("editionStage").locator("iframe").waitFor();await idle();
  async function navigate(index){
    if(!(await el("editionNav").isVisible()))await el("editionOptions").click();
    await el("editionNav").selectOption(String(index));await idle();
    if(await el("editionSummary").count() && !await el("editionSummary").isVisible())await el("editionOptions").click();
  }
  await navigate(0);await el("editionSummary").click();await el("chapterSummaryDialog").waitFor();
  const parent=await el("summaryQuote").innerText();
  if(!(await el("summaryHeading").innerText()).includes("航海篇") || !parent.includes("账册") || parent.includes("卷首") || parent.includes("黄雨伞"))throw Error("Nested parent range differs");
  await el("summaryClose").click();await navigate(2);
  await el("editionSummary").click();await el("chapterSummaryDialog").waitFor();
  if((await el("summaryQuote").textContent()).trim()!=="清点\n"+fruit)throw Error("Publisher summary includes adjacent chapter");
  await el("summarySubmit").click();await el("summarySave").waitFor();await el("summarySave").click();await el("noteEditor").waitFor();
  if((await el("noteQuote").innerText())!=="清点\n"+fruit && !(await el("noteQuote").innerText()).startsWith("清点"))throw Error("Note outside selected chapter");
  await el("noteForm").getByRole("button",{name:"保存笔记"}).click();await el("noteEditor").waitFor({state:"hidden"});await idle();
  await el("editionClose").click();await idle();
  await el("toggleTools").click();await el("downloadBook").click();await el("withLayout").check();await el("download").click();
  const read=el("books").getByRole("button",{name:"离线阅读",exact:true});await read.waitFor();
  // Reproduce a pre-upgrade downloaded TOC while keeping its book, generation and assets.
  const saved=await page.evaluate(async()=>{
    const book=(await list("books",owner)).find(b=>b.title==="港口手记");
    await transaction(["books"],"readwrite",({books})=>read(books.put({...book,toc:[{page:0,title:"进港"}]})));
    return {id:book.id,gen:book.gen};
  });
  await el("sync").click();
  await page.waitForFunction(async({id,gen})=>{
    const book=await one("books",owner,id);
    return book?.gen===gen && book.toc.some(e=>e.title==="清点" && e.offset>0);
  },saved);
  await idle();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  try{
    await page.context().setOffline(true);await page.reload();await read.click();await idle();
    await el("openChapters").click();await el("filterChapter").fill("分账");await el("chapterRows").locator("button").click();await idle();
    await page.waitForFunction(()=>offlineOffset===current.toc.find(e=>e.title==="分账").offset && document.querySelector("#text").textContent.includes("铜钱"));
    await el("toggleTools").click();await el("openEdition").click();await idle();
    await navigate(2);await page.waitForFunction(()=>editionView?.at?.page!=null && editionView.at.offset===editionView.toc[2].at.offset);
  }finally{await page.context().setOffline(false);}
  return {navigation:true};
}
