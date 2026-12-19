async page=>{
  const el=id=>page.locator("#"+id);
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  page.setDefaultTimeout(6500);
  await el("enter").click();await el("moreViews").click();await el("manageTab").click();
  await page.locator("#originalManager summary").click();
  const source=page.locator("#originalFiles li").filter({has:page.getByText("渡口初版.txt",{exact:true})});
  await source.getByRole("button",{name:"更换版本"}).click();
  await page.locator("#bookReplacement[open] #replaceChoose:not(:disabled) option").first().waitFor({state:"attached"});
  await el("replaceTarget").selectOption("渡口修订.txt");
  await el("replacePreview").click();await el("replaceApply").waitFor();
  const counts=el("replaceCounts");
  const notes=counts.locator("li").filter({hasText:"高亮和批注"});
  if(!(await notes.textContent()).includes("可迁移 4") || !(await notes.textContent()).includes("新版已有 1"))
    throw Error("Wrong preview");
  if((await counts.textContent()).includes("私密"))throw Error("Member data in preview");
  await el("replaceApply").click();await el("replaceArchive").waitFor();
  if(!(await notes.textContent()).includes("已迁移 4"))throw Error("Wrong outcome");
  await el("replaceClose").click();
  return "migratedOK";
}