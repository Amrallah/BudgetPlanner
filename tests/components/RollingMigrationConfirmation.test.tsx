import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RollingMigrationConfirmation from '@/components/RollingMigrationConfirmation';

describe('rolling migration confirmation', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:backup'),
      revokeObjectURL: vi.fn(),
    }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('requires the current backup download and explicit acknowledgement before migration', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<RollingMigrationConfirmation backupJson="first" droppedCount={3} onConfirm={onConfirm} onCancel={vi.fn()} />);
    const confirm = screen.getByRole('button', { name: /confirm migration/i });
    expect(confirm).toHaveProperty('disabled', true);
    expect(screen.getByText(/3.*older.*months/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /download backup/i }));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:backup');
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('checkbox', { name: /saved.*backup/i }));
    expect(confirm).toHaveProperty('disabled', false);

    rerender(<RollingMigrationConfirmation backupJson="new snapshot" droppedCount={3} onConfirm={onConfirm} onCancel={vi.fn()} />);
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: /download backup/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /saved.*backup/i }));
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  });

  it('reports a download failure and never allows confirmation', () => {
    vi.mocked(URL.createObjectURL).mockImplementation(() => { throw new Error('download failed'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<RollingMigrationConfirmation backupJson="backup" droppedCount={1} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /download backup/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/could not download/i);
    expect(screen.getByRole('button', { name: /confirm migration/i })).toHaveProperty('disabled', true);
  });

  it('requires a reload after an ambiguous migration failure', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('connection lost'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<RollingMigrationConfirmation backupJson="backup" droppedCount={1} onConfirm={onConfirm} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /download backup/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /saved.*backup/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm migration/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/reload/i);
    expect(screen.getByRole('button', { name: /confirm migration/i })).toHaveProperty('disabled', true);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
