/** 上传面单文件的口：从渠道门户下载的那份件原样 base64 进 body。 */
export const labelDocumentUploadEndpoint = '/label-transactions/label-documents';

/** 一份上传件解码后的上限，与后端 maxLabelDocumentBodyBytes 同数。 */
export const maxLabelDocumentBytes = 8 * 1024 * 1024;

/** 文件扩展名就是格式词，大写；没有扩展名不猜。 */
export function labelDocumentFormatOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match ? match[1].toUpperCase() : '';
}

/** 把 File 读成不带 data: 前缀的 base64。 */
export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}
