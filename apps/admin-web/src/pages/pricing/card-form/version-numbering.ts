// 新建价卡与改出新版上「版本由系统排」的纯逻辑（2026-12-15 定）。号是服务端排的（api.ts 的 readPriceCardVersionNumbering），
// 这里只管没排好时拦不拦预览、格里那句话怎么说。取数与状态的形状与发布表单共用（party/version-numbering.ts）。
import { versionNumberingNote, type VersionNumbering } from '../../party/version-numbering';
import { field } from './fields';
import type { Issue } from './validate';

/**
 * 没排好时挂在版本一格上的问题，非空即不放预览：带着空版本送上去，服务端只会答读不出是哪一版，而那一格人填不了。
 * 方案标识没填时不拦——那是方案标识一格的事。
 */
export function planVersionIssues(numbering: VersionNumbering): Issue[] {
  const at = { field: field.basics('planVersion'), where: '基本信息' };
  if (numbering.status === 'loading') return [{ ...at, text: '正在排版本号，排好再预览' }];
  if (numbering.status === 'failed') return [{ ...at, text: '版本号没排出来，点「重试」' }];
  return [];
}

/** 格里号旁边的那句话。 */
export function planVersionNote(numbering: VersionNumbering): string {
  return versionNumberingNote(numbering, '方案标识');
}

/** 下一版上已有一份没批准的草稿时多说的一句；没有就是 null。 */
export function planVersionCaution(numbering: VersionNumbering): string | null {
  return numbering.status === 'ready' && numbering.replacesPendingDraft ? '这一版已有一份还没批准的草稿，存为草稿会替换它。' : null;
}
