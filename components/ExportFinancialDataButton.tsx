'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { getFinancialBackupJson } from '@/lib/finance';
import { downloadFinancialBackup } from '@/lib/downloadFinancialBackup';

export default function ExportFinancialDataButton({ uid, planKind = 'legacy' }: { uid: string; planKind?: 'legacy' | 'rolling' }) {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const exportData = async () => {
    setExporting(true);
    setError('');
    try {
      const json = planKind === 'rolling' ? await getFinancialBackupJson(uid, 'rolling') : await getFinancialBackupJson(uid);
      downloadFinancialBackup(json);
    } catch (err) {
      console.error('Failed to export financial data', err);
      setError('Could not export saved data. Check your connection and ensure you have a saved plan.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={exportData}
        disabled={exporting}
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs sm:text-sm font-semibold shadow-sm hover:bg-muted disabled:opacity-50"
      >
        <Download size={16} />{exporting ? 'Exporting...' : 'Export saved JSON'}
      </button>
      <span className="text-xs text-muted-foreground">Only saved data is included.</span>
      {error && <span role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</span>}
    </div>
  );
}
