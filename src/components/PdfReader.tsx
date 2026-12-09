import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type Point = { x: number; y: number };
type Stroke = { points: Point[]; color: string; thickness: number };
type Props = { blob: Blob; name: string; initialPage: number; fallbackUrl: string; onPageChange: (page: number) => void; onCapture?: (image: Blob, page: number) => Promise<void>; onDirtyChange?: (dirty: boolean) => void };

export function PdfReader({ blob, name, initialPage, fallbackUrl, onPageChange, onCapture, onDirtyChange }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const annotationCanvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const startPage = useRef(initialPage);
  const strokesRef = useRef<Stroke[]>([]);
  const activeStroke = useRef<Stroke | null>(null);
  const unsavedAnnotations = useRef(false);
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(initialPage);
  const [pageInput, setPageInput] = useState(String(initialPage));
  const [width, setWidth] = useState(600);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState('');
  const [renderedPage, setRenderedPage] = useState<number | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  function paintAnnotations() {
    const target = annotationCanvas.current;
    const context = target?.getContext('2d');
    if (!target || !context) return;
    context.clearRect(0, 0, target.width, target.height);
    for (const stroke of [...strokesRef.current, ...(activeStroke.current ? [activeStroke.current] : [])]) {
      if (!stroke.points.length) continue;
      context.strokeStyle = stroke.color;
      context.fillStyle = stroke.color;
      context.lineWidth = Math.max(3, target.width * stroke.thickness);
      context.lineCap = 'round';
      context.lineJoin = 'round';
      if (stroke.points.length === 1) {
        const point = stroke.points[0];
        context.beginPath();
        context.arc(point.x * target.width, point.y * target.height, context.lineWidth / 2, 0, Math.PI * 2);
        context.fill();
        continue;
      }
      context.beginPath();
      context.moveTo(stroke.points[0].x * target.width, stroke.points[0].y * target.height);
      for (const point of stroke.points.slice(1)) context.lineTo(point.x * target.width, point.y * target.height);
      context.stroke();
    }
  }

  function annotationPoint(event: ReactPointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  function beginAnnotation(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!annotating || renderedPage !== page) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activeStroke.current = { points: [annotationPoint(event)], color: '#d3544b', thickness: 0.003 };
    paintAnnotations();
  }

  function continueAnnotation(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!activeStroke.current) return;
    event.preventDefault();
    activeStroke.current.points.push(annotationPoint(event));
    paintAnnotations();
  }

  function finishAnnotation() {
    if (!activeStroke.current) return;
    strokesRef.current = [...strokesRef.current, activeStroke.current];
    unsavedAnnotations.current = true;
    onDirtyChange?.(true);
    activeStroke.current = null;
    setStrokes(strokesRef.current);
    paintAnnotations();
  }

  function clearAnnotations() {
    strokesRef.current = [];
    activeStroke.current = null;
    setStrokes([]);
    unsavedAnnotations.current = false;
    onDirtyChange?.(false);
    paintAnnotations();
  }

  async function capturePage() {
    const source = canvas.current;
    if (!source || !onCapture || renderedPage !== page) return;
    try {
      const image = window.document.createElement('canvas');
      image.width = source.width;
      image.height = source.height;
      const context = image.getContext('2d');
      if (!context) throw new Error('截图画布不可用');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, image.width, image.height);
      context.drawImage(source, 0, 0);
      if (annotationCanvas.current) context.drawImage(annotationCanvas.current, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => {
        image.toBlob(value => value ? resolve(value) : reject(new Error('PNG 编码失败')), 'image/png');
      });
      await onCapture(blob, page);
      unsavedAnnotations.current = false;
    onDirtyChange?.(false);
    } catch {
      setError('无法保存本页截图');
    }
  }

  useEffect(() => {
    let active = true;
    let loading: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | undefined;
    setDocument(null); setError(''); setRenderedPage(null);
    void blob.arrayBuffer().then(async buffer => {
      if (!active) return;
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
      GlobalWorkerOptions.workerSrc = workerUrl;
      loading = getDocument({ data: new Uint8Array(buffer) });
      return loading.promise;
    }).then(pdf => {
      if (!pdf || !active) return;
      setDocument(pdf);
      setPage(Math.min(Math.max(1, startPage.current), pdf.numPages));
    }).catch(() => { if (active) setError('无法在应用内打开此 PDF'); });
    return () => { active = false; void loading?.destroy(); };
  }, [blob]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => setWidth(Math.max(200, entries[0].contentRect.width - 32)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    strokesRef.current = [];
    activeStroke.current = null;
    unsavedAnnotations.current = false;
    onDirtyChange?.(false);
    setStrokes([]);
    setAnnotating(false);
    paintAnnotations();
  }, [blob, page]);

  useEffect(() => {
    if (!document || !canvas.current) return;
    let active = true;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    setRenderedPage(null);
    void document.getPage(page).then(pdfPage => {
      if (!active || !canvas.current) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(width / base.width, 2) * zoom;
      const viewport = pdfPage.getViewport({ scale });
      const outputScale = Math.min(window.devicePixelRatio || 1, 2);
      const target = canvas.current;
      target.width = Math.floor(viewport.width * outputScale);
      target.height = Math.floor(viewport.height * outputScale);
      target.style.width = `${viewport.width}px`;
      target.style.height = `${viewport.height}px`;
      const overlay = annotationCanvas.current;
      if (overlay) {
        overlay.width = target.width;
        overlay.height = target.height;
        overlay.style.width = `${viewport.width}px`;
        overlay.style.height = `${viewport.height}px`;
      }
      const context = target.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      renderTask = pdfPage.render({ canvas: target, canvasContext: context, viewport, transform: [outputScale, 0, 0, outputScale, 0, 0] });
      return renderTask.promise;
    }).then(() => { if (active) { paintAnnotations(); setRenderedPage(page); } })
      .catch(() => { if (active) setError('PDF 页面无法显示'); });
    return () => { active = false; renderTask?.cancel(); };
  }, [document, page, width, zoom]);

  function navigate(next: number) {
    if (!document) return;
    const target = Math.min(Math.max(1, next), document.numPages);
    if (target === page) return;
    if (unsavedAnnotations.current && !window.confirm('翻页会清除本页标注。请先保存截图，确定继续吗？')) { setPageInput(String(page)); return; }
    setPage(target);
    setAnnotating(false);
    setPageInput(String(target));
    onPageChange(target);
    container.current?.scrollTo({ top: 0 });
  }

  useEffect(() => { setPageInput(String(page)); }, [page]);

  function submitPage() {
    const target = Number(pageInput);
    if (!Number.isInteger(target) || target < 1) { setPageInput(String(page)); return; }
    navigate(target);
    if (document) setPageInput(String(Math.min(target, document.numPages)));
  }

  return <div className="pdf-reader">
    <div className="pdf-toolbar">
      <button type="button" disabled={!document || page <= 1} onClick={() => navigate(page - 1)}>上一页</button>
      {document ? <label className="pdf-page-number">第 <input aria-label="PDF 页码" inputMode="numeric" value={pageInput} onChange={event => setPageInput(event.target.value)} onBlur={submitPage} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} /> / {document.numPages} 页</label> : <span>正在打开 PDF…</span>}
      <button type="button" disabled={!document || page >= document.numPages} onClick={() => navigate(page + 1)}>下一页</button>
      <button type="button" aria-label="缩小 PDF" disabled={!document || zoom <= 0.5} onClick={() => setZoom(value => Math.max(0.5, value - 0.25))}>−</button>
      <span aria-label="PDF 缩放比例">{Math.round(zoom * 100)}%</span>
      <button type="button" aria-label="放大 PDF" disabled={!document || zoom >= 2} onClick={() => setZoom(value => Math.min(2, value + 0.25))}>＋</button>
      <button type="button" aria-label={annotating ? '完成标注' : '开始标注'} aria-pressed={annotating} disabled={renderedPage !== page} onClick={() => setAnnotating(value => !value)}>{annotating ? '完成标注' : '标注'}</button>
      {annotating && strokes.length > 0 && <button type="button" aria-label="清除本页标注" onClick={clearAnnotations}>清除</button>}
      {onCapture && <button type="button" aria-label="保存本页截图" disabled={renderedPage !== page} onClick={() => void capturePage()}>保存截图</button>}
      {fallbackUrl && <a href={fallbackUrl} target="_blank" rel="noopener noreferrer">在浏览器打开</a>}
    </div>
    {error && <div className="pdf-error" role="alert">{error}。可以尝试在浏览器中打开原文件。</div>}
    <div className="pdf-page-area" ref={container} aria-label={`PDF 阅读区：${name}`}>
      <div className="pdf-canvas-stack">
        <canvas ref={canvas} data-rendered-page={renderedPage ?? undefined} aria-label={`${name}，第 ${page} 页`} />
        <canvas ref={annotationCanvas} className={`pdf-annotation-canvas${annotating ? ' active' : ''}`} aria-label="按住并拖动可在 PDF 页面上标注" aria-hidden={!annotating} onPointerDown={beginAnnotation} onPointerMove={continueAnnotation} onPointerUp={finishAnnotation} onPointerCancel={finishAnnotation} />
      </div>
    </div>
  </div>;
}
