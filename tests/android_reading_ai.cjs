const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  const open='[...document.querySelectorAll("#books .book")].find(b=>b.querySelector("h2,h3,h4")?.textContent==="岸边")';
  await until(open+" && "+idle,"fixture book");
  await evaluate('[...'+open+'.querySelectorAll("button")].find(b=>/^(继续)?阅读$/.test(b.textContent)).click()');
  await until('!document.querySelector("#reader").hidden && document.querySelector("#text").textContent.includes("船上有一箱苹果。") && '+idle,"reading page");
  await evaluate('document.querySelector("#pageNotes").open=true;const node=document.querySelector("#text"),walk=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let text;while(walk.nextNode()){if(walk.currentNode.data.includes("船上有一箱苹果。")){text=walk.currentNode;break;}}const q="船上有一箱苹果。",off=text.data.indexOf(q),r=document.createRange();r.setStart(text,off);r.setEnd(text,off+q.length);getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new Event("selectionchange"));');
  await until('!document.querySelector("#assistSelection").hidden && !document.querySelector("#assistSelection").disabled',"selection assistant");
  await evaluate('document.querySelector("#assistSelection").click()');await until('document.querySelector("#assistDialog").open',"preview");
  await evaluate('document.querySelector("#assistAction").value="ask";document.querySelector("#assistAction").dispatchEvent(new Event("change"));document.querySelector("#assistQuestion").value="手机上有什么？";document.querySelector("#assistForm").requestSubmit()');
  await until('document.querySelector("#assistAnswer").textContent.includes("手机上有什么")',"returned answer");
  await evaluate('document.querySelector("#assistSave").click()');await until('document.querySelector("#noteEditor").open',"anchored note");
  await evaluate('document.querySelector("#noteForm").requestSubmit()');await until('!document.querySelector("#noteEditor").open && '+idle,"saved note");
},{openVideos:false}).catch(err=>{console.error(err.message);process.exitCode=1;});
