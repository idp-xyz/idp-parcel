import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { RegistrationPanel } from '../../components/registration';
import {
  manualMeasurementInvalidationProblemNote,
  manualMeasurementInvalidationTarget,
  manualMeasurementProblemNote,
  manualMeasurementTarget,
} from './manual-measurement-entry';

/**
 * 「手工登记称重量方」对话框：网点没有联网的秤时照称量单录一次（manual-measurement-entry.ts）。入口按「录入称重量方」授予
 * 收起，在页面里判（ADR-0315）；关掉时由页面重读称重量方记录，录进去的那一笔随之出现在列表里。
 */
export function ManualMeasurementDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { id: _id, label: _label, ...panel } = manualMeasurementTarget;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>手工登记称重量方</DialogTitle>
            <DialogDescription className="mt-1">
              网点没有联网的秤时，照称量单逐格录入，与秤上报同一套判断。袋子按一件计价：给集运单元登的重量方就是承运商按袋计费的依据。录入人按登录身份记下。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="flex flex-col type-body leading-5 text-idpxyz-text">
          <RegistrationPanel moduleId="node-operations-review" problemNote={manualMeasurementProblemNote} {...panel} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 「作废这一笔」对话框：从称重量方列表右栏打开，被作废那一笔的来源标识已带入（manual-measurement-entry.ts）。target 为空即关着；
 * 关掉时由页面重读，被作废的那一行随之标成已作废。
 */
export function ManualMeasurementInvalidationDialog({
  target,
  onOpenChange,
}: {
  target: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { id: _id, label: _label, ...panel } = manualMeasurementInvalidationTarget;
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>作废这一笔称重量方</DialogTitle>
            <DialogDescription className="mt-1">
              录错了就作废那一笔、再登一笔对的；册上两笔都留着，这一笔的数字不动。按它计价的费用会照仍有效的那一笔重算。录入人按登录身份记下。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="flex flex-col type-body leading-5 text-idpxyz-text">
          {target !== null ? (
            <RegistrationPanel
              key={target}
              moduleId="node-operations-review"
              problemNote={manualMeasurementInvalidationProblemNote}
              prefill={{ targetSourceId: target }}
              {...panel}
            />
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
