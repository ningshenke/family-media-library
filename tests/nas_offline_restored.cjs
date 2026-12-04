async page=>{
  await page.locator("#mediaSync").click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("#mediaSaved button")).filter(b=>b.textContent==="离线播放").length===3);
  return {restored:true};
}
