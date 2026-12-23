import type { ApiResult } from '../catalogue-api';
import { listCaseRegisters, listCustomsCases, listExternalResults, listGateConditions, listSubmissionVersions, registryConditions } from './api';
import type { BatchBooks } from './batch-plan';
import { everyPage } from './every-page';
import { useEveryPageAnswer } from './use-every-page-answer';

const whole = { pageSize: 200 } as const;

/** 批量办理要对着看的几本册一起读到末页：关掉的单也要，它们是这一批照着写的先例。任一本没答出就交回那一本的答复。 */
async function loadBatchBooks(): Promise<ApiResult<BatchBooks>> {
  const [cases, submissions, results, readiness, authorities, catalogues, gates] = await Promise.all([
    everyPage((after) => listCustomsCases(whole, after), (body) => body.cases),
    everyPage((after) => listSubmissionVersions(whole, after), (body) => body.submissions),
    everyPage((after) => listExternalResults(whole, after), (body) => body.results),
    everyPage((after) => listCaseRegisters(registryConditions('readiness', whole), after), (body) => body.judgments),
    everyPage((after) => listCaseRegisters(registryConditions('submission-authority', whole), after), (body) => body.authorities),
    everyPage((after) => listCaseRegisters(registryConditions('closure-obligation', whole), after), (body) => body.catalogues),
    everyPage((after) => listGateConditions(whole, after), (body) => body.gates),
  ]);
  if (cases.kind !== 'outcome') return cases;
  if (submissions.kind !== 'outcome') return submissions;
  if (results.kind !== 'outcome') return results;
  if (readiness.kind !== 'outcome') return readiness;
  if (authorities.kind !== 'outcome') return authorities;
  if (catalogues.kind !== 'outcome') return catalogues;
  if (gates.kind !== 'outcome') return gates;
  return {
    kind: 'outcome',
    status: cases.status,
    body: {
      cases: cases.body,
      submissions: submissions.body,
      results: results.body,
      readiness: readiness.body,
      authorities: authorities.body,
      catalogues: catalogues.body,
      gates: gates.body,
    },
  };
}

export const useBatchBooks = () => useEveryPageAnswer(loadBatchBooks);
