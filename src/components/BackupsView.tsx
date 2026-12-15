import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { History, RotateCcw, Plus, FileDiff, ShieldAlert } from 'lucide-react';
import { ApiError, apiRequest, formatRelativeTime } from '../lib/api';
import type {
  BackupRecord,
  BackupRestoreConflict,
  DiffLine,
  ProjectRecord,
} from '../types/smartcode';

interface BackupsViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
}

export function BackupsView({ project, onRefreshDashboard }: BackupsViewProps) {
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [selectedBackup, setSelectedBackup] = useState<BackupRecord | null>(null);
  const [snapshotFiles, setSnapshotFiles] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [diffLines, setDiffLines] = useState<DiffLine[] | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingConflict, setPendingConflict] = useState<{
    backupId: string;
    backupLabel: string;
    filePath?: string;
    conflicts: BackupRestoreConflict[];
  } | null>(null);

  const loadBackups = useCallback(async () => {
    if (!project) return;
    try {
      const res = await apiRequest<{ backups: BackupRecord[] }>(
        `/api/projects/${project.id}/backups`,
      );
      setBackups(res.backups);
      if (res.backups.length > 0 && !selectedBackup) {
        const first = res.backups[0];
        setSelectedBackup(first);
        const fRes = await apiRequest<{ files: string[] }>(`/api/backups/${first.id}/files`);
        setSnapshotFiles(fRes.files);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load backups');
    }
  }, [project, selectedBackup]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  const handleSelectBackup = async (bak: BackupRecord) => {
    setSelectedBackup(bak);
    setSelectedFile('');
    setDiffLines(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ files: string[] }>(`/api/backups/${bak.id}/files`);
      setSnapshotFiles(res.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read snapshot files');
    }
  };

  const handleCreateCheckpoint = async (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ backup: BackupRecord }>(
        `/api/projects/${project.id}/backups`,
        {
          method: 'POST',
          body: { label: label.trim() || 'Manual Checkpoint' },
        },
      );
      setLabel('');
      setNotice(`Created backup checkpoint "${res.backup.label}" (${res.backup.fileCount} files).`);
      setSelectedBackup(res.backup);
      await loadBackups();
      const fRes = await apiRequest<{ files: string[] }>(`/api/backups/${res.backup.id}/files`);
      setSnapshotFiles(fRes.files);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create backup');
    } finally {
      setBusy(false);
    }
  };

  const handleInspectFileDiff = async (filePath: string) => {
    if (!selectedBackup) return;
    setSelectedFile(filePath);
    setError(null);
    try {
      const res = await apiRequest<{ diff: DiffLine[] }>(
        `/api/backups/${selectedBackup.id}/diff?path=${encodeURIComponent(filePath)}`,
      );
      setDiffLines(res.diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute diff');
    }
  };

  const handleRestoreFile = async (filePath: string, overwriteNewer = false) => {
    if (!selectedBackup) return;
    setBusy(true);
    setError(null);
    if (overwriteNewer) setPendingConflict(null);
    try {
      await apiRequest(`/api/backups/${selectedBackup.id}/restore`, {
        method: 'POST',
        body: { path: filePath, overwriteNewer },
      });
      setPendingConflict(null);
      setNotice(
        `Restored "${filePath}" from "${selectedBackup.label}" (saved a safety checkpoint first).`,
      );
      await loadBackups();
      await handleInspectFileDiff(filePath);
      onRefreshDashboard();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && Array.isArray(err.data['conflicts'])) {
        setPendingConflict({
          backupId: selectedBackup.id,
          backupLabel: selectedBackup.label,
          filePath,
          conflicts: err.data['conflicts'] as BackupRestoreConflict[],
        });
      } else {
        setError(err instanceof Error ? err.message : 'File restore failed');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreAll = async (overwriteNewer = false) => {
    if (!selectedBackup) return;
    setBusy(true);
    setError(null);
    if (overwriteNewer) setPendingConflict(null);
    try {
      const res = await apiRequest<{ restoredCount: number }>(
        `/api/backups/${selectedBackup.id}/restore`,
        { method: 'POST', body: { overwriteNewer } },
      );
      setPendingConflict(null);
      setNotice(
        `Restored ${res.restoredCount} files from "${selectedBackup.label}" (pre-recovery snapshot created automatically).`,
      );
      await loadBackups();
      onRefreshDashboard();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && Array.isArray(err.data['conflicts'])) {
        setPendingConflict({
          backupId: selectedBackup.id,
          backupLabel: selectedBackup.label,
          conflicts: err.data['conflicts'] as BackupRestoreConflict[],
        });
      } else {
        setError(err instanceof Error ? err.message : 'Project recovery failed');
      }
    } finally {
      setBusy(false);
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to manage backups and recovery.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-white">Backup Checkpoints & Safe Recovery</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Snapshots are stored outside your project directory. SmartCode automatically snapshots
            before edits and before any restore operation.
          </p>
        </div>

        <form onSubmit={handleCreateCheckpoint} className="flex items-center gap-2 shrink-0">
          <label htmlFor="backup-label-input" className="sr-only">
            Checkpoint label
          </label>
          <input
            id="backup-label-input"
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Checkpoint label..."
            className="w-48 px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={busy}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Checkpoint</span>
          </button>
        </form>
      </section>

      {error && (
        <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-xl">
          {notice}
        </div>
      )}

      {/* Explicit Conflict Protection Banner when newer user files would be overwritten */}
      {pendingConflict && (
        <section
          role="alert"
          className="p-5 bg-amber-950/30 border border-amber-700/70 rounded-xl space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-amber-200">
                Newer Workspace Files Detected — Explicit Approval Required
              </h2>
              <p className="text-xs text-amber-200/85">
                Restoring {pendingConflict.filePath ? `"${pendingConflict.filePath}"` : 'this full snapshot'} from{' '}
                <strong>{pendingConflict.backupLabel}</strong> would overwrite{' '}
                {pendingConflict.conflicts.length} file(s) modified after the backup was created.
                SmartCode will also save a pre-recovery checkpoint before overwriting.
              </p>
            </div>
          </div>

          <div className="divide-y divide-amber-900/50 bg-[#0B0F17]/70 border border-amber-900/50 rounded-lg">
            {pendingConflict.conflicts.map((c) => (
              <div key={c.path} className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono text-amber-100">{c.path}</span>
                <span className="font-mono text-[11px] text-amber-300/80">
                  Workspace modified: {new Date(c.workspaceModifiedAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                pendingConflict.filePath
                  ? void handleRestoreFile(pendingConflict.filePath, true)
                  : void handleRestoreAll(true)
              }
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-amber-700 hover:bg-amber-600 rounded-lg"
            >
              Approve & Overwrite Newer Files
            </button>
            <button
              type="button"
              onClick={() => setPendingConflict(null)}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg"
            >
              Cancel Restore
            </button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Snapshots List */}
        <section className="xl:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-slate-400" />
              <h2 className="text-sm font-semibold text-white">Snapshots</h2>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {backups.length} total
            </span>
          </div>

          <div className="divide-y divide-slate-800/70 max-h-[500px] overflow-y-auto">
            {backups.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No snapshots yet. Create a manual checkpoint above or edit any workspace file to
                trigger an automatic before-change backup.
              </div>
            ) : (
              backups.map((bak) => (
                <button
                  key={bak.id}
                  type="button"
                  onClick={() => void handleSelectBackup(bak)}
                  className={`w-full p-4 text-left transition-colors ${
                    selectedBackup?.id === bak.id ? 'bg-[#1B2538]' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="text-xs font-semibold text-white">{bak.label}</div>
                  <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
                    {bak.triggerType.replace('_', ' ')} · {bak.fileCount} files ·{' '}
                    {formatRelativeTime(bak.createdAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Snapshot Files & Diff Viewer */}
        <section className="xl:col-span-7 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          {!selectedBackup ? (
            <div className="text-xs text-slate-400">Select a snapshot to compare or restore files.</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
                <div>
                  <h2 className="text-sm font-semibold text-white">{selectedBackup.label}</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {selectedBackup.summary || 'Full workspace snapshot stored in isolated appdata.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRestoreAll()}
                  className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-950/50 hover:bg-amber-900/60 border border-amber-800/60 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Entire Workspace</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-5 space-y-1 max-h-80 overflow-y-auto">
                  <div className="text-xs font-medium text-slate-400 mb-2">
                    Snapshot Files ({snapshotFiles.length})
                  </div>
                  {snapshotFiles.map((filePath) => (
                    <div
                      key={filePath}
                      className="flex items-center justify-between gap-1.5 py-1 px-2 rounded hover:bg-slate-800/40"
                    >
                      <button
                        type="button"
                        onClick={() => void handleInspectFileDiff(filePath)}
                        className={`text-xs font-mono text-left truncate flex-1 ${
                          selectedFile === filePath ? 'text-[#60A5FA] font-medium' : 'text-slate-300'
                        }`}
                      >
                        {filePath}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRestoreFile(filePath)}
                        aria-label={`Restore ${filePath}`}
                        className="text-[11px] text-slate-400 hover:text-emerald-400 whitespace-nowrap"
                      >
                        Restore
                      </button>
                    </div>
                  ))}
                </div>

                <div className="md:col-span-7">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-2">
                    <FileDiff className="w-3.5 h-3.5" />
                    <span>
                      {selectedFile
                        ? `Diff: Snapshot vs Current (${selectedFile})`
                        : 'Select a file to compare against current workspace'}
                    </span>
                  </div>
                  {diffLines ? (
                    <div className="font-mono text-[11px] bg-[#0B0F17] border border-slate-800 rounded-lg overflow-auto max-h-80">
                      {diffLines.map((line, i) => (
                        <div
                          key={i}
                          className={`px-2.5 py-0.5 whitespace-pre-wrap ${
                            line.type === 'added'
                              ? 'bg-emerald-950/40 text-emerald-300'
                              : line.type === 'removed'
                                ? 'bg-rose-950/40 text-rose-300'
                                : 'text-slate-400'
                          }`}
                        >
                          <span className="inline-block w-4 select-none opacity-60">
                            {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                          </span>
                          {line.content}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-6 text-xs text-slate-500 bg-[#0B0F17] border border-slate-800 rounded-lg">
                      Click any file on the left to inspect line-by-line differences between this
                      checkpoint and your current local workspace.
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
