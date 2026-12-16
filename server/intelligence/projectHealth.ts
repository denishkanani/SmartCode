import fs from 'node:fs';
import path from 'node:path';
import {
  getLatestDependencyReport,
  getLatestPerformanceReport,
  getLatestProjectAnalysisReport,
  getLatestRegressionReport,
  getProjectById,
  listDocumentationArtifacts,
  listFileChangeHistory,
  listRecentFileChanges,
  listSecurityAuditReports,
  listTerminalLogs,
  newId,
  nowIso,
  saveHealthSnapshot,
} from '../db.ts';
import { listDebuggingIncidents } from '../debugEngine.ts';
import { listMemoryEntries } from '../memoryEngine.ts';
import type {
  HealthBreakdownItem,
  ProjectHealthSnapshot,
} from '../../src/types/smartcode.ts';
import { runDependencyAnalysis } from './dependencyAnalyzer.ts';
import { runErrorCorrelation } from './errorCorrelation.ts';
import { runPerformanceAnalysis } from './performanceAnalyzer.ts';
import { runProjectMappingEngine } from './projectMapper.ts';
import { runRegressionAnalysis } from './regressionAnalyzer.ts';

export async function computeProjectHealthSnapshot(options: {
  projectId: string;
  refreshAll?: boolean;
  persist?: boolean;
}): Promise<ProjectHealthSnapshot> {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  let mapReport = getLatestProjectAnalysisReport(project.id);
  let depReport = getLatestDependencyReport(project.id);
  let regReport = getLatestRegressionReport(project.id);
  let perfReport = getLatestPerformanceReport(project.id);

  if (options.refreshAll) {
    mapReport = await runProjectMappingEngine({ projectId: project.id, forceRefresh: true, persist: true });
    depReport = await runDependencyAnalysis({ projectId: project.id, persist: true });
    regReport = await runRegressionAnalysis({ projectId: project.id, persist: true });
    perfReport = runPerformanceAnalysis({ projectId: project.id, persist: true });
  }

  const securityReport = listSecurityAuditReports(project.id, 1)[0] || null;
  const docArtifacts = listDocumentationArtifacts(project.id, 5);
  const recentFiles = listRecentFileChanges(project.id, 10);
  const fileChangeHist = listFileChangeHistory(project.id, { limit: 10 });
  const terminalLogs = listTerminalLogs(project.id, 40);
  const unresolvedIncidents = listDebuggingIncidents(project.id, { limit: 40 }).filter(
    (i) => i.resolutionStatus !== 'resolved',
  );
  const debtMemories = listMemoryEntries(project.id, {
    category: 'technical_limitations',
    limit: 50,
  }).entries;
  const errorCorr = runErrorCorrelation({ projectId: project.id, syncGraph: false });

  // 1. Verification status (build/test/typecheck/lint) — NEVER fabricate passes
  const verificationLogs = terminalLogs.filter(
    (l) =>
      /\b(?:test|tsc|build|lint|vitest|jest|pytest)\b/i.test(l.command) &&
      (l.status === 'completed' || l.status === 'failed'),
  );
  const latestVerification = verificationLogs[0] || null;
  const latestFileEditAt =
    [recentFiles[0]?.createdAt, fileChangeHist[0]?.createdAt]
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop() || null;

  let verificationItem: HealthBreakdownItem;
  let hasCompleteVerification = false;
  if (!latestVerification) {
    verificationItem = {
      key: 'verification_build_test',
      label: 'Build & Test Verification',
      score: null,
      maxScore: 25,
      status: 'unavailable',
      detail: 'No test, typecheck, lint, or build verification run recorded yet.',
      targetTab: 'workflows',
      lastCheckedAt: null,
    };
  } else {
    const verifyTime = latestVerification.finishedAt || latestVerification.startedAt;
    const isStale = Boolean(latestFileEditAt && latestFileEditAt > verifyTime);
    const passed = latestVerification.status === 'completed' && latestVerification.exitCode === 0;
    if (!passed) {
      verificationItem = {
        key: 'verification_build_test',
        label: 'Build & Test Verification',
        score: 0,
        maxScore: 25,
        status: 'fail',
        detail: `Latest verification "${latestVerification.command}" failed (exit ${latestVerification.exitCode ?? 'null'}).`,
        targetTab: 'errors',
        lastCheckedAt: verifyTime,
      };
    } else if (isStale) {
      verificationItem = {
        key: 'verification_build_test',
        label: 'Build & Test Verification',
        score: 14,
        maxScore: 25,
        status: 'stale',
        detail: `Last passing check ("${latestVerification.command}") predates recent workspace edits at ${latestFileEditAt}. Re-run verification.`,
        targetTab: 'workflows',
        lastCheckedAt: verifyTime,
      };
    } else {
      hasCompleteVerification = true;
      verificationItem = {
        key: 'verification_build_test',
        label: 'Build & Test Verification',
        score: 25,
        maxScore: 25,
        status: 'pass',
        detail: `Verified passing "${latestVerification.command}" at ${verifyTime}.`,
        targetTab: 'workflows',
        lastCheckedAt: verifyTime,
      };
    }
  }

  // 2. Security Audit (max 15)
  let securityItem: HealthBreakdownItem;
  let securityCritHigh = 0;
  if (!securityReport) {
    securityItem = {
      key: 'security_audit',
      label: 'Security Hygiene',
      score: null,
      maxScore: 15,
      status: 'unavailable',
      detail: 'Run a local Security Audit to score secret hygiene and unsafe code sinks.',
      targetTab: 'workflows',
      lastCheckedAt: null,
    };
  } else {
    securityCritHigh = securityReport.countsBySeverity.critical + securityReport.countsBySeverity.high;
    const pts = Math.round((securityReport.score / 100) * 15);
    securityItem = {
      key: 'security_audit',
      label: 'Security Hygiene',
      score: pts,
      maxScore: 15,
      status: securityCritHigh > 0 ? 'fail' : securityReport.score < 85 ? 'warn' : 'pass',
      detail: `Security score ${securityReport.score}/100 (${securityReport.countsBySeverity.critical} critical, ${securityReport.countsBySeverity.high} high).`,
      targetTab: 'workflows',
      lastCheckedAt: securityReport.createdAt,
    };
  }

  // 3. Dependencies (max 15)
  let depItem: HealthBreakdownItem;
  let depRisks = 0;
  if (!depReport) {
    depItem = {
      key: 'dependencies',
      label: 'Dependencies & Imports',
      score: null,
      maxScore: 15,
      status: 'unavailable',
      detail: 'Run Dependency Analyzer to inspect manifests, missing imports, and unused deps.',
      targetTab: 'dependencies',
      lastCheckedAt: null,
    };
  } else {
    depRisks = depReport.highRiskCount + depReport.missingCount + depReport.duplicateCount;
    const penalty = Math.min(15, depReport.highRiskCount * 5 + depReport.missingCount * 4 + depReport.unusedCount + depReport.duplicateCount * 2);
    const pts = Math.max(0, 15 - penalty);
    depItem = {
      key: 'dependencies',
      label: 'Dependencies & Imports',
      score: pts,
      maxScore: 15,
      status: depReport.missingCount > 0 || depReport.highRiskCount > 0 ? 'fail' : penalty > 0 ? 'warn' : 'pass',
      detail: `${depReport.missingCount} missing, ${depReport.unusedCount} unused, ${depReport.duplicateCount} duplicate/conflict, ${depReport.highRiskCount} high-risk.`,
      targetTab: 'dependencies',
      lastCheckedAt: depReport.generatedAt,
    };
  }

  // 4. Regression Risk (max 15)
  let regItem: HealthBreakdownItem;
  let regRisksCount = 0;
  if (!regReport) {
    regItem = {
      key: 'regression_risk',
      label: 'Change & Regression Risk',
      score: null,
      maxScore: 15,
      status: 'unavailable',
      detail: 'Run Regression Inspector to analyze Git diff contract & caller impact.',
      targetTab: 'regressions',
      lastCheckedAt: null,
    };
  } else {
    regRisksCount = regReport.confirmedFailures.length + regReport.possibleRisks.length;
    const pts = Math.max(0, Math.round(15 * (1 - regReport.riskScore / 100)));
    regItem = {
      key: 'regression_risk',
      label: 'Change & Regression Risk',
      score: pts,
      maxScore: 15,
      status: regReport.confirmedFailures.length > 0 ? 'fail' : regReport.possibleRisks.length > 0 ? 'warn' : 'pass',
      detail: `${regReport.confirmedFailures.length} confirmed failure(s), ${regReport.possibleRisks.length} possible risk(s) across ${regReport.changedFiles.length} changed file(s).`,
      targetTab: 'regressions',
      lastCheckedAt: regReport.generatedAt,
    };
  }

  // 5. Architecture, Duplication & Orphaned Files (max 10)
  let archItem: HealthBreakdownItem;
  const circularCount = mapReport?.circularDependencies.length ?? 0;
  const dupCount = mapReport?.duplicateBlocks.length ?? 0;
  const orphanCount = mapReport?.orphanedFiles.length ?? 0;
  if (!mapReport) {
    archItem = {
      key: 'architecture_duplication',
      label: 'Architecture & Duplication',
      score: null,
      maxScore: 10,
      status: 'unavailable',
      detail: 'Run Project Mapping Engine to inspect cycles, duplicates, and orphaned files.',
      targetTab: 'map',
      lastCheckedAt: null,
    };
  } else {
    const penalty = Math.min(10, circularCount * 4 + dupCount * 2 + Math.min(3, orphanCount));
    const pts = Math.max(0, 10 - penalty);
    archItem = {
      key: 'architecture_duplication',
      label: 'Architecture & Duplication',
      score: pts,
      maxScore: 10,
      status: circularCount > 0 ? 'fail' : penalty > 0 ? 'warn' : 'pass',
      detail: `${circularCount} circular cycle(s), ${dupCount} duplicate block(s), ${orphanCount} orphaned file(s).`,
      targetTab: 'map',
      lastCheckedAt: mapReport.generatedAt,
    };
  }

  // 6. Performance (max 10)
  let perfItem: HealthBreakdownItem;
  const perfWarnCount = perfReport
    ? perfReport.measuredIssues.length + perfReport.staticWarnings.length
    : 0;
  if (!perfReport) {
    perfItem = {
      key: 'performance',
      label: 'Performance & Complexity',
      score: null,
      maxScore: 10,
      status: 'unavailable',
      detail: 'Run Performance Analyzer to inspect complexity, sync I/O, and bundle sizes.',
      targetTab: 'performance',
      lastCheckedAt: null,
    };
  } else {
    const highPerf = [...perfReport.measuredIssues, ...perfReport.staticWarnings].filter(
      (f) => f.severity === 'high',
    ).length;
    const penalty = Math.min(10, highPerf * 3 + Math.max(0, perfWarnCount - highPerf));
    const pts = Math.max(0, 10 - penalty);
    perfItem = {
      key: 'performance',
      label: 'Performance & Complexity',
      score: pts,
      maxScore: 10,
      status: highPerf > 0 ? 'fail' : perfWarnCount > 0 ? 'warn' : 'pass',
      detail: `${perfReport.measuredIssues.length} measured issue(s), ${perfReport.staticWarnings.length} static warning(s).`,
      targetTab: 'performance',
      lastCheckedAt: perfReport.generatedAt,
    };
  }

  // 7. Documentation Coverage (max 5)
  const hasReadme = fs.existsSync(path.join(project.rootPath, 'README.md'));
  const hasGeneratedDoc = docArtifacts.length > 0;
  const missingDocsCount = (hasReadme ? 0 : 1) + (hasGeneratedDoc ? 0 : 1);
  const docPts = (hasReadme ? 3 : 0) + (hasGeneratedDoc ? 2 : 0);
  const docItem: HealthBreakdownItem = {
    key: 'documentation',
    label: 'Documentation Coverage',
    score: docPts,
    maxScore: 5,
    status: docPts === 5 ? 'pass' : docPts > 0 ? 'warn' : 'fail',
    detail: `README.md: ${hasReadme ? 'present' : 'missing'}; SmartCode verified docs: ${hasGeneratedDoc ? `${docArtifacts.length} snapshot(s)` : 'not generated yet'}.`,
    targetTab: 'docs',
    lastCheckedAt: docArtifacts[0]?.updatedAt || null,
  };

  // 8. Technical Debt & Unresolved Errors (max 5)
  const unresolvedErrors = unresolvedIncidents.length + errorCorr.clusters.filter((c) => c.unresolvedCount > 0).length;
  const debtPts = Math.max(0, 5 - Math.min(5, unresolvedErrors * 2 + Math.floor(debtMemories.length / 3)));
  const debtItem: HealthBreakdownItem = {
    key: 'technical_debt_errors',
    label: 'Errors & Technical Debt',
    score: debtPts,
    maxScore: 5,
    status: unresolvedErrors > 0 ? 'fail' : debtMemories.length > 0 ? 'warn' : 'pass',
    detail: `${unresolvedErrors} unresolved error cluster/incident(s); ${debtMemories.length} recorded technical debt item(s).`,
    targetTab: 'errors',
    lastCheckedAt: errorCorr.generatedAt,
  };

  const breakdown: HealthBreakdownItem[] = [
    verificationItem,
    securityItem,
    depItem,
    regItem,
    archItem,
    perfItem,
    docItem,
    debtItem,
  ];

  const scoredItems = breakdown.filter((b) => b.score !== null);
  const earnedPoints = scoredItems.reduce((sum, b) => sum + (b.score || 0), 0);
  const possiblePoints = scoredItems.reduce((sum, b) => sum + b.maxScore, 0);
  const overallScore = possiblePoints > 0 ? Math.round((earnedPoints / possiblePoints) * 100) : null;
  const scoredRatioLabel =
    overallScore !== null
      ? `${overallScore}/100 across ${scoredItems.length}/${breakdown.length} measured signals`
      : 'Unavailable (run analyzers & verification)';

  const snapshot: ProjectHealthSnapshot = {
    id: newId('health'),
    projectId: project.id,
    generatedAt: nowIso(),
    overallScore,
    scoredRatioLabel,
    hasCompleteVerification,
    lastVerificationAt: latestVerification?.finishedAt || latestVerification?.startedAt || null,
    lastVerificationCommand: latestVerification?.command || null,
    breakdown,
    counts: {
      circularDependencies: circularCount,
      duplicateBlocks: dupCount,
      orphanedFiles: orphanCount,
      dependencyRisks: depRisks,
      securityCriticalHigh: securityCritHigh,
      performanceWarnings: perfWarnCount,
      regressionRisks: regRisksCount,
      technicalDebtEntries: debtMemories.length,
      unresolvedErrors,
      missingDocsCount,
    },
    usesExternalAiApi: false,
    summary:
      `Health ${scoredRatioLabel}. Verification: ${verificationItem.status.toUpperCase()}. ` +
      `Security/Deps/Regressions/Errors checked strictly from real local data.`,
  };

  if (options.persist !== false) {
    saveHealthSnapshot(snapshot);
  }

  return snapshot;
}
