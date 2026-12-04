async page=>{
  await page.locator("#mediaSync").click();
  await page.waitForFunction(()=>document.querySelectorAll("#mediaSaved li").length===3 &&
    Array.from(document.querySelectorAll("#mediaSaved li")).every(li=>li.textContent.includes("无法访问原件") && !li.textContent.includes("离线播放")));
  return {blocked:true};
}
