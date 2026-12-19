async page => {
  const el=id=>page.locator("#"+id);
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员"); await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click(); await el("moreViews").click(); await el("manageTab").click();
  await page.locator("#originalManager summary").click();
  await page.locator("#originalFiles li").filter({has:page.getByText("旧版.txt",{exact:true})}).getByRole("button",{name:"更换版本"}).click();
  await page.locator("#bookReplacement[open] #replaceChoose:not(:disabled) option").first().waitFor({state:"attached"});
  await el("replaceFile").setInputFiles(FIXTURE_DIRECTORY+"/旧版.txt");
  await page.waitForFunction(()=>!document.getElementById("replaceChoose").disabled);
  if(await el("replacePreview").isDisabled())throw Error("Upload: "+await el("replaceMessage").innerText());
  await el("replacePreview").click(); await el("replaceApply").click();
  await el("replaceArchive").waitFor();
  if (!(await el("replaceCounts").textContent()).includes("已迁移")) throw Error("Missing migrated records");
  await page.evaluate(()=>{window.confirm=message=>message.includes("旧版.txt") && message.includes("移入回收站");});
  await el("replaceArchive").click(); await el("replaceRestore").click();
  await page.getByText("旧原件已恢复。两个版本都可以继续阅读。").waitFor();
  await el("replaceClose").click();
  return {restored:true};
}
