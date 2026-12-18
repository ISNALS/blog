/**
 * 把正文里的 Telegram 风格遮挡语法转成可交互的 HTML：
 *   ||被遮挡的文字||              黑幕，悬停 2 秒显示
 *   ||被遮挡的文字||{批注内容}     黑幕，显示后黑幕移到右上角并展示批注
 *
 * 语法只处理纯文本节点：遮挡内部不再嵌套 Markdown 语法，
 * 避免 MDAST 把 `**` / `代码` 拆成兄弟节点后找不到成对的 `||`。
 * 前端脚本见 src/scripts/spoilers.ts；样式在 src/styles/global.css。
 */

const SPOILER = /\|\|([\s\S]+?)\|\|(?:\{([^{}]*)\})?/g;

const escapeHtml = (value) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function renderSpoiler(text, note) {
  const body = escapeHtml(String(text));
  const cleanNote = typeof note === 'string' ? note.trim() : '';
  const noteAttr = cleanNote ? ` data-note="${escapeHtml(cleanNote)}"` : '';
  const noteHtml = cleanNote ? `<span class="spoiler-note" role="note">${escapeHtml(cleanNote)}</span>` : '';
  return (
    `<span class="spoiler"${noteAttr} tabindex="0" role="button" aria-expanded="false">` +
    `<span class="spoiler-body">${body}</span>` +
    `<span class="spoiler-curtain" aria-hidden="true"></span>` +
    noteHtml +
    `</span>`
  );
}

function transform(value) {
  return value.replace(SPOILER, (_match, text, note) => renderSpoiler(text, note));
}

export default function remarkSpoiler() {
  return (tree) => {
    const visit = (node) => {
      if (!node || typeof node !== 'object' || !Array.isArray(node.children)) return;
      if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return;
      const next = [];
      for (const child of node.children) {
        if (child && child.type === 'text' && typeof child.value === 'string') {
          const rendered = transform(child.value);
          next.push(rendered === child.value ? child : { type: 'html', value: rendered });
        } else {
          visit(child);
          next.push(child);
        }
      }
      node.children = next;
    };
    visit(tree);
  };
}
