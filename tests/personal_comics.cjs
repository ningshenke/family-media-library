async page=>{
  page.setDefaultTimeout(9000);
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function click(b){await idle();await b.click();await idle();}
  const press=s=>click($(s));
  const save=async()=>{
    await press("#orgSave");
    check(!await $("#orgEdit").isVisible(),"editor "+await $("#orgError").textContent());
  };
  const folder=async()=>{
    await press("#moreViews");await press("#openOrganizer");await press('[data-space="folder"]');
    await click($(".orgFolder").filter({hasText:"江湖"}));
  };
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await folder();
  await $("#orgOrder").selectOption("reverse");await idle();
  await $("#orgQuery").fill("散篇");await idle();
  await press(".orgComic");await save();
  const issues=$(".orgMove"),titles=$(".orgText strong");
  check(await issues.count()===5 && await $("#orgOrder").inputValue()==="series" &&
    await $("#orgQuery").inputValue()==="","full folder on enable");
  for(const mode of ["list","details","grid"]){
    await press('[data-layout="'+mode+'"]');
    for(const [width,height] of [[320,568],[390,844],[844,390],[1280,800]]){
      await page.setViewportSize({width,height});
      const problems=await page.evaluate(()=>["organizer","orgScroll","orgTools","orgGroup","orgBatch","orgStrip"]
        .map(id=>document.getElementById(id)).filter(n=>n.scrollWidth>n.clientWidth+1 ||
          n.id==="orgScroll" && n.clientHeight<75).map(n=>[n.id,n.scrollWidth,n.clientWidth,n.clientHeight]));
      check(!problems.length,mode+" "+width+" "+JSON.stringify(problems));
    }
  }
  await page.setViewportSize({width:360,height:780});
  const original=await titles.allTextContents();
  const index=original.findIndex((t,i)=>i>0 && /散篇|换名/.test(t));
  check(index>0,"CBZ fixture "+original);
  await click(issues.nth(index));
  await $("#orgFields input").fill("1");await save();
  check(await titles.first().textContent()===original[index],"move to front");
  await click($(".orgOpen").first());
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0);
  check((await $("#comicIssue").innerText()).includes("第1话"),"wrong issue "+await $("#comicIssue").innerText());
  await press("#back");await $("#organizer[open] .orgMove").first().waitFor();
  await press("#orgClose");
  await page.reload();await folder();
  check(await titles.first().textContent()===original[index] && await issues.count()===5,"reopen order");
  await press(".orgComic");await save();
  check(await issues.count()===0 && await titles.count()===5,"restore automatic groups");
  check(!errors.length,errors.join(","));
  return {personalComicsOK:true};
}
