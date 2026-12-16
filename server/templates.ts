import fs from 'node:fs';
import path from 'node:path';
import { createBackupSnapshot } from './backups.ts';
import { createProjectRecord, getWorkspacesDir, logActivity } from './db.ts';
import { refreshProjectFolderMemory } from './memory.ts';
import { resolveSafeWorkspacePath, sanitizeProjectSlug } from './security.ts';
import type {
  ProjectRecord,
  ProjectTemplateDefinition,
  ProjectTemplateId,
  ProjectTemplatePreviewResponse,
} from '../src/types/smartcode.ts';

function buildTemplatesForName(slug: string, projectName: string): Record<ProjectTemplateId, ProjectTemplateDefinition> {
  return {
    nodejs: {
      id: 'nodejs',
      name: 'Node.js CLI / Service',
      description: 'Minimal modern Node.js ESM application with built-in test runner and zero external dependencies.',
      techStack: ['Node.js', 'JavaScript'],
      defaultCommand: 'node --test',
      files: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: slug,
              version: '1.0.0',
              type: 'module',
              scripts: {
                start: 'node src/index.mjs',
                test: 'node --test tests/index.test.mjs',
              },
            },
            null,
            2,
          ) + '\n',
        },
        {
          path: 'src/index.mjs',
          content: `export function greet(name = '${projectName}') {\n  return \`Hello from \${name}!\`;\n}\n\nif (import.meta.url === \`file://\${process.argv[1]}\`) {\n  console.log(greet());\n}\n`,
        },
        {
          path: 'tests/index.test.mjs',
          content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from '../src/index.mjs';\n\ntest('greet returns greeting', () => {\n  assert.match(greet('SmartCode'), /Hello from SmartCode!/);\n});\n`,
        },
        {
          path: '.gitignore',
          content: 'node_modules/\ndist/\n.env\n',
        },
        {
          path: 'README.md',
          content: `# ${projectName}\n\nLocal Node.js project scaffolded with SmartCode.\n\n## Commands\n- \`npm start\`\n- \`npm test\`\n`,
        },
      ],
    },
    typescript: {
      id: 'typescript',
      name: 'TypeScript Project',
      description: 'Typed Node/library starter with tsconfig.json, modular source, and verification test.',
      techStack: ['TypeScript', 'Node.js'],
      defaultCommand: 'npx tsc --noEmit',
      files: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: slug,
              version: '1.0.0',
              type: 'module',
              scripts: {
                lint: 'tsc --noEmit',
                test: 'node --test tests/app.test.mjs',
              },
              devDependencies: {
                typescript: '^5.8.0',
              },
            },
            null,
            2,
          ) + '\n',
        },
        {
          path: 'tsconfig.json',
          content: JSON.stringify(
            {
              compilerOptions: {
                target: 'ES2022',
                module: 'NodeNext',
                moduleResolution: 'NodeNext',
                strict: true,
                noEmit: true,
                skipLibCheck: true,
              },
              include: ['src/**/*.ts'],
            },
            null,
            2,
          ) + '\n',
        },
        {
          path: 'src/index.ts',
          content: `export interface Summary {\n  project: string;\n  items: number;\n}\n\nexport function createSummary(items: number): Summary {\n  return { project: '${projectName}', items };\n}\n`,
        },
        {
          path: 'tests/app.test.mjs',
          content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('workspace verification smoke test', () => {\n  assert.equal(1 + 1, 2);\n});\n`,
        },
        {
          path: '.gitignore',
          content: 'node_modules/\ndist/\n.env\n',
        },
      ],
    },
    react_vite: {
      id: 'react_vite',
      name: 'React + Vite App',
      description: 'Clean React 19 + Vite + TypeScript frontend application starter.',
      techStack: ['React', 'Vite', 'TypeScript'],
      defaultCommand: 'npm run build',
      files: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: slug,
              version: '1.0.0',
              type: 'module',
              scripts: {
                dev: 'vite',
                build: 'vite build',
                lint: 'tsc --noEmit',
              },
              dependencies: {
                react: '^19.0.0',
                'react-dom': '^19.0.0',
              },
              devDependencies: {
                vite: '^6.2.0',
                '@vitejs/plugin-react': '^4.3.4',
                typescript: '^5.8.0',
              },
            },
            null,
            2,
          ) + '\n',
        },
        {
          path: 'index.html',
          content: `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${projectName}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
        },
        {
          path: 'vite.config.ts',
          content: `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`,
        },
        {
          path: 'src/App.tsx',
          content: `import { useState } from 'react';\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32 }}>\n      <h1>${projectName}</h1>\n      <button onClick={() => setCount((c) => c + 1)}>Count: {count}</button>\n    </main>\n  );\n}\n`,
        },
        {
          path: 'src/main.tsx',
          content: `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\n\ncreateRoot(document.getElementById('root')!).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
        },
        {
          path: '.gitignore',
          content: 'node_modules/\ndist/\n.env\n',
        },
      ],
    },
    express: {
      id: 'express',
      name: 'Express API Server',
      description: 'Local Express REST API service with health endpoint and TypeScript config.',
      techStack: ['Express', 'Node.js', 'TypeScript'],
      defaultCommand: 'node --test',
      files: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: slug,
              version: '1.0.0',
              type: 'module',
              scripts: {
                start: 'node src/server.mjs',
              },
              dependencies: {
                express: '^4.21.2',
              },
            },
            null,
            2,
          ) + '\n',
        },
        {
          path: 'src/server.mjs',
          content: `import express from 'express';\n\nconst app = express();\napp.use(express.json());\n\napp.get('/health', (_req, res) => {\n  res.json({ ok: true, service: '${projectName}' });\n});\n\nconst port = Number(process.env.PORT || 4000);\napp.listen(port, () => console.log(\`Listening on \${port}\`));\n`,
        },
        {
          path: '.gitignore',
          content: 'node_modules/\n.env\n',
        },
      ],
    },
    python: {
      id: 'python',
      name: 'Python App',
      description: 'Standard library Python 3 project with pytest/unittest test suite and pyproject.toml.',
      techStack: ['Python'],
      defaultCommand: 'python3 -m unittest discover -s tests',
      files: [
        {
          path: 'pyproject.toml',
          content: `[project]\nname = "${slug}"\nversion = "0.1.0"\nrequires-python = ">=3.10"\n`,
        },
        {
          path: 'app/main.py',
          content: `def greet(name: str = "${projectName}") -> str:\n    return f"Hello from {name}"\n\n\nif __name__ == "__main__":\n    print(greet())\n`,
        },
        {
          path: 'tests/test_main.py',
          content: `import unittest\nfrom app.main import greet\n\n\nclass TestMain(unittest.TestCase):\n    def test_greet(self):\n        self.assertIn("Hello from", greet())\n`,
        },
        {
          path: '.gitignore',
          content: '.venv/\n__pycache__/\n*.pyc\n.env\n',
        },
      ],
    },
    python_fastapi: {
      id: 'python_fastapi',
      name: 'Python FastAPI Service',
      description: 'FastAPI local web service scaffold with typed Pydantic/route example.',
      techStack: ['Python', 'FastAPI'],
      defaultCommand: 'uvicorn app.main:app --reload',
      files: [
        {
          path: 'requirements.txt',
          content: 'fastapi>=0.115.0\nuvicorn>=0.30.0\n',
        },
        {
          path: 'app/main.py',
          content: `from fastapi import FastAPI\n\napp = FastAPI(title="${projectName}")\n\n\n@app.get("/health")\ndef health() -> dict[str, str]:\n    return {"status": "ok", "service": "${projectName}"}\n`,
        },
        {
          path: '.gitignore',
          content: '.venv/\n__pycache__/\n*.pyc\n.env\n',
        },
      ],
    },
    html_css_js: {
      id: 'html_css_js',
      name: 'HTML / CSS / JS Static Site',
      description: 'Zero-build vanilla web app with index.html, styles.css, and app.js.',
      techStack: ['HTML', 'CSS', 'JavaScript'],
      defaultCommand: 'echo "Static site ready"',
      files: [
        {
          path: 'index.html',
          content: `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${projectName}</title>\n    <link rel="stylesheet" href="styles.css" />\n  </head>\n  <body>\n    <main class="card">\n      <h1>${projectName}</h1>\n      <p id="status">Ready</p>\n      <button id="actionBtn" type="button">Test Interaction</button>\n    </main>\n    <script src="app.js"></script>\n  </body>\n</html>\n`,
        },
        {
          path: 'styles.css',
          content: `body {\n  font-family: system-ui, sans-serif;\n  background: #0b0f17;\n  color: #e6edf7;\n  display: grid;\n  place-items: center;\n  min-height: 100vh;\n  margin: 0;\n}\n.card {\n  background: #111827;\n  border: 1px solid #1e293b;\n  border-radius: 12px;\n  padding: 24px;\n}\n`,
        },
        {
          path: 'app.js',
          content: `document.getElementById('actionBtn')?.addEventListener('click', () => {\n  const el = document.getElementById('status');\n  if (el) el.textContent = 'Clicked at ' + new Date().toLocaleTimeString();\n});\n`,
        },
        {
          path: '.gitignore',
          content: '.env\n',
        },
      ],
    },
  };
}

