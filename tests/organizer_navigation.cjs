async page=>{
  page.setDefaultTimeout(7500);
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const press=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  const pick=i=>$(".orgPick input").nth(i);
  const names=()=>$(".orgText strong").allTextContents();
  const visible=n=>n.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  await size(320,568);
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await press("#moreViews");await press("#openOrganizer");
  await $(".orgCard").first().waitFor();
  check(await $("#orgPrev").isDisabled(),"first page");
  // Select just above the bottom, where an appearing toolbar could cover the selection.
  await pick(4).evaluate(el=>el.scrollIntoView({block:"end"}));
  await pick(4).check();
  check(await visible(pick(4)),"footer covered first selection");
  await size(568,320);
  await $("#orgScroll").evaluate(el=>el.scrollTop=960);
  await $("#orgTop").waitFor();
  check(await visible($("#orgNext")),"quick next inaccessible");
  await press("#orgNext");
  check((await names())[0].endsWith("000048"),"quick next");
  check(await $("#orgScroll").evaluate(el=>el.clientHeight>=155 &&
    Math.abs(el.getBoundingClientRect().top-document.getElementById("orgItems").getBoundingClientRect().top)<=8),
    "filters still occupying the screen");
  await pick(0).check();await size(320,568);
  await press("#orgNumber");
  await $("#orgFields input").fill("4");await press("#orgSave");
  check(await $("#orgEdit").isVisible(),"out of range jump accepted");
  await $("#orgFields input").fill("3");await page.keyboard.press("Enter");await idle();
  check(await $("#orgNext").isDisabled() && (await names())[0].endsWith("000096"),"last page");
  await pick(0).check();await press("#orgPrev");
  check(await pick(0).isChecked() && (await $("#orgBatch").innerText()).includes("(3)"),"lost choices");
  await press("#orgTop");
  check(await visible($("#orgQuery")),"return to filters");
  await $("#orgBatch").getByRole("button",{name:"加入文件夹"}).click();
  await $("#orgFields input").fill("云海 Book 3");await press("#orgFields .orgNew");await press("#orgSave");
  await press('[data-space="folder"]');
  check(await $("#orgQuick").isHidden(),"file pager in group directory");
  await $("#orgFind").fill("ＢＯＯＫ");
  check(await $(".orgFolder").count()===1,"full-width search");
  await press(".orgFolder");
  check((await names()).length===3 && await $("#orgQuick").isHidden(),"wrong folder");
  await press(".orgBack");check(await $("#orgFind").inputValue()==="ＢＯＯＫ","lost query");
  await $("#orgFind").fill("不存在");
  check(!await $(".orgFolder").count() && await $(".orgEmpty").isVisible(),"empty result");
  await size(1260,880);await press('[data-space="tag"]');
  check(await $("#orgFind").inputValue()==="","query leaked across tabs");
  await $("#orgFind").fill("南");check((await $(".orgFolder").innerText()).includes("南山"),"tag search");
  await press("#orgClose");await press("#openOrganizer");await press('[data-space="tag"]');
  check(await $("#orgFind").inputValue()==="" && await $(".orgFolder").count()===2,"stale search");
  check(!errors.length,errors.join(", "));
  return "navigationOK";
}
