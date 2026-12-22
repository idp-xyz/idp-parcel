// 原件不离开浏览器，只保存与档案库比对所需的校验值。
export async function fileDigest(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
