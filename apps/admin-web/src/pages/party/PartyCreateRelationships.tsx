import { useState } from 'react';
import { Handshake } from 'lucide-react';
import { Input } from '@idpxyz/ui-primitives';
import { FieldLabel, FieldHelp } from '../../components/FieldHelp';
import type { BusinessPartyRecord } from './api';
import { CompanyLogoMark } from './CompanyLogoMark';
import { choiceOf, onboardingGapPaths, onboardingRoleCodes, updateChoice, type RelationChoice } from './business-party-onboarding';
import { Problems, selectClass } from './PublicationFormFields';
import { customerSideRoles, labelOf, partyRoleHints, partyRoleLabels, type PartyRoleCode } from './presentation';
import { CreateSection, MoreFields, ServiceFields, type FormProps, type ProfileProps } from './PartyCreateFields';
import { relationshipPhase } from './party-create';
import type { PartyRelationshipDraft } from './party-relationship-form';

export function companyCaption(c: BusinessPartyRecord) {
  return c.directory?.commonName || c.partyName;
}
const label = (role: string) => labelOf(partyRoleLabels, role);
function Approval({
  reference,
  at,
  update,
  time,
  suffix = '',
}: {
  suffix?: string;
  reference: string;
  at: string;
  update: (reference: string, at: string) => void;
  time: string;
}) {
  return (
    <div className="create-columns">
      <label>
        批准依据 *
        <Input
          aria-label={'批准依据' + suffix}
          value={reference}
          placeholder="批准单据或审核记录编号"
          onChange={(e) => update(e.target.value, at)}
        />
      </label>
      <label>
        批准时间 *
        <Input
          aria-label={'批准时间' + suffix}
          type="datetime-local"
          step="1"
          value={at}
          max={time}
          onChange={(e) => update(reference, e.target.value)}
        />
      </label>
    </div>
  );
}

type Props = FormProps &
  ({ existing: true; internal?: boolean } | (ProfileProps & { existing?: false; internal?: false })) & {
    companies: readonly BusinessPartyRecord[] | null;
    companyReadFailed: boolean;
    retryCompanies: () => void;
    relations: PartyRelationshipDraft[];
    /** 不拦、只提醒的话，键与 issues 同（`relation.` 加序号）。 */
    notes?: Record<string, string>;
    time: string;
    now: number;
    zone: string;
    fixed: boolean;
  };

