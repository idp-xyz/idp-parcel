/** 只印这一张纸：整页在一层层滚动框里，直接印页面只出得来第一屏。`css` 是这张纸自己的样式，纸的外框是 `.quote-paper`。 */
export function printPaper(paper: HTMLElement, name: string, css: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(frame);
  const sheet = frame.contentDocument!;
  sheet.title = name;
  const style = sheet.createElement('style');
  // 纸边由打印的页边距留，这里不再垫一层。
  style.textContent = css + '\nbody{margin:0}.quote-paper{padding:0;max-width:none;box-shadow:none}';
  sheet.head.append(style);
  sheet.body.append(sheet.importNode(paper, true));
  // 存成 PDF 时默认的文件名取自整页的标题。
  const title = document.title;
  const done = () => {
    document.title = title;
    frame.remove();
  };
  frame.contentWindow!.addEventListener('afterprint', done, { once: true });
  document.title = name;
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
}
