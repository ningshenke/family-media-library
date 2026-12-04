"use strict";

const correctionEditor = (() => {
  let selection;
  function select(item) {
    selection = item;
    $("correctionQuote").textContent = item?.quote || "请先选中正文。";
    const previous = reading?.corrections?.items.find(c => c.page === item?.page && c.offset === item?.offset && c.endOffset === item?.endOffset);
    $("correctionValue").value = previous?.replacement ?? "";
    $("correctionSave").disabled = !item || item.endOffset-item.offset > 4000;
  }
  function refresh() {
    const state = reading;
    $("correctionUndo").disabled = !state?.corrections?.canUndo;
    const list = $("correctionList");
    list.replaceChildren();
    for (const item of state?.corrections?.items || []) {
      const row = element("div","","bookmarkRow");
      const edit = button("",async () => {
        await turn(item.page,item.offset,item);
        if (reading !== state) return;
        $("textCorrections").open = true;
        select(item);
        $("correctionValue").focus();
      },"resultButton");
      edit.append(element("small",positionLabel(item.page,item.offset)),
        element("span",item.quote),element("span",item.replacement || "已隐藏"));
      row.append(edit,button("移除",()=>change({action:"remove",page:item.page,offset:item.offset}),"quiet"));
      list.append(row);
    }
  }
  function apply(state,snapshot) {
    if (reading !== state || snapshot.revision < state.corrections.revision) return;
    stopSpeech();
    onlineFinder.reset();
    state.corrections = snapshot;
    const {result} = state.passage;
    state.projection = textProjection(result.text,snapshot.items,result.page);
    state.noteSelection = state.selectionOffset = null;
    $("newNote").disabled = $("speechSelection").disabled = true;
    renderPassage(result,state.offset,null,false);
    refresh();
  }
  async function change(command) {
    const state = reading, version = state.corrections.revision;
    const path = "/books/"+state.book.id+"/corrections";
    try {
      const result = command ? await api(path,"PUT",{...command,revision:version}) :
        await api(path+"/undo","POST",{revision:version});
      if (reading !== state) return;
      apply(state,result);
      select(null);
      notice(command ? "个人正文已更新。" : "已撤销上一次正文修改。");
    } catch (e) {
      if (e.status === 409 && reading === state) {
        const latest = await api(path);
        apply(state,latest);
      }
      throw e;
    }
  }
  function page() {
    $("textCorrections").open = false;
    select(null);
    refresh();
  }
  function init() {
    $("correctionSave").onclick = ()=>action(()=>change({action:"save",item:{...selection,replacement:$("correctionValue").value}}));
    $("correctionUndo").onclick = ()=>action(()=>change(null));
  }
  return {select,page,init,change};
})();
