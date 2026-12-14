async page=>{
  const id=s=>page.locator("#"+s);
  const cards=id("watchShelfCards"), dialog=id("filmWork");
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:5500});await idle();};
  const button=(root,name)=>root.getByRole("button",{name,exact:true});
  async function play(control,start){
    await click(control);
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && !m.paused && !m.seeking && m.currentTime>t+.1;
    },start,{timeout:8000});
    const position=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(position<start+3,"unexpected time "+position);
    await click(id("backVideo"));
    await id("lastReading").waitFor({timeout:5500});
    check(await id("lastReading").locator("h2").innerText()==="夜航手札","lost reading pin");
    check(!await cards.locator(".spotlight").count(),"video displaced the book");
  }
  await page.setViewportSize({width:320,height:568});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await cards.locator(".resumeVideoRow").first().waitFor({timeout:7000});
  check((await cards.innerText()).includes("院线版"),"lost previous edition");
  await click(button(cards,"选集 · 群山来信"));
  await click(button(dialog,"第 1 季"));
  await play(dialog.locator(".filmEpisodePlay").first(),3.2);
  check((await cards.innerText()).includes("第 1 季 第 1 集"),"wrong episode after Back");
  await page.setViewportSize({width:844,height:390});
  await click(button(cards,"版本 · 群山回响"));
  await play(dialog.locator(".playCut").filter({hasText:"导演版"}),12);
  check((await cards.innerText()).includes("导演版"),"wrong edition after Back");
  return "mixedFilmsOK";
}
