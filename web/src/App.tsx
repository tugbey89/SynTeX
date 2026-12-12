import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CompileResult, type Diagnostic, type FileEntry } from './api';
import { Editor } from './components/Editor';
import { FileTree } from './components/FileTree';
import { LogPanel } from './components/LogPanel';
import { PdfViewer } from './components/PdfViewer';

const AUTO_COMPILE_DELAY = 1500;

export function App() {
  const [tectonic, setTectonic] = useState<string | null | undefined>(undefined);
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState<string | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [main, setMain] = useState<string | null>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [openContent, setOpenContent] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<CompileResult | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [pdfVersion, setPdfVersion] = useState(0);
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | null>(null);
  const [autoCompile, setAutoCompile] = useState(() => localStorage.getItem('syntex.auto') === '1');
  const [message, setMessage] = useState<string | null>(null);
  const [split, setSplit] = useState(() => Number(localStorage.getItem('syntex.split')) || 50);

  // Düzenlenen metinler burada tutulur; her tuş vuruşunda yeniden çizim olmasın diye state değil.
  const buffers = useRef(new Map<string, string>());
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const autoTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    api.status().then((s) => setTectonic(s.tectonic)).catch(() => setTectonic(null));
    api.projects().then((list) => {
      setProjects(list);
      const last = localStorage.getItem('syntex.project');
      setProject(list.includes(last ?? '') ? last : (list[0] ?? null));
    });
  }, []);

  const compileNow = useCallback(
    async (proj: string, mainFile: string) => {
      setCompiling(true);
      try {
        const r = await api.compile(proj, mainFile);
        setResult(r);
        if (r.pdf) setPdfVersion((v) => v + 1);
      } catch (e) {
        setMessage((e as Error).message);
      } finally {
        setCompiling(false);
      }
    },
    [],
  );

  const openFile = useCallback(
    async (proj: string, f: FileEntry) => {
      if (f.type === 'binary') {
        setMessage(`${f.path} bir metin dosyası değil; görsel önizleme sonraki adımlarda gelecek.`);
        return;
      }
      let text = buffers.current.get(f.path);
      if (text === undefined) {
        text = await api.read(proj, f.path);
        buffers.current.set(f.path, text);
      }
      setOpenContent(text);
      setOpenPath(f.path);
    },
    [],
  );

  // Proje değişince: dosyaları yükle, ana dosyayı aç, derle.
  useEffect(() => {
    if (!project) return;
    localStorage.setItem('syntex.project', project);
    buffers.current.clear();
    setDirty(new Set());
    setResult(null);
    setOpenPath(null);
    setOpenContent(null);
    api.files(project).then(({ files, main }) => {
      setFiles(files);
      setMain(main);
      const first = files.find((f) => f.path === main) ?? files.find((f) => f.type === 'text');
      if (first) openFile(project, first);
      if (main) compileNow(project, main);
    });
  }, [project, openFile, compileNow]);

  const saveAndCompile = useCallback(async () => {
    if (!project || !main) return;
    clearTimeout(autoTimer.current);
    const toSave = [...dirtyRef.current];
    try {
      await Promise.all(toSave.map((p) => api.write(project, p, buffers.current.get(p) ?? '')));
      setDirty((d) => {
        const n = new Set(d);
        toSave.forEach((p) => n.delete(p));
        return n;
      });
    } catch (e) {
      setMessage(`Kaydedilemedi: ${(e as Error).message}`);
      return;
    }
    await compileNow(project, main);
  }, [project, main, compileNow]);

  const onChange = useCallback(
    (text: string) => {
      if (!openPath) return;
      buffers.current.set(openPath, text);
      if (!dirtyRef.current.has(openPath)) setDirty((d) => new Set(d).add(openPath));
      if (autoCompile) {
        clearTimeout(autoTimer.current);
        autoTimer.current = window.setTimeout(saveAndCompile, AUTO_COMPILE_DELAY);
      }
    },
    [openPath, autoCompile, saveAndCompile],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveAndCompile();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveAndCompile]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current.size > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const jumpTo = useCallback(
    async (d: Diagnostic) => {
      if (!project || d.line === null) return;
      const target = d.file ?? main;
      const f = files.find((x) => x.path === target);
      if (f && f.path !== openPath) await openFile(project, f);
      setReveal({ line: d.line, nonce: Date.now() });
    },
    [project, main, files, openPath, openFile],
  );

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = (e.currentTarget as HTMLElement).parentElement!;
    const rect = container.getBoundingClientRect();
    let pct = split;
    const move = (ev: MouseEvent) => {
      pct = Math.min(80, Math.max(20, ((ev.clientX - rect.left) / rect.width) * 100));
      setSplit(pct);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging');
      localStorage.setItem('syntex.split', String(Math.round(pct)));
    };
    document.body.classList.add('dragging');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const fileDiagnostics = result?.diagnostics.filter((d) => d.file === openPath) ?? [];
  const pdfUrl = project && main && pdfVersion > 0 ? api.pdfUrl(project, main, pdfVersion) : null;

  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">
          Syn<b>TeX</b>
        </span>
        <select value={project ?? ''} onChange={(e) => setProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <button className="primary" onClick={saveAndCompile} disabled={compiling || !main}>
          {compiling ? 'Derleniyor…' : 'Kaydet ve derle'} <kbd>Ctrl+S</kbd>
        </button>
        <label className="toggle">
          <input
            type="checkbox"
            checked={autoCompile}
            onChange={(e) => {
              setAutoCompile(e.target.checked);
              localStorage.setItem('syntex.auto', e.target.checked ? '1' : '0');
            }}
          />
          Otomatik derle
        </label>
        <span className="spacer" />
        {tectonic === null && <span className="warn">Tectonic kurulu değil, derleme yapılamaz</span>}
        {tectonic && <span className="muted">{tectonic}</span>}
      </header>

      {message && (
        <div className="banner" onClick={() => setMessage(null)}>
          {message} <span className="muted">(kapatmak için tıkla)</span>
        </div>
      )}

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-title">Dosyalar</div>
          {project && (
            <FileTree
              files={files}
              openPath={openPath}
              main={main}
              dirty={dirty}
              onOpen={(f) => openFile(project, f)}
            />
          )}
        </aside>

        <div className="panes" style={{ gridTemplateColumns: `${split}% 6px 1fr` }}>
          <section className="editor-pane">
            <div className="pane-title">{openPath ?? 'Dosya seçilmedi'}</div>
            <Editor
              docId={project && openPath ? `${project}/${openPath}` : null}
              content={openContent}
              diagnostics={fileDiagnostics}
              reveal={reveal}
              onChange={onChange}
            />
            <LogPanel result={result} compiling={compiling} onJump={jumpTo} />
          </section>
          <div className="divider" onMouseDown={startDrag} />
          <section className="pdf-pane">
            <PdfViewer url={pdfUrl} />
          </section>
        </div>
      </div>
    </div>
  );
}
