async page=>{
  await page.setViewportSize({width:390,height:844});
  const el=id=>page.locator("#"+id);
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("manageTab").click();
  await el("missingMedia").locator("summary").click();
  await el("missingKind").selectOption("music");
  const song=el("missingList").getByRole("checkbox",{name:"渡口"});
  await song.check();
  page.once("dialog",d=>d.accept());
  await el("missingApply").click();
  await page.waitForFunction(()=>document.getElementById("missingMessage").textContent==="已归档。");
  await el("missingState").selectOption("archived");
  await song.check();await el("missingApply").click();
  await page.waitForFunction(()=>document.getElementById("missingMessage").textContent==="已移回待整理。");
  await el("missingState").selectOption("pending");
  await song.waitFor();
  return {restored:true};
}
