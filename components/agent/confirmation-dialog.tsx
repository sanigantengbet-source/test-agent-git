'use client';

import { AlertTriangle, ShieldAlert, GitBranch } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { ConfirmationRequest } from '@/lib/agent-types';

interface ConfirmationDialogProps {
  request: ConfirmationRequest | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmationDialog({
  request,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  return (
    <Dialog open={Boolean(request)} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2 text-destructive">
            {request?.severity === 'critical' ? (
              <ShieldAlert className="h-5 w-5 shrink-0" />
            ) : (
              <AlertTriangle className="h-5 w-5 shrink-0" />
            )}
            <DialogTitle className="text-left">
              {request?.actionName ?? 'Konfirmasi Tindakan Sensitif'}
            </DialogTitle>
          </div>
          <DialogDescription className="text-left pt-1">
            AI Agent meminta persetujuan eksplisit sebelum menjalankan operasi yang memodifikasi atau menghapus resource GitHub Anda.
          </DialogDescription>
        </DialogHeader>

        {request && (
          <div className="space-y-4 py-2 text-sm">
            <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>Target Repository</span>
                <span className="font-mono text-foreground font-medium flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5" />
                  {request.targetRepo}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>Tool</span>
                <span className="font-mono text-foreground">{request.toolName}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-medium text-foreground">Detail Perubahan</p>
              <p className="text-muted-foreground">{request.summary}</p>
              {request.changes.length > 0 && (
                <ul className="mt-2 space-y-1 rounded-md border border-border bg-background p-3 font-mono text-xs text-foreground">
                  {request.changes.map((item, idx) => (
                    <li key={idx} className="break-all">
                      • {item}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              <p className="font-semibold mb-0.5">Dampak Tindakan</p>
              <p>{request.impact}</p>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onCancel} className="whitespace-nowrap">
            Batal
          </Button>
          <Button variant="destructive" onClick={onConfirm} className="whitespace-nowrap">
            Konfirmasi &amp; Jalankan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
