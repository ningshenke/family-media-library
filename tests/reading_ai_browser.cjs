async page=>{
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("books").waitFor();await idle();
  if(!await el("manageTab").isVisible())await el("moreViews").click();
  await el("manageTab").click();await el("assistSettingsBox").locator("summary").click();
  await page.waitForFunction(()=>document.querySelector("#assistModel").value==="sample");
  if(await el("assistKey").inputValue())throw Error("Saved key visible");
  await el("assistMemberLimit").fill("81");await el("assistSettings").getByRole("button").click();
  await el("assistSettingsStatus").getByText("模型设置已保存。").waitFor();await idle();
  await page.locator('button[data-view="shelf"]').click();await idle();
  async function book(title){
    await el("books").locator(".book").filter({has:page.getByRole("heading",{name:title,exact:true})})
      .getByRole("button",{name:/^(继续)?阅读$/}).click();
    await el("reader").waitFor();await idle();
  }
  async function select(article,quote){
    await article.evaluate((node,text)=>{
      const doc=node.ownerDocument,walker=doc.createTreeWalker(node,NodeFilter.SHOW_TEXT),nodes=[];
      while(walker.nextNode())nodes.push(walker.currentNode);
      const start=nodes.map(n=>n.data).join("").indexOf(text);
      if(start<0)throw Error("Missing fixture passage");
      const range=doc.createRange();let offset=0;
      for(const n of nodes){
        if(offset<=start && start<offset+n.length)range.setStart(n,start-offset);
        if(offset<start+text.length && start+text.length<=offset+n.length){range.setEnd(n,start+text.length-offset);break;}
        offset+=n.length;
      }
      const selection=doc.getSelection();selection.removeAllRanges();selection.addRange(range);
      doc.dispatchEvent(new Event("selectionchange"));
    },quote);
  }
  const quote="船上有一箱苹果。";
  let calls=0;
  page.on("request",r=>{if(new URL(r.url()).pathname.endsWith("/assist"))calls++;});
  await book("岸边");
  async function openSelection(){
    await select(el("text"),quote);
    await el("toggleTools").click();
    await el("pageNotes").locator("summary").click();
  }
  await openSelection();
  await el("assistSelection").click();await el("assistDialog").waitFor();
  if(calls || await el("assistQuote").textContent()!==quote || !(await el("assistDestination").textContent()).includes("sample"))throw Error("Explicit consent preview missing");
  await el("assistAction").selectOption("ask");await el("assistQuestion").fill("慢问题：较早的回答");
  const sent=page.waitForRequest(r=>r.url().endsWith("/assist"));await el("assistForm").getByRole("button").click();await sent;
  await el("assistAction").selectOption("translate");await el("assistLanguage").fill("English");
  await el("assistForm").getByRole("button").click();await el("assistAnswer").getByText(/English/).waitFor();
  await page.waitForTimeout(2200);
  if(!(await el("assistAnswer").textContent()).includes("English"))throw Error("Old reply replaced current answer");
  await el("assistSave").click();await el("noteEditor").waitFor();
  if(!(await el("noteBody").inputValue()).startsWith("原有笔记"))throw Error("Prior note missing");
  await el("noteForm").getByRole("button",{name:"保存笔记"}).click();await el("noteEditor").waitFor({state:"hidden"});await idle();
  if(await el("readerActions").isVisible())await el("closeActions").click();
  await openSelection();await el("assistSelection").click();
  await el("assistAction").selectOption("translate");await el("assistForm").getByRole("button").click();
  await el("assistStatus").getByText(/之前的回答/).waitFor();await el("assistSave").click();
  if((await el("noteBody").inputValue()).split("翻译 · English").length!==2)throw Error("Duplicate annotation");
  await el("cancelNote").click();
  if(await el("readerActions").isVisible())await el("closeActions").click();
  await el("back").click();await idle();await book("河图");
  await el("toggleTools").click();await el("openEdition").click();
  const frame=page.frameLocator("#editionDialog iframe").first();
  await frame.getByText(quote,{exact:true}).waitFor();await idle();
  await select(frame.locator("body"),quote);await el("editionAi").click();await el("assistDialog").waitFor();
  if(await el("assistQuote").textContent()!==quote)throw Error("Publication anchor differs");
  await el("assistForm").getByRole("button").click();await el("assistAnswer").getByText(/解释/).waitFor();
  return {anchored:true};
}
