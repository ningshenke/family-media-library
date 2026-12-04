async page=>{
  await page.context().setOffline(false);
  await page.locator("#mediaSync").click();
  await page.locator("#mediaConflicts").getByRole("button",{name:"保留本机位置"}).click();
  await page.waitForFunction(()=>!document.querySelector("#mediaSpace").textContent.includes("待同步"));
  return {synced:true};
}
