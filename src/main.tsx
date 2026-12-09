import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
if ('serviceWorker' in navigator) window.addEventListener('load', () => {
  void navigator.serviceWorker.register('/sw.js').then(async () => {
    if (!import.meta.env.PROD || !('caches' in window)) return;
    await navigator.serviceWorker.ready;
    const assets = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="stylesheet"]')]
      .map(element => element instanceof HTMLScriptElement ? element.src : element.href)
      .filter(url => new URL(url).origin === location.origin);
    const cache = await caches.open('english-studio-shell-v1');
    const manifestResponse = await fetch('/.vite/manifest.json');
    if (!manifestResponse.ok) throw new Error('Build manifest unavailable');
    const manifest = await manifestResponse.json() as Record<string, { file?: string; isDynamicEntry?: boolean }>;
    const pdfChunk = Object.values(manifest).find(entry => entry.isDynamicEntry)?.file;
    const pdfChunkUrl = pdfChunk ? new URL(`/${pdfChunk}`, location.href).href : undefined;
    await cache.addAll([...new Set([...assets, new URL(pdfWorkerUrl, location.href).href, ...(pdfChunkUrl ? [pdfChunkUrl] : [])])]);
  }).catch(() => { /* Existing local data remains available if asset caching fails. */ });
});
