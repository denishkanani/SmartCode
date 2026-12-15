import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, getDb, getProjectById, logActivity, newId, nowIso } from './db.ts';
import { computeLineDiff } from './files.ts';
import { assertNotInsideWorkspace, resolveSafeWorkspacePath } from './security.ts';
import type { BackupRecord, BackupRestoreConflict, DiffLine } from '../src/types/smartcode.ts';

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.smartcode-appdata']);

export class BackupConflictError extends Error {
  readonly conflicts: BackupRestoreConflict[];

  constructor(conflicts: BackupRestoreConflict[]) {
    super(
      `Restore paused: ${conflicts.length} workspace file(s) were modified after this backup was created. Explicitly approve overwriting newer files to proceed.`,
    );
    this.name = 'BackupConflictError';
    this.conflicts = conflicts;
  }
}

function fileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyWorkspaceFiles(sourceDir: string, targetDir: string): number {
  let count = 0;
  fs.mkdirSync(targetDir, { recursive: true });
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const srcPath = path.join(sourceDir, entry.name);
    const destPath = path.join(targetDir, entry.name);
    const stat = fs.lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      count += copyWorkspaceFiles(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

export function createBackupSnapshot(
  projectId: string,
  label: string,
  triggerType: BackupRecord['triggerType'],
  summary = '',
): BackupRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const id = newId('bak');
  const snapshotDir = path.join(getDataDir(), 'backups', projectId, id);
  assertNotInsideWorkspace(snapshotDir, project.rootPath);

  const fileCount = fs.existsSync(project.rootPath)
    ? copyWorkspaceFiles(project.rootPath, snapshotDir)
    : 0;

  const createdAt = nowIso();
  const db = getDb();
  db.prepare(
    `INSERT INTO backups (id, project_id, label, trigger_type, snapshot_dir, file_count, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, projectId, label.trim() || 'Checkpoint', triggerType, snapshotDir, fileCount, summary, createdAt);

  logActivity(projectId, 'backup', `Created ${triggerType} snapshot "${label}" (${fileCount} files)`, 'info');

  return {
    id,
    projectId,
    label: label.trim() || 'Checkpoint',
    triggerType,
    fileCount,
    summary,
    createdAt,
  };
}

function getBackupRow(backupId: string): Record<string, unknown> {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM backups WHERE id = ?')
    .get(backupId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('Backup snapshot not found');
  return row;
}

export function listBackupFiles(backupId: string): string[] {
  const row = getBackupRow(backupId);
  const snapshotDir = String(row['snapshot_dir']);
  if (!fs.existsSync(snapshotDir)) return [];

  const files: string[] = [];
  function walk(dir: string, relBase: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else {
        files.push(rel);
      }
    }
  }
  walk(snapshotDir, '');
  return files.sort();
}

/**
 * Inspects whether restoring a backup file (or full snapshot) would overwrite
 * workspace files that were modified AFTER the backup was captured and have
 * different content.
 */
export function analyzeBackupRestoreConflicts(
  backupId: string,
  relPath?: string,
): BackupRestoreConflict[] {
  const row = getBackupRow(backupId);
  const project = getProjectById(String(row['project_id']));
  if (!project) throw new Error('Project not found');

  const snapshotDir = String(row['snapshot_dir']);
  const backupCreatedAt = String(row['created_at']);
  const backupCreatedMs = Date.parse(backupCreatedAt) || 0;

  const targetFiles = relPath ? [relPath] : listBackupFiles(backupId);
  const conflicts: BackupRestoreConflict[] = [];

  for (const rel of targetFiles) {
    const snapFile = resolveSafeWorkspacePath(snapshotDir, rel);
    const workFile = resolveSafeWorkspacePath(project.rootPath, rel);
    if (!fs.existsSync(snapFile) || !fs.existsSync(workFile)) continue;

    const workStat = fs.statSync(workFile);
    if (workStat.isDirectory()) continue;

    // Only flag as conflict if content actually differs AND workspace file is newer than the snapshot
    const contentDiffers = fileSha256(snapFile) !== fileSha256(workFile);
    if (contentDiffers && workStat.mtimeMs > backupCreatedMs + 500) {
      conflicts.push({
        path: rel,
        workspaceModifiedAt: workStat.mtime.toISOString(),
        backupCreatedAt,
        reason: 'Workspace file has newer modifications than this backup snapshot.',
      });
    }
  }

  return conflicts;
}

export function diffBackupFileAgainstWorkspace(
  backupId: string,
  relPath: string,
): {
  backupId: string;
  filePath: string;
  snapshotExists: boolean;
  workspaceExists: boolean;
  diff: DiffLine[];
} {
  const row = getBackupRow(backupId);
  const project = getProjectById(String(row['project_id']));
  if (!project) throw new Error('Project not found');

  const snapshotDir = String(row['snapshot_dir']);
  const snapshotFile = resolveSafeWorkspacePath(snapshotDir, relPath);
  const workspaceFile = resolveSafeWorkspacePath(project.rootPath, relPath);

  const snapshotExists = fs.existsSync(snapshotFile);
  const workspaceExists = fs.existsSync(workspaceFile);

  const beforeText = snapshotExists ? fs.readFileSync(snapshotFile, 'utf8') : '';
  const afterText = workspaceExists ? fs.readFileSync(workspaceFile, 'utf8') : '';

  return {
    backupId,
    filePath: relPath,
    snapshotExists,
    workspaceExists,
    diff: computeLineDiff(beforeText, afterText),
  };
}

export function restoreFileFromBackup(
  backupId: string,
  relPath: string,
  opts: { overwriteNewer?: boolean } = {},
): { restoredFile: string; conflictsOverwritten: number } {
  const row = getBackupRow(backupId);
  const projectId = String(row['project_id']);
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const snapshotDir = String(row['snapshot_dir']);
  const snapshotFile = resolveSafeWorkspacePath(snapshotDir, relPath);
  if (!fs.existsSync(snapshotFile)) {
    throw new Error(`File "${relPath}" not found in backup snapshot`);
  }

  const conflicts = analyzeBackupRestoreConflicts(backupId, relPath);
  if (conflicts.length > 0 && !opts.overwriteNewer) {
    throw new BackupConflictError(conflicts);
  }

  // Always create a safety checkpoint before restoring so user data is never silently overwritten
  createBackupSnapshot(
    projectId,
    `Before restoring ${relPath}`,
    'before_change',
    `Automatic safety snapshot before restoring ${relPath} from ${String(row['label'])}`,
  );

  const workspaceFile = resolveSafeWorkspacePath(project.rootPath, relPath);
  fs.mkdirSync(path.dirname(workspaceFile), { recursive: true });
  fs.copyFileSync(snapshotFile, workspaceFile);

  logActivity(projectId, 'backup', `Restored file "${relPath}" from backup "${String(row['label'])}"`, 'success');
  return { restoredFile: relPath, conflictsOverwritten: conflicts.length };
}

export function restoreFullProjectBackup(
  backupId: string,
  opts: { overwriteNewer?: boolean } = {},
): { restoredCount: number; conflictsOverwritten: number } {
  const row = getBackupRow(backupId);
  const projectId = String(row['project_id']);
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const snapshotDir = String(row['snapshot_dir']);
  if (!fs.existsSync(snapshotDir)) {
    throw new Error('Snapshot directory no longer exists on disk');
  }

  const conflicts = analyzeBackupRestoreConflicts(backupId);
  if (conflicts.length > 0 && !opts.overwriteNewer) {
    throw new BackupConflictError(conflicts);
  }

  // Always preserve current workspace before full recovery
  createBackupSnapshot(
    projectId,
    `Pre-recovery checkpoint`,
    'before_change',
    `Safety snapshot taken before restoring full backup "${String(row['label'])}"`,
  );

  const files = listBackupFiles(backupId);
  for (const rel of files) {
    const src = resolveSafeWorkspacePath(snapshotDir, rel);
    const dest = resolveSafeWorkspacePath(project.rootPath, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }

  logActivity(
    projectId,
    'backup',
    `Restored ${files.length} files from full backup "${String(row['label'])}"`,
    'success',
  );
  return { restoredCount: files.length, conflictsOverwritten: conflicts.length };
}
