async page => {
  const id = name=>page.locator("#"+name);
  const idle = ()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const ready = (num, pageNumber)=>page.waitForFunction(([num,pageNumber])=>{
    const el = document.querySelector("#stripPages canvas[data-issue='"+num+"'][data-page='"+pageNumber+"']");
    return el && el.width>1 && el.height>1;
  },[num,pageNumber]);
  const top = ()=>page.evaluate(()=>{
    const box = document.getElementById("stripView").getBoundingClientRect();
    for(const el of document.getElementById("stripPages").children){
      const r = el.getBoundingClientRect();
      if (r.bottom > box.top+0.5) return [el.dataset.issue,el.dataset.page,(box.top-r.top)/r.height];
    }
  });
  const check = async (n,p,y)=>{
    const a=await top();
    if (!a || +a[0]!==n || +a[1]!==p || Math.abs(a[2]-y)>0.01) throw Error("Unexpected reading position "+JSON.stringify(a));
  };
  const select = async(n,p,y)=>page.evaluate(([num,pg,ratio])=>{
    const el=document.querySelector("#stripPages canvas[data-issue='"+num+"'][data-page='"+pg+"']");
    const v=document.getElementById("stripView"),r=el.getBoundingClientRect();
    v.scrollTop+=r.top-v.getBoundingClientRect().top+ratio*r.height;
  },[n,p,y]);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await page.locator('[data-view="library"]').first().click();
  const card = page.locator("#books .seriesVolume").first();
  await card.locator(".issuePicker").click();
  await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
  await page.locator('.issueTiles [data-number="1"]').click();
  await idle();
  await id("stripRange").waitFor();
  if (await id("stripRange").inputValue() !== "1") {
    await id("stripRange").focus();
    await page.keyboard.press("Home");
    await page.waitForFunction(()=>document.getElementById("stripCount").textContent.startsWith("1 /"));
  }
  await ready(1,1);
  await ready(2,1);
  await check(1,1,0);
  const shade=await page.evaluate(()=>[1,2].map(i=>{
    const el=document.querySelector("#stripPages canvas[data-issue='"+i+"']");
    return el.getContext("2d").getImageData(el.width/2,el.height/2,1,1).data[0];
  }));
  if(shade[0]===shade[1] || shade.some(v=>v>=240))throw Error("Unexpected page pixels "+shade);
  await select(2,1,.37);
  await page.waitForFunction(()=>document.getElementById("stripIssue").value==="2");
  await check(2,1,.37);
  await id("stripBack").click();
  await id("collection").waitFor();
  await idle();
  await page.setViewportSize({width:835,height:811});
  await page.reload();
  const resume = id("lastReading").getByRole("button",{name:"继续阅读",exact:true});
  await resume.click();
  await ready(2,1);
  await idle();
  await check(2,1,.37);
  await page.setViewportSize({width:360,height:740});
  await page.waitForTimeout(300);
  await check(2,1,.37);
  await ready(1,2);
  await select(1,2,.53);
  await page.waitForFunction(()=>document.getElementById("stripIssue").value==="1");
  await check(1,2,.53);
  await id("stripPaged").click();
  await id("pdfScroll").locator("canvas").waitFor();
  await idle();
  if (!(await id("position").innerText()).startsWith("2 /")) throw Error("Page not preserved on switch");
  if (errors.length) throw Error(errors.join(", "));
  return {stripResumed:true};
}
