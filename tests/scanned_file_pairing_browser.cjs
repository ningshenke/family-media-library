async page => {
  await page.setViewportSize({width:390,height:844});
  const el=id=>page.locator("#"+id);
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("manageTab").click();await page.locator("#missingMedia summary").click();
  await el("missingKind").selectOption("audiobooks");await el("missingQuery").fill("归档/换名一.wav");
  await el("missingSearch").getByRole("button").click();
  const row=el("missingList").locator("li").filter({hasText:"归档/换名一.wav"});
  await row.getByRole("button",{name:"核对文件配对"}).click();
  await el("pairFind").click();
  const choice=el("pairChoices").locator("li").filter({hasText:"归档/换名一.wav"});
  await choice.getByRole("button").click();
  const before=await el("fileIdentityId").inputValue();
  if(!(await el("pairReview").textContent()).includes(before))throw Error("Missing old ID in confirmation");
  // Closing the review must leave the record pending.
  await el("fileIdentityClose").click();
  await row.getByRole("button").click();await el("pairFind").click();
  await choice.getByRole("button").click();await el("fileIdentityConfirm").click();
  await el("fileIdentityResult").filter({hasText:"SHA-256"}).waitFor();await el("fileIdentityClose").click();
  return {reviewed:true};
}
