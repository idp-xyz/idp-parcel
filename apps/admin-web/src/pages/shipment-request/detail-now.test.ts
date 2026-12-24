import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import type { AcceptanceTaskRecord } from './api';
import { holdPhraseOf, nowViewOf, parcelFactLine } from './detail-now';

const running = (extra: Partial<AcceptanceTaskRecord>): AcceptanceTaskRecord => ({ state: 'RUNNING', ...extra });

test('待受理说出停在哪；已受理、已拒绝、已撤回不再重复状态', () => {
  equal(
    nowViewOf('SUBMITTED', running({ lastAttemptReason: 'SA-BALANCE_UNAVAILABLE' }))?.sentence,
    '运营余额读不到',
  );
  equal(nowViewOf('ACCEPTED', { state: 'COMPLETED' }), null);
  equal(nowViewOf('REJECTED', { state: 'COMPLETED' }), null);
  equal(nowViewOf('WITHDRAWN', { state: 'STOPPED' }), null);
});

test('没有处理尝试、有补充缺口时说等客户补什么', () => {
  equal(
    nowViewOf('SUBMITTED', {
      state: 'RUNNING',
      supplementGaps: [{ group: 'NETWORK_REACHABILITY', reason: 'ESTIMATE_RECIPIENT_POSTAL_MISSING' }],
    })?.sentence,
    '等客户补收件邮编',
  );
});

test('停因只说等客户补充时，把缺的各项并进同一句', () => {
  equal(
    nowViewOf(
      'SUBMITTED',
      running({
        lastAttemptReason: 'CUSTOMER_SUPPLEMENT_PENDING',
        lastAttemptResumePath: 'CUSTOMER_SUPPLEMENT',
        supplementGaps: [
          { group: 'REQUIRED_DOCUMENT', reason: 'RECIPIENT_CONTACT_DECLARED' },
          { group: 'REQUIRED_DOCUMENT', parcelId: 'DPCL-1', reason: 'EVERY_PARCEL_HAS_DECLARED_WEIGHT' },
        ],
      }),
    )?.sentence,
    '等客户补收件人姓名与电话、DPCL-1 缺毛重',
  );
  // 有权的人定了让客户补：处理记录还停在等人定，不能再说「等人定去向」。
  equal(
    nowViewOf(
      'SUBMITTED',
      running({
        lastAttemptReason: 'AUTHORIZED_DISPOSITION_PENDING',
        lastAttemptResumePath: 'AUTHORIZED_DISPOSITION',
        disposition: { choice: 'CUSTOMER_SUPPLEMENT', disposer: 'iss#SYN-SUB', reason: '等客户还款', disposedAt: '2026-08-01T02:00:00Z' },
      }),
    )?.sentence,
    '付款检查没过，定了让客户补：等客户还款',
  );
  // 没有缺口可说时照旧只说停因。
  equal(nowViewOf('SUBMITTED', running({ lastAttemptReason: 'CUSTOMER_SUPPLEMENT_PENDING' }))?.sentence, '等客户补资料');
});

test('占用写成冻结、已释放或占用信用', () => {
  equal(holdPhraseOf([]), null);
  equal(holdPhraseOf([{ kind: '资金冻结', status: '资金冻结中', amount: '91.00 CNY' }]), '冻结 91.00 CNY');
  equal(holdPhraseOf([{ kind: '资金冻结', status: '已释放', amount: '91.00 CNY' }]), '已释放 91.00 CNY');
  equal(
    holdPhraseOf([{ kind: '资金冻结', status: '资金冻结中，部分已释放', amount: '182.00 CNY', shareReleased: '91.00 CNY' }]),
    '冻结 182.00 CNY，其中包裹取消已释放 91.00 CNY',
  );
  equal(holdPhraseOf([{ kind: '信用占用', status: '信用占用中', amount: '91.00 CNY' }]), '占用信用 91.00 CNY');
});

test('一件货写成一行', () => {
  equal(
    parcelFactLine({
      declaredWeightValue: '1.50',
      declaredWeightUnit: 'KG',
      dimensions: { length: '20', width: '15', height: '10', unit: 'CM' },
      customerParcelNumber: 'QH-PKG-1',
    }),
    '1.50 KG · 20 × 15 × 10 CM · 客户件号 QH-PKG-1',
  );
  equal(parcelFactLine({}), '重量未填');
});
