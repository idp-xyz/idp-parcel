// 公司标志：存在资料版本里的一张小图。浏览器这头先缩到够用的尺寸再送——标志在界面与单据抬头上都只占一小块，
// 原图动辄几兆，存进资料链只会让每一版都背着它。服务端另有自己的门（类型、文件头、大小），这里的数与它对齐。

import type { ProfileLogoRecord } from './api';

/** 与服务端 ProfileLogoByteLimit 同一个数。 */
export const logoByteLimit = 48 * 1024;

/** 缩图时长边依次试的像素数：先保清晰，装不下再退。 */
export const logoEdgeSteps = [320, 240, 160, 96] as const;

/** 图片选择框收的类型。SVG 不收：它能带脚本，而标志要原样显示在页面上。 */
export const logoAccept = 'image/png,image/jpeg,image/webp';

/** 标准 base64 一段文字对应多少字节。 */
export function base64ByteLength(data: string): number {
  if (data === '') return 0;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** 给 `<img src>` 用的 data URL。 */
export function logoDataUrl(logo: ProfileLogoRecord): string {
  return `data:${logo.mediaType};base64,${logo.data}`;
}

/** 等比缩进一个正方形边长里；本来就小的不放大。 */
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** `canvas.toDataURL` 的结果拆成标志记录；不是 PNG 或 JPEG 的 data URL 交回 null。 */
export function logoOfDataUrl(url: string): ProfileLogoRecord | null {
  const match = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  return match ? { mediaType: match[1], data: match[2] } : null;
}

/** 标志大小的人话：「12 KB」。 */
export function logoSizeText(logo: ProfileLogoRecord): string {
  return `${Math.max(1, Math.round(base64ByteLength(logo.data) / 1024))} KB`;
}

export type LogoFromFile = { kind: 'ok'; logo: ProfileLogoRecord } | { kind: 'refused'; reason: string };

/**
 * 把操作者选的图片缩成能存的标志。依次按 logoEdgeSteps 缩：先出 PNG（保住透明底），装不下换同尺寸的 JPEG（铺白底），
 * 再不行缩下一档。只在浏览器里能跑（要 canvas）。
 */
export async function logoFromFile(file: Blob): Promise<LogoFromFile> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { kind: 'refused', reason: '这个文件读不成图片，请选 PNG 或 JPG。' };
  }
  try {
    for (const edge of logoEdgeSteps) {
      const size = fitWithin(bitmap.width, bitmap.height, edge);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) return { kind: 'refused', reason: '这个浏览器处理不了图片，请换一个浏览器再试。' };
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      const png = logoOfDataUrl(canvas.toDataURL('image/png'));
      if (png && base64ByteLength(png.data) <= logoByteLimit) return { kind: 'ok', logo: png };
      // JPEG 没有透明：先铺白底再画，不然透明处变黑。
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
      const jpeg = logoOfDataUrl(canvas.toDataURL('image/jpeg', 0.86));
      if (jpeg && base64ByteLength(jpeg.data) <= logoByteLimit) return { kind: 'ok', logo: jpeg };
    }
  } finally {
    bitmap.close();
  }
  return { kind: 'refused', reason: '这张图缩小之后仍然太大，请换一张更简单的标志图。' };
}
