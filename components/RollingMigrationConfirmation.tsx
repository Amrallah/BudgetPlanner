'use client';

import { useId, useRef, useState } from 'react';
import { downloadFinancialBackup } from '@/lib/downloadFinancialBackup';

export default function RollingMigrationConfirmation({
  backupJson,
  droppedCount,
  onConfirm,
  onCancel,
}: {
  backupJson: string;
  droppedCount: number;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const titleId = useId();
  const [downloadedBackup, setDownloadedBackup] = useState<string | null>(null);
  const [acknowledgedBackup, setAcknowledgedBackup] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const downloaded = downloadedBackup === backupJson;
  const acknowledged = acknowledgedBackup === backupJson;

  const download = () => {
    try {
      downloadFinancialBackup(backupJson);
      setDownloadedBackup(backupJson);
      setAcknowledgedBackup(null);
      setError('');
    } catch (err) {
      console.error('Failed to download the financial backup', err);
      setDownloadedBackup(null);
      setAcknowledgedBackup(null);
      setError('Could not download the backup. Please try again.');
    }
  };

  const confirm = async () => {
    if (!downloaded || !acknowledged || submitting.current || finished) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await onConfirm();
      setFinished(true);
    } catch (err) {
      console.error('Failed to confirm financial plan migration', err);
      setFinished(true);
      setError('Migration could not be confirmed. Reload the page before trying again.');
    } finally {
      setPending(false);
      submitting.current = false;
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-xl bg-card p-6 shadow-xl">
        <h2 id={titleId} className="text-xl font-semibold">Back up before migration</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The saved plan will be replaced. {droppedCount} older months will be removed from the online plan.
          Download and keep the complete backup before continuing.
        </p>
        <button type="button" onClick={download} disabled={pending || finished} className="mt-4 rounded-lg border border-border px-4 py-2 font-semibold disabled:opacity-50">
          Download backup
        </button>
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={acknowledged} disabled={!downloaded || pending || finished} onChange={event => {
            setAcknowledgedBackup(event.target.checked ? backupJson : null);
          }} />
          I saved the backup and understand that older months will be removed.
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        {finished && !error && <p role="status" className="mt-3 text-sm">Migration completed.</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} disabled={pending} className="rounded-lg border border-border px-4 py-2 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={confirm} disabled={!downloaded || !acknowledged || pending || finished} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white disabled:opacity-50">
            {pending ? 'Migrating...' : 'Confirm migration'}
          </button>
        </div>
      </div>
    </div>
  );
}
