import { exchangeMasterData, postMasterData } from '../catalogue-api';
import type { MasterAnswer, MasterChange, MasterRule } from './master-codes';

export const readMasterRules = () => exchangeMasterData<{ rules: MasterRule[] }>('/master-codes/rules');
export const previewMasterRule = (draft: MasterChange) => postMasterData<MasterAnswer>('/master-codes/previews', draft);
export const saveMasterRule = (draft: MasterChange) => postMasterData<MasterAnswer>('/master-codes/rule-registrations', draft);
export const assignMasterCode = (rule: MasterRule, requestId: string) =>
  postMasterData<MasterAnswer>('/master-codes/assignments', { kind: rule.kind, revision: rule.revision, requestId });