export function PartyCreateRelationships(props: Props) {
  const { d, patch, issues, locked, fixed, companies, relations, time, zone, now } = props;
  const [search, setSearch] = useState('');
  const roles = d.roles;
  const chosen = d.ourCompanies ?? [];
  const active = companies?.filter((c) => chosen.includes(c.partyId)) ?? [];
  const options =
    companies?.filter((c) =>
      [c.partyName, c.partyId, c.directory?.commonName, c.directory?.englishName].some((word) =>
        word?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
    ) ?? [];
  function setRole(role: string, on: boolean) {
    patch({ roles: on ? [...roles, role] : roles.filter((v) => v !== role), choices: d.choices.filter((v) => v.role !== role) });
  }
  function setCompany(company: string, on: boolean) {
    patch({
      ourCompanies: on ? [...chosen, company] : chosen.filter((v) => v !== company),
      choices: d.choices.filter((v) => v.company !== company),
    });
  }
  const setting = (company: string, role: string, changes: Partial<RelationChoice>) =>
    patch({ choices: updateChoice(d, company, role, changes) });
  return (
    <CreateSection
      icon={Handshake}
      title="合作关系"
      action={
        <span className="type-caption text-idpxyz-breadcrumb">
          {roles.length ? relations.length + ' 条关系' : props.existing ? '必填' : '选填'}
        </span>
      }
    >
      <fieldset disabled={fixed} className="min-w-0 space-y-2">
        <legend className="mb-2">
          <FieldLabel
            label={props.internal ? '本公司担任的角色 *' : props.existing ? '业务角色 *' : '业务角色'}
            help={
              props.existing
                ? '选择当前单位对合作公司担任的角色，可多选。'
                : '可多选。不选择时仅建档，之后可在单位详情中添加关系。代送授权需先有客户账户。'
            }
          />
        </legend>
        <div className="flex flex-wrap gap-2">
          {onboardingRoleCodes.map((role) => (
            <span key={role} className="create-check">
              <label>
                <input type="checkbox" checked={roles.includes(role)} onChange={(e) => setRole(role, e.target.checked)} />
                {label(role)}
              </label>
              <FieldHelp
                label={label(role)}
                help={props.internal ? '当前公司对选中的合作公司担任' + label(role) + '。' : partyRoleHints[role as PartyRoleCode]}
              />
            </span>
          ))}
        </div>
      </fieldset>
      {roles.length > 0 && (
        <>
          <fieldset disabled={fixed} className="min-w-0" data-field-path={onboardingGapPaths.ourCompanies}>
            <legend className="mb-2">
              <FieldLabel label="合作公司 *" help="选择与这家单位开展业务的我方公司。可按公司分别指定角色。" />
            </legend>
            {companies === null ? (
              props.companyReadFailed ? (
                <p role="alert">
                  合作公司读取失败。
                  <button type="button" className="create-link" onClick={props.retryCompanies}>
                    重新读取
                  </button>
                </p>
              ) : (
                <p>正在读取我方公司…</p>
              )
            ) : !companies.length ? (
              <p>暂无其他可用的我方公司，请先核对公司主体。</p>
            ) : (
              <>
                {companies.length > 4 && (
                  <div className="mb-2 flex items-center gap-3">
                    <Input
                      aria-label="搜索合作公司"
                      placeholder="搜索名称、常用名或编码"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <button
                      className="create-link shrink-0"
                      type="button"
                      onClick={() => patch({ ourCompanies: [...new Set([...chosen, ...options.map((o) => o.partyId)])] })}
                    >
                      选择匹配项
                    </button>
                    <button className="create-link shrink-0" type="button" onClick={() => patch({ ourCompanies: [], choices: [] })}>
                      清空
                    </button>
                  </div>
                )}
                <div className="create-columns max-h-56 overflow-y-auto">
                  {options.map((c) => (
                    <label key={c.partyId} className="create-company" title={c.partyName}>
                      <input
                        type="checkbox"
                        checked={chosen.includes(c.partyId)}
                        onChange={(e) => setCompany(c.partyId, e.target.checked)}
                      />
                      <CompanyLogoMark name={c.partyName} logo={c.directory?.logo} />
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <strong className="truncate type-section">{companyCaption(c)}</strong>
                          <span className="font-mono type-caption text-idpxyz-breadcrumb">{c.partyId}</span>
                        </span>
                        {companyCaption(c) !== c.partyName && (
                          <span className="block truncate type-caption text-idpxyz-breadcrumb">{c.partyName}</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {chosen.some((id) => !companies?.some((c) => c.partyId === id)) && companies && (
              <p className="create-notice">
                已选合作公司中有不可用的单位。
                <button type="button" className="create-link" onClick={() => patch({ ourCompanies: active.map((c) => c.partyId) })}>
                  移除不可用公司
                </button>
              </p>
            )}
            <Problems lines={issues[onboardingGapPaths.ourCompanies]} />
          </fieldset>
          {active.length > 0 &&
            roles.length > 0 &&
            ((active.length > 1 && roles.length > 1) ||
              d.choices.some((c) => chosen.includes(c.company) && roles.includes(c.role) && c.excluded)) && (
              <fieldset disabled={fixed} data-field-path="matrix" className="min-w-0">
                <legend className="mb-2">按公司分配角色</legend>
                <div className="overflow-auto rounded-md border border-idpxyz-border">
                  <table className="w-full whitespace-nowrap text-center type-body create-matrix">
                    <thead>
                      <tr>
                        <th scope="col">合作公司</th>
                        {roles.map((r) => (
                          <th key={r} scope="col">
                            {label(r)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {active.map((c) => (
                        <tr key={c.partyId}>
                          <th scope="row">{companyCaption(c)}</th>
                          {roles.map((role) => (
                            <td key={role}>
                              <input
                                type="checkbox"
                                aria-label={companyCaption(c) + ' · ' + label(role)}
                                checked={!choiceOf(d, c.partyId, role)?.excluded}
                                onChange={(e) => setting(c.partyId, role, { excluded: !e.target.checked })}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Problems lines={issues.matrix} />
              </fieldset>
            )}
          <fieldset className="min-w-0 space-y-3" disabled={fixed}>
            <legend className="mb-2">
              <FieldLabel label="合作关系确认方式" help="仅登记已有批准事实。客户账户、供应商协议和渠道账号使用授权需另行办理。" />
            </legend>
            <div className="flex flex-wrap gap-3">
              <label className="create-check">
                <input
                  name="creation-confirm"
                  type="radio"
                  checked={d.pendingApproval}
                  onChange={() => patch({ pendingApproval: true })}
                />
                待确认
              </label>
              <label className="create-check">
                <input
                  name="creation-confirm"
                  type="radio"
                  checked={!d.pendingApproval}
                  onChange={() => patch({ pendingApproval: false })}
                />
                已确认
              </label>
            </div>
            {!d.pendingApproval && (
              <Approval
                reference={d.approvalReference}
                at={d.approvedAt}
                time={time}
                update={(approvalReference, approvedAt) => patch({ approvalReference, approvedAt })}
              />
            )}
          </fieldset>
          {relations.length > 0 && (
            <div className="space-y-1">
              <div className="mb-1 flex flex-wrap justify-between gap-2">
                <span>关系明细</span>
                <span className="type-caption text-idpxyz-breadcrumb">
                  默认覆盖全部业务，{props.existing ? '按下方设置生效' : '随单位生效'} · {zone}
                </span>
              </div>
              {relations.map((r, i) => {
                const company = active.find((c) => c.partyId === r.counterparty);
                const config = choiceOf(d, r.counterparty, r.role);
                const change = (v: Partial<RelationChoice>) => setting(r.counterparty, r.role, v);
                const registered = d.registeredRelationshipIds.includes(r.relationshipId);
                const issue = issues['relation.' + i];
                const note = registered ? undefined : props.notes?.['relation.' + i];
                return (
                  <div key={r.relationshipId} data-field-path={'relation.' + i} className="create-relation">
                    <MoreFields
                      label={[
                        company ? companyCaption(company) : r.counterparty,
                        label(r.role),
                        registered ? '已登记' : relationshipPhase(r, now, zone),
                      ].join(' · ')}
                      expanded={!!issue || !!note}
                    >
                      <fieldset disabled={locked || registered} className="min-w-0 space-y-3 pt-1">
                        <div className="create-columns">
                          <label>
                            合作范围
                            <Input
                              aria-label={'合作范围 ' + (i + 1)}
                              value={config?.scope ?? ''}
                              onChange={(e) => change({ scope: e.target.value })}
                              placeholder="全部业务"
                            />
                          </label>
                          <label>
                            确认方式
                            <select
                              aria-label={'确认方式 ' + (i + 1)}
                              className={selectClass}
                              value={config?.confirmation ?? 'inherit'}
                              onChange={(e) => change({ confirmation: e.target.value as RelationChoice['confirmation'] })}
                            >
                              <option value="inherit">跟随统一设置</option>
                              <option value="pending">待确认</option>
                              <option value="confirmed">已确认</option>
                            </select>
                          </label>
                          <label>
                            {props.existing ? '开始时间（默认随本次登记）' : '开始时间（默认随单位）'}
                            <Input
                              type="datetime-local"
                              step="1"
                              aria-label={'开始时间 ' + (i + 1)}
                              value={config?.start ?? ''}
                              onChange={(e) => change({ start: e.target.value })}
                            />
                          </label>
                          <label>
                            结束时间（留空长期有效）
                            <Input
                              type="datetime-local"
                              step="1"
                              aria-label={'结束时间 ' + (i + 1)}
                              value={config?.end ?? ''}
                              onChange={(e) => change({ end: e.target.value })}
                            />
                          </label>
                        </div>
                        {config?.confirmation === 'confirmed' && (
                          <Approval
                            suffix={' ' + (i + 1)}
                            reference={config.reference ?? ''}
                            at={config.approvedAt ?? ''}
                            time={time}
                            update={(reference, approvedAt) => change({ reference, approvedAt })}
                          />
                        )}
                      </fieldset>
                    </MoreFields>
                    <Problems lines={issue} />
                    {note ? <p className="mt-1.5 text-[color:var(--ds-status-warning-fg)]">{note}</p> : null}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {!props.existing && (roles.some((r) => !customerSideRoles.includes(r)) || props.profile.services.length > 0) && (
        <ServiceFields {...props} />
      )}
    </CreateSection>
  );
}
