import { fetchLabelDocument } from './api';

/** 按摘要打开一份存下来的渠道文件（面单或交接清单）：带令牌取回本体，在新标签里开，PDF 直接能打印；开不了新标签就下载。 */
export async function openLabelDocument(digest: string): Promise<void> {
  const answer = await fetchLabelDocument(digest);
  if (answer.kind !== 'file') {
    window.alert(answer.kind === 'transport' ? answer.message : '这份文件没有取回来');
    return;
  }
  const url = URL.createObjectURL(answer.blob);
  const opened = window.open(url, '_blank');
  if (!opened) {
    const link = window.document.createElement('a');
    link.href = url;
    link.download = answer.fileName;
    link.click();
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