export function listProjectTemplates(): ProjectTemplateDefinition[] {
  const map = buildTemplatesForName('starter-app', 'Starter App');
  return Object.values(map);
}

function resolveTemplateTarget(projectName: string, destinationDirName?: string): {
  cleanName: string;
  slug: string;
  targetPath: string;
} {
  const cleanName = projectName.trim();
  if (cleanName.length < 2 || cleanName.length > 80) {
    throw new Error('Project name must be between 2 and 80 characters.');
  }
  const workspacesRoot = path.resolve(getWorkspacesDir());
  fs.mkdirSync(workspacesRoot, { recursive: true });

  const slug = sanitizeProjectSlug(destinationDirName?.trim() || cleanName);
  const targetPath = resolveSafeWorkspacePath(workspacesRoot, slug);
  return { cleanName, slug, targetPath };
}

export function previewProjectFromTemplate(input: {
  templateId: ProjectTemplateId;
  projectName: string;
  destinationDirName?: string;
}): ProjectTemplatePreviewResponse {
  const { cleanName, slug, targetPath } = resolveTemplateTarget(
    input.projectName,
    input.destinationDirName,
  );
  const templates = buildTemplatesForName(slug, cleanName);
  const template = templates[input.templateId];
  if (!template) {
    throw new Error(`Unknown project template "${input.templateId}".`);
  }

  const exists = fs.existsSync(targetPath);
  const conflicts: string[] = [];
  if (exists) {
    for (const file of template.files) {
      const candidate = resolveSafeWorkspacePath(targetPath, file.path);
      if (fs.existsSync(candidate)) {
        conflicts.push(file.path);
      }
    }
    if (conflicts.length === 0 && fs.readdirSync(targetPath).length > 0) {
      conflicts.push('(directory already exists and is non-empty)');
    }
  }

  return {
    template,
    projectName: cleanName,
    slug,
    targetPath,
    exists,
    conflicts,
    canCreate: !exists || conflicts.length === 0,
  };
}

