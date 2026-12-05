async page=>{
  await page.setViewportSize({width:412,height:850});
  const id=n=>page.locator("#"+n),idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await id("enter").click();
  await id("collection").waitFor();await idle();
  await id("familyQuery").fill("江岸故事");await id("familyQuery").press("Enter");
  await id("familyGroups").getByRole("button",{name:"江岸故事",exact:true}).click();await idle();
  await id("nasSeason").selectOption({label:"第 2 季 · 秋航"});await idle();
  const item=id("nasParts").locator("li").filter({hasText:"渡轮靠岸"});
  await item.getByRole("button",{name:"渡轮靠岸",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.videoWidth===160);
  await page.waitForFunction(()=>document.querySelector("#nasTitle").textContent==="渡轮靠岸");
  await id("nasPlayer").getByText("渡轮靠岸",{exact:true}).waitFor();
}
