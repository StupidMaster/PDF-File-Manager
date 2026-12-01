/* Local, additive PDF text editor. Coordinates use PDF.js's rotated viewport. */
(() => {
    'use strict';
    let editor, source, documentPdf, fileName, viewport, pageNumber = 1;
    let items = [], selected = null, past = [], future = [], busy = false, dirty = false;
    let previousFocus, drag, drawing, hiddenLayout = [], previousTab, zoom = 'fit', previousTitle;
    let polygon = null, thumbnailsToken = 0;
    let opening = false;
    let openingTimer;
    const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const images = new Map();
    const el = name => editor.querySelector(`[data-text="${name}"]`);
    const message = text => { el('status').textContent = text; };
    const snapshot = () => ({ items: JSON.stringify(items), source, page: pageNumber });
    function remember() { past.push(snapshot()); if (past.length > 100) past.shift(); future = []; dirty = true; }
    function controls() {
        if (el('loading')) {
            el('loading').classList.toggle('active', busy || opening);
            el('loading').setAttribute('aria-hidden', String(!busy && !opening));
            editor.setAttribute('aria-busy', String(busy || opening));
        }
        editor.querySelectorAll('[data-needs-pdf]').forEach(node => { node.disabled = busy || !documentPdf; });
        el('file').disabled = busy;
        el('close').disabled = busy;
        el('prev').disabled = busy || !documentPdf || pageNumber === 1;
        el('next').disabled = busy || !documentPdf || pageNumber === documentPdf.numPages;
        el('undo').disabled = busy || !past.length;
        el('redo').disabled = busy || !future.length;
        el('remove').disabled = busy || !selected;
    }
    function settings() {
        return { kind: el('tool').value, url: el('url').value.trim(), text: el('text').value, size: Math.max(4, Math.min(200, Number(el('size').value) || 18)),
            family: el('font').value, color: el('color').value, bold: el('bold').checked, italic: el('italic').checked,
            opacity: Number(el('opacity').value) / 100, stroke: Number(el('stroke').value), dash: el('dash').value,
            fill: el('fillEnabled').checked ? el('fill').value : null, align: el('align').value, valign: el('valign').value,
            boxWidth: Number(el('boxWidth').value), boxHeight: Number(el('boxHeight').value), blend: el('blend').value,
            noteIcon: el('noteIcon').value, rotation: Number(el('rotation').value) };
    }
    function select(item) {
        selected = item;
        if (item) {
            if (el('tool').value !== 'select') el('tool').value = item.kind || 'text'; el('url').value = item.url || '';
            if (item.kind === 'image') el('imageWidth').value = Math.round(item.width);
            ['text', 'size', 'color'].forEach(key => { el(key).value = item[key]; });
            el('font').value = item.family;
            ['bold', 'italic'].forEach(key => { el(key).checked = item[key]; });
            for (const key of ['stroke', 'dash', 'align', 'valign', 'boxWidth', 'boxHeight', 'blend', 'noteIcon', 'rotation']) {
                if (item[key] !== undefined) el(key).value = item[key];
            }
            el('opacity').value = Math.round((item.opacity ?? 1) * 100);
            el('fillEnabled').checked = !!item.fill; if (item.fill) el('fill').value = item.fill;
        }
        contextControls();
        paint();
    }
    function paintText(ctx, item) {
        ctx.save(); ctx.globalAlpha = item.opacity ?? 1;
        ctx.globalCompositeOperation = item.kind === 'highlight' ? (item.blend || 'multiply') : 'source-over';
        const width = item.width || item.boxWidth || 180, height = item.height || item.boxHeight || 60;
        if (item.rotation) { ctx.translate(item.x + width / 2, item.y + height / 2); ctx.rotate(item.rotation * Math.PI / 180); ctx.translate(-item.x - width / 2, -item.y - height / 2); }
        const bounds = paintObject(ctx, item); ctx.restore(); return bounds;
    }
    function paintObject(ctx, item) {
        const kind = item.kind || 'text';
        const dashes = { solid: [], dots: [1, 4], wideDots: [1, 8], dashed: [6, 4], wideDashes: [12, 8] };
        ctx.setLineDash(dashes[item.dash] || []);
        ctx.strokeStyle = item.color; ctx.lineWidth = item.stroke || 2;
        if (['box', 'circle', 'polygon', 'arrow'].includes(kind)) {
            ctx.beginPath();
            if (kind === 'box') ctx.rect(item.x, item.y, item.width, item.height);
            else if (kind === 'circle') ctx.ellipse(item.x + item.width / 2, item.y + item.height / 2, Math.max(.1, item.width / 2), Math.max(.1, item.height / 2), 0, 0, Math.PI * 2);
            else {
                item.points.forEach((p, i) => i ? ctx.lineTo(item.x + p.x, item.y + p.y) : ctx.moveTo(item.x + p.x, item.y + p.y));
                if (kind === 'polygon') ctx.closePath();
            }
            if (item.fill && kind !== 'arrow') { ctx.fillStyle = item.fill; ctx.fill(); }
            ctx.stroke();
            if (kind === 'arrow' && item.points.length > 1) {
                const [a, b] = item.points, angle = Math.atan2(b.y - a.y, b.x - a.x), length = Math.max(10, item.stroke * 4);
                ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(item.x + b.x - length * Math.cos(angle - .5), item.y + b.y - length * Math.sin(angle - .5));
                ctx.lineTo(item.x + b.x, item.y + b.y); ctx.lineTo(item.x + b.x - length * Math.cos(angle + .5), item.y + b.y - length * Math.sin(angle + .5)); ctx.stroke();
            }
            return { width: item.width, height: item.height };
        }
        if (kind === 'highlight') {
            ctx.save(); ctx.fillStyle = item.color;
            ctx.fillRect(item.x, item.y, item.width, item.height); ctx.restore();
            return { width: item.width, height: item.height };
        }
        if (kind === 'draw' || kind === 'line') {
            ctx.save(); ctx.strokeStyle = item.color; ctx.lineWidth = item.stroke || 2;
            ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
            item.points.forEach((p, i) => i ? ctx.lineTo(item.x + p.x, item.y + p.y) : ctx.moveTo(item.x + p.x, item.y + p.y));
            ctx.stroke(); ctx.restore(); return { width: item.width, height: item.height };
        }
        if (kind === 'image') {
            const img = images.get(item.src);
            if (img) ctx.drawImage(img, item.x, item.y, item.width, item.height);
            return { width: item.width, height: item.height };
        }
        if (kind === 'note') {
            ctx.fillStyle = item.color; ctx.fillRect(item.x, item.y, 24, 24);
            ctx.fillStyle = '#fff'; ctx.font = 'bold 16px Arial'; ctx.fillText(({ Comment: '≡', Key: '⚿', Help: '?', Insert: '+', Note: 'N', Check: '✓', Star: '★' })[item.noteIcon] || 'N', item.x + 4, item.y + 18);
            return { width: 22, height: 22 };
        }
        if (kind === 'signature') item = { ...item, family: item.family || 'cursive' };
        ctx.font = `${item.italic ? 'italic ' : ''}${item.bold ? 'bold ' : ''}${item.size}px ${item.family}`;
        ctx.fillStyle = item.color;
        ctx.textBaseline = 'alphabetic';
        const boxWidth = item.boxWidth || 180, boxHeight = item.boxHeight || 60;
        const lines = [];
        for (const paragraph of item.text.split('\n')) {
            let line = '';
            for (const char of paragraph) { if (line && ctx.measureText(line + char).width > boxWidth) { lines.push(line); line = ''; } line += char; }
            lines.push(line);
        }
        const textHeight = lines.length * item.size * 1.25;
        const offsetY = item.valign === 'middle' ? Math.max(0, (boxHeight - textHeight) / 2) : item.valign === 'bottom' ? Math.max(0, boxHeight - textHeight) : 0;
        if (item.fill) { ctx.fillStyle = item.fill; ctx.fillRect(item.x, item.y, boxWidth, Math.max(boxHeight, textHeight)); ctx.fillStyle = item.color; }
        if (kind === 'stamp') { ctx.strokeRect(item.x - 6, item.y - 4, boxWidth + 12, Math.max(boxHeight, textHeight) + 8); }
        let width = boxWidth;
        lines.forEach((line, index) => {
            const baseline = item.y + offsetY + item.size + index * item.size * 1.25;
            const x = item.x + (item.align === 'center' ? (boxWidth - ctx.measureText(line).width) / 2 : item.align === 'right' ? boxWidth - ctx.measureText(line).width : 0);
            ctx.fillText(line, x, baseline);
            if (kind === 'link') { ctx.fillRect(x, baseline + 2, ctx.measureText(line).width, 1); }
            width = Math.max(width, ctx.measureText(line).width);
        });
        return { width: Math.max(12, width), height: Math.max(boxHeight, textHeight) };
    }
    function paint() {
        if (!viewport) { controls(); return; }
        const canvas = el('overlay'), ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(el('canvas'), 0, 0, canvas.width, canvas.height);
        ctx.save(); ctx.scale(canvas.width / viewport.width, canvas.height / viewport.height);
        items.filter(item => item.page === pageNumber).forEach(item => {
            const bounds = paintText(ctx, item);
            if (item === selected) {
                ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
                ctx.strokeRect(item.x - 3, item.y - 2, bounds.width + 6, bounds.height + 4);
                ctx.setLineDash([]);
                ctx.fillStyle = '#2563eb'; ctx.fillRect(item.x + bounds.width - 4, item.y + bounds.height - 4, 8, 8);
            }
        });
        ctx.restore(); controls();
    }
    async function render() {
        finishPolygon();
        busy = true; controls();
        if (el('loadingText')) el('loadingText').textContent = `Rendering page ${pageNumber}…`;
        await nextPaint();
        try {
            const page = await documentPdf.getPage(pageNumber);
            viewport = page.getViewport({ scale: 1 });
            const scale = Math.min(2, 2400 / Math.max(viewport.width, viewport.height));
            const rendered = page.getViewport({ scale });
            for (const key of ['canvas', 'overlay']) {
                el(key).width = Math.ceil(rendered.width); el(key).height = Math.ceil(rendered.height);
            }
            fitPage();
            el('sheet').hidden = false;
            await page.render({ canvasContext: el('canvas').getContext('2d'), viewport: rendered }).promise;
            if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) el('sheet').animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 200, easing: 'ease-out' });
            el('page').textContent = `Page ${pageNumber} of ${documentPdf.numPages}`;
            selected = null; paint();
            editor.querySelector('.pte-view').scrollTo(0, 0);
            el('jump').value = pageNumber;
            editor.querySelectorAll('[data-page]').forEach(button => button.classList.toggle('active', Number(button.dataset.page) === pageNumber));
        } finally { busy = false; controls(); }
    }
    async function load(file, confirmed = false) {
        if (!file || busy) return;
        if (dirty && !confirmed) { window.showConfirm('Replace PDF?', 'Discard unsaved annotations and open another PDF?', () => load(file, true)); return; }
        busy = true; controls(); message('Opening PDF…');
        el('loadingText').textContent = 'Opening PDF…'; await nextPaint();
        let loaded;
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            loaded = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
            thumbnailsToken++;
            if (documentPdf) await documentPdf.destroy();
            documentPdf = loaded; source = bytes; fileName = file.name;
            items = []; past = []; future = []; selected = null; polygon = null; images.clear(); pageNumber = 1; dirty = false;
            await render(); buildThumbnails(); el('empty').hidden = true; message(fileName);
        } catch (error) {
            message(error.name === 'PasswordException' ? 'This PDF needs a password. Open an unlocked copy to add text.' : `Could not open PDF: ${error.message}`);
        } finally { busy = false; controls(); el('file').value = ''; }
    }
    function position(event) {
        const rect = el('overlay').getBoundingClientRect();
        return { x: (event.clientX - rect.left) * viewport.width / rect.width,
            y: (event.clientY - rect.top) * viewport.height / rect.height };
    }
    function constrain(item) {
        item.x = Math.max(0, Math.min(viewport.width - 12, item.x));
        item.y = Math.max(0, Math.min(viewport.height - item.size * 1.25, item.y));
    }
    async function exportPdf() {
        if (busy || !documentPdf) return;
        finishPolygon();
        busy = true; controls(); message('Preparing your PDF…');
        el('loadingText').textContent = 'Preparing your PDF…'; await nextPaint();
        try {
            if (!window.PDFLib) await new Promise((resolve, reject) => {
                const script = document.createElement('script'); script.src = window.PDF_LIB_SRC;
                script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error('Could not load the PDF export library.')); };
                document.head.appendChild(script);
            });
            const pdf = await PDFLib.PDFDocument.load(source);
            for (const number of [...new Set(items.map(item => item.page))]) {
                const page = await documentPdf.getPage(number), view = page.getViewport({ scale: 1 });
                const layer = document.createElement('canvas');
                const scale = Math.min(3, 4096 / Math.max(view.width, view.height));
                layer.width = Math.ceil(view.width * scale); layer.height = Math.ceil(view.height * scale);
                const ctx = layer.getContext('2d'); ctx.scale(layer.width / view.width, layer.height / view.height);
                const pageItems = items.filter(item => item.page === number);
                // Separate layers preserve each highlight's PDF blend mode over original content.
                for (const item of pageItems) {
                ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, layer.width, layer.height); ctx.restore();
                paintText(ctx, { ...item, blend: 'source-over' });
                const png = await pdf.embedPng(layer.toDataURL('image/png'));
                const origin = view.convertToPdfPoint(0, view.height);
                const right = view.convertToPdfPoint(view.width, view.height);
                const top = view.convertToPdfPoint(0, 0);
                pdf.getPage(number - 1).drawImage(png, { x: origin[0], y: origin[1],
                    width: Math.hypot(right[0] - origin[0], right[1] - origin[1]),
                    height: Math.hypot(top[0] - origin[0], top[1] - origin[1]),
                    rotate: PDFLib.degrees(view.rotation),
                    blendMode: item.kind === 'highlight' ? ({ multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'ColorDodge', 'color-burn': 'ColorBurn', 'hard-light': 'HardLight', 'soft-light': 'SoftLight', difference: 'Difference', exclusion: 'Exclusion' }[item.blend] || 'Normal') : 'Normal' });
                }
                const target = pdf.getPage(number - 1);
                for (const item of items.filter(i => i.page === number && ['link', 'note'].includes(i.kind))) {
                    const bounds = paintText(document.createElement('canvas').getContext('2d'), item);
                    const angle = (item.rotation || 0) * Math.PI / 180;
                    const cx = item.x + (item.width || item.boxWidth || 180) / 2, cy = item.y + (item.height || item.boxHeight || 60) / 2;
                    const corners = [[item.x,item.y],[item.x+bounds.width,item.y],[item.x,item.y+bounds.height],[item.x+bounds.width,item.y+bounds.height]].map(([x,y]) => view.convertToPdfPoint(cx+(x-cx)*Math.cos(angle)-(y-cy)*Math.sin(angle),cy+(x-cx)*Math.sin(angle)+(y-cy)*Math.cos(angle)));
                    const rect = [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
                    const annotation = item.kind === 'link'
                        ? { Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFLib.PDFString.of(item.url) } }
                        : { Type: 'Annot', Subtype: 'Text', Rect: rect, Contents: PDFLib.PDFHexString.fromText(item.text), Name: item.noteIcon || 'Comment', C: [1, .8, 0], F: 4 };
                    target.node.addAnnot(pdf.context.register(pdf.context.obj(annotation)));
                }
            }
            const url = URL.createObjectURL(new Blob([await pdf.save()], { type: 'application/pdf' }));
            const link = document.createElement('a'); link.href = url;
            link.download = fileName.replace(/\.pdf$/i, '') + '-with-text.pdf';
            document.body.appendChild(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            dirty = false; message('PDF downloaded. Your original file is unchanged.');
        } catch (error) { message(`Could not export PDF: ${error.message}`); }
        finally { busy = false; controls(); }
    }
    function requestClose(onClosed = () => {}) {
        if (busy) return;
        const proceed = () => { if (close()) onClosed(); };
        if (dirty) window.showConfirm('Leave Annotate PDF?', 'Discard unsaved annotations and leave the editor?', proceed);
        else proceed();
    }
    function close() {
        if (busy) return false;
        editor.hidden = true; previousFocus?.focus(); thumbnailsToken++;
        clearTimeout(openingTimer); opening = false;
        const title = document.querySelector('.title span'); if (title && previousTitle !== undefined) title.innerHTML = previousTitle;
        hiddenLayout.forEach(([node, display, priority]) => { if (display) node.style.setProperty('display', display, priority); else node.style.removeProperty('display'); }); hiddenLayout = [];
        document.body.classList.remove('pte-editing');
        document.getElementById('addTextTab')?.classList.remove('active'); previousTab?.classList.add('active');
        documentPdf?.destroy(); documentPdf = null; source = null; viewport = null;
        items = []; past = []; future = []; selected = null; dirty = false; images.clear(); drag = null; drawing = null; polygon = null;
        el('thumbnails').replaceChildren(); el('empty').hidden = false;
        el('sheet').hidden = true; el('page').textContent = 'No PDF loaded';
        message('Choose a PDF to get started.'); controls();
        return true;
    }
    window.openPdfTextEditor = function () {
        previousFocus = document.activeElement;
        if (!editor) {
            const style = document.createElement('style');
            style.textContent = `
                .pdf-text-editor{width:100%;min-width:0;height:calc(100vh - 180px);min-height:550px;padding:0;color:var(--text-primary);background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;overflow:hidden}
                .pdf-text-editor[hidden]{display:none}.pte-layout{height:100%;display:flex;flex-direction:column}
                .pte-header,.pte-tools,.pte-nav{padding:12px 20px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid #94a3b844}
                .pte-header h2{font-size:18px;margin:0;flex:1}.pdf-text-editor button:disabled{opacity:.45;cursor:default}
                .pte-body{display:flex;flex:1;min-height:0}.pte-tools{align-content:start;align-items:stretch;flex-direction:column;flex-wrap:nowrap;width:250px;flex-shrink:0;overflow:auto;border-right:1px solid var(--border-color)}.pte-tools>*{flex-shrink:0}
                .pte-tools label{display:flex;gap:6px;flex-direction:column;font-size:13px}.pte-tools .pte-check{flex-direction:row;align-items:center}
                .pte-tools textarea,.pte-tools select,.pte-tools input[type=number],.pte-tools input[type=url],.pte-nav select{width:100%;padding:8px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary);color:inherit}
                .pte-tools p{font-size:12px;line-height:1.5;margin:0}.pte-workspace{flex:1;min-width:0;display:flex;flex-direction:column}.pte-view{overflow:auto;padding:24px;background:#64748b22;flex:1}
                .pte-sheet{position:relative;margin:0 auto;box-shadow:var(--shadow-md);background:white}.pte-sheet[hidden]{display:none}.pte-sheet canvas{width:100%;display:block}.pte-sheet canvas+canvas{position:absolute;inset:0;touch-action:none;cursor:crosshair}
                .pte-status{padding:10px 20px;font-size:13px;min-height:38px;border-top:1px solid #94a3b844}
                @media(max-width:700px){.pte-body{flex-direction:column}.pte-tools{width:100%;max-height:220px;flex-direction:row;flex-wrap:wrap}.pte-tools label{flex:1;min-width:90px}.pte-tools textarea{height:60px}.pte-view{padding:10px}.pte-header{padding:10px}.pte-header h2{font-size:17px}}
            `;
            document.head.appendChild(style);
            editor = document.createElement('section'); editor.className = 'pdf-text-editor'; editor.hidden = true;
            editor.setAttribute('aria-labelledby', 'pdfTextTitle');
            editor.innerHTML = `<div class="pte-layout">
                <header class="pte-header"><h2 id="pdfTextTitle"><i class="fa fa-pencil-square-o"></i> Annotate PDF</h2><button data-text="open"><i class="fa fa-folder-open"></i> Open PDF</button><input data-text="file" type="file" accept="application/pdf,.pdf" hidden><input data-text="imageFile" type="file" accept="image/png,image/jpeg" hidden><button data-text="save" data-needs-pdf class="pte-primary">Download PDF</button><button data-text="close" aria-label="Close text editor">Back</button></header>
                <div class="pte-body"><aside class="pte-tools">
                    <label>Tool<select data-text="tool" data-needs-pdf><option value="select">Select / move</option><option value="text" selected>Add text</option><option value="signature">Signature (typed)</option><option value="draw">Draw / handwritten signature</option><option value="line">Line</option><option value="highlight">Highlight</option><option value="image">Image</option><option value="link">Link</option><option value="note">Note</option></select></label>
                    <label>Text<textarea data-text="text" data-needs-pdf rows="4" placeholder="Type your text here">Your text</textarea></label>
                    <label>Font<select data-text="font" data-needs-pdf><option value="Arial">Sans serif</option><option value="Times New Roman">Serif</option><option value="Courier New">Monospace</option></select></label>
                    <label>Size (points)<input data-text="size" data-needs-pdf type="number" min="6" max="144" value="18"></label>
                    <label>Color<input data-text="color" data-needs-pdf type="color" value="#111827"></label>
                    <label>Link URL<input data-text="url" data-needs-pdf type="url" placeholder="https://example.com"></label>
                    <label>Image width (points)<input data-text="imageWidth" data-needs-pdf type="number" min="10" max="2000" value="160"></label><button data-text="image" data-needs-pdf>Insert image</button>
                    <label class="pte-check"><input data-text="bold" data-needs-pdf type="checkbox"> Bold</label><label class="pte-check"><input data-text="italic" data-needs-pdf type="checkbox"> Italic</label>
                    <button data-text="add" data-needs-pdf>Add text box</button><button data-text="remove">Delete selected</button>
                    <p data-text="hint">Click a blank spot to add text. Select an annotation to edit or move it.</p><p>Files stay in your browser. Visual additions are flattened on download; links remain clickable and notes are PDF comments.</p>
                </aside><section class="pte-workspace"><nav class="pte-nav" aria-label="PDF pages"><button data-text="prev">Previous</button><span data-text="page">No PDF loaded</span><button data-text="next">Next</button><button data-text="undo">Undo</button><button data-text="redo">Redo</button></nav><div class="pte-view"><div data-text="sheet" class="pte-sheet" hidden><canvas data-text="canvas"></canvas><canvas data-text="overlay" aria-label="PDF text placement area"></canvas></div></div></section></div>
                <div class="pte-status" data-text="status" role="status" aria-live="polite">Choose a PDF to get started.</div></div>`;
            (document.querySelector('.app-layout') || document.body).appendChild(editor);
            enhanceWorkspace();
            editor.querySelectorAll('button').forEach(button => button.classList.add('btn', button.classList.contains('pte-primary') ? 'btn-primary' : 'btn-secondary'));
            const zoomLabel = document.createElement('label'); zoomLabel.textContent = 'Zoom ';
            const zoomInput = document.createElement('select'); zoomInput.setAttribute('aria-label', 'Zoom');
            for (const value of ['fit', 'width', 50, 75, 100, 125, 150, 200]) zoomInput.add(new Option(value === 'fit' ? 'Fit page' : value === 'width' ? 'Fit width' : value + '%', value, value === 'fit', value === 'fit'));
            zoomInput.onchange = () => { zoom = zoomInput.value; fitPage(); };
            zoomLabel.appendChild(zoomInput); editor.querySelector('.pte-nav').appendChild(zoomLabel);
            zoomInput.title = 'Zoom in: ↑ · Zoom out: ↓';
            document.addEventListener('keydown', event => {
                if (editor.hidden || busy || !viewport || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                if (event.target.closest('input,textarea,select,[contenteditable=true]') || document.querySelector('dialog[open],#confirmModal.show,#notificationModal.show')) return;
                if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault(); event.stopImmediatePropagation();
                const current = el('sheet').getBoundingClientRect().width / viewport.width * 100;
                const value = Math.round(Math.max(40, Math.min(300, current + (event.key === 'ArrowUp' ? 20 : -20))));
                zoomInput.querySelector('[data-custom-zoom]')?.remove();
                if (![...zoomInput.options].some(option => option.value === String(value))) {
                    const option = new Option(`${value}%`, String(value)); option.dataset.customZoom = ''; zoomInput.add(option);
                }
                zoomInput.value = String(value); zoomInput.onchange();
            }, true);
            el('open').onclick = () => { if (!busy) el('file').click(); };
            el('tool').onchange = () => {
                selected = null; paint();
                const kind = el('tool').value;
                finishPolygon();
                if (kind === 'highlight') { el('color').value = '#ffdd00'; el('opacity').value = 35; }
                else { el('opacity').value = 100; el('color').value = kind === 'note' ? '#b45309' : '#111827'; }
                contextControls();
                if (kind === 'stamp') el('stampPreset').onchange();
                message(['draw', 'line', 'highlight'].includes(kind) ? 'Drag on the page to draw. Use Select / move to reposition annotations.' : kind === 'image' ? 'Choose Insert image to upload a PNG or JPEG.' : 'Click the page to place an annotation.');
            };
            el('image').onclick = () => el('imageFile').click();
            el('imageWidth').oninput = () => {
                if (selected?.kind !== 'image' || busy) return;
                remember(); const width = Math.max(10, Math.min(2000, Number(el('imageWidth').value) || 160));
                selected.height *= width / selected.width; selected.width = width; paint();
            };
            el('imageFile').onchange = async event => {
                const file = event.target.files[0]; if (!file || busy || !documentPdf) return;
                busy = true; controls();
                try {
                    const src = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); });
                    const img = new Image(); img.src = src; await img.decode(); images.set(src, img);
                    const width = Math.min(viewport.width / 2, Number(el('imageWidth').value) || 160);
                    remember(); const item = { ...settings(), kind: 'image', src, opacity: 1, x: 30, y: 30, width, height: width * img.height / img.width, page: pageNumber };
                    items.push(item); select(item); message('Image inserted. Drag to move; adjust Image width to resize.');
                } catch { message('Could not load that image. Choose a PNG or JPEG file.'); }
                finally { busy = false; controls(); event.target.value = ''; }
            };
            document.getElementById('toolTabs')?.addEventListener('click', event => {
                const button = event.target.closest('.tab-btn');
                if (editor.hidden || !button || button.id === 'addTextTab') return;
                const restoringPrevious = button === previousTab;
                event.preventDefault(); event.stopImmediatePropagation();
                requestClose(() => {
                // The normal switch handler intentionally returns early for the
                // restored mode. Animate that return without reinitializing its session.
                if (restoringPrevious) {
                    const label = button.textContent.trim().replace(/\s+/g, ' ');
                    if (typeof window.showModeLoading === 'function') window.showModeLoading(`Loading ${label} mode...`);
                    setTimeout(() => {
                        if (typeof window.hideModeLoading === 'function') window.hideModeLoading();
                        if (!document.body.classList.contains('pte-editing') && typeof window.showToast === 'function') window.showToast(`${label} Mode Activated!`, 'success');
                    }, 350);
                }
                button.click();
                });
            }, true);
            el('file').onchange = event => load(event.target.files[0]);
            el('close').onclick = () => requestClose();
            editor.addEventListener('dragover', event => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; });
            editor.addEventListener('drop', event => {
                event.preventDefault(); event.stopPropagation();
                const file = Array.from(event.dataTransfer.files).find(file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name));
                if (file) load(file);
                else window.showNotification?.('Please drop a PDF file.', 'warning');
            });
            el('save').onclick = exportPdf;
            ['prev', 'next'].forEach(key => { el(key).onclick = async () => {
                pageNumber += key === 'prev' ? -1 : 1;
                try { await render(); } catch (error) { message(`Could not render page: ${error.message}`); }
            }; });
            ['undo', 'redo'].forEach(key => { el(key).onclick = async () => {
                const from = key === 'undo' ? past : future, to = key === 'undo' ? future : past;
                if (!from.length || busy) return;
                const state = from[from.length - 1];
                try {
                    let restored;
                    if (state.source !== source) { busy = true; controls(); restored = await pdfjsLib.getDocument({ data: state.source.slice() }).promise; }
                    to.push(snapshot()); from.pop(); items = JSON.parse(state.items); selected = null; dirty = true;
                    if (restored) { thumbnailsToken++; await documentPdf.destroy(); documentPdf = restored; source = state.source; pageNumber = state.page; await render(); buildThumbnails(); }
                    paint();
                } catch (error) { message(`Could not restore edit: ${error.message}`); }
                finally { busy = false; controls(); }
            }; });
            el('remove').onclick = () => { if (!selected) return; remember(); items = items.filter(item => item !== selected); selected = null; paint(); };
            function add(x, y) {
                const values = settings();
                if (['select', 'pan', 'erase', 'image', 'draw', 'line', 'highlight', 'arrow', 'box', 'circle', 'polygon'].includes(values.kind)) { message('Use the page to draw, or Insert image to add an image.'); return; }
                if (!values.text.trim()) { message('Type some text first.'); return; }
                if (values.kind === 'link' && !validUrl(values.url)) { message('Enter a valid http:// or https:// link URL.'); return; }
                remember(); const item = { ...values, x, y, page: pageNumber }; constrain(item); items.push(item); select(item);
            }
            el('add').onclick = () => add(viewport.width * .1, viewport.height * .1);
            ['text', 'font', 'size', 'color', 'bold', 'italic', 'url', 'opacity', 'stroke', 'dash', 'fill', 'fillEnabled', 'align', 'valign', 'boxWidth', 'boxHeight', 'blend', 'noteIcon', 'rotation'].forEach(key => {
                el(key).oninput = () => { if (!selected || busy) return; const values = settings(); if (selected.kind === 'link' && !validUrl(values.url)) { message('Enter a valid http:// or https:// URL.'); return; } remember(); Object.assign(selected, { ...values, kind: selected.kind }); constrain(selected); paint(); };
            });
            el('overlay').onpointerdown = event => {
                if (busy || !viewport || event.button !== 0) return;
                const pos = position(event), ctx = document.createElement('canvas').getContext('2d');
                const kind = el('tool').value;
                if (kind === 'pan') { drag = { pan: true, x: event.clientX, y: event.clientY, left: editor.querySelector('.pte-view').scrollLeft, top: editor.querySelector('.pte-view').scrollTop }; el('overlay').setPointerCapture(event.pointerId); return; }
                if (selected && kind === 'select') {
                    const b = paintText(ctx, selected);
                    if (Math.abs(pos.x - selected.x - b.width) < 12 && Math.abs(pos.y - selected.y - b.height) < 12) { remember(); drag = { resize: true, width: b.width, height: b.height, points: selected.points ? structuredClone(selected.points) : null }; el('overlay').setPointerCapture(event.pointerId); return; }
                }
                if (kind === 'polygon') {
                    if (!polygon) { remember(); polygon = { ...settings(), x: pos.x, y: pos.y, width: 1, height: 1, page: pageNumber, points: [] }; items.push(polygon); }
                    polygon.points.push({ x: pos.x - polygon.x, y: pos.y - polygon.y }); selected = polygon; paint(); message('Click each corner; double-click or press Enter to finish the polygon.'); return;
                }
                if (['draw', 'line', 'highlight', 'box', 'circle', 'arrow'].includes(kind)) {
                    remember(); const item = { ...settings(), x: pos.x, y: pos.y, page: pageNumber, width: 1, height: 1, points: [{ x: 0, y: 0 }] };
                    items.push(item); selected = item; drawing = { x: pos.x, y: pos.y };
                    el('overlay').setPointerCapture(event.pointerId); paint(); return;
                }
                const hit = [...items].reverse().find(item => {
                    if (item.page !== pageNumber) return false;
                    const bounds = paintText(ctx, item);
                    return pos.x >= item.x - 4 && pos.x <= item.x + bounds.width + 4 && pos.y >= item.y - 4 && pos.y <= item.y + bounds.height + 4;
                });
                if (kind === 'erase') { if (hit) { remember(); items = items.filter(item => item !== hit); select(null); } return; }
                if (!hit) { if (kind === 'select') { select(null); return; } add(pos.x, pos.y); return; }
                select(hit); drag = { x: pos.x - hit.x, y: pos.y - hit.y, saved: false };
                el('overlay').setPointerCapture(event.pointerId);
            };
            el('overlay').onpointermove = event => {
                if (drag?.pan) { const view = editor.querySelector('.pte-view'); view.scrollLeft = drag.left - event.clientX + drag.x; view.scrollTop = drag.top - event.clientY + drag.y; return; }
                if (drag?.resize && selected) {
                    const pos = position(event), width = Math.max(12, pos.x - selected.x), height = Math.max(12, pos.y - selected.y);
                    if (['text', 'signature', 'stamp', 'link'].includes(selected.kind)) { selected.boxWidth = width; selected.boxHeight = height; }
                    else { selected.width = width; selected.height = height; if (drag.points) selected.points = drag.points.map(p => ({ x: p.x * width / drag.width, y: p.y * height / drag.height })); }
                    paint(); return;
                }
                if (drawing && selected && !busy) {
                    const pos = position(event);
                    pos.x = Math.max(0, Math.min(viewport.width, pos.x)); pos.y = Math.max(0, Math.min(viewport.height, pos.y));
                    if (['highlight', 'box', 'circle'].includes(selected.kind)) {
                        selected.x = Math.min(drawing.x, pos.x); selected.y = Math.min(drawing.y, pos.y);
                        selected.width = Math.abs(pos.x - drawing.x); selected.height = Math.abs(pos.y - drawing.y);
                    } else {
                        const point = { x: pos.x - selected.x, y: pos.y - selected.y };
                        if (['line', 'arrow'].includes(selected.kind)) selected.points = [{ x: 0, y: 0 }, point]; else selected.points.push(point);
                    }
                    paint(); return;
                }
                if (!drag || !selected || busy) return;
                const pos = position(event);
                if (!drag.saved) { remember(); drag.saved = true; }
                selected.x = pos.x - drag.x; selected.y = pos.y - drag.y; constrain(selected); paint();
            };
            el('overlay').onpointerup = el('overlay').onpointercancel = () => {
                if (drawing && selected && selected.points && !['highlight', 'box', 'circle'].includes(selected.kind)) {
                    const minX = Math.min(...selected.points.map(p => p.x)), minY = Math.min(...selected.points.map(p => p.y));
                    selected.width = Math.max(1, ...selected.points.map(p => p.x - minX)); selected.height = Math.max(1, ...selected.points.map(p => p.y - minY));
                    selected.x += minX; selected.y += minY; selected.points.forEach(p => { p.x -= minX; p.y -= minY; });
                }
                drag = null; drawing = null; paint();
            };
            el('overlay').ondblclick = () => { if (polygon) finishPolygon(); else if (selected && ['text', 'link', 'note', 'stamp', 'signature'].includes(selected.kind)) { el('text').focus(); el('text').select(); } };
            editor.addEventListener('keydown', event => {
                if (event.target.matches('input,textarea,select')) return;
                if (event.key === 'Enter' && polygon) { event.preventDefault(); finishPolygon(); }
                if (event.key === 'Delete' && selected && !busy) el('remove').click();
                if (event.key === 'Escape') { polygon = null; selected = null; paint(); }
            });
            window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
        }
        if (editor.hidden) {
            const title = document.querySelector('.title span'); if (title) { previousTitle = title.innerHTML; title.innerHTML = '<i class="fa fa-pencil-square-o" aria-hidden="true"></i> Annotate PDF'; }
            previousTab = document.querySelector('.tab-btn.active'); previousTab?.classList.remove('active');
            document.getElementById('addTextTab')?.classList.add('active');
            const siblings = [...(document.querySelector('.app-layout')?.children || [])].filter(node => node !== editor);
            document.querySelectorAll('.split-controls, #mobileMenuToggle').forEach(node => siblings.push(node));
            hiddenLayout = siblings.map(node => [node, node.style.display, node.style.getPropertyPriority('display')]); siblings.forEach(node => { node.style.setProperty('display', 'none', 'important'); });
            document.body.classList.add('pte-editing');
            editor.hidden = false;
            opening = true; el('loadingText').textContent = 'Loading Add Text mode…';
            openingTimer = setTimeout(() => {
                opening = false; controls();
                if (!editor.hidden && typeof window.showToast === 'function') window.showToast('Add Text Mode Activated!', 'success');
            }, 350);
            editor.querySelector('.pte-tools').scrollTop = 0; fitPage();
        }
        controls();
    };
    function fitPage() {
        if (!editor || editor.hidden) return;
        editor.style.height = `${Math.max(320, window.innerHeight - editor.getBoundingClientRect().top - 4)}px`;
        if (!viewport) return;
        const view = editor.querySelector('.pte-view');
        const spacing = getComputedStyle(view);
        const availableWidth = view.clientWidth - parseFloat(spacing.paddingLeft) - parseFloat(spacing.paddingRight);
        const availableHeight = view.clientHeight - parseFloat(spacing.paddingTop) - parseFloat(spacing.paddingBottom);
        const scale = zoom === 'fit' ? Math.min(availableWidth / viewport.width, availableHeight / viewport.height)
            : zoom === 'width' ? availableWidth / viewport.width : Number(zoom) / 100;
        el('sheet').style.width = `${viewport.width * Math.max(.1, scale)}px`;
    }
    async function buildThumbnails() {
        const token = ++thumbnailsToken; el('thumbnails').replaceChildren();
        try {
            for (let number = 1; number <= documentPdf.numPages; number++) {
                if (token !== thumbnailsToken) return;
                const page = await documentPdf.getPage(number), v = page.getViewport({ scale: 1 });
                const canvas = document.createElement('canvas'), small = page.getViewport({ scale: 110 / v.width });
                canvas.width = Math.ceil(small.width); canvas.height = Math.ceil(small.height);
                await page.render({ canvasContext: canvas.getContext('2d'), viewport: small }).promise;
                if (token !== thumbnailsToken) return;
                const button = document.createElement('button'); button.className = 'pte-thumb'; button.dataset.page = number;
                button.setAttribute('aria-label', `Go to page ${number}`); button.append(canvas, document.createTextNode(`Page ${number}`));
                button.onclick = async () => { if (busy) return; finishPolygon(); pageNumber = number; try { await render(); } catch (e) { message(e.message); } };
                button.classList.toggle('active', pageNumber === number); el('thumbnails').append(button);
            }
        } catch (e) { if (token === thumbnailsToken) message(`Page thumbnails unavailable: ${e.message}`); }
    }
    function finishPolygon() {
        if (!polygon) return;
        if (polygon.points.length < 3) items = items.filter(i => i !== polygon);
        else {
            const minX = Math.min(...polygon.points.map(p => p.x)), minY = Math.min(...polygon.points.map(p => p.y));
            polygon.width = Math.max(...polygon.points.map(p => p.x)) - minX;
            polygon.height = Math.max(...polygon.points.map(p => p.y)) - minY;
            polygon.x += minX; polygon.y += minY; polygon.points.forEach(p => { p.x -= minX; p.y -= minY; });
        }
        polygon = null; paint();
    }
    function contextControls() {
        if (!el('opacity')) return;
        const kind = selected?.kind || el('tool').value;
        const noSelection = kind === 'select' && !selected;
        const text = ['text', 'signature', 'stamp', 'link'].includes(kind);
        const drawingTool = ['draw', 'line', 'arrow', 'box', 'circle', 'polygon'].includes(kind);
        const visible = {
            text: text || kind === 'note', font: text, size: text, bold: text, italic: text,
            url: kind === 'link', imageWidth: kind === 'image', image: kind === 'image',
            stroke: drawingTool || kind === 'stamp', dash: drawingTool, fill: text || ['box', 'circle', 'polygon'].includes(kind), fillEnabled: text || ['box', 'circle', 'polygon'].includes(kind),
            align: text, valign: text, boxWidth: text, boxHeight: text, blend: kind === 'highlight', noteIcon: kind === 'note',
            opacity: !noSelection && !['pan', 'erase'].includes(kind), color: !noSelection && kind !== 'image' && !['pan', 'erase'].includes(kind), rotation: !noSelection && !['pan', 'erase'].includes(kind),
            add: text || kind === 'note', signature: kind === 'signature', stampPreset: kind === 'stamp', finish: kind === 'polygon'
        };
        for (const [key, show] of Object.entries(visible)) { const node = el(key); if (node) (node.closest('label') || node).hidden = !show; }
        el('remove').hidden = !selected;
        el('add').textContent = kind === 'note' ? 'Add note' : kind === 'link' ? 'Add link' : kind === 'stamp' ? 'Place stamp' : 'Add text box';
        if (el('moreOptions')) {
            el('moreOptions').hidden = !visible.rotation && !text;
            const extras = editor.querySelector('.pte-extra-options');
            extras.hidden = true; el('moreOptions').setAttribute('aria-expanded', 'false');
        }
        editor.querySelector('.pte-context-toolbar')?.scrollTo(0, 0);
        editor.querySelectorAll('[data-tool-button]').forEach(b => { const active = b.dataset.toolButton === el('tool').value; b.classList.toggle('active', active); b.setAttribute('aria-pressed', active); });
        el('contextTitle').textContent = selected ? 'Selected ' + kind : kind === 'select' ? 'Select an annotation' : kind.charAt(0).toUpperCase() + kind.slice(1) + ' options';
        el('hint').textContent = kind === 'erase' ? 'Click an annotation to remove it. Original PDF content is not erased.' : kind === 'polygon' ? 'Click corners, then double-click or press Finish polygon.' : ['draw', 'line', 'arrow', 'box', 'circle', 'highlight'].includes(kind) ? 'Drag on the page. Stroke width and color apply to the new mark.' : kind === 'select' ? 'Drag to move. Drag the lower-right handle to resize. Double-click text to edit.' : 'Set the options, then click the page to place. Use Select to move or resize.';
        fitPage();
    }
    function enhanceWorkspace() {
        const tools = el('tool');
        for (const [key, label] of [['pan', 'Hand / pan'], ['erase', 'Erase annotation'], ['arrow', 'Arrow'], ['box', 'Rectangle'], ['circle', 'Ellipse'], ['polygon', 'Polygon'], ['stamp', 'Stamp']]) tools.add(new Option(label, key));
        const ribbon = document.createElement('div'); ribbon.className = 'pte-ribbon';
        editor.querySelector('.pte-header').after(ribbon);
        ribbon.append(tools.closest('label'));
        for (const [key, label, icon] of [['select','Select','mouse-pointer'],['text','Text','font'],['signature','Sign','pencil'],['draw','Draw','paint-brush'],['highlight','Highlight','pencil-square'],['box','Shapes','square-o'],['image','Image','picture-o'],['stamp','Stamp','check-square-o'],['link','Link','link'],['note','Note','comment-o'],['erase','Erase','eraser'],['pan','Pan','hand-paper-o']]) {
            const button = document.createElement('button'); button.dataset.toolButton = key; button.innerHTML = `<i class="fa fa-${icon}" aria-hidden="true"></i><span>${label}</span>`;
            button.setAttribute('data-needs-pdf', ''); button.onclick = () => { if (busy) return; tools.value = key; tools.onchange(); if (key === 'signature') openSignature(); if (key === 'image') el('imageFile').click(); };
            ribbon.append(button);
        }
        const sidebar = editor.querySelector('.pte-tools');
        const heading = document.createElement('h3'); heading.dataset.text = 'contextTitle'; sidebar.prepend(heading);
        function field(key, label, html) { const node = document.createElement('label'); node.innerHTML = label + html; sidebar.insertBefore(node, el('remove')); return el(key); }
        field('opacity', 'Opacity (%)', '<input data-text="opacity" data-needs-pdf type="range" min="0" max="100" value="100">');
        field('stroke', 'Stroke width (pt)', '<input data-text="stroke" data-needs-pdf type="number" min="1" max="40" value="2">');
        field('dash', 'Line style', '<select data-text="dash" data-needs-pdf><option value="solid">Solid</option><option value="dots">Narrow dots</option><option value="wideDots">Wide dots</option><option value="dashed">Narrow dashes</option><option value="wideDashes">Wide dashes</option></select>');
        field('fillEnabled', 'Background / fill', '<input data-text="fillEnabled" data-needs-pdf type="checkbox">');
        field('fill', 'Fill color', '<input data-text="fill" data-needs-pdf type="color" value="#ffffff">');
        field('align', 'Horizontal alignment', '<select data-text="align" data-needs-pdf><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select>');
        field('valign', 'Vertical alignment', '<select data-text="valign" data-needs-pdf><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select>');
        field('boxWidth', 'Text box width (pt)', '<input data-text="boxWidth" data-needs-pdf type="number" min="12" max="2000" value="180">');
        field('boxHeight', 'Text box height (pt)', '<input data-text="boxHeight" data-needs-pdf type="number" min="12" max="2000" value="60">');
        field('rotation', 'Rotation (degrees)', '<input data-text="rotation" data-needs-pdf type="number" min="-180" max="180" step="15" value="0">');
        field('blend', 'Highlight blend', '<select data-text="blend" data-needs-pdf>' + ['multiply', 'source-over', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion'].map(v => `<option value="${v}">${v === 'source-over' ? 'Normal' : v}</option>`).join('') + '</select>');
        field('noteIcon', 'Note icon', '<select data-text="noteIcon" data-needs-pdf>' + ['Comment','Note','Key','Help','Insert','Check','Star'].map(v => `<option>${v}</option>`).join('') + '</select>');
        const preset = field('stampPreset', 'Stamp design', '<select data-text="stampPreset" data-needs-pdf>' + ['APPROVED','NOT APPROVED','DRAFT','FINAL','COMPLETED','CONFIDENTIAL','CUSTOM'].map(v => `<option>${v}</option>`).join('') + '</select>');
        preset.onchange = () => { if (preset.value !== 'CUSTOM') el('text').value = preset.value; el('bold').checked = true; el('color').value = ['APPROVED','FINAL','COMPLETED'].includes(preset.value) ? '#16803c' : '#b42318'; el('text').oninput(); };
        for (const [key, label, handler] of [['signature','Create signature',openSignature], ['finish','Finish polygon',finishPolygon]]) { const b = document.createElement('button'); b.dataset.text = key; b.textContent = label; b.setAttribute('data-needs-pdf',''); b.onclick = handler; sidebar.insertBefore(b, el('remove')); }
        el('font').replaceChildren(...['Arial','Calibri','Consolas','Courier New','Georgia','Impact','Tahoma','Times New Roman','Verdana','cursive'].map(name => new Option(name, name)));
        el('size').min = 4; el('size').max = 200;
        const list = document.createElement('datalist'); list.id = 'pteFontSizes'; for (const size of [4,6,8,10,12,14,18,24,36,48,64,72,96,144,192,200]) list.append(new Option(size)); editor.append(list); el('size').setAttribute('list', list.id);
        const thumbs = document.createElement('aside'); thumbs.className = 'pte-pages'; thumbs.innerHTML = '<h3>Pages</h3><div data-text="thumbnails"></div>'; editor.querySelector('.pte-body').prepend(thumbs);
        editor.querySelector('.pte-body').append(sidebar);
        const empty = document.createElement('div'); empty.dataset.text = 'empty'; empty.className = 'pte-empty'; empty.innerHTML = '<i class="fa fa-file-pdf-o"></i><h3>Open a PDF to start editing</h3><p>Add text, signatures, drawings and comments.</p><button class="btn btn-primary">Choose PDF</button>'; empty.querySelector('button').onclick = () => el('file').click(); editor.querySelector('.pte-view').prepend(empty);
        const jump = document.createElement('input'); jump.dataset.text = 'jump'; jump.type = 'number'; jump.min = 1; jump.value = 1; jump.setAttribute('aria-label','Go to page'); jump.setAttribute('data-needs-pdf',''); jump.style.width = '65px';
        jump.onchange = async () => { if (busy || !documentPdf) return; pageNumber = Math.min(documentPdf.numPages, Math.max(1, Number(jump.value) || 1)); try { await render(); } catch(e) { message(e.message); } }; el('page').after(jump);
        const css = document.createElement('style'); css.textContent = `
        .pdf-text-editor{min-height:450px;border-radius:8px;box-shadow:var(--shadow-sm)}.pdf-text-editor [hidden]{display:none!important}
        .pte-header{padding:10px 16px;flex-shrink:0}.pte-ribbon{display:flex;align-items:center;gap:5px;padding:8px 14px;border-bottom:1px solid var(--border-color);overflow-x:auto;flex-shrink:0}
        .pte-ribbon>label{font-size:0}.pte-ribbon select{font-size:12px;max-width:115px;background:var(--bg-primary);color:var(--text-primary);border:1px solid var(--border-color);padding:8px;border-radius:6px}
        .pte-ribbon button{display:flex;align-items:center;gap:6px;white-space:nowrap;padding:8px 10px!important;font-size:12px!important}.pte-ribbon button.active{background:var(--accent-light)!important;color:var(--accent-color)!important;border-color:var(--accent-color)!important}
        .pte-pages{width:145px;flex-shrink:0;overflow:auto;padding:12px;background:var(--bg-secondary);border-right:1px solid var(--border-color)}.pte-pages h3,.pte-tools h3{font-size:13px;margin:0 0 12px}
        .pte-thumb{display:flex;flex-direction:column;align-items:center;gap:6px;width:100%;padding:8px;margin-bottom:10px;background:var(--bg-primary);border:1px solid var(--border-color);border-radius:6px;color:var(--text-secondary);font-size:11px;cursor:pointer}.pte-thumb.active{border-color:var(--accent-color);background:var(--accent-light)}.pte-thumb canvas{max-width:100%;height:auto}
        .pte-tools{width:220px;padding:14px;gap:10px;border-left:1px solid var(--border-color);border-right:0;background:var(--bg-secondary)}.pte-tools input[type=color]{width:100%;height:30px;border:1px solid var(--border-color);border-radius:5px}.pte-tools p:last-child{display:none}
        .pte-nav{padding:8px 12px;gap:8px;flex-shrink:0}.pte-nav button{padding:6px 10px!important;font-size:12px!important}.pte-nav label{display:flex;align-items:center;gap:6px;margin-left:auto;font-size:12px}.pte-nav select{width:auto;padding:5px}.pte-nav input{background:var(--bg-primary);color:var(--text-primary);border:1px solid var(--border-color);padding:5px;border-radius:4px}
        .pte-view{min-height:0;position:relative}.pte-status{padding:7px 14px;min-height:28px;font-size:12px;flex-shrink:0}.pte-empty{height:100%;min-height:200px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;color:var(--text-secondary)}.pte-empty>i{font-size:42px;color:var(--accent-color)}
        @media(max-width:900px){.pte-pages{width:100px}.pte-tools{width:185px}.pte-ribbon{gap:3px}}
        @media(max-width:700px){.pte-body{flex-direction:row;flex-wrap:wrap}.pte-pages{display:none}.pte-workspace{width:100%;height:65%;flex-basis:100%}.pte-tools{width:100%;height:35%;max-height:none;display:flex;flex-direction:row;flex-wrap:wrap;align-content:start;padding:10px}.pte-tools h3{width:100%}.pte-tools label{min-width:100px;max-width:180px}.pte-tools p{width:100%}.pte-header h2{font-size:14px}.pte-header{gap:5px}.pte-header button{padding:6px!important;font-size:11px!important}.pte-nav label{margin-left:0}.pte-ribbon{padding:6px}.pte-status{max-height:40px;overflow:auto}}
        `; document.head.append(css);
        alignSharedModuleUI();
        integrateContextToolbar();
        window.addEventListener('resize', fitPage); contextControls();
    }
    function integrateContextToolbar() {
        const actions = document.createElement('div'); actions.className = 'pte-document-actions';
        for (const key of ['open', 'save', 'close']) actions.append(el(key));
        editor.querySelector('.pte-ribbon').append(actions);
        editor.querySelector('.pte-header').hidden = true;
        el('empty').innerHTML = '<i class="fa fa-pencil-square-o" aria-hidden="true"></i><p>Upload a PDF to start annotating</p>';
        const toolbar = editor.querySelector('.pte-tools');
        toolbar.classList.remove('stamp-controls-panel'); toolbar.classList.add('pte-context-toolbar');
        toolbar.setAttribute('aria-label', 'Selected tool settings');
        toolbar.querySelector('.stamp-section')?.remove(); // File upload is already available in the header.
        editor.querySelector('.pte-ribbon').after(toolbar);
        const more = document.createElement('button'); more.dataset.text = 'moreOptions'; more.type = 'button'; more.className = 'btn btn-secondary'; more.textContent = 'More options'; more.setAttribute('aria-expanded', 'false');
        const extras = document.createElement('div'); extras.className = 'pte-extra-options'; extras.hidden = true;
        for (const key of ['boxWidth', 'boxHeight', 'rotation']) extras.append(el(key).closest('label'));
        const dismiss = document.createElement('button'); dismiss.className = 'btn btn-secondary'; dismiss.textContent = 'Done';
        const toggle = open => { extras.hidden = !open; more.setAttribute('aria-expanded', String(open)); };
        dismiss.onclick = () => toggle(false); extras.append(dismiss);
        more.onclick = () => toggle(extras.hidden); toolbar.append(more); editor.append(extras);
        editor.addEventListener('keydown', event => { if (event.key === 'Escape') toggle(false); });
        const pages = editor.querySelector('.pte-pages');
        const pageActions = document.createElement('div'); pageActions.className = 'pte-page-actions';
        pageActions.innerHTML = '<label>Add pages<select data-text="addPages" data-needs-pdf><option value="">Choose…</option><option value="blank">Blank page</option><option value="file">From PDF file</option></select></label><input data-text="appendFile" type="file" accept=".pdf,application/pdf" hidden>';
        pages.prepend(pageActions);
        el('addPages').onchange = () => { const value = el('addPages').value; el('addPages').value = ''; if (value === 'blank') insertPages(); else if (value === 'file') el('appendFile').click(); };
        el('appendFile').onchange = event => { const file = event.target.files[0]; event.target.value = ''; if (file) insertPages(file); };
        const css = document.createElement('style'); css.textContent = `
        .pdf-text-editor .pte-context-toolbar{display:flex;flex-direction:row;flex-wrap:nowrap;align-items:center;align-content:center;gap:14px;flex:0 0 auto;width:100%;max-width:none;height:auto;max-height:100px;min-height:62px;padding:8px 14px;overflow-x:auto;overflow-y:hidden;background:var(--bg-secondary);border:1px solid var(--border-color);border-top:0;border-radius:0 0 8px 8px;margin-bottom:12px;box-shadow:none}
        .pdf-text-editor .pte-context-toolbar>label{flex:0 0 auto;min-width:0;max-width:none;width:auto;display:flex;flex-direction:column;gap:3px;font-size:10px;white-space:nowrap;margin:0}
        .pdf-text-editor .pte-context-toolbar input[type=number]{width:68px}.pdf-text-editor .pte-context-toolbar input[type=url]{width:190px}.pdf-text-editor .pte-context-toolbar input[type=range]{width:82px}.pdf-text-editor .pte-context-toolbar input[type=color]{width:34px;height:30px;padding:2px}.pdf-text-editor .pte-context-toolbar select{width:auto;max-width:150px;height:30px;padding:4px 8px}
        .pdf-text-editor .pte-context-toolbar textarea{width:190px;height:36px;min-height:36px;resize:vertical;padding:5px 8px;font-size:12px}.pdf-text-editor .pte-context-toolbar button{flex:0 0 auto;white-space:nowrap;font-size:12px;padding:7px 10px}
        .pdf-text-editor .pte-context-toolbar h3,.pdf-text-editor .pte-context-toolbar p{display:none}.pdf-text-editor .pte-context-toolbar .pte-check{flex-direction:row;align-items:center;font-size:12px}
        .pte-extra-options{position:absolute;top:150px;right:24px;z-index:50;padding:16px;display:grid;gap:12px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;box-shadow:var(--shadow-md);width:230px}.pte-extra-options label{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-secondary)}.pte-extra-options input{width:100%;padding:7px;border:1px solid var(--border-color);border-radius:5px;background:var(--bg-primary);color:var(--text-primary)}
        .pdf-text-editor .pte-ribbon{margin-bottom:0;border-radius:0}.pdf-text-editor .pte-body{gap:12px;flex-wrap:nowrap;flex-direction:row}.pdf-text-editor .pte-pages{display:block;order:0;width:150px;border-radius:8px}.pdf-text-editor .pte-workspace{order:1;flex:1; height:auto;width:auto}
        .pte-page-actions{margin-bottom:14px}.pte-page-actions label{display:flex;flex-direction:column;gap:6px;font-size:12px;font-weight:600}.pte-page-actions select{width:100%;padding:7px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary);color:var(--text-primary)}
        .pdf-text-editor .pte-ribbon>button,.pdf-text-editor .pte-ribbon>label{flex-shrink:0}
        html body.pte-editing .app-layout{padding-top:0;margin-top:0}
        html body.pte-editing .pdf-text-editor{padding-top:12px;margin-top:0}.pdf-text-editor .pte-ribbon{padding-top:8px;border-top:1px solid var(--border-color);border-top-left-radius:8px;border-top-right-radius:8px}
        .pdf-text-editor .pte-body{gap:18px}.pdf-text-editor .pte-body>.pte-pages{width:320px}.pdf-text-editor .pte-view>.pte-empty{gap:24px;min-height:0}.pdf-text-editor .pte-empty>i{color:inherit;font-size:44px}.pdf-text-editor .pte-sheet{flex-shrink:0;height:fit-content}
        @media(max-width:768px){.pdf-text-editor .pte-body>.pte-pages{flex:0 0 110px;max-width:110px;width:110px;padding:10px}.pdf-text-editor .pte-body{gap:10px}}
        html body.pte-editing #mergeControls,html body.pte-editing #splitControls,html body.pte-editing #compressControls,html body.pte-editing #deleteControls{display:none!important}
        .pdf-text-editor{min-height:320px;padding-bottom:0}.pdf-text-editor .pte-ribbon{border-radius:8px 8px 0 0;flex-wrap:wrap;overflow:visible;row-gap:6px}.pte-document-actions{display:flex;gap:8px;margin-left:auto;flex-shrink:0}.pte-document-actions button{white-space:nowrap}.pdf-text-editor .pte-status{padding:4px 10px;min-height:22px}.pdf-text-editor .pte-nav{padding:6px 10px}.pdf-text-editor .pte-body{min-height:0}
        @media(max-width:1100px){.pdf-text-editor .pte-ribbon{flex-wrap:nowrap;overflow-x:auto}.pte-document-actions{margin-left:8px}.pdf-text-editor{min-height:320px}}
        .pte-signature [hidden]{display:none!important}
        .pte-signature .stamp-upload-area{width:100%;display:flex;flex-direction:column;align-items:center;gap:10px;margin:12px 0;padding:24px;color:var(--text-secondary);background:var(--bg-primary);font:inherit;cursor:pointer}
        .pte-signature .stamp-upload-area strong{max-width:100%;overflow-wrap:anywhere;color:var(--text-primary);font-size:14px}
        .pte-signature .stamp-upload-area span{font-size:12px}
        .pte-signature .pte-upload-options{display:flex;align-items:center;gap:20px;flex-wrap:wrap}
        .pte-signature .pte-upload-options label:first-child{display:grid;grid-template-columns:1fr auto;flex:1;min-width:200px}
        .pte-signature .pte-upload-options input[type=range]{grid-column:1/-1;width:100%;accent-color:var(--accent-color,#1976d2)}
        .pte-signature canvas{border-radius:6px}
        .pdf-text-editor .pte-context-toolbar{flex-wrap:wrap;align-content:flex-start;max-height:160px;overflow-x:hidden;overflow-y:auto;row-gap:8px}
        .pdf-text-editor .pte-context-toolbar>label{max-width:100%}
        .pdf-text-editor .pte-context-toolbar button,.pdf-text-editor .pte-ribbon button{min-height:32px}
        .pte-signature input:not([type=checkbox]):not([type=color]):not([type=range]),.pte-signature select{padding:7px 10px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary);color:var(--text-primary);font:inherit;max-width:100%}.pte-signature label{font-size:12px;display:inline-flex;align-items:center;gap:6px;margin:4px 0}.pte-signature [data-sign=typed]{display:flex;flex-wrap:wrap;gap:12px}.pte-signature input[type=color]{height:32px;width:40px;padding:2px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary)}.pte-signature::backdrop{background:rgba(0,0,0,.5)}
        @media(max-width:700px){.pdf-text-editor .pte-context-toolbar{min-height:60px;margin-bottom:8px;padding:6px 10px;gap:10px}.pdf-text-editor .pte-pages{width:92px;padding:8px}.pdf-text-editor .pte-workspace{height:100%;flex-basis:0;min-width:0}.pdf-text-editor .pte-body{gap:8px}.pte-page-actions select{font-size:11px;padding:5px}.pdf-text-editor .pte-thumb{padding:4px}.pdf-text-editor .pte-nav{gap:5px}.pdf-text-editor .pte-view{padding:10px}}
        `; document.head.append(css);
    }
    async function insertPages(file) {
        if (!documentPdf || busy) return;
        finishPolygon(); busy = true; el('loadingText').textContent = 'Adding pages…'; controls(); await nextPaint();
        try {
            if (!window.PDFLib) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = window.PDF_LIB_SRC; script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error('Unable to load PDF library.')); }; document.head.append(script); });
            const pdf = await PDFLib.PDFDocument.load(source), at = pageNumber;
            let count = 1;
            if (file) {
                const incoming = await PDFLib.PDFDocument.load(await file.arrayBuffer());
                const copied = await pdf.copyPages(incoming, incoming.getPageIndices()); count = copied.length;
                copied.forEach((page, i) => pdf.insertPage(at + i, page));
            } else {
                const current = pdf.getPage(at - 1); const blank = pdf.insertPage(at, [current.getWidth(), current.getHeight()]); blank.setRotation(current.getRotation());
            }
            const bytes = await pdf.save(); const parsed = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
            remember(); items.forEach(item => { if (item.page > at) item.page += count; });
            thumbnailsToken++; await documentPdf.destroy(); documentPdf = parsed; source = bytes; pageNumber = at + 1;
            await render(); buildThumbnails(); message(`Added ${count} page${count === 1 ? '' : 's'} after page ${at}. Undo restores the previous document.`);
        } catch (error) { message(`Could not add pages: ${error.message}`); }
        finally { busy = false; controls(); }
    }
    function alignSharedModuleUI() {
        const body = editor.querySelector('.pte-body'), sidebar = editor.querySelector('.pte-tools'), workspace = editor.querySelector('.pte-workspace');
        sidebar.classList.add('stamp-controls-panel'); workspace.classList.add('stamp-preview-panel');
        body.prepend(sidebar);
        editor.querySelectorAll('.pte-tools label').forEach(label => label.classList.add('stamp-section'));
        editor.querySelectorAll('.pte-tools input:not([type=checkbox]):not([type=color]):not([type=range]),.pte-tools select,.pte-tools textarea').forEach(input => input.classList.add('stamp-input'));
        el('contextTitle').classList.add('stamp-section-title');
        editor.querySelector('.pte-pages h3').classList.add('stamp-section-title');
        const upload = document.createElement('div'); upload.className = 'stamp-section';
        upload.innerHTML = '<div class="stamp-section-title"><i class="fa fa-file-pdf-o"></i> PDF File</div><button class="stamp-upload-area" type="button"><i class="fa fa-cloud-upload" style="font-size:28px;display:block;margin-bottom:6px"></i>Click or drag a PDF here</button>';
        upload.querySelector('button').onclick = () => { if (!busy) el('file').click(); }; sidebar.prepend(upload);
        const drop = upload.querySelector('button');
        drop.ondragover = event => { event.preventDefault(); event.stopPropagation(); drop.classList.add('drag-over'); };
        drop.ondragleave = () => drop.classList.remove('drag-over');
        drop.ondrop = event => { event.preventDefault(); event.stopPropagation(); drop.classList.remove('drag-over'); load(event.dataTransfer.files[0]); };
        const overlay = document.createElement('div'); overlay.className = 'mode-loading-overlay'; overlay.dataset.text = 'loading';
        overlay.setAttribute('role','status'); overlay.setAttribute('aria-live','polite');
        overlay.innerHTML = '<div class="mode-loading-spinner" aria-hidden="true"></div><div class="mode-loading-text" data-text="loadingText">Loading Add Text mode…</div>';
        editor.append(overlay);
        const style = document.createElement('style'); style.textContent = `
        .pdf-text-editor{position:relative;background:transparent;border:0;box-shadow:none;border-radius:0;padding:0 16px 12px}
        .pte-header{background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:10px 10px 0 0}
        .pte-ribbon{background:var(--bg-secondary);border:1px solid var(--border-color);border-top:0;border-radius:0 0 10px 10px;margin-bottom:14px}
        .pte-body{gap:18px}.pte-tools.stamp-controls-panel{order:0;flex:0 0 320px;max-width:320px;width:320px;padding:16px;gap:14px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-secondary)}
        .pte-workspace.stamp-preview-panel{order:2}.pte-pages{order:1;width:125px;border:1px solid var(--border-color);border-radius:10px;box-shadow:var(--shadow-sm)}
        .pte-tools .stamp-section{font-size:12px;color:var(--text-secondary)}.pte-tools .stamp-input{font-size:13px;padding:6px 10px}
        .pte-tools .stamp-upload-area{width:100%;white-space:normal;background:var(--bg-primary);color:var(--text-secondary);display:block}
        .pte-tools .stamp-upload-area:hover,.pte-tools .stamp-upload-area.drag-over{background:var(--accent-light);border-color:var(--accent-color)}
        .pte-status{border:0;color:var(--text-secondary)}.pte-view{background:var(--bg-primary)}
        .pte-sheet{animation:ptePageIn .2s ease-out}.pte-thumb,.pte-ribbon button{transition:background .2s,border-color .2s,color .2s}
        @keyframes ptePageIn{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
        @media(max-width:1100px){.pte-pages{display:none}.pte-tools.stamp-controls-panel{flex-basis:280px;max-width:280px;width:280px}}
        @media(max-width:700px){.pdf-text-editor{padding:0 8px 8px}.pte-body{gap:8px}.pte-workspace.stamp-preview-panel{order:0;height:60%;flex:1 1 100%}.pte-tools.stamp-controls-panel{order:1;flex:1 1 100%;width:100%;max-width:100%;height:38%;padding:12px}.pte-ribbon{margin-bottom:8px}.pte-tools>.stamp-section:first-child{width:100%}}
        @media(prefers-reduced-motion:reduce){.pdf-text-editor *{animation:none!important;transition:none!important}}
        `; document.head.append(style);
    }
    function openSignature() {
        if (!documentPdf || busy) return;
        const dialog = document.createElement('dialog'); dialog.className = 'pte-signature';
        dialog.style.cssText = 'position:fixed;inset:0;margin:auto;width:min(640px,94vw);max-height:90vh;overflow:auto;padding:24px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-secondary);color:var(--text-primary)';
        dialog.innerHTML = `<h3>Create signature</h3><p style="margin:8px 0 16px;color:var(--text-secondary)">Type, draw, or upload a signature, then place it on your PDF.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px"><label>Method <select data-sign="method"><option value="type">Type</option><option value="draw">Draw</option><option value="upload">Upload</option></select></label><label>Color <input data-sign="color" type="color" value="#172033"></label><label>Thickness <input data-sign="width" type="number" min="1" max="20" value="3" style="width:50px"></label></div>
        <div data-sign="typed"><label>Full name <input data-sign="name" placeholder="Your name"></label><label> Style <select data-sign="font"><option>cursive</option><option>Georgia</option><option>Times New Roman</option><option>Arial</option></select></label></div>
        <div data-sign="uploaded" hidden>
          <input data-sign="file" type="file" accept="image/png,image/jpeg" hidden>
          <button type="button" data-sign="uploadArea" class="stamp-upload-area"><i class="fas fa-cloud-upload-alt" aria-hidden="true"></i><strong data-sign="uploadLabel">Click or drop a signature image</strong><span>PNG or JPG · Choose an image from your device</span></button>
          <div class="pte-upload-options"><label>Remove light background <output data-sign="cleanupValue">0%</output><input data-sign="cleanup" type="range" min="0" max="100" value="0"></label><label><input data-sign="recolor" type="checkbox"> Use selected color</label></div>
        </div>
        <canvas data-sign="canvas" width="1000" height="300" style="display:block;width:100%;background:white;border:1px solid var(--border-color);margin:16px 0;touch-action:none"></canvas>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button data-sign="clear" class="btn btn-secondary">Clear</button><label><input data-sign="save" type="checkbox"> Save on this browser</label><button data-sign="reuse" class="btn btn-secondary">Use saved</button><button data-sign="forget" class="btn btn-secondary">Forget saved</button></div>
        <p data-sign="status" role="status" style="font-size:12px;margin:10px 0"></p><div style="display:flex;justify-content:flex-end;gap:10px"><button data-sign="cancel" class="btn btn-secondary">Cancel</button><button data-sign="place" class="btn btn-primary">Place signature</button></div>`;
        document.body.append(dialog); dialog.showModal();
        const s = key => dialog.querySelector(`[data-sign="${key}"]`), canvas = s('canvas'), ctx = canvas.getContext('2d');
        let strokes = [], current = null, uploaded = null, uploadToken = 0;
        const redraw = () => {
            s('cleanupValue').textContent = `${s('cleanup').value}%`;
            s('cleanup').disabled = s('recolor').disabled = !uploaded;
            ctx.clearRect(0, 0, 1000, 300); ctx.fillStyle = s('color').value; ctx.strokeStyle = s('color').value;
            if (s('method').value === 'type') { ctx.font = `italic 80px "${s('font').value}"`; const width = ctx.measureText(s('name').value).width; ctx.save(); ctx.scale(Math.min(1, 940 / Math.max(1, width)), 1); ctx.fillText(s('name').value, 20, 170); ctx.restore(); }
            else if (s('method').value === 'draw') { ctx.lineWidth = Math.max(1, Number(s('width').value)) * 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; strokes.forEach(points => { ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y)); ctx.stroke(); }); }
            else if (uploaded) {
                const scale = Math.min(960 / uploaded.width, 260 / uploaded.height); ctx.drawImage(uploaded, (1000 - uploaded.width * scale) / 2, (300 - uploaded.height * scale) / 2, uploaded.width * scale, uploaded.height * scale);
                const data = ctx.getImageData(0,0,1000,300), threshold = 255 - Number(s('cleanup').value) * 1.8;
                const rgb = s('color').value.match(/[a-f0-9]{2}/gi).map(v => parseInt(v,16));
                for (let i=0;i<data.data.length;i+=4) { if (Number(s('cleanup').value) && Math.min(data.data[i], data.data[i+1],data.data[i+2]) >= threshold) data.data[i+3]=0; else if (s('recolor').checked) { data.data[i]=rgb[0];data.data[i+1]=rgb[1];data.data[i+2]=rgb[2]; } }
                ctx.putImageData(data,0,0);
            }
        };
        s('method').onchange = () => { s('typed').hidden = s('method').value !== 'type'; s('uploaded').hidden = s('method').value !== 'upload'; s('width').closest('label').hidden = s('method').value !== 'draw'; redraw(); };
        s('method').onchange();
        for (const key of ['name','font','color','width','cleanup','recolor']) s(key).oninput = redraw;
        const point = e => { const r=canvas.getBoundingClientRect(); return {x:(e.clientX-r.left)*1000/r.width,y:(e.clientY-r.top)*300/r.height}; };
        canvas.onpointerdown = e => { if(s('method').value!=='draw')return; current=[point(e)];strokes.push(current);canvas.setPointerCapture(e.pointerId); };
        canvas.onpointermove = e => { if(current){current.push(point(e));redraw();} }; canvas.onpointerup=canvas.onpointercancel=()=>{current=null;};
        async function uploadSignature(file) {
            if (!file) return;
            if (!['image/png', 'image/jpeg'].includes(file.type)) { s('status').textContent = 'Choose a PNG or JPG signature image.'; return; }
            const token = ++uploadToken, url = URL.createObjectURL(file);
            s('place').disabled = true; s('status').textContent = 'Loading signature image…';
            try {
                const image = new Image(); image.src = url; await image.decode();
                if (token !== uploadToken || !dialog.isConnected) return;
                uploaded = image; s('uploadLabel').textContent = file.name;
                s('status').textContent = 'Image ready. Adjust the background cleanup, then place your signature.'; redraw();
            } catch { if (token === uploadToken) s('status').textContent = 'Unable to read image. Choose another PNG or JPG.'; }
            finally { URL.revokeObjectURL(url); if (token === uploadToken) s('place').disabled = false; s('file').value = ''; }
        }
        s('file').onchange = () => uploadSignature(s('file').files[0]);
        s('uploadArea').onclick = () => s('file').click();
        s('uploadArea').ondragover = event => { event.preventDefault(); event.stopPropagation(); s('uploadArea').classList.add('drag-over'); };
        s('uploadArea').ondragleave = () => s('uploadArea').classList.remove('drag-over');
        dialog.ondragover = event => { event.preventDefault(); event.stopPropagation(); };
        dialog.ondrop = event => { event.preventDefault(); event.stopPropagation(); s('uploadArea').classList.remove('drag-over'); if (s('method').value === 'upload') uploadSignature(event.dataTransfer.files[0]); };
        s('clear').onclick = () => { ++uploadToken; strokes=[];uploaded=null;s('name').value='';s('file').value='';s('uploadLabel').textContent='Click or drop a signature image';s('status').textContent='';s('place').disabled=false;redraw(); };
        s('cancel').onclick = () => dialog.close(); dialog.onclose = () => { ++uploadToken; dialog.remove(); };
        s('forget').onclick = () => { try{localStorage.removeItem('soms-pdf-signature');s('status').textContent='Saved signature removed.';}catch{s('status').textContent='Browser storage is unavailable.';} };
        s('reuse').onclick = async () => { try{const data=localStorage.getItem('soms-pdf-signature');if(!data){s('status').textContent='No saved signature.';return;}uploaded=new Image();uploaded.src=data;await uploaded.decode();s('method').value='upload';s('method').onchange();}catch{s('status').textContent='Could not load saved signature.';} };
        s('place').onclick = async () => {
            const data=ctx.getImageData(0,0,1000,300);let minX=1000,minY=300,maxX=-1,maxY=-1;
            for(let y=0;y<300;y++)for(let x=0;x<1000;x++)if(data.data[(y*1000+x)*4+3]){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}
            if(maxX<0){s('status').textContent='Create a signature first.';return;}
            const cropped=document.createElement('canvas');cropped.width=maxX-minX+1;cropped.height=maxY-minY+1;cropped.getContext('2d').drawImage(canvas,minX,minY,cropped.width,cropped.height,0,0,cropped.width,cropped.height);
            const src=cropped.toDataURL();const img=new Image();img.src=src;await img.decode();images.set(src,img);
            remember();const width=Math.min(200,viewport.width/2);const item={...settings(),kind:'image',src,x:40,y:40,width,height:width*img.height/img.width,page:pageNumber,rotation:0,opacity:1};items.push(item);el('tool').value='select';select(item);
            if(s('save').checked){try{localStorage.setItem('soms-pdf-signature',src);}catch{message('Signature inserted, but browser storage is full.');}}
            dialog.close();
        };
    }
    function validUrl(value) { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }
})();
