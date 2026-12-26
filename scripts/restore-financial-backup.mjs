import { open, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import {
  exportCurrentFinancialBackup, restoreFinancialBackup, restoreRollingFinancialBackup,
} from '../lib/restoreFinancialBackup.ts';

async function main() {
  const [projectId, uid, backupPath, currentPath, ...flags] = process.argv.slice(2);
  if (!projectId || !uid || !backupPath || !currentPath ||
      flags.some(flag => !['--demo-emulator', '--reinstate-rolling'].includes(flag)) ||
      new Set(flags).size !== flags.length) {
    throw new Error('Usage: node scripts/restore-financial-backup.mjs <project-id> <user-id> <backup> <new-current-backup> [--reinstate-rolling] [--demo-emulator]');
  }
  const token = process.env.FIRESTORE_ADMIN_TOKEN;
  if (!token) throw new Error('Set FIRESTORE_ADMIN_TOKEN to an administrator access token');
  const access = {
    projectId, uid, token,
    ...(flags.includes('--demo-emulator') ? { baseUrl: 'http://127.0.0.1:8089' } : {}),
  };
  const reinstate = flags.includes('--reinstate-rolling');
  const backup = await readFile(backupPath, 'utf8');
  const currentBackup = await exportCurrentFinancialBackup(access, reinstate ? 'data' : 'rolling');
  const file = await open(currentPath, 'wx', 0o600);
  try {
    await file.writeFile(currentBackup, 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
  if (await readFile(currentPath, 'utf8') !== currentBackup) {
    throw new Error('The saved current-plan backup could not be verified; restore stopped');
  }
  console.log('Current plan backed up. Protect both backup files; they contain financial data.');
  console.log('Close all user sessions and old clients. This replaces the current plan with the saved backup; later edits are not included.');
  const prompt = createInterface({ input: stdin, output: stdout });
  let answer;
  try {
    answer = await prompt.question(`Type RESTORE ${projectId}/${uid} to confirm: `);
  } finally {
    prompt.close();
  }
  if (answer !== `RESTORE ${projectId}/${uid}`) throw new Error('Restore cancelled');
  const options = { ...access, currentBackup, confirmed: true, sessionsClosed: true };
  if (reinstate) await restoreRollingFinancialBackup({ ...options, rollingBackup: backup });
  else await restoreFinancialBackup({ ...options, legacyBackup: backup });
  console.log('Restore committed and verified. Keep the saved current-plan backup.');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Recovery failed');
  process.exitCode = 1;
});
