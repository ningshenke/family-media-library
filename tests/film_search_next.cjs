async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("家人");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await id("familyQuery").fill("群山来信");
  await idle();await id("familyQuery").press("Enter");
  await id("familyGroups").getByRole("button",{name:"群山来信",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#movie")?.currentTime>0.6,null,{timeout:8500});
  await idle();await id("backVideo").click();await idle();
  if(!(await id("familyGroups").innerText()).includes("第 2 季 第 1 集"))throw Error("next season");
  return "nextSeasonOK";
}
