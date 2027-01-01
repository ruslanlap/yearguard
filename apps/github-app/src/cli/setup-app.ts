import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppManifestOptions {
  name?: string;
  url?: string;
  webhookUrl: string;
  callbackUrl: string;
  isPublic?: boolean;
}

export interface GitHubAppManifest {
  name: string;
  url: string;
  hook_attributes: {
    url: string;
    active: boolean;
  };
  redirect_url: string;
  description: string;
  public: boolean;
  default_permissions: {
    contents: 'write';
    pull_requests: 'write';
    metadata: 'read';
  };
  default_events: string[];
  request_oauth_on_install: boolean;
}

export function buildAppManifest(options: AppManifestOptions): GitHubAppManifest {
  return {
    name: options.name ?? 'YearGuard',
    url: options.url ?? 'https://github.com/ruslanlap/yearguard',
    hook_attributes: {
      url: options.webhookUrl,
      active: true,
    },
    redirect_url: options.callbackUrl,
    description:
      'Automatically keep copyright years up to date in LICENSE, LICENCE, COPYING, NOTICE, and README files across all your repositories.',
    public: options.isPublic ?? true,
    default_permissions: {
      contents: 'write',
      pull_requests: 'write',
      metadata: 'read',
    },
    default_events: [
      'installation',
      'installation_repositories',
      'repository',
      'push',
      'marketplace_purchase',
    ],
    request_oauth_on_install: false,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function upsertEnvVars(existingContent: string, updates: Record<string, string>): string {
  const lines = existingContent.split(/\r?\n/);
  const applied = new Set<string>();

  const updatedLines = lines.map((line) => {
    for (const [key, value] of Object.entries(updates)) {
      if (line.startsWith(`${key}=`)) {
        applied.add(key);
        return `${key}=${value}`;
      }
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!applied.has(key)) {
      updatedLines.push(`${key}=${value}`);
    }
  }

  return `${updatedLines.join('\n').replace(/\n+$/, '')}\n`;
}

interface SetupCliArgs {
  name: string;
  url: string;
  webhookUrl: string;
  port: number;
  out: string;
  isPublic: boolean;
}

function parseArgs(argv: readonly string[]): SetupCliArgs {
  let name = 'YearGuard';
  let url = 'https://github.com/ruslanlap/yearguard';
  let webhookUrl = 'https://example.com/webhooks/github';
  let port = 3456;
  let out = '.env';
  let isPublic = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];

    switch (arg) {
      case '--name':
        if (!next) throw new Error('Missing value for --name');
        name = next;
        i += 1;
        break;
      case '--url':
        if (!next) throw new Error('Missing value for --url');
        url = next;
        i += 1;
        break;
      case '--webhook-url':
        if (!next) throw new Error('Missing value for --webhook-url');
        webhookUrl = next;
        i += 1;
        break;
      case '--port': {
        if (!next) throw new Error('Missing value for --port');
        const parsed = Number.parseInt(next, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          throw new Error(`Invalid --port value: ${next}`);
        }
        port = parsed;
        i += 1;
        break;
      }
      case '--out':
        if (!next) throw new Error('Missing value for --out');
        out = next;
        i += 1;
        break;
      case '--private':
        isPublic = false;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { name, url, webhookUrl, port, out, isPublic };
}

interface ManifestConversionResponse {
  id: number;
  slug: string;
  webhook_secret?: string;
  pem: string;
  html_url?: string;
}

async function runSetupWizard(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const callbackUrl = `http://127.0.0.1:${args.port}/callback`;
  const manifest = buildAppManifest({
    name: args.name,
    url: args.url,
    webhookUrl: args.webhookUrl,
    callbackUrl,
    isPublic: args.isPublic,
  });
  const manifestJson = JSON.stringify(manifest);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${args.port}`);

    if (reqUrl.pathname === '/') {
      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Create ${escapeHtml(manifest.name)} GitHub App</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0d1117; color: #e6edf3; display: flex; min-height: 100vh; align-items: center; justify-content: center; margin: 0; padding: 24px; }
    .card { max-width: 560px; background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 28px; }
    h1 { margin-top: 0; font-size: 1.6rem; }
    p { color: #8b949e; line-height: 1.5; }
    code { color: #79c0ff; }
    button { margin-top: 16px; background: #238636; color: #fff; border: 0; border-radius: 8px; padding: 12px 20px; font-size: 1rem; font-weight: 600; cursor: pointer; }
    button:hover { background: #2ea043; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Register ${escapeHtml(manifest.name)} on GitHub</h1>
    <p>This will create a GitHub App with minimal permissions (<code>contents: write</code>, <code>pull_requests: write</code>, <code>metadata: read</code>) and webhook URL <code>${escapeHtml(args.webhookUrl)}</code>.</p>
    <p>After confirming on GitHub, credentials are written securely to <code>${escapeHtml(args.out)}</code> (mode <code>0600</code>).</p>
    <form method="post" action="https://github.com/settings/apps/new">
      <input type="hidden" name="manifest" value="${escapeHtml(manifestJson)}" />
      <button type="submit">Create GitHub App on GitHub</button>
    </form>
  </div>
</body>
</html>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (reqUrl.pathname === '/callback') {
      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Missing ?code= parameter from GitHub.');
        return;
      }

      try {
        const conversionRes = await fetch(
          `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': 'yearguard-setup',
            },
          },
        );

        if (!conversionRes.ok) {
          res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(`GitHub manifest conversion failed with HTTP ${conversionRes.status}.`);
          return;
        }

        const data = (await conversionRes.json()) as ManifestConversionResponse;
        const envPath = path.resolve(args.out);
        const templatePath = existsSync(envPath)
          ? envPath
          : path.resolve('.env.example');
        const baseEnv = existsSync(templatePath)
          ? await readFile(templatePath, 'utf8')
          : '';

        const updatedEnv = upsertEnvVars(baseEnv, {
          GITHUB_APP_ID: String(data.id),
          GITHUB_APP_SLUG: data.slug,
          GITHUB_WEBHOOK_SECRET: data.webhook_secret ?? '',
          GITHUB_PRIVATE_KEY_BASE64: Buffer.from(data.pem, 'utf8').toString('base64'),
          GITHUB_PRIVATE_KEY: '',
        });

        await writeFile(envPath, updatedEnv, { encoding: 'utf8', mode: 0o600 });

        const installUrl = `https://github.com/apps/${encodeURIComponent(data.slug)}/installations/new`;
        console.log(`GitHub App created successfully (id=${data.id}, slug=${data.slug}).`);
        console.log(`Credentials written to ${envPath} (mode 0600; secrets not printed).`);
        console.log(`Install URL: ${installUrl}`);

        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>YearGuard Registered</title></head>
<body style="font-family: -apple-system, sans-serif; background:#0d1117; color:#e6edf3; padding:48px;">
  <h1>GitHub App "${escapeHtml(data.slug)}" created!</h1>
  <p>Credentials saved to <code>${escapeHtml(envPath)}</code> (mode 0600). You can close this tab and return to your terminal.</p>
  <p><a style="color:#58a6ff;" href="${escapeHtml(installUrl)}">Install on your GitHub account or organization</a></p>
</body>
</html>`);

        setTimeout(() => {
          server.close(() => process.exit(0));
        }, 300);
      } catch (error) {
        console.error('Failed to complete GitHub App manifest conversion:', error instanceof Error ? error.message : String(error));
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Internal error while saving GitHub App credentials.');
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  server.listen(args.port, '127.0.0.1', () => {
    console.log(`YearGuard GitHub App setup wizard listening at http://127.0.0.1:${args.port}`);
    console.log('Open that URL in your browser and click "Create GitHub App on GitHub".');
    console.log(`Webhook URL configured: ${args.webhookUrl}`);
  });
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runSetupWizard().catch((error) => {
    console.error('setup-app failed:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
