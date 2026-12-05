async page => {
  await page.setViewportSize({width:390,height:844});
  const el=id=>page.locator("#"+id);
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();await el("manageTab").click();
  await page.locator("#originalManager summary").click();
  const row=path=>el("originalFiles").getByText(path,{exact:true}).locator("..");
  await row("乙/改名.txt").getByRole("button",{name:"核对文件配对"}).click();
  const id=await el("fileIdentityId").inputValue();
  await el("fileIdentityTarget").fill("乙/浏览器配回.txt");
  await el("fileIdentityConfirm").click();
  await el("fileIdentityResult").filter({hasText:"SHA-256 · "+id}).waitFor();
  await el("fileIdentityClose").click();
  await el("originalQuery").fill(id);
  await el("originalSearch").getByRole("button").click();
  await page.waitForFunction(()=>document.querySelectorAll("#originalFiles li").length===2);
  await row("乙/浏览器配回.txt").getByRole("button",{name:"重命名"}).click();
  await el("fileIdentityTarget").fill("手机改名.txt");await el("fileIdentityConfirm").click();
  await el("fileIdentityResult").filter({hasText:"原件已改名"}).waitFor();await el("fileIdentityClose").click();
  await row("乙/手机改名.txt").waitFor();
  return {verified:true};
}
