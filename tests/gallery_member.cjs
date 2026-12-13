async page=>{
  await page.locator("#name").fill("家人");
  await page.locator("#password").fill(FIXTURE_PASSWORD);
  await page.locator("#enter").click();
  await page.locator('button[data-view="videos"]').click();
  await page.locator("#videoList .filmTile").first().waitFor();
  await page.locator("#filmOptions summary").click();
  for (const id of ["addFilm","openFilmRules","openFilmScan","videoAdmin","watchRecent"]){
    if (await page.locator("#"+id).isVisible()) throw Error("unexpected member control or history "+id);
  }
  await page.locator("#filmOptions summary").click();
  await page.locator("#favoriteVideosOnly").check();
  if (await page.locator("#videoList .filmTile").count()) throw Error("another account's favorites visible");
  return {memberOK:true};
}
