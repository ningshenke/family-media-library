"use strict";

// Only catalog identities participate. NAS copies have a different owner
// and path model, and never appear as editable household files here.
const copyVisibility=(()=>{
  const dialog=()=>$("visibilityDialog");
  let pending=0;
  const kinds={books:"书籍",videos:"影视",music:"音乐",audiobooks:"有声书"};
  function reset(){
    pending=0;
    membershipEditor.reset();
    dialog().close();
    $("visibilityRows").replaceChildren();
    $("visibilityFind").value="";
    $("visibilityOpen").hidden=$("visibilityStatus").hidden=true;
    $("visibilityOpen").onclick=null;
    $("visibilitySave").onclick=$("visibilityDiscard").onclick=null;
    $("visibilityFind").oninput=null;
    for(const b of $("visibilityTabs").children)b.onclick=null;
  }
  function bind(data,view,all){
    const open=$("visibilityOpen"),status=$("visibilityStatus");
    const conflict=copyGroups.conflict(data);
    const files=[],tags=new Map();
    for(const item of all){
      const r=view.entry(item);
      if(!r || typeof r.individual!=="boolean")continue;
      const file={kind:r.kind,id:r.id};
      const single=view.individual(r);
      const causes=[];
      for(const group of r.groups){
        const g=view.labels.get(group);
        if(g?.category!=="tag")continue;
        if(g.hidden)causes.push(g.name);
        if(!g.hidden && r.hidden)continue;
        if(!tags.has(group))tags.set(group,{name:g.name,tag:group,anchor:file,hidden:g.hidden,count:0});
        tags.get(group).count++;
      }
      const episode=r.kind==="videos" && item.series?mediaSets.label(item):item.series?.label;
      const name=episode?[item.series.title || item.title,episode].join(" · "):item.title;
      const what=item.series && r.kind==="books"?"漫画":kinds[r.kind];
      const info=[what,item.collection,single?"单独隐藏":"",causes.length?"隐藏标签 · "+causes.join("、"):""];
      files.push({name:name || what,file,groups:r.groups,hidden:r.hidden,locked:r.hidden && !single,info:info.filter(Boolean).join(" · ")});
    }
    membershipEditor.bind(data,view,files,conflict);
    const setting=copyGroups.organizing(data)?"分组设置":"隐藏设置";
    pending=data?.pending?.length || 0;
    open.hidden=!files.length && !pending;
    open.disabled=!!data?.partial;
    open.textContent=conflict?"核对"+setting:"隐藏管理";
    status.hidden=!pending;
    status.textContent=conflict?(data.rejected?"有文件或分组无法保存。":"另一端改过整理设置。")+
      "本机保留了 "+pending+" 项更改，请核对。":pending?"已在本机生效 · "+pending+" 项"+setting+"待同步":"";
    open.onclick=()=>{
      if(!busy && sameLogin() && data?.owner===owner)show(data,files,[...tags.values()],conflict,view.choice);
    };
  }
  function show(data,files,tags,conflict,scope){
    const account=owner,expected=data.stamp;
    const setting=copyGroups.organizing(data)?"分组设置":"隐藏设置";
    const box=dialog(),list=$("visibilityRows"),save=$("visibilitySave"),discard=$("visibilityDiscard");
    const query=$("visibilityFind"),tabs=$("visibilityTabs"),hint=$("visibilityHint");
    const valid=()=>account===owner && sameLogin() && viewName==="shelf";
    let rows=[],mode;
    const current=conflict?copyGroups.baseline(data):null;
    const omitted=conflict?data.pending.filter(e=>current(e)===undefined).length:0;
    const norm=s=>s.normalize("NFKC").toLocaleLowerCase().trim();
    function selected(){return rows.filter(r=>r.checkbox?.checked);}
    function count(){
      if(conflict){
        const used=new Set(data.groups.filter(g=>!g.draft).map(g=>g.category+"/"+norm(g.name)));
        save.disabled=omitted===rows.length;
        for(const {e,rename} of rows){
          if(!e.create)continue;
          const name=norm(rename?rename.value:e.name),k=e.category+"/"+name;
          if(!name || used.has(k))save.disabled=true;
          used.add(k);
        }
        return;
      }
      const n=selected().length;
      save.disabled=!n;
      save.textContent=(mode==="restore"?"恢复所选":"隐藏所选")+(n?" · "+n:"");
    }
    function filter(){
      const q=norm(query.value);
      let matches=0;
      for(const row of rows){
        row.line.hidden=!!q && !norm(row.line.textContent).includes(q);
        if(!row.line.hidden)matches++;
      }
      $("visibilityEmpty").hidden=!!matches;
      $("visibilityEmpty").textContent=q?"没有匹配的项目":mode==="restore"?"没有隐藏的下载":
        mode==="tags"?"可见下载没有可隐藏的标签":"没有可隐藏的下载";
      list.scrollTop=0;
    }
    function collides(e){
      return data.groups.some(g=>!g.draft && g.category===e.category && norm(g.name)===norm(e.name));
    }
    function compare(e){
      const group=data.groups.find(g=>g.id===(e.tag || e.group || e.create));
      if(e.create){
        return collides(e)?"服务器已有同名分组，请为本机分组改名。":"本机新建"+(e.category==="tag"?"标签":"虚拟文件夹");
      }
      if(e.group){
        const item=data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind);
        const linked=(item?.serverGroups || item?.groups || []).includes(e.group);
        return (e.member?"加入":"移出")+"「"+e.groupName+"」 · "+
          (!group?"分组已删除":group.manual?"已改为漫画合集":group.draft?"新建分组":linked?"服务器已加入":"服务器未加入")+
          (group && group.name!==e.groupName?" · 已改名为「"+group.name+"」":"");
      }
      const remote=e.tag?group?.hidden:data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind)?.individual;
      const current=typeof remote!=="boolean"?"找不到原标签":remote?"隐藏":"未隐藏";
      return "本机"+(e.hidden?"隐藏":"恢复")+" · 服务器"+current+
        (group && group.name!==e.name?" · 已改名为「"+group.name+"」":"");
    }
    function draw(next){
      mode=next;
      for(const b of tabs.children)b.setAttribute("aria-pressed",String(b.dataset.mode===next));
      query.value="";
      const hidden=mode==="restore";
      const entries=conflict?data.pending:(mode==="files"?files:mode==="tags"?tags:[...tags,...files])
        .filter(e=>e.hidden===hidden).sort((a,b)=>Number(!!b.tag)-Number(!!a.tag)||a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
      list.replaceChildren();
      rows=entries.map(e=>{
        const line=node(conflict?"div":"label",null,"visibilityRow"),title=node("span");
        const name=e.tag?"标签 · "+e.name:e.name;
        const info=conflict?compare(e):
          e.tag?"本机 "+e.count+" 项 · 也影响未下载和以后加入的文件":e.info;
        title.append(node("strong",name),node("small",info));
        let checkbox,rename;
        if(conflict && current(e)===undefined)title.append(node("small","此项无法提交，将跳过。"));
        if(conflict && e.create && collides(e)){
          rename=node("input");rename.className="retryName";rename.maxLength=60;
          rename.placeholder="新名称";rename.setAttribute("aria-label","修改本机分组名称 · "+e.name);
          rename.oninput=count;title.append(rename);
        }
        if(!conflict){
          checkbox=node("input");checkbox.type="checkbox";checkbox.disabled=!!e.locked;
          checkbox.onchange=count;
          line.append(checkbox);
        }
        line.append(title);
        list.append(line);
        return {e,line,checkbox,rename};
      });
      hint.textContent=conflict?"保留本机会重新提交下面的选择。采用服务器会放弃这些本机更改。":
        hidden?"单独隐藏和标签分别恢复。灰色的文件需恢复对应标签。":
        mode==="tags"?"隐藏对整个账号生效。其他家庭成员不受影响。":
        "列出本机可见的家庭库下载。仅影响自己的浏览、首页和搜索，保留下载。";
      filter();count();
    }
    async function apply(keep){
      if(!valid() || !box.open || (keep && save.disabled))return;
      const picked=selected();
      if(!conflict && !picked.length)return;
      const whole=conflict?data.pending.filter(e=>e.tag):picked.filter(r=>r.e.tag);
      const extra=picked.filter(r=>r.line.hidden).length;
      if((whole.length || extra || conflict) && !confirm([
        conflict?(keep?"确认按本机选择同步？":"确认放弃这些本机更改？"):"确认"+save.textContent+"？",
        extra?"包含搜索结果外的 "+extra+" 项。":"",
        omitted && keep?"放弃已删除或已设为合集的 "+omitted+" 项修改，继续提交其余选择。":"",
        whole.length && keep?"标签更改也会影响其他设备和未下载的文件。":""
      ].filter(Boolean).join("\n")))return;
      box.close();
      try{
        if(conflict){
          const renames=new Map(rows.filter(r=>r.rename).map(r=>[r.e.create,r.rename.value.trim()]));
          await copyGroups.resolve(account,expected,keep,renames);
        }
        else await copyGroups.edit(account,expected,picked.map(({e})=>({
          ...(e.tag?{tag:e.tag,anchor:e.anchor}:{file:e.file}),name:e.name,hidden:mode!=="restore"
        })));
      }catch(err){
        if(valid())await renderShelf();
        throw err;
      }
      if(!valid())return;
      localGroups.defer();
      await renderShelf();
      if(!valid())return;
      tell(!keep?"已采用服务器设置。":pending?setting+"已保存在本机。":"已撤销待同步的设置。");
      if(pending)reconnect.request(navigator.onLine);
    }
    $("visibilityTitle").textContent=conflict?"核对"+setting:"隐藏管理";
    tabs.hidden=query.hidden=conflict;
    discard.hidden=!conflict;
    discard.onclick=()=>run(()=>apply(false));
    save.onclick=()=>run(()=>apply(true));
    save.disabled=false;
    save.textContent="保留本机";
    query.oninput=filter;
    for(const b of tabs.children)b.onclick=()=>draw(b.dataset.mode);
    $("visibilityClose").onclick=()=>box.close();
    box.onclose=()=>{
      if(box.open)return;
      list.replaceChildren();query.value="";
      query.oninput=discard.onclick=save.onclick=null;
      for(const b of tabs.children)b.onclick=null;
    };
    draw(scope==="hidden"?"restore":"files");
    box.showModal();
  }
  return {reset,bind,pending:()=>pending};
})();
