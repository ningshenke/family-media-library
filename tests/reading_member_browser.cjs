async page=>{
  await page.locator("#name").fill("家人");
  await page.locator("#password").fill(FIXTURE_PASSWORD);
  await page.locator("#enter").click();
  await page.locator('#navigation [data-view="library"]').click();
  await page.locator('#libraryKinds [data-kind="reading"]').click();
  await page.locator("#books .empty").waitFor({timeout:5000});
  if(await page.locator("#books .volume,#books .volumeResume").count())throw Error("inherited reading history");
  await page.locator("#books").getByRole("button",{name:"查看全部分类"}).click();
  await page.locator("#books .volume").first().waitFor({timeout:5000});
  if(await page.locator("#books .volumeResume").count())throw Error("inherited resume button");
  return "isolatedOK";
}
