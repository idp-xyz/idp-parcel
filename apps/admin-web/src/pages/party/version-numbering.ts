// 发布表单上「版本号由系统排」的纯逻辑（2026-12-15 定）。号是服务端排的（commercial-version-api.ts 的
// readCommercialVersionNumbering），这里只管：手上的答复是不是眼下这个编号的、该往载荷里顶什么、没排好时拦不拦预览、
// 格里那句话怎么说。纯函数，node:test 直接跑；取数在 use-version-numbering.ts，摆在 SystemVersionField.tsx。

/** 一次排号的结果，记着它是给哪个编号排的：编号一改，旧答复就不算数。 */
export interface VersionNumberingAnswer {
  objectId: string;
  result: { kind: 'ready'; nextVersion: string; replacesPendingDraft: boolean; takenVersions: readonly string[] } | { kind: 'failed' };
}

export type VersionNumbering =
  /** 编号还没填：没有对象，无从排。 */
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; version: string; replacesPendingDraft: boolean; takenVersions: readonly string[] };

export function versionNumberingOf(objectId: string, answer: VersionNumberingAnswer | null): VersionNumbering {
  const id = objectId.trim();
  if (id === '') return { status: 'idle' };
  if (answer === null || answer.objectId !== id) return { status: 'loading' };
  if (answer.result.kind === 'failed') return { status: 'failed' };
  return {
    status: 'ready',
    version: answer.result.nextVersion,
    replacesPendingDraft: answer.result.replacesPendingDraft,
    takenVersions: answer.result.takenVersions,
  };
}

/** 顶进载荷的版本号；没排好就是空串——空着送不出去（versionNumberingProblems 先拦住预览）。 */
export function numberedVersion(numbering: VersionNumbering): string {
  return numbering.status === 'ready' ? numbering.version : '';
}

/**
 * 没排好时挂在版本号一格上的话，非空即不放预览：带着空版本号送上去，服务端只会答「版本号必填」，而那一格人填不了。
 * 编号没填时不拦——那是编号一格的事，服务端会在它那里说。
 */
export function versionNumberingProblems(numbering: VersionNumbering): Record<string, string[]> {
  if (numbering.status === 'loading') return { version: ['正在排版本号，排好再预览。'] };
  if (numbering.status === 'failed') return { version: ['版本号没排出来，点「重试」。'] };
  return {};
}

/** 格里号旁边的那句话。`subject` 是页面上管这个对象叫什么：发布表单叫编号，价卡叫方案标识。 */
export function versionNumberingNote(numbering: VersionNumbering, subject = '编号'): string {
  switch (numbering.status) {
    case 'idle':
      return `填了${subject}，系统接着已有的版本往下排。`;
    case 'loading':
      return '正在排…';
    case 'failed':
      return `没读到这个${subject}已有的版本。`;
    case 'ready': {
      const taken = numbering.takenVersions;
      return taken.length === 0 ? `这个${subject}的第一版。` : `系统排的，接在已有的 ${taken.length} 版之后。`;
    }
  }
}

/** 下一版上已有待批准的录入时多说的一句；没有就是 null。 */
export function versionNumberingCaution(numbering: VersionNumbering): string | null {
  return numbering.status === 'ready' && numbering.replacesPendingDraft
    ? '这一版已有一份待批准的录入，存为待批准会替换它。'
    : null;
}
