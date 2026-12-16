import { execFileSync } from 'node:child_process';
import {
  getDb,
  getProjectById,
  listAiSessions,
  listGitHubIssueRuns,
  listGitHubPrDrafts,
  listTasks,
  newId,
  nowIso,
} from './db.ts';
import { analyzeProjectContext } from './contextEngine.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { listMemoryEntries, sanitizeMemoryText } from './memoryEngine.ts';
import { resolvePlatformBinary } from './windowsCompat.ts';
import type {
  KnowledgeEdgeRecord,
  KnowledgeNodeRecord,
  KnowledgeNodeType,
  KnowledgeQueryResult,
} from '../src/types/smartcode.ts';

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapNodeRow(row: Record<string, unknown>): KnowledgeNodeRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    nodeType: String(row['node_type']) as KnowledgeNodeType,
    label: String(row['label']),
    externalRef: String(row['external_ref']),
    summary: String(row['summary'] ?? ''),
    metadata: safeJsonParse<Record<string, unknown>>(row['metadata_json'], {}),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

function mapEdgeRow(row: Record<string, unknown>): KnowledgeEdgeRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    fromNodeId: String(row['from_node_id']),
    toNodeId: String(row['to_node_id']),
    relation: String(row['relation']),
    weight: Number(row['weight'] ?? 1),
    metadata: safeJsonParse<Record<string, unknown>>(row['metadata_json'], {}),
    createdAt: String(row['created_at']),
  };
}

