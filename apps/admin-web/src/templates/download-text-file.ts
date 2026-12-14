// 本机下载：Blob → 对象 URL → 隐藏 <a download> 点一下。URL 延后释放：部分浏览器在 click 返回时尚未开始读 Blob，同步 revoke 会下到空文件。
export function downloadTextFile(fileName: string, text: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
