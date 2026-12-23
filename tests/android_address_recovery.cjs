const {run} = require("./webview_session.cjs");
const action = process.argv[6];
const titles = ["过桥", "归帆"];
run(async ({evaluate,until}) => {
  const click = id => evaluate("document.getElementById(" + JSON.stringify(id) + ").click()");
  if (action === "login") return;
  if (action === "logout") {
    await until('document.getElementById("logout") && !document.getElementById("logout").hidden && !document.body.hasAttribute("aria-busy")', "signed-in controls");
    await click("logout");
    await until('!document.getElementById("account").hidden', "signed out");
    return;
  }
  if (action === "download") {
    await evaluate('document.querySelector(\'a[href="/offline/"]\').click()');
    await until('document.getElementById("account")?.textContent.includes("成员") && !document.body.hasAttribute("aria-busy")', "download shelf");
    for (const title of titles) {
      await click("catalog");
      await until('document.getElementById("catalogBook").options.length===2 && !document.body.hasAttribute("aria-busy")', "catalog");
      await evaluate('(()=>{const select=document.getElementById("catalogBook");select.selectedIndex=[...select.options].findIndex(o=>o.textContent==='+JSON.stringify(title)+');select.dispatchEvent(new Event("change"));})()');
      await until('Number(document.getElementById("last").max)>1 && !document.body.hasAttribute("aria-busy")', "whole book");
      await click("download");
      await until('[...document.querySelectorAll("#books h2")].some(n=>n.textContent==='+JSON.stringify(title)+')', "finished download");
    }
    return;
  }
  for (const title of titles) {
    const card = '[...document.querySelectorAll("#books .card")].find(c=>c.querySelector("h2").textContent==='+JSON.stringify(title)+')';
    const idleShelf='document.getElementById("shelf")?.hidden===false && !document.body.hasAttribute("aria-busy")';
    await until(idleShelf+' && !!('+card+')', "stored "+title);
    await evaluate('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent==="离线阅读").click()');
    await until('!document.getElementById("reader").hidden && document.getElementById("text").innerText.length>20 && !document.body.hasAttribute("aria-busy")', "offline text");
    if (action === "advance") {
      await click("next");
      await until('activePage?.number===1 && !document.body.hasAttribute("aria-busy")', "next downloaded page");
    }
    if (action === "read" && title === titles[0]) {
      await until('activePage?.number===1', "reopened position");
      return;
    }
    await click("back");
    await until(idleShelf, "back to shelf after "+title);
  }
},{openVideos:false,login:["download","login"].includes(action)}).catch(error=>{console.error(error.message);process.exitCode=1});