export function createProjectFromTemplate(input: {
  templateId: ProjectTemplateId;
  projectName: string;
  destinationDirName?: string;
  confirmed: boolean;
  description?: string;
}): { project: ProjectRecord; createdFiles: string[] } {
  if (!input.confirmed) {
    throw new Error('Explicit confirmation is required before creating a project from a template.');
  }

  const preview = previewProjectFromTemplate(input);
  if (!preview.canCreate) {
    throw new Error(
      `Destination conflict at "${preview.targetPath}": ${preview.conflicts.join(', ')} already exist.`,
    );
  }

  const dirExistedBefore = fs.existsSync(preview.targetPath);
  const createdFiles: string[] = [];

  try {
    fs.mkdirSync(preview.targetPath, { recursive: true });
    for (const file of preview.template.files) {
      const absFile = resolveSafeWorkspacePath(preview.targetPath, file.path);
      fs.mkdirSync(path.dirname(absFile), { recursive: true });
      fs.writeFileSync(absFile, file.content, 'utf8');
      createdFiles.push(file.path);
    }

    const project = createProjectRecord({
      name: preview.projectName,
      description: input.description?.trim() || preview.template.description,
      techStack: preview.template.techStack,
      customPath: preview.targetPath,
      overview: `${preview.projectName} created locally from ${preview.template.name} template.`,
      architecture: `Local ${preview.template.techStack.join(' / ')} starter scaffolded without external AI dependencies.`,
    });

    refreshProjectFolderMemory(project.id);
    createBackupSnapshot(project.id, `Initial ${preview.template.name} checkpoint`, 'auto_checkpoint');
    logActivity(
      project.id,
      'project',
      `Created project "${project.name}" from local template "${preview.template.name}" (${createdFiles.length} files)`,
      'success',
    );

    return { project, createdFiles };
  } catch (err) {
    // Atomic rollback: clean up written files & created directory on failure
    if (!dirExistedBefore && fs.existsSync(preview.targetPath)) {
      fs.rmSync(preview.targetPath, { recursive: true, force: true });
    } else {
      for (const rel of createdFiles) {
        try {
          const abs = path.join(preview.targetPath, rel);
          if (fs.existsSync(abs)) fs.rmSync(abs, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
    throw err;
  }
}
