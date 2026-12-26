import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getFinancialBackupJson } = vi.hoisted(() => ({ getFinancialBackupJson: vi.fn() }));
vi.mock('@/lib/finance', () => ({ getFinancialBackupJson }));

import ExportFinancialDataButton from '@/components/ExportFinancialDataButton';

describe('ExportFinancialDataButton', () => {
  beforeEach(() => {
    getFinancialBackupJson.mockReset();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:backup'),
      revokeObjectURL: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('downloads the saved snapshot as JSON and releases the temporary URL', async () => {
    getFinancialBackupJson.mockResolvedValue('{"document":"complete"}');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe('blob:backup');
      expect(this.download).toBe('financial-data-backup.json');
    });
    render(<ExportFinancialDataButton uid="test-user" />);

    expect(screen.getByText('Only saved data is included.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export saved JSON' }));

    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(getFinancialBackupJson).toHaveBeenCalledWith('test-user');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:backup');
  });

  it('shows an error and does not download when the server read fails', async () => {
    getFinancialBackupJson.mockRejectedValue(new Error('offline'));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ExportFinancialDataButton uid="test-user" />);

    fireEvent.click(screen.getByRole('button', { name: 'Export saved JSON' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Could not export');
    expect(click).not.toHaveBeenCalled();
  });

  it('exports the rolling document when that is the active plan', async () => {
    getFinancialBackupJson.mockResolvedValue('{}');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ExportFinancialDataButton uid="test-user" planKind="rolling" />);
    fireEvent.click(screen.getByRole('button', { name: 'Export saved JSON' }));
    await waitFor(() => expect(getFinancialBackupJson).toHaveBeenCalledWith('test-user', 'rolling'));
  });
});
