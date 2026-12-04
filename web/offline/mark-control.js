"use strict";
const readingMarkLabels = { want: "想读", reading: "在读", finished: "已读" };
function readingMarkControl(title, value, onChange) {
  const label = document.createElement("label");
  label.className = "markControl";
  label.append("阅读标记 ");
  const select = document.createElement("select");
  select.setAttribute("aria-label", title + "的阅读标记");
  select.add(new Option("按进度判断", ""));
  for (const [key, name] of Object.entries(readingMarkLabels))
    select.add(new Option(name, key));
  select.value = value || "";
  select.onchange = async () => {
    const desired = select.value || null;
    select.disabled = true;
    try {
      await onChange(desired);
    } finally {
      select.value = value || "";
      select.disabled = false;
    }
  };
  label.append(select);
  return label;
}
