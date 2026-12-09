/**
 * Vercel Function that IS the Goal4U backend on Vercel: /api/data/* and /api/news/* (and /api/streams/*, which is a 404 unless STREAMS_PAGE is on).
 * Same routers and the same abuse controls as the Netlify function (netlify/functions/api.ts) and server.ts, but exported as a plain Express app,
 * which Vercel runs as a Node function. `npm run build:vercel` bundles this file to api/index.js (generated: do not edit it, but DO commit it, because Vercel looks for it before the build runs; re-run the build and commit it after changing this file or anything under src/server).
 *
 * vercel.json rewrites every /api/* address to this function and Express sees the original path, so the routers need no change.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import newsRouter from '../src/server/news-api';
import dataRouter from '../src/server/data-api';
import { createStreamsRouter } from '../src/streams/router';
import { cdnCacheFor } from '../src/server/api-cache';
import { allowedHosts, originVerdict, directVerdict, makeLimiter, LIMITS, bucketOf, clientIp, corsHeaders, API_SECURITY_HEADERS, MAX_URL_LENGTH } from '../src/server/api-guard';

const app = express();
app.set('query parser', 'simple');   // plain key=value only (same as server.ts)
app.set('trust proxy', 1);
app.disable('x-powered-by');

const limiters = { data: makeLimiter(LIMITS.data), img: makeLimiter(LIMITS.img), news: makeLimiter(LIMITS.news) };

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).set('Allow', 'GET, HEAD').json({ error: 'Method not allowed' });
  if (req.originalUrl.length > MAX_URL_LENGTH) return res.status(414).json({ error: 'URL too long' });

  const host = req.get('host');
  // other websites: no cross-site fetches, no hot-linked pictures
  const v = originVerdict({ origin: req.get('origin'), referer: req.get('referer'), secFetchSite: req.get('sec-fetch-site'), secFetchDest: req.get('sec-fetch-dest') }, allowedHosts(process.env, host));
  if (!v.ok) return res.status(403).json({ error: 'Forbidden' });
  // only the site's own pages: a pasted address, a link, curl or a plain script gets 403 (API_ALLOW_DIRECT=1 turns this off for debugging)
  const d = directVerdict({ origin: req.get('origin'), referer: req.get('referer'), secFetchSite: req.get('sec-fetch-site'), secFetchDest: req.get('sec-fetch-dest'), secFetchMode: req.get('sec-fetch-mode') }, allowedHosts(process.env, host), process.env.API_ALLOW_DIRECT === '1');
  if (!d.ok) return res.status(403).json({ error: 'Forbidden' });

  // one address cannot flood the data service (per function instance, like on Netlify)
  const rl = limiters[bucketOf(req.path.startsWith('/api') ? req.path : `/api${req.path}`)].hit(clientIp((n) => req.get(n)));
  if (!rl.ok) return res.status(429).set('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many requests, please slow down' });

  res.set({ ...API_SECURITY_HEADERS, ...corsHeaders(req.get('origin'), process.env) });
  res.removeHeader('Set-Cookie');

  // Vercel's CDN may keep a successful GET answer for a short time and serve the previous one while it refreshes (same lifetimes as on Netlify).
  // Vercel-CDN-Cache-Control is for the CDN only; the browser keeps whatever Cache-Control the router set. Only a 200 is ever cached.
  // The CDN's copy is kept apart for address-bar visits (Sec-Fetch-Dest: document) and the page's own fetches, so the checks above still see the former.
  if (req.method === 'GET') {
    const cache = cdnCacheFor(`/api${req.path.replace(/^\/api/, '')}`);
    res.vary('Sec-Fetch-Dest'); res.vary('Sec-Fetch-Mode'); res.vary('Sec-Fetch-Site');
    const writeHead = res.writeHead.bind(res) as (...a: any[]) => Response;
    (res as any).writeHead = (...a: any[]) => {
      if (res.statusCode === 200) res.setHeader('Vercel-CDN-Cache-Control', cache);
      return writeHead(...a);
    };
  }
  next();
});

app.use('/api/news', newsRouter);
app.use('/api/data', dataRouter);
app.use('/api/streams', createStreamsRouter());      // secret stream page API (404 unless STREAMS_PAGE is on)
// Unknown API paths are a JSON 404, never an HTML page.
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('api error:', err);
  res.status(err?.status || 500).json({ error: 'Internal Server Error' });
});

export default app;
