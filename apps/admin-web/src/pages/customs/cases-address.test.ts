import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { casesHash, casesPlaceOf, caseTasks, migrateCasesHash, unadmittedObjectsHash } from './cases-address';

test('地址说得出看哪一种、等人的哪一队，读得回来；认不得的落在清关单', () => {
  equal(casesHash(), '#/customs-cases');
  equal(casesHash({ keyword: 'SYN-DU-1' }), '#/customs-cases?q=SYN-DU-1');
  for (const task of caseTasks) equal(casesPlaceOf(casesHash({ task })).task, task);
  deepEqual(casesPlaceOf(unadmittedObjectsHash), { show: 'checks', task: 'stuck' });
  deepEqual(casesPlaceOf(casesHash({ show: 'receipts' })), { show: 'receipts', task: '' });
  deepEqual(casesPlaceOf('#/customs-cases?show=held&task=x'), { show: 'cases', task: '' });
});

test('原来各签的地址改道到新的去处；带着检索词的在全部里搜', () => {
  for (const [before, after] of [
    ['#/customs-cases?tab=pending', '#/customs-cases?task=establish'],
    ['#/customs-cases?tab=batch', '#/customs-cases'],
    ['#/customs-cases?tab=decisions', '#/customs-cases'],
    ['#/customs-cases?tab=results&q=5316', '#/customs-cases?show=receipts&q=5316'],
    ['#/customs-cases?tab=admission&only=unadmitted', '#/customs-cases?task=stuck'],
    ['#/customs-cases?tab=admission&only=unadmitted&q=PCL', '#/customs-cases?show=checks&q=PCL'],
    ['#/customs-cases?tab=pending&q=PCL', '#/customs-cases?q=PCL'],
    ['#/customs-cases?tab=credentials', '#/customs-cases?show=credentials'],
    ['#/customs-cases?q=PCL', '#/customs-cases?q=PCL'],
    ['#/customs-restrictions?tab=pending', '#/customs-restrictions?tab=pending'],
  ]) {
    equal(migrateCasesHash(before), after);
    equal(migrateCasesHash(after), after);
  }
});
