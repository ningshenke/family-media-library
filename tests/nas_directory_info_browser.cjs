async page => {
  await page.setViewportSize({width:412,height:850});
  const id=n=>page.locator("#"+n), idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await id("name").fill("馆员"); await id("password").fill(FIXTURE_PASSWORD); await id("enter").click();
  await id("collection").waitFor(); await idle();
  await id("familyQuery").fill("雨后码头"); await id("familyQuery").press("Enter");
  await id("familyGroups").getByRole("button",{name:"雨后码头",exact:true}).click(); await idle();
  await id("nasWorkInfo").getByText("一道渡口的故事",{exact:true}).waitFor();
  await id("nasSeason").selectOption({label:"第 1 季 · 初航"}); await idle();
  await id("nasWorkInfo").getByText("第一次出航。",{exact:true}).waitFor();
  await id("nasParts").locator("li").filter({hasText:"第10集.mp4"}).getByRole("button").click(); await idle();
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.videoWidth===160);
  await id("nasPlayer").getByText("桥下灯火",{exact:true}).waitFor();
  const info=id("nasPlayer").getByRole("combobox",{name:/影视资料/});
  await info.selectOption({label:"tvshow.nfo"});
  await id("nasPlayer").getByText("一道渡口的故事",{exact:true}).waitFor();
}