export function upsertKnowledgeNode(input: {
  projectId: string;
  nodeType: KnowledgeNodeType;
  label: string;
  externalRef: string;
  summary?: string;
  metadata?: Record<string, unknown>;
}): KnowledgeNodeRecord {
  const db = getDb();
  const cleanLabel = sanitizeMemoryText(input.label, 200) || input.externalRef;
  const cleanRef = String(input.externalRef || '').trim().slice(0, 300);
  const cleanSummary = sanitizeMemoryText(input.summary || '', 800);
  const ts = nowIso();

  const existing = db
    .prepare(
      `SELECT * FROM knowledge_nodes
       WHERE project_id = ? AND node_type = ? AND external_ref = ?`,
    )
    .get(input.projectId, input.nodeType, cleanRef) as Record<string, unknown> | undefined;

  if (existing) {
    const id = String(existing['id']);
    db.prepare(
      `UPDATE knowledge_nodes
       SET label = ?, summary = ?, metadata_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(cleanLabel, cleanSummary, JSON.stringify(input.metadata || {}), ts, id);
    const updated = db
      .prepare('SELECT * FROM knowledge_nodes WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapNodeRow(updated);
  }

  const id = newId('knode');
  db.prepare(
    `INSERT INTO knowledge_nodes
      (id, project_id, node_type, label, external_ref, summary, metadata_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.nodeType,
    cleanLabel,
    cleanRef,
    cleanSummary,
    JSON.stringify(input.metadata || {}),
    ts,
    ts,
  );

  const inserted = db
    .prepare('SELECT * FROM knowledge_nodes WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return mapNodeRow(inserted);
}

export function upsertKnowledgeEdge(input: {
  projectId: string;
  fromNodeId: string;
  toNodeId: string;
  relation: string;
  weight?: number;
  metadata?: Record<string, unknown>;
}): KnowledgeEdgeRecord {
  if (input.fromNodeId === input.toNodeId) {
    throw new Error('Self-referential knowledge edge is not permitted.');
  }
  const db = getDb();
  const cleanRel = String(input.relation || 'related_to').trim().slice(0, 80);
  const weight = Number.isFinite(input.weight) ? Number(input.weight) : 1.0;
  const ts = nowIso();

  const existing = db
    .prepare(
      `SELECT * FROM knowledge_edges
       WHERE project_id = ? AND from_node_id = ? AND to_node_id = ? AND relation = ?`,
    )
    .get(input.projectId, input.fromNodeId, input.toNodeId, cleanRel) as
    | Record<string, unknown>
    | undefined;

  if (existing) {
    const id = String(existing['id']);
    db.prepare('UPDATE knowledge_edges SET weight = ?, metadata_json = ? WHERE id = ?').run(
      weight,
      JSON.stringify(input.metadata || {}),
      id,
    );
    const updated = db
      .prepare('SELECT * FROM knowledge_edges WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapEdgeRow(updated);
  }

  const id = newId('kedge');
  db.prepare(
    `INSERT INTO knowledge_edges
      (id, project_id, from_node_id, to_node_id, relation, weight, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.fromNodeId,
    input.toNodeId,
    cleanRel,
    weight,
    JSON.stringify(input.metadata || {}),
    ts,
  );

  const inserted = db
    .prepare('SELECT * FROM knowledge_edges WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return mapEdgeRow(inserted);
}

function getModuleForFile(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/');
  return parts.length > 1 ? parts.slice(0, -1).join('/') : '(root)';
}

function isTestFilePath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/')
  );
}

/**
 * Synchronizes a project's lightweight SQLite Knowledge Graph from workspace context,
 * structured memories, tasks, and conversations (bounded & strictly secret-excluding).
 */
export function syncProjectKnowledgeGraph(projectId: string): {
  nodeCount: number;
  edgeCount: number;
} {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const projectNode = upsertKnowledgeNode({
    projectId,
    nodeType: 'project',
    label: project.name,
    externalRef: project.id,
    summary: project.description,
    metadata: { techStack: project.techStack },
  });

  const fileNodeMap = new Map<string, KnowledgeNodeRecord>();
  const moduleNodeMap = new Map<string, KnowledgeNodeRecord>();

  const ensureFileAndModule = (relPath: string, reason = ''): KnowledgeNodeRecord | null => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || isSensitiveSecretFile(clean)) return null;
    const existing = fileNodeMap.get(clean);
    if (existing) return existing;

    const isTest = isTestFilePath(clean);
    const fileNode = upsertKnowledgeNode({
      projectId,
      nodeType: isTest ? 'test' : 'file',
      label: clean,
      externalRef: clean,
      summary: reason || (isTest ? 'Workspace verification test file' : 'Workspace source file'),
    });
    fileNodeMap.set(clean, fileNode);

    const modName = getModuleForFile(clean);
    let modNode = moduleNodeMap.get(modName);
    if (!modNode) {
      modNode = upsertKnowledgeNode({
        projectId,
        nodeType: 'module',
        label: modName,
        externalRef: `module:${modName}`,
        summary: `Code module directory "${modName}"`,
      });
      moduleNodeMap.set(modName, modNode);
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: projectNode.id,
        toNodeId: modNode.id,
        relation: 'contains_module',
      });
    }

    upsertKnowledgeEdge({
      projectId,
      fromNodeId: modNode.id,
      toNodeId: fileNode.id,
      relation: isTest ? 'verified_by_test' : 'contains_file',
    });

    return fileNode;
  };

  // 1. Workspace Context Engine (important files, entry points, tests, dependencies)
  try {
    const overview = analyzeProjectContext(projectId);
    for (const f of overview.importantFiles.slice(0, 60)) {
      ensureFileAndModule(f.path, f.reason);
    }
    for (const f of overview.entryPoints.slice(0, 20)) {
      ensureFileAndModule(f, 'Entry point');
    }
    for (const t of overview.testFiles.slice(0, 40)) {
      ensureFileAndModule(t, 'Test suite');
    }
    for (const dep of overview.dependencies.slice(0, 40)) {
      const depNode = upsertKnowledgeNode({
        projectId,
        nodeType: 'dependency',
        label: dep,
        externalRef: `dep:${dep}`,
        summary: 'Runtime project dependency',
      });
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: projectNode.id,
        toNodeId: depNode.id,
        relation: 'depends_on',
      });
    }
  } catch {
    // context engine may fail if directory temporarily missing
  }

  // 2. Conversations
  const sessions = listAiSessions(projectId, { includeArchived: true, limit: 80 });
  const sessionNodeMap = new Map<string, KnowledgeNodeRecord>();
  for (const s of sessions) {
    const convNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'conversation',
      label: s.title,
      externalRef: s.id,
      summary: s.summary || `AI session (${s.provider})`,
      metadata: {
        provider: s.provider,
        model: s.model,
        archived: s.archived,
        parentSessionId: s.parentSessionId,
      },
    });
    sessionNodeMap.set(s.id, convNode);
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: convNode.id,
      relation: 'has_conversation',
    });
    for (const f of (s.relatedFiles || []).slice(0, 15)) {
      const fn = ensureFileAndModule(f);
      if (fn) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: convNode.id,
          toNodeId: fn.id,
          relation: 'discusses_file',
        });
      }
    }
  }

  // Link continuation sessions -> parent sessions
  for (const s of sessions) {
    if (s.parentSessionId && sessionNodeMap.has(s.parentSessionId) && sessionNodeMap.has(s.id)) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: sessionNodeMap.get(s.id)!.id,
        toNodeId: sessionNodeMap.get(s.parentSessionId)!.id,
        relation: 'continued_from',
      });
    }
  }

  // 3. Tasks
  const tasks = listTasks(projectId).slice(0, 100);
  const taskNodeMap = new Map<string, KnowledgeNodeRecord>();
  for (const t of tasks) {
    const tNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'task',
      label: t.title,
      externalRef: t.id,
      summary: `[${t.status}] ${t.description || t.title}`,
      metadata: { status: t.status, priority: t.priority },
    });
    taskNodeMap.set(t.id, tNode);
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: tNode.id,
      relation: 'tracks_task',
    });

    if (t.sessionId && sessionNodeMap.has(t.sessionId)) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: tNode.id,
        toNodeId: sessionNodeMap.get(t.sessionId)!.id,
        relation: 'planned_in_conversation',
      });
    }

    for (const f of t.filesTouched.slice(0, 15)) {
      const fn = ensureFileAndModule(f);
      if (fn) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: tNode.id,
          toNodeId: fn.id,
          relation: isTestFilePath(f) ? 'verified_by_test' : 'touches_file',
        });
      }
    }
  }

  // 4. Structured Memory Entries (Features, Architecture Decisions, Bugs, Dependencies)
  const memResult = listMemoryEntries(projectId, { limit: 150 });
  for (const m of memResult.entries) {
    if (m.verificationStatus === 'superseded') continue;
    let nodeType: KnowledgeNodeType | null = null;
    let relFromProject = 'documents';
    if (m.category === 'architecture_decisions' || m.category === 'implementation_decisions') {
      nodeType = 'decision';
      relFromProject = 'guided_by_decision';
    } else if (m.category === 'known_bugs' || m.category === 'resolved_bugs') {
      nodeType = 'bug';
      relFromProject = 'tracks_bug';
    } else if (m.category === 'completed_features' || m.category === 'pending_features' || m.category === 'user_requirements') {
      nodeType = 'feature';
      relFromProject = 'includes_feature';
    } else if (m.category === 'dependencies') {
      nodeType = 'dependency';
      relFromProject = 'depends_on';
    } else if (m.category === 'testing_verification') {
      nodeType = 'test';
      relFromProject = 'verified_by_test';
    }

    if (!nodeType) continue;

    const mNode = upsertKnowledgeNode({
      projectId,
      nodeType,
      label: m.title,
      externalRef: `memory:${m.id}`,
      summary: m.content.slice(0, 400),
      metadata: {
        memoryId: m.id,
        category: m.category,
        verificationStatus: m.verificationStatus,
        importanceScore: m.importanceScore,
      },
    });
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: mNode.id,
      relation: relFromProject,
    });

    for (const f of m.relatedFiles) {
      const fn = ensureFileAndModule(f);
      if (fn) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: mNode.id,
          toNodeId: fn.id,
          relation: isTestFilePath(f) ? 'verified_by_test' : 'relates_to_file',
        });
      }
    }

    for (const tid of m.relatedTaskIds) {
      if (taskNodeMap.has(tid)) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: mNode.id,
          toNodeId: taskNodeMap.get(tid)!.id,
          relation: 'linked_task',
        });
      }
    }

    for (const sid of m.relatedSessionIds) {
      if (sessionNodeMap.has(sid)) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: mNode.id,
          toNodeId: sessionNodeMap.get(sid)!.id,
          relation: 'discussed_in',
        });
      }
    }
  }

  // 5. Phase 8 Git & GitHub Workflow Nodes (branches, recent commits, issues, PR drafts)
  try {
    const db = getDb();
    const gitBranchesRaw = execFileSync(
      resolvePlatformBinary('git'),
      ['branch', '--format=%(refname:short)'],
      { cwd: project.rootPath, encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    const branchNodeMap = new Map<string, KnowledgeNodeRecord>();
    for (const b of gitBranchesRaw.split(/\r?\n/).filter(Boolean).slice(0, 20)) {
      const bNode = upsertKnowledgeNode({
        projectId,
        nodeType: 'branch',
        label: b,
        externalRef: `branch:${b}`,
        summary: `Git branch ${b}`,
      });
      branchNodeMap.set(b, bNode);
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: projectNode.id,
        toNodeId: bNode.id,
        relation: 'has_branch',
      });
    }

    const logRaw = execFileSync(
      resolvePlatformBinary('git'),
      ['log', '-n', '10', '--pretty=format:%h%x1f%s%x1f%aI'],
      { cwd: project.rootPath, encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    for (const line of logRaw.split(/\r?\n/).filter(Boolean)) {
      const [hash, msg, dt] = line.split('\x1f');
      if (!hash) continue;
      const cNode = upsertKnowledgeNode({
        projectId,
        nodeType: 'commit',
        label: `${hash}: ${(msg || '').slice(0, 70)}`,
        externalRef: `commit:${hash}`,
        summary: msg || hash,
        metadata: { hash, date: dt || '' },
      });
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: projectNode.id,
        toNodeId: cNode.id,
        relation: 'has_commit',
      });
    }
    void db;
  } catch {
    // Workspace may not have a Git repo initialized yet
  }

  const issueNodeMap = new Map<string, KnowledgeNodeRecord>();
  for (const ir of listGitHubIssueRuns(projectId, 20)) {
    const issueNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'issue',
      label: `Issue #${ir.issueNumber}: ${ir.issueTitle.slice(0, 80)}`,
      externalRef: `issue:${ir.ownerRepo}#${ir.issueNumber}`,
      summary: `[${ir.status}] ${ir.analysis.slice(0, 250) || ir.issueTitle}`,
      metadata: {
        ownerRepo: ir.ownerRepo,
        issueNumber: ir.issueNumber,
        status: ir.status,
        verificationPassed: ir.verificationPassed,
      },
    });
    issueNodeMap.set(`${ir.ownerRepo}#${ir.issueNumber}`, issueNode);
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: issueNode.id,
      relation: 'tracks_issue',
    });
    if (ir.taskId && taskNodeMap.has(ir.taskId)) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: issueNode.id,
        toNodeId: taskNodeMap.get(ir.taskId)!.id,
        relation: 'tracked_by_task',
      });
    }
    for (const f of ir.affectedFiles.slice(0, 10)) {
      const fn = ensureFileAndModule(f);
      if (fn) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: issueNode.id,
          toNodeId: fn.id,
          relation: 'touches_file',
        });
      }
    }
  }

  for (const prd of listGitHubPrDrafts(projectId, 20)) {
    const prNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'pull_request',
      label: prd.prNumber ? `PR #${prd.prNumber}: ${prd.title.slice(0, 70)}` : `PR Draft: ${prd.title.slice(0, 70)}`,
      externalRef: prd.prNumber ? `pr:${prd.ownerRepo}#${prd.prNumber}` : `prdraft:${prd.id}`,
      summary: `[${prd.status}] ${prd.headBranch} -> ${prd.baseBranch}`,
      metadata: {
        ownerRepo: prd.ownerRepo,
        headBranch: prd.headBranch,
        baseBranch: prd.baseBranch,
        status: prd.status,
        prNumber: prd.prNumber,
      },
    });
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: prNode.id,
      relation: 'tracks_pr',
    });
    for (const issueNum of prd.linkedIssues || []) {
      const linkedIssueNode = issueNodeMap.get(`${prd.ownerRepo}#${issueNum}`);
      if (linkedIssueNode) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: prNode.id,
          toNodeId: linkedIssueNode.id,
          relation: 'addresses_issue',
        });
      }
    }
    for (const f of prd.changedFiles.slice(0, 10)) {
      const fn = ensureFileAndModule(f);
      if (fn) {
        upsertKnowledgeEdge({
          projectId,
          fromNodeId: prNode.id,
          toNodeId: fn.id,
          relation: 'changes_file',
        });
      }
    }
  }

  const db = getDb();
  const nc = db
    .prepare('SELECT COUNT(*) AS cnt FROM knowledge_nodes WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;
  const ec = db
    .prepare('SELECT COUNT(*) AS cnt FROM knowledge_edges WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;

  return {
    nodeCount: Number(nc?.['cnt'] ?? 0),
    edgeCount: Number(ec?.['cnt'] ?? 0),
  };
}

/**
 * Queries related project knowledge (1-2 hops) by nodeId or keyword query, strictly scoped
 * to a single project and grouped cleanly for both AI retrieval and the SmartCode UI.
 */
export function queryRelatedKnowledge(
  projectId: string,
  opts?: {
    nodeId?: string;
    query?: string;
    nodeTypes?: KnowledgeNodeType[];
    limit?: number;
  },
): KnowledgeQueryResult {
  const db = getDb();
  const limit = Math.max(5, Math.min(120, opts?.limit ?? 50));

  // Ensure graph is initialized if empty
  const existingCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM knowledge_nodes WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;
  if (Number(existingCount?.['cnt'] ?? 0) === 0) {
    try {
      syncProjectKnowledgeGraph(projectId);
    } catch {
      // ignore if project missing
    }
  }

  let focusNode: KnowledgeNodeRecord | null = null;
  let seedIds: string[] = [];

  if (opts?.nodeId) {
    const row = db
      .prepare('SELECT * FROM knowledge_nodes WHERE id = ? AND project_id = ?')
      .get(opts.nodeId, projectId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('Workspace isolation violation: knowledge node does not belong to the requested project.');
    }
    focusNode = mapNodeRow(row);
    seedIds = [focusNode.id];
  } else if (opts?.query?.trim()) {
    const like = `%${opts.query.trim().toLowerCase()}%`;
    const matchedRows = db
      .prepare(
        `SELECT * FROM knowledge_nodes
         WHERE project_id = ? AND (LOWER(label) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(external_ref) LIKE ?)
         ORDER BY updated_at DESC
         LIMIT 15`,
      )
      .all(projectId, like, like, like) as Record<string, unknown>[];
    const matched = matchedRows.map(mapNodeRow);
    focusNode = matched[0] || null;
    seedIds = matched.map((n) => n.id);
  } else {
    const projRow = db
      .prepare(`SELECT * FROM knowledge_nodes WHERE project_id = ? AND node_type = 'project' LIMIT 1`)
      .get(projectId) as Record<string, unknown> | undefined;
    if (projRow) {
      focusNode = mapNodeRow(projRow);
      seedIds = [focusNode.id];
    }
  }

  const nodeMap = new Map<string, KnowledgeNodeRecord>();
  const edgeMap = new Map<string, KnowledgeEdgeRecord>();

  if (seedIds.length > 0) {
    // Load seed nodes + 1-hop neighbors via indexed edge queries
    const placeholders = seedIds.map(() => '?').join(',');
    const seedNodes = db
      .prepare(`SELECT * FROM knowledge_nodes WHERE project_id = ? AND id IN (${placeholders})`)
      .all(projectId, ...seedIds) as Record<string, unknown>[];
    for (const r of seedNodes) {
      const n = mapNodeRow(r);
      nodeMap.set(n.id, n);
    }

    const hop1Edges = db
      .prepare(
        `SELECT * FROM knowledge_edges
         WHERE project_id = ? AND (from_node_id IN (${placeholders}) OR to_node_id IN (${placeholders}))
         LIMIT ?`,
      )
      .all(projectId, ...seedIds, ...seedIds, limit * 2) as Record<string, unknown>[];

    const hop1NeighborIds = new Set<string>();
    for (const er of hop1Edges) {
      const edge = mapEdgeRow(er);
      edgeMap.set(edge.id, edge);
      if (!nodeMap.has(edge.fromNodeId)) hop1NeighborIds.add(edge.fromNodeId);
      if (!nodeMap.has(edge.toNodeId)) hop1NeighborIds.add(edge.toNodeId);
    }

    const neighborIdList = Array.from(hop1NeighborIds).slice(0, limit);
    if (neighborIdList.length > 0) {
      const nPlace = neighborIdList.map(() => '?').join(',');
      const neighborRows = db
        .prepare(`SELECT * FROM knowledge_nodes WHERE project_id = ? AND id IN (${nPlace})`)
        .all(projectId, ...neighborIdList) as Record<string, unknown>[];
      for (const nr of neighborRows) {
        const n = mapNodeRow(nr);
        nodeMap.set(n.id, n);
      }

      // 2-hop traversal for focused queries (e.g. Feature -> File -> Test / Task / Conversation)
      if (focusNode && focusNode.nodeType !== 'project') {
        const hop2Edges = db
          .prepare(
            `SELECT * FROM knowledge_edges
             WHERE project_id = ? AND (from_node_id IN (${nPlace}) OR to_node_id IN (${nPlace}))
             LIMIT ?`,
          )
          .all(projectId, ...neighborIdList, ...neighborIdList, limit) as Record<string, unknown>[];

        const hop2Ids = new Set<string>();
        for (const er of hop2Edges) {
          const edge = mapEdgeRow(er);
          edgeMap.set(edge.id, edge);
          if (!nodeMap.has(edge.fromNodeId)) hop2Ids.add(edge.fromNodeId);
          if (!nodeMap.has(edge.toNodeId)) hop2Ids.add(edge.toNodeId);
        }

        const hop2List = Array.from(hop2Ids).slice(0, Math.max(10, limit - nodeMap.size));
        if (hop2List.length > 0) {
          const h2Place = hop2List.map(() => '?').join(',');
          const h2Rows = db
            .prepare(`SELECT * FROM knowledge_nodes WHERE project_id = ? AND id IN (${h2Place})`)
            .all(projectId, ...hop2List) as Record<string, unknown>[];
          for (const hr of h2Rows) {
            const n = mapNodeRow(hr);
            nodeMap.set(n.id, n);
          }
        }
      }
    }
  } else {
    // Fallback bounded list of recent nodes in project
    const rows = db
      .prepare('SELECT * FROM knowledge_nodes WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
      .all(projectId, limit) as Record<string, unknown>[];
    for (const r of rows) {
      const n = mapNodeRow(r);
      nodeMap.set(n.id, n);
    }
  }

  let nodes = Array.from(nodeMap.values());
  if (opts?.nodeTypes && opts.nodeTypes.length > 0) {
    const allowed = new Set<KnowledgeNodeType>(opts.nodeTypes);
    nodes = nodes.filter((n) => allowed.has(n.nodeType) || n.id === focusNode?.id);
  }
  const finalNodeIds = new Set(nodes.map((n) => n.id));
  const edges = Array.from(edgeMap.values()).filter(
    (e) => finalNodeIds.has(e.fromNodeId) && finalNodeIds.has(e.toNodeId),
  );

  return {
    projectId,
    focusNode,
    nodes,
    edges,
    grouped: {
      files: nodes.filter((n) => n.nodeType === 'file'),
      modules: nodes.filter((n) => n.nodeType === 'module'),
      dependencies: nodes.filter((n) => n.nodeType === 'dependency'),
      features: nodes.filter((n) => n.nodeType === 'feature'),
      tasks: nodes.filter((n) => n.nodeType === 'task'),
      conversations: nodes.filter((n) => n.nodeType === 'conversation'),
      decisions: nodes.filter((n) => n.nodeType === 'decision'),
      bugs: nodes.filter((n) => n.nodeType === 'bug'),
      tests: nodes.filter((n) => n.nodeType === 'test'),
    },
  };
}

/**
 * Integrates Phase 9 Codebase Intelligence (API routes, DB models, exported symbols,
 * and internal file-import edges) into the project's SQLite Knowledge Graph.
 */
export function syncCodebaseIntelligenceToKnowledgeGraph(
  projectId: string,
  intelligence: {
    apiRoutes: Array<{ method: string; path: string; filePath: string; line: number; framework: string }>;
    databaseModels: Array<{ name: string; kind: string; filePath: string; line: number }>;
    databaseRelations?: Array<{ fromTable: string; toTable: string; filePath: string; line: number; kind: string }>;
    symbols: Array<{ name: string; kind: string; filePath: string; line: number; exported: boolean }>;
    dependencies: Array<{ fromFile: string; resolvedFile: string | null; kind: string }>;
  },
): { nodeCount: number; edgeCount: number } {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const baseSync = syncProjectKnowledgeGraph(projectId);
  const projectNode = upsertKnowledgeNode({
    projectId,
    nodeType: 'project',
    label: project.name,
    externalRef: project.id,
    summary: project.description,
  });

  const fileCache = new Map<string, KnowledgeNodeRecord>();
  const ensureFile = (relPath: string): KnowledgeNodeRecord | null => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || isSensitiveSecretFile(clean)) return null;
    const hit = fileCache.get(clean);
    if (hit) return hit;
    const node = upsertKnowledgeNode({
      projectId,
      nodeType: isTestFilePath(clean) ? 'test' : 'file',
      label: clean,
      externalRef: clean,
      summary: 'Codebase intelligence indexed file',
    });
    fileCache.set(clean, node);
    return node;
  };

  for (const route of intelligence.apiRoutes.slice(0, 60)) {
    const routeNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'route',
      label: `${route.method} ${route.path}`,
      externalRef: `route:${route.method}:${route.path}`,
      summary: `${route.framework} route in ${route.filePath}:${route.line}`,
      metadata: { filePath: route.filePath, line: route.line, framework: route.framework },
    });
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: routeNode.id,
      relation: 'exposes_route',
    });
    const fn = ensureFile(route.filePath);
    if (fn) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: fn.id,
        toNodeId: routeNode.id,
        relation: 'defines_route',
      });
    }
  }

  const modelNodeByName = new Map<string, KnowledgeNodeRecord>();
  for (const model of intelligence.databaseModels.slice(0, 40)) {
    const modelNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'model',
      label: model.name,
      externalRef: `model:${model.kind}:${model.name}`,
      summary: `${model.kind} defined in ${model.filePath}:${model.line}`,
      metadata: { filePath: model.filePath, line: model.line, kind: model.kind },
    });
    modelNodeByName.set(model.name, modelNode);
    upsertKnowledgeEdge({
      projectId,
      fromNodeId: projectNode.id,
      toNodeId: modelNode.id,
      relation: 'defines_model',
    });
    const fn = ensureFile(model.filePath);
    if (fn) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: fn.id,
        toNodeId: modelNode.id,
        relation: 'defines_model',
      });
    }
  }

  for (const rel of (intelligence.databaseRelations || []).slice(0, 60)) {
    const fromModel = modelNodeByName.get(rel.fromTable);
    const toModel = modelNodeByName.get(rel.toTable);
    if (fromModel && toModel && fromModel.id !== toModel.id) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: fromModel.id,
        toNodeId: toModel.id,
        relation: 'references_model',
        metadata: { kind: rel.kind, filePath: rel.filePath, line: rel.line },
      });
    }
  }

  for (const sym of intelligence.symbols.filter((s) => s.exported).slice(0, 50)) {
    const symNode = upsertKnowledgeNode({
      projectId,
      nodeType: 'symbol',
      label: `${sym.name} (${sym.kind})`,
      externalRef: `symbol:${sym.filePath}:${sym.name}`,
      summary: `Exported ${sym.kind} at ${sym.filePath}:${sym.line}`,
      metadata: { filePath: sym.filePath, line: sym.line, kind: sym.kind },
    });
    const fn = ensureFile(sym.filePath);
    if (fn) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: fn.id,
        toNodeId: symNode.id,
        relation: 'defines_symbol',
      });
    }
  }

  for (const dep of intelligence.dependencies.filter((d) => d.kind === 'internal' && d.resolvedFile).slice(0, 120)) {
    const fromNode = ensureFile(dep.fromFile);
    const toNode = dep.resolvedFile ? ensureFile(dep.resolvedFile) : null;
    if (fromNode && toNode && fromNode.id !== toNode.id) {
      upsertKnowledgeEdge({
        projectId,
        fromNodeId: fromNode.id,
        toNodeId: toNode.id,
        relation: 'imports_file',
      });
    }
  }

  const db = getDb();
  const nc = db
    .prepare('SELECT COUNT(*) AS cnt FROM knowledge_nodes WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;
  const ec = db
    .prepare('SELECT COUNT(*) AS cnt FROM knowledge_edges WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;

  return {
    nodeCount: Number(nc?.['cnt'] ?? baseSync.nodeCount),
    edgeCount: Number(ec?.['cnt'] ?? baseSync.edgeCount),
  };
}
