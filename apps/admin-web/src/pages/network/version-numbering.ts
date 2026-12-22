import { readCatalogVersionNumbering } from './api';
import type { NetworkVersionNumbering } from './registration-forms';

/**
 * 登记表单版本号一格的排号读口：问服务端「这个对象的下一版」，读不回答 null（格下说没读到、给重试）。网络与网点页、服务区域页
 * 共用这一个，排法只在服务端一处。
 */
export const networkVersionNumbering: NetworkVersionNumbering = async (family, subject) => {
  const answer = await readCatalogVersionNumbering(family, subject);
  if (answer.kind !== 'outcome' || answer.body.outcome !== 'NETWORK_CATALOG_VERSION_NUMBERING_READ') return null;
  return { next: String(answer.body.nextVersion), taken: answer.body.takenVersions.length };
};
