async page => {
  const el = id => page.locator("#"+id);
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员"); await el("password").fill(FIXTURE_PASSWORD); await el("enter").click();
  await el("manageTab").click();
  await el("mediaClassBox").locator("summary").first().click();
  await el("mediaClassKind").selectOption("videos");
  await el("mediaClassScope").getByRole("button").click();
  const plan=el("mediaClassPlan");
  await plan.getByText("剧场/Harbor.S01E01.mp4",{exact:true}).waitFor();
  await plan.getByRole("button",{name:"发送本批文件名"}).click();
  await plan.getByText("模型原始回答",{exact:true}).waitFor();
  await plan.getByRole("checkbox").check();
  await plan.getByRole("button",{name:"采纳所选"}).click();
  await plan.getByText(/剧集（已采纳）/).waitFor();
  await page.locator('button[data-view="shelf"]').click();
  await el("familyQuery").fill("剧集");
  await el("familySearchForm").getByRole("button").click();
  await el("familyGroups").getByRole("button",{name:/Harbor/i}).first().click();
  await page.waitForFunction(()=>!document.querySelector("#watch").hidden);
  return {acceptedFilm:true};
}
