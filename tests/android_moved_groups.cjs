// Prepare a disconnected change set using the installed offline shelf.
const {run}=require("./webview_session.cjs");
run(async({until,evaluate})=>{
  await until('document.getElementById("memberOpen")?.hidden===false && !document.body.hasAttribute("aria-busy")',"offline organizer");
  const ok=await evaluate(`(async()=>{
    const data=await copyGroups.read(owner);
    const books=await transaction(["books"],"readonly",s=>read(s.books.getAll(prefix(owner))));
    const file=title=>({kind:"books",id:books.find(b=>b.title===title).id});
    const tag=data.groups.find(g=>g.name==="暂存");
    const folder=data.groups.find(g=>g.name==="出发");
    const id=copyGroups.newId();
    const next=await copyGroups.edit(owner,data.stamp,[
      {create:id,name:"海边",category:"folder",anchor:file("归帆")},
      {file:file("归帆"),group:id,member:true,name:"归帆",groupName:"海边",category:"folder"},
      {file:file("归帆"),group:folder.id,member:true,name:"归帆",groupName:"出发",category:"folder"},
      {file:file("过桥"),name:"过桥",hidden:true},
      {tag:tag.id,name:"暂存",hidden:true,anchor:file("过桥")}
    ]);
    return next.pending.length===5 && next.items.find(r=>r.id===file("过桥").id).hidden;
  })()`);
  if(!ok)throw Error("pending edits missing");
},{openVideos:false,login:false}).catch(e=>{console.error(e.message);process.exitCode=1;});
