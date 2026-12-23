// 拖进来的 CSV 读成文字：中文 Windows 的 Excel 另存 CSV 用的是 GBK，照 UTF-8 读会把汉字读成乱码再登进册。

/** 认不出是什么编码的答 null，由页面请人改用复制粘贴。 */
export async function readTextFile(file: Blob): Promise<string | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
  for (const encoding of wide ? [wide] : ['utf-8', 'gb18030']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // 这一种解不通，换下一种。
    }
  }
  return null;
}
