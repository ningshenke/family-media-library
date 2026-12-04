async page => {
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const file=path=>page.locator("#originalFiles li").filter({has:page.getByText(path,{exact:true})});
  const job=path=>page.locator("#originalJobs li").filter({has:page.getByText(path,{exact:true})});
  const button=(row,name)=>row.getByRole("button",{name,exact:true});
  async function choose(dir){
    await idle();await el("directoryUp").click();await idle();
    await button(el("directoryChildren"),dir).click();await idle();await el("directoryChoose").click();
  }
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("manageTab").waitFor();await idle();await el("manageTab").click();await idle();
  await page.locator("#originalManager summary").click();
  const from=file("甲/潮汐"),to=file("临时/潮汐"),trash=job("临时/潮汐");
  await from.getByText(/3 份图页或分卷压缩包/).waitFor();
  await button(from,"整组移动到…").click();await choose("临时");await to.waitFor();await idle();
  page.once("dialog",dialog=>dialog.accept());
  await button(to,"整组移入回收站").click();await trash.waitFor();await idle();
  await button(trash,"恢复到…").click();await choose("甲");await from.waitFor();await idle();
  await page.locator("button[data-view=library]").click();await idle();
  const card=page.locator("#books .book").filter({hasText:"潮汐"}).filter({hasText:"目录漫画"});
  await card.locator("button.primary").click();
  await page.waitForFunction(()=>document.querySelector("#comicReader img")?.naturalWidth===1);
  return {rendered:true};
}
