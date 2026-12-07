/**
 * 编号改了之后「更新序号」该显什么。序号空着，或者还是按旧编号算出来的那个建议值，就跟着新编号重算；
 * 人改成了别的数就不动。随编号逐字跟着算，而不是等编号那一格失焦再补：失焦再补时光标已经落进序号格，
 * 人照提示敲一个 1 会接在补出来的 1 后面成了 11。
 */
export function revisionFollowingId(
  previous: { id: string; revision: string },
  nextId: string,
  suggest: (id: string) => number,
): string {
  const revision = previous.revision.trim();
  const following = revision === '' || (previous.id.trim() !== '' && revision === String(suggest(previous.id)));
  if (!following) return previous.revision;
  return nextId.trim() === '' ? '' : String(suggest(nextId));
}
