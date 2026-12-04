async page => {
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();await el("manageTab").waitFor();await idle();await el("manageTab").click();await idle();
  await page.locator("#originalManager summary").click();
  const file=path=>page.locator("#originalFiles li").filter({has:page.getByText(path,{exact:true})});
  const job=path=>page.locator("#originalJobs li").filter({has:page.getByText(path,{exact:true})});
  const button=(row,name)=>row.getByRole("button",{name,exact:true});
  await button(file("甲/渡口.txt"),"移动到…").click();await idle();
  await el("directoryUp").click();await idle();
  await button(el("directoryChildren"),"乙").click();await idle();await el("directoryChoose").click();
  await file("乙/渡口.txt").waitFor();await idle();
  page.once("dialog",d=>d.dismiss());
  await button(file("乙/渡口.txt"),"移入回收站").click();await idle();await file("乙/渡口.txt").waitFor();
  page.once("dialog",d=>d.accept());
  await button(file("乙/渡口.txt"),"移入回收站").click();await job("乙/渡口.txt").waitFor();await idle();
  await button(job("乙/渡口.txt"),"恢复原位").click();await file("乙/渡口.txt").waitFor();await idle();
  await page.locator("button[data-view=library]").click();await idle();
  const book=page.locator("#books .book").filter({hasText:"渡口"});
  // A distinct, externally modified book in the fixture also has the same filename.
  for(const card of await book.all()){
    await card.locator("button.primary").click();await idle();
    if((await el("text").textContent()).includes("岸边有人等船"))return {restored:true};
    await el("back").click();await idle();
  }
  throw Error("Restored book did not open");
}
