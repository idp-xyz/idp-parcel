import { Button } from '@idpxyz/ui-primitives';
import { fieldLabel } from './PublicationFormFields';
import { useVersionNumberingFace } from './use-version-numbering';
import { versionNumberingCaution, versionNumberingNote } from './version-numbering';

/**
 * 发布表单上的版本号一格：只显不填。号由系统接着这个编号已有的版本往下排（规则在服务端，见 commercial-version-api.ts 的
 * readCommercialVersionNumbering），人起的号各家写法不一，目录、引用与对账上认不成一回事。排号的结果由 PublicationDraftFlow
 * 经上下文交进来；摆在流程之外时什么都不画。
 */
export function SystemVersionField({ compact = false }: { compact?: boolean } = {}) {
  const face = useVersionNumberingFace();
  if (face === null) return null;
  const { numbering, renumber, problems } = face;
  const caution = versionNumberingCaution(numbering);
  return (
    <div className="block" data-field-path="version">
      <span className={fieldLabel}>版本号</span>
      <div className="flex min-h-[30px] flex-wrap items-center gap-x-2 gap-y-1">
        {numbering.status === 'ready' ? <span className="font-mono type-value font-medium text-idpxyz-text">{numbering.version}</span> : null}
        <span className="type-body text-idpxyz-breadcrumb">
          {compact && numbering.status === 'ready' ? '自动生成' : versionNumberingNote(numbering)}
        </span>
        {numbering.status === 'failed' ? (
          <Button variant="outline" size="sm" className="type-body" onClick={renumber}>
            重试
          </Button>
        ) : null}
      </div>
      {caution && !compact ? <p className="mt-1 type-body font-medium text-idpxyz-danger">{caution}</p> : null}
      {/* 正在排的那一句已经在上面说了，不在下面再用红字说一遍。 */}
      {numbering.status === 'ready'
        ? problems.map((line) => (
            <p key={line} role="alert" className="mt-1 type-body text-idpxyz-danger">
              {line}
            </p>
          ))
        : null}
    </div>
  );
}
