/**
 * Vercel build: Vite app → dist/, the API function → api/index.js, then (best effort) robots.txt + sitemaps from the football data.
 *   npm run build:vercel          (what vercel.json runs)
 * Env: GOAL4U_DATA_URL, GOAL4U_TOKEN (server only), NEWSAPI_KEY, APP_URL (optional; VERCEL_PROJECT_PRODUCTION_URL is the fallback).
 * Unlike the Netlify build this one does NOT fail when the data service is asleep: the app and /api still work, only the sitemaps are skipped.
 */
import { DATA_ORIGIN, USING_GITHUB_DIRECT } from '../src/server/data-source';
import { DATA_TOKEN } from '../src/server/data-token';
import { findLeaks } from '../src/server/bundle-scan';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { configuredOrigin } from '../src/server/site-url';

try { (process as any).loadEnvFile?.('.env'); } catch { /* no .env file: fine */ }
const origin = configuredOrigin(process.env) ?? '';
const run = (args: string[], env: NodeJS.ProcessEnv = process.env) => {
  const r = spawnSync('npx', args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error(`[vercel] "${args.join(' ')}" failed`); process.exit(r.status ?? 1); }
};

// 1. the browser app
run(['vite', 'build'], { ...process.env, VITE_APP_URL: origin });

// 2. the browser bundle must never carry the data-service token or address
{
  const files: { name: string; text: string }[] = [];
  const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = `${dir}/${f}`; if (statSync(p).isDirectory()) walk(p); else if (/\.(js|css|html|json|webmanifest|map)$/i.test(f)) files.push({ name: p, text: readFileSync(p, 'utf8') }); } };
  walk('dist');
  const leaks = findLeaks(files, [{ label: 'the data-service token', value: DATA_TOKEN }, { label: 'the data-service address', value: USING_GITHUB_DIRECT ? '' : DATA_ORIGIN }]);
  if (leaks.length) { for (const l of leaks) console.error(`[security] ${l.label} is inside the browser bundle: ${l.file}`); process.exit(1); }
  console.log(`[security] browser bundle checked (${files.length} files): no token, no data-service address`);
}

// 3. the API function (ESM; npm packages stay external and are traced into the function by Vercel)
run(['esbuild', 'vercel/api.ts', '--bundle', '--platform=node', '--format=esm', '--target=node22', '--packages=external', '--outfile=api/index.js']);
if (!existsSync('api/index.js')) { console.error('[vercel] api/index.js was not written'); process.exit(1); }

// 4. robots.txt + sitemaps (best effort)
try {
  const { loadSeoSourceRemote } = await import('../src/server/remote-source');
  const { writeSeoFiles } = await import('../src/server/seo-build');
  const report = await loadSeoSourceRemote();
  const total = Object.values(report.fetched).reduce((n: number, x: any) => n + (x?.matches ?? 0), 0);
  if (total === 0) console.warn(`[seo] WARNING: no football data from ${DATA_ORIGIN} (check GOAL4U_DATA_URL / GOAL4U_TOKEN, or wake the Render service): sitemaps skipped`);
  else {
    const res = writeSeoFiles(report.source, { outDir: 'dist', origin, context: process.env.VERCEL_ENV === 'production' ? 'production' : 'preview' });
    // dist/index.html must stay: it is the app shell Vercel serves for every page
    console.log(`[seo] ${res.files.length} files, ${res.totalUrls} sitemap URLs`);
    for (const w of res.warnings) console.warn(`[seo] WARNING: ${w}`);
  }
} catch (e) { console.warn('[seo] sitemaps skipped:', (e as Error).message); }
