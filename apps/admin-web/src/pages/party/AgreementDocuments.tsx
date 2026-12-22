import { fileDigest } from './agreement-file';
import { useState, useRef, useEffect } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { FieldLabel } from '../../components/FieldHelp';
import { attachmentLabels, type AgreementDocument } from './agreement-management';
import { selectClass } from './PublicationFormFields';

export function AgreementDocuments({
  documents,
  archived,
  locked,
  onChange,
  reading,
  onReading,
}: {
  documents: AgreementDocument[];
  archived: AgreementDocument[];
  reading: boolean;
  onReading: (v: boolean) => void;
  locked: boolean;
  onChange: (docs: AgreementDocument[]) => void;
}) {
  const [error, setError] = useState('');

  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const select = async (file: File) => {
    onReading(true);
    setError('');
    try {
      const sha256 = await fileDigest(file);
      if (!active.current) return;
      if (documents.some((d) => d.sha256 === sha256)) {
        setError('同一文件已添加，请核对附件列表。');
        return;
      }
      onChange([...documents, { kind: 'CONTRACT', fileName: file.name, sha256, libraryIndex: '' }]);
    } catch {
      setError('无法读取文件，请重新选择。');
    } finally {
      if (active.current) onReading(false);
    }
  };
  const update = (i: number, change: Partial<AgreementDocument>) => onChange(documents.map((d, n) => (i === n ? { ...d, ...change } : d)));
  return (
    <section className="flex flex-col gap-2">
      <FieldLabel label="凭证附件" help="文件仅在本地计算 SHA-256。请先将原件归档，再填写受限档案库索引。签署凭证须在批准后单独登记。" />
      <p className="type-caption text-idpxyz-textMuted">仅登记档案索引和文件校验值，原件不上传。</p>
      {documents.map((d, i) => (
        <div key={i} className="rounded border border-idpxyz-border p-2">
          <div className="grid gap-2 sm:grid-cols-[8rem_1fr_auto]">
            <select
              className={selectClass}
              aria-label="附件类型"
              disabled={locked || reading}
              value={d.kind}
              onChange={(e) => update(i, { kind: e.target.value as AgreementDocument['kind'] })}
            >
              {Object.entries(attachmentLabels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <Input
              aria-label="档案索引"
              value={d.libraryIndex}
              maxLength={512}
              placeholder="受限档案库索引 *"
              disabled={locked || reading}
              onChange={(e) => update(i, { libraryIndex: e.target.value })}
            />
            <Button variant="ghost" disabled={locked || reading} onClick={() => onChange(documents.filter((_, n) => n !== i))}>
              移除
            </Button>
          </div>
          <p className="mt-2 break-all type-body">{d.fileName}</p>
          <details className="type-caption break-all text-idpxyz-textMuted">
            <summary className="cursor-pointer">文件校验值</summary>SHA-256 · {d.sha256}
          </details>
          {!d.libraryIndex ? (
            <ArchiveReference
              digest={d.sha256}
              archived={archived}
              disabled={locked || reading}
              onChange={(libraryIndex) => update(i, { libraryIndex })}
            />
          ) : null}
        </div>
      ))}
      {!locked ? (
        <label className="relative w-fit cursor-pointer rounded border border-idpxyz-border px-3 py-1 type-body focus-within:ring-2">
          {reading ? '正在校验…' : '选择归档文件'}
          <input
            type="file"
            className="absolute inset-0 w-full cursor-pointer opacity-0"
            disabled={reading}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void select(file);
            }}
          />
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="type-body text-idpxyz-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function ArchiveReference({
  digest,
  archived,
  disabled,
  onChange,
}: {
  digest: string;
  archived: AgreementDocument[];
  disabled: boolean;
  onChange: (index: string) => void;
}) {
  if (!/^[0-9a-f]{64}$/i.test(digest)) return null;
  const matches = [
    ...new Set(
      archived
        .filter((d) => d.sha256 === digest)
        .map((d) => d.libraryIndex)
        .filter(Boolean),
    ),
  ];
  const options = matches.length ? matches : ['SHA256/' + digest];
  return (
    <div className="flex flex-col gap-1 type-body text-idpxyz-textMuted">
      <p>{matches.length ? '已找到相同文件，请确认归档位置。' : '仅当档案库已按下列索引归档时选用，否则请填写实际索引。'}</p>
      {options.map((index) => (
        <button
          type="button"
          key={index}
          className="text-left break-all text-idpxyz-breadcrumb"
          disabled={disabled}
          onClick={() => onChange(index)}
        >
          确认使用 · {index}
        </button>
      ))}
    </div>
  );
}
