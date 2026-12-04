async page=>{
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:740});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await page.locator("button[data-view=library]").click();await idle();
  await el("batchBooksOpen").click();await el("batchMatches").locator("input").first().waitFor();
  for(const which of ["乙卷","甲卷"]){
    await el("batchQuery").fill(which);await el("batchSearch").getByRole("button").click();
    await el("batchMatches").getByRole("checkbox",{name:new RegExp(which)}).check();
  }
  if(await el("batchCount").textContent()!=="已选 2 本")throw Error("Search dropped a selection");
  await el("batchEdit").click();
  await el("batchField").selectOption("publisher");await el("batchAddField").click();
  await page.getByLabel("出版社的新值").fill("手机尺寸书馆");
  await el("batchChanges").getByRole("button",{name:"预览修改"}).click();await el("batchPreview").waitFor();
  if(await el("batchDiff").locator("li").count()!==2)throw Error("Preview missing selected book");
  await page.evaluate(async()=>{
    const id=document.querySelector("#batchMatches input:checked").value;
    const info=await api("/books/"+id+"/metadata");
    await api("/books/"+id+"/metadata","PATCH",{revision:info.revision,changes:{description:"预览期间补充的说明"}});
  });
  await el("batchApply").click();await el("batchRecheck").waitFor();await idle();
  if(!await el("batchApply").isDisabled())throw Error("Stale preview can still be applied");
  await el("batchRecheck").click();await el("batchRecheck").waitFor({state:"hidden"});await idle();
  await el("batchApply").click();await el("batchBooks").waitFor({state:"hidden"});await idle();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("已更新 2 本"));
}
