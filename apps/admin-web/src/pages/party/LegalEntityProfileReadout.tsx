import { Fragment, type ReactNode } from 'react';
import type { RegisteredAddressRecord } from './api';
import { countryLabel } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { CopyAside, RefText } from './detail-primitives';
import { localDateOf, validityNote, validityStateOf } from './license-validity';
import { statusToneText } from '../../components/status-tone';
import { addressCopyText, addressLinesOf, glueBracketGroups } from './legal-entity-profile';
import './legal-entity-profile-readout.css';

import { absentValueMark } from '../../components/DetailReadout';
export {
  DetailReadoutCard as ProfileReadoutCard,
  DetailReadoutGrid as ProfileReadoutGrid,
  DetailReadoutField as ProfileReadoutField,
  absentValueMark,
} from '../../components/DetailReadout';

/**
 * 概要的卡的摆法：左右两摞各自往下排，其余的（联系人卡、提示）跟在下面占整行；怎么分栏在
 * legal-entity-profile-readout.css 的 legal-entity-readout-cards。读出与整版表单共用——两边是同一副骨架。
 */
export function ProfileCardColumns({
  left,
  right,
  children,
  className,
}: {
  left: ReactNode;
  right: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`legal-entity-readout-cards ${className ?? ''}`}>
      <div className="legal-entity-readout-column">{left}</div>
      <div className="legal-entity-readout-column">{right}</div>
      {children}
    </div>
  );
}

/**
 * 地址格：按录入的行逐行显（票 company-subject-ux/12 第 1 条），国家 / 地区经基础数据译名作末行、弱色（ADR-0335 决定七）。
 * 不把国家码当前缀——运营读地址先看街道，国家是补充信息，译成「中国（CN）」后放句首会压过地址本身。末行取灰而不取
 * 强调色：票 08 时担心的「另起一行像链接」出在换成链接色上，灰的末行只是退后一步。资料读出与版本历史快照共用这一份，
 * 版式只定一处。
 *
 * 地址是文本类（票 company-subject-ux/14）：整段挂在 CopyAside 里，复制出去按行换行、国家译名作末行（addressCopyText）。
 * 行与行用 <br /> 隔、不再各自成块：复制图标要挂在末行的行尾，块级的行会把它挤到下一行去。国家译名在这里按名表查而不摆
 * CountryLabel：复制出去的那一份也要同一个译名。
 */
export function ProfileReadoutAddress({ address, name = '地址' }: { address: RegisteredAddressRecord; name?: string }) {
  const lines = addressLinesOf(address);
  const country = address.country ? countryLabel(address.country, useRefdataNames()) : '';
  return (
    <CopyAside value={addressCopyText(address, country)} name={name}>
      {lines.length > 0
        ? lines.map((line, index) => (
            <Fragment key={`${index}-${line}`}>
              {index > 0 ? <br /> : null}
              <ReadoutText text={line} />
            </Fragment>
          ))
        : absentValueMark}
      {country ? (
        <>
          {lines.length > 0 ? <br /> : null}
          <span className="text-idpxyz-breadcrumb">{country}</span>
        </>
      ) : null}
    </CopyAside>
  );
}

/**
 * 三个地址并排的一行（票 company-subject-ux/12 第 1 条）：标签在上、地址在下，宽时一地址一栏、窄时纵向堆叠。地址逐行显
 * 之后一格就有三四行高，再塞进「标签在左」的两列网格，半列宽的地址行行折、左边的标签孤零零悬在第一行；标签在上让
 * 每栏自成一块，三个地址对着读也齐。没有的地址不画栏：画出来是一栏「—」，占掉另两栏的宽却没有信息。
 */
export function ProfileReadoutAddresses({ items }: { items: readonly { key: string; label: string; address?: RegisteredAddressRecord }[] }) {
  return (
    <dl className="legal-entity-readout-addresses">
      {items.map((item) => (
        <div key={item.key} className="min-w-0">
          <dt className="type-body leading-6 text-idpxyz-breadcrumb">{item.label}</dt>
          <dd className={`min-w-0 type-value leading-6 ${item.address ? 'text-idpxyz-text' : 'text-idpxyz-breadcrumb'}`}>
            {item.address ? <ProfileReadoutAddress address={item.address} name={item.label} /> : absentValueMark}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 读出里会折行的一段文字（户名、抬头、地址行、备注）：全角括号组粘住前一个字不折开（glueBracketGroups 说明为什么），
 * 其余照常。粘住的一段用 nowrap 而不是插零宽连字，复制出去的仍是原文。
 */
export function ReadoutText({ text }: { text: string }) {
  return (
    <>
      {glueBracketGroups(text).map((segment, index) =>
        segment.glue ? (
          <span key={`${index}-${segment.text}`} className="whitespace-nowrap">
            {segment.text}
          </span>
        ) : (
          <Fragment key={`${index}-${segment.text}`}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * 值格里的两列小表（票 company-subject-ux/08 第 5 条）：左列是类型名或语言（弱显），右列是号或抬头。几个号用分号串成一段
 * 扫不出来，一行一个才认得出哪个号是哪种。左列最多占一半宽，长类型名折行而不是把号挤掉；等宽字体只给号。
 * 左列按标签那一档、右列按值那一档（票 company-subject-ux/13 第 3 条把值提到 14、等宽留在 13）：两列同一行高，
 * 号比字小一号是等宽字本来就显大一圈，看着才齐。
 */
export function ProfileReadoutPairs({
  rows,
  mono = false,
  headNowrap = false,
}: {
  rows: readonly { key: string; head: ReactNode; headTitle?: string; value: ReactNode }[];
  /** 右列用等宽字体（号）；抬头是文字，不用。 */
  mono?: boolean;
  /** 左列不折行：给语言那种短而固定的头（「简体中文（zh-Hans）」在 zh- 处折开就认不出）；类型名可以很长，仍要折。 */
  headNowrap?: boolean;
}) {
  return (
    <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map((row) => (
        <Fragment key={row.key}>
          <dt className={`type-body leading-6 text-idpxyz-breadcrumb ${headNowrap ? 'whitespace-nowrap' : ''}`} title={row.headTitle}>
            {row.head}
          </dt>
          <dd className={`min-w-0 leading-6 text-idpxyz-text ${mono ? 'select-text font-mono type-body' : 'type-value'}`}>{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/**
 * 监管登记号那一格的值：号（点击即复制），标了有效期的跟「有效期至 …」，快到期与已过期的再跟一句带语气色的话。
 * 公司主体与往来单位的读出共用这一份。
 */
export function TaxNumberValue({ number, typeName, validUntil }: { number: string; typeName: string; validUntil?: string }) {
  const validity = validityStateOf(validUntil, localDateOf(new Date()));
  const due = validityNote(validity);
  return (
    <>
      <RefText value={number} name={typeName} />
      {validUntil ? (
        <span className="ml-2 whitespace-nowrap font-sans type-body text-idpxyz-breadcrumb">
          有效期至 {validUntil}
          {due ? (
            <span className={`ml-1.5 font-medium ${validity.kind === 'expired' ? statusToneText.danger : statusToneText.warning}`}>{due}</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}
