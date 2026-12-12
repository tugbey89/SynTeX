import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { asciiFold, parseBib, type BibEntry } from '../../shared/bibtex.ts';
import { api, type AiSource, type CompileResult, type Diagnostic, type FileEntry, type FixEdit } from './api';
import { AiSettingsDialog, AssistDialog, FixDialog } from './components/AiDialogs';
import { ConvertDialog } from './components/ConvertDialog';
import { ConfirmDialog, PromptDialog } from './components/Dialog';
import { DoiDialog } from './components/DoiDialog';
import { Editor, applyLineEditsToText, type EditorHandle, type TextSelection } from './components/Editor';
import { FilePreview } from './components/FilePreview';
import { FileTree } from './components/FileTree';
import { LogPanel } from './components/LogPanel';
import { NewProjectDialog } from './components/NewProjectDialog';
import { PdfViewer, type PdfViewerHandle } from './components/PdfViewer';
import { extractLabels, type CompletionData } from './lib/completions';

const AUTO_COMPILE_DELAY = 1500;
const FIGURE_EXT = /\.(png|jpe?g|gif|svg|pdf|eps)$/i;

/** Yüklenen dosya adını LaTeX'te sorun çıkarmayacak hale getirir: "Şekil 1.PNG" → "sekil-1.png". */
function safeFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  const clean = asciiFold(base)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (clean || 'dosya') + ext;
}

export function App() {
  const [tectonic, setTectonic] = useState<string | null | undefined>(undefined);
  const [templates, setTemplates] = useState<{ id: string; label: string }[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState<string | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [main, setMain] = useState<string | null>(null);
  /** Dosya ağacında seçili dosya (metin ya da görsel). */
  const [selected, setSelected] = useState<string | null>(null);
  /** Editörde gösterilen metin dosyası; görsel seçilince değişmez. */
  // Kimlik (proje/yol) ve içerik birlikte tutulur: proje değişirken ikisi asla uyumsuz olamaz.
  const [editorDoc, setEditorDoc] = useState<{ id: string; path: string; content: string } | null>(null);
  const editorPath = editorDoc?.path ?? null;
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<CompileResult | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [pdfVersion, setPdfVersion] = useState(0);
  const [fileVersion, setFileVersion] = useState(0);
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | null>(null);
  const [autoCompile, setAutoCompile] = useState(() => localStorage.getItem('syntex.auto') === '1');
  const [message, setMessage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const [pendingInsert, setPendingInsert] = useState<{ path: string; text: string } | null>(null);
  const [split, setSplit] = useState(() => Number(localStorage.getItem('syntex.split')) || 50);
  const [aiSource, setAiSource] = useState<AiSource | undefined>(undefined);

  // Düzenlenen metinler burada tutulur; her tuş vuruşunda yeniden çizim olmasın diye state değil.
  const buffers = useRef(new Map<string, string>());
  const bibCache = useRef(new Map<string, { text: string; entries: BibEntry[] }>());
  const editor = useRef<EditorHandle>(null);
  const pdfViewer = useRef<PdfViewerHandle>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const lastTex = useRef<string | null>(null);
  const autoTimer = useRef<number | undefined>(undefined);

  const docId = useCallback((path: string) => `${project}/${path}`, [project]);
  const closeDialog = useCallback(() => setDialog(null), []);
  const markClean = (paths: string[]) =>
    setDirty((d) => {
      const n = new Set(d);
      paths.forEach((p) => n.delete(p));
      return n;
    });

  useEffect(() => {
    api
      .status()
      .then((s) => {
        setTectonic(s.tectonic);
        setTemplates(s.templates);
      })
      .catch(() => setTectonic(null));
    api.projects().then((list) => {
      setProjects(list);
      const last = localStorage.getItem('syntex.project');
      setProject(list.includes(last ?? '') ? last : (list[0] ?? null));
    });
  }, []);

  const compileNow = useCallback(async (proj: string, mainFile: string) => {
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
  }, []);

  const refreshFiles = useCallback(async (proj: string) => {
    const r = await api.files(proj);
    setFiles(r.files);
    setMain(r.main);
    return r;
  }, []);

  const openFile = useCallback(async (proj: string, f: FileEntry) => {
    setSelected(f.path);
    if (f.type === 'binary') return;
    let text = buffers.current.get(f.path);
    if (text === undefined) {
      text = await api.read(proj, f.path);
      buffers.current.set(f.path, text);
    }
    if (f.path.endsWith('.tex')) lastTex.current = f.path;
    setEditorDoc({ id: `${proj}/${f.path}`, path: f.path, content: text });
  }, []);

  // Proje değişince: tüm metin dosyalarını yükle (atıf/etiket tamamlama için), ana dosyayı aç, derle.
  useEffect(() => {
    if (!project) return;
    localStorage.setItem('syntex.project', project);
    buffers.current.clear();
    bibCache.current.clear();
    lastTex.current = null;
    setDirty(new Set());
    setResult(null);
    setPdfVersion(0);
    setSelected(null);
    setEditorDoc(null);
    (async () => {
      const { files, main } = await refreshFiles(project);
      await Promise.all(
        files
          .filter((f) => f.type === 'text' && f.size < 2_000_000)
          .map(async (f) => buffers.current.set(f.path, await api.read(project, f.path))),
      );
      const first = files.find((f) => f.path === main) ?? files.find((f) => f.type === 'text');
      if (first) await openFile(project, first);
      if (main) compileNow(project, main);
    })().catch((e) => setMessage((e as Error).message));
  }, [project, openFile, compileNow, refreshFiles]);

  /** Kaydedilmemiş tüm dosyaları kaydeder; hata olursa fırlatır. */
  const saveAll = useCallback(async () => {
    if (!project) return;
    const toSave = [...dirtyRef.current];
    await Promise.all(toSave.map((p) => api.write(project, p, buffers.current.get(p) ?? '')));
    markClean(toSave);
  }, [project]);

  const saveAndCompile = useCallback(async () => {
    if (!project || !main) return;
    clearTimeout(autoTimer.current);
    try {
      await saveAll();
    } catch (e) {
      setMessage(`Kaydedilemedi: ${(e as Error).message}`);
      return;
    }
    await compileNow(project, main);
  }, [project, main, compileNow, saveAll]);

  const onChange = useCallback(
    (text: string) => {
      if (!editorPath) return;
      buffers.current.set(editorPath, text);
      if (!dirtyRef.current.has(editorPath)) setDirty((d) => new Set(d).add(editorPath));
      if (autoCompile) {
        clearTimeout(autoTimer.current);
        autoTimer.current = window.setTimeout(saveAndCompile, AUTO_COMPILE_DELAY);
      }
    },
    [editorPath, autoCompile, saveAndCompile],
  );

  const getCompletionData = useCallback((): CompletionData => {
    const bib: CompletionData['bib'] = [];
    const labels: CompletionData['labels'] = [];
    for (const [path, text] of buffers.current) {
      if (path.endsWith('.bib')) {
        let cached = bibCache.current.get(path);
        if (!cached || cached.text !== text) {
          cached = { text, entries: parseBib(text) };
          bibCache.current.set(path, cached);
        }
        cached.entries.forEach((entry) => bib.push({ file: path, entry }));
      } else if (path.endsWith('.tex')) {
        extractLabels(text).forEach((label) => labels.push({ label, file: path }));
      }
    }
    return { bib, labels };
  }, []);

  /** Metni son açılan .tex dosyasına (yoksa ana dosyaya) imlecin olduğu yere ekler. */
  const insertIntoTex = useCallback(
    (text: string) => {
      const target = lastTex.current ?? main;
      if (!project || !target) return;
      const f = files.find((x) => x.path === target);
      if (!f) return;
      if (editorPath === target && selected === target) editor.current?.insert(text);
      else {
        setPendingInsert({ path: target, text });
        openFile(project, f);
      }
    },
    [project, main, files, editorPath, selected, openFile],
  );

  // Belge editöre yüklendikten sonra bekleyen eklemeyi yap.
  useEffect(() => {
    if (pendingInsert && editorPath === pendingInsert.path && selected === pendingInsert.path) {
      editor.current?.insert(pendingInsert.text);
      setPendingInsert(null);
    }
  }, [pendingInsert, editorPath, selected]);

  // --- Dosya işlemleri ---------------------------------------------------

  const newFile = () => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title="Yeni dosya"
        label="Dosya yolu"
        placeholder="sections/introduction.tex"
        hint="Klasör içinde oluşturmak için yol yaz (ör. sections/method.tex). Uzantı yazmazsan .tex eklenir. Ana dosyaya \input{sections/method} ile eklersin."
        confirmLabel="Oluştur"
        onClose={closeDialog}
        onSubmit={async (value) => {
          const path = /\.[a-z]+$/i.test(value) ? value : `${value}.tex`;
          await api.createFile(project, path);
          buffers.current.set(path, '');
          const r = await refreshFiles(project);
          const f = r.files.find((x) => x.path === path);
          if (f) await openFile(project, f);
          closeDialog();
        }}
      />,
    );
  };

  const doUpload = async (proj: string, list: { file: File; path: string }[]) => {
    for (const { file, path } of list) await api.upload(proj, path, file);
    const r = await refreshFiles(proj);
    setFileVersion((v) => v + 1);
    // Üzerine yazılan metin dosyalarını editörde de güncelle
    for (const { path } of list) {
      const f = r.files.find((x) => x.path === path);
      if (f?.type !== 'text') continue;
      const text = await api.read(proj, path);
      buffers.current.set(path, text);
      editor.current?.setText(`${proj}/${path}`, text);
      markClean([path]);
    }
    if (list.length === 1) {
      const f = r.files.find((x) => x.path === list[0].path);
      if (f) await openFile(proj, f);
    }
    setMessage(`${list.length} dosya yüklendi${list.length === 1 ? `: ${list[0].path}` : ''}`);
  };

  const upload = (picked: File[]) => {
    if (!project) return;
    const list = picked.map((file) => {
      const name = safeFileName(file.name);
      return { file, path: FIGURE_EXT.test(name) ? `figures/${name}` : name };
    });
    const conflicts = list.filter((x) => files.some((f) => f.path === x.path)).map((x) => x.path);
    const go = () => doUpload(project, list).catch((e) => setMessage(`Yüklenemedi: ${(e as Error).message}`));
    if (!conflicts.length) return void go();
    setDialog(
      <ConfirmDialog
        title="Dosyaların üzerine yazılsın mı?"
        message={
          <>
            Bu dosyalar projede zaten var: <b>{conflicts.join(', ')}</b>. Yenileriyle değiştirilecek.
          </>
        }
        confirmLabel="Üzerine yaz"
        onClose={closeDialog}
        onConfirm={async () => {
          closeDialog();
          await go();
        }}
      />,
    );
  };

  const renameFile = (f: FileEntry) => {
    if (!project) return;
    setDialog(
      <PromptDialog
        title="Yeniden adlandır / taşı"
        label="Yeni yol"
        initial={f.path}
        confirmLabel="Kaydet"
        onClose={closeDialog}
        onSubmit={async (to) => {
          if (to === f.path) return closeDialog();
          await api.rename(project, f.path, to);
          const text = buffers.current.get(f.path);
          buffers.current.delete(f.path);
          if (text !== undefined) buffers.current.set(to, text);
          editor.current?.forget(docId(f.path));
          if (dirtyRef.current.has(f.path)) {
            setDirty((d) => {
              const n = new Set(d);
              n.delete(f.path);
              n.add(to);
              return n;
            });
          }
          if (lastTex.current === f.path) lastTex.current = to.endsWith('.tex') ? to : null;
          const r = await refreshFiles(project);
          if (editorPath === f.path || selected === f.path) {
            const nf = r.files.find((x) => x.path === to);
            if (nf) await openFile(project, nf);
          }
          closeDialog();
        }}
      />,
    );
  };

  const deleteFile = (f: FileEntry) => {
    if (!project) return;
    setDialog(
      <ConfirmDialog
        title="Dosya silinsin mi?"
        message={
          <>
            <b>{f.path}</b> projeden kaldırılacak. Dosya kalıcı olarak silinmez, projenin <code>.syntex/trash</code>{' '}
            klasörüne taşınır.
            {dirty.has(f.path) && <p className="form-error">Bu dosyada kaydedilmemiş değişiklikler var.</p>}
          </>
        }
        confirmLabel="Sil"
        danger
        onClose={closeDialog}
        onConfirm={async () => {
          await api.remove(project, f.path);
          buffers.current.delete(f.path);
          editor.current?.forget(docId(f.path));
          markClean([f.path]);
          if (lastTex.current === f.path) lastTex.current = null;
          const r = await refreshFiles(project);
          if (editorPath === f.path || selected === f.path) {
            const next = r.files.find((x) => x.path === r.main) ?? r.files.find((x) => x.type === 'text');
            if (next) await openFile(project, next);
            else {
              setSelected(null);
              setEditorDoc(null);
            }
          }
          closeDialog();
        }}
      />,
    );
  };

  const setMainFile = async (f: FileEntry) => {
    if (!project) return;
    try {
      await api.setMain(project, f.path);
      const r = await refreshFiles(project);
      if (r.main) compileNow(project, r.main);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  /** Proje değiştirmeden önce kaydedilmemiş değişiklikleri kaydeder; kayıp olmasın. */
  const switchProject = async (name: string) => {
    if (project && dirtyRef.current.size) {
      const toSave = [...dirtyRef.current];
      try {
        await Promise.all(toSave.map((p) => api.write(project, p, buffers.current.get(p) ?? '')));
      } catch (e) {
        setMessage(`Proje değiştirilmedi, kaydedilemedi: ${(e as Error).message}`);
        return;
      }
    }
    setProject(name);
  };

  const newProject = () =>
    setDialog(
      <NewProjectDialog
        templates={templates}
        onClose={closeDialog}
        onCreate={async (name, template) => {
          await api.createProject(name, template);
          setProjects(await api.projects());
          await switchProject(name);
          closeDialog();
        }}
      />,
    );

  const openConvert = () => {
    if (!project || !main) return;
    setDialog(
      <ConvertDialog
        project={project}
        main={main}
        images={files.filter((f) => /\.(png|jpe?g|pdf)$/i.test(f.path)).map((f) => f.path)}
        beforeAnalyse={saveAll}
        onOpenAiSettings={openAiSettings}
        onClose={closeDialog}
        onOpenProject={async (name) => {
          closeDialog();
          setProjects(await api.projects());
          await switchProject(name);
        }}
      />,
    );
  };

  const addFromDoi = () => {
    if (!project) return;
    const bibFiles = files.filter((f) => f.path.endsWith('.bib')).map((f) => f.path);
    setDialog(
      <DoiDialog
        bibFiles={bibFiles}
        entries={getCompletionData().bib}
        canCite={!!(lastTex.current ?? main)}
        onClose={closeDialog}
        onCite={(key) => insertIntoTex(`\\cite{${key}}`)}
        onAdd={async (bibPath, bibtex, key, cite) => {
          const old = buffers.current.get(bibPath) ?? '';
          const text = `${old.trimEnd() ? `${old.trimEnd()}\n\n` : ''}${bibtex}\n`;
          buffers.current.set(bibPath, text);
          editor.current?.setText(docId(bibPath), text);
          await api.write(project, bibPath, text);
          markClean([bibPath]);
          if (!files.some((f) => f.path === bibPath)) await refreshFiles(project);
          if (cite) insertIntoTex(`\\cite{${key}}`);
          setMessage(`"${key}" kaynağı ${bibPath} dosyasına eklendi.`);
        }}
      />,
    );
  };

  // --- Klavye, sayfadan çıkış, sürükleme -----------------------------------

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

  // --- AI -------------------------------------------------------------------

  useEffect(() => {
    api.aiStatus().then((s) => setAiSource(s.source)).catch(() => setAiSource(null));
  }, []);

  const openAiSettings = useCallback(() => {
    setDialog(<AiSettingsDialog onChanged={setAiSource} onClose={closeDialog} />);
  }, [closeDialog]);

  const aiFix = () => {
    if (!project || !result) return;
    const textFiles = new Set(files.filter((f) => f.type === 'text').map((f) => f.path));
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    const target = errors.find((d) => d.file && textFiles.has(d.file))?.file ?? main;
    if (!target) return;
    const content = buffers.current.get(target);
    if (content === undefined) return;
    const diagnostics = errors.filter((d) => !d.file || d.file === target);
    setDialog(
      <FixDialog
        request={{ path: target, content, diagnostics: diagnostics.length ? diagnostics : errors, log: result.output }}
        onOpenSettings={openAiSettings}
        onClose={closeDialog}
        onApply={(path, edits) => applyFix(path, edits)}
      />,
    );
  };

  const applyFix = (path: string, edits: FixEdit[]): boolean => {
    if (!project) return false;
    const id = docId(path);
    const firstLine = Math.min(...edits.map((e) => e.startLine));
    if (path === editorPath && !previewing) {
      return editor.current?.applyLineEdits(id, edits) ?? false;
    }
    // Dosya editörde açık değil: metni güncelle, sonra dosyayı aç
    const next = applyLineEditsToText(buffers.current.get(path) ?? '', edits);
    if (next === null) return false;
    buffers.current.set(path, next);
    editor.current?.setText(id, next);
    setDirty((d) => new Set(d).add(path));
    const f = files.find((x) => x.path === path);
    if (f) openFile(project, f).then(() => setReveal({ line: firstLine, nonce: Date.now() }));
    return true;
  };

  const assist = useCallback(() => {
    const sel = editor.current?.getSelection();
    if (!sel || !sel.text.trim()) {
      setMessage('Yazım asistanı için editörde bir metin seç (ya da imleci bir paragrafın içine koy).');
      return;
    }
    setDialog(
      <AssistDialog
        selection={sel}
        onOpenSettings={openAiSettings}
        onClose={closeDialog}
        onReplace={(s: TextSelection, text: string) => editor.current?.replaceRange(s.docId, s.from, s.to, s.text, text) ?? false}
      />,
    );
  }, [openAiSettings, closeDialog]);

  // --- SyncTeX ---------------------------------------------------------------

  /** PDF'te çift tıklanan yerin kaynağını aç. */
  const syncFromPdf = useCallback(
    async (page: number, x: number, y: number) => {
      if (!project || !main) return;
      try {
        const { result } = await api.synctexInverse(project, main, page, x, y);
        if (!result) return setMessage('PDF\'teki bu yer için kaynak satırı bulunamadı.');
        const f = files.find((x) => x.path === result.file);
        if (!f) return setMessage(`Kaynak dosya projede yok: ${result.file}`);
        if (f.path !== editorPath || selected !== f.path) await openFile(project, f);
        setReveal({ line: result.line, nonce: Date.now() });
      } catch (e) {
        setMessage((e as Error).message);
      }
    },
    [project, main, files, editorPath, selected, openFile],
  );

  /** İmlecin bulunduğu satırı PDF'te göster. */
  const syncToPdf = useCallback(async () => {
    if (!project || !main || !editorPath) return;
    const cur = editor.current?.getCursorLine();
    if (!cur) return;
    try {
      const { boxes } = await api.synctexForward(project, main, editorPath, cur.line);
      if (!boxes.length) {
        setMessage(
          dirtyRef.current.size
            ? 'Bu satır PDF\'te bulunamadı. Kaydedilmemiş değişiklikler var; önce Ctrl+S ile derle.'
            : 'Bu satır PDF\'te bulunamadı (önsöz, yorum ya da çıktısı olmayan bir satır olabilir).',
        );
        return;
      }
      pdfViewer.current?.showBoxes(boxes);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }, [project, main, editorPath]);

  const jumpTo = useCallback(
    async (d: Diagnostic) => {
      if (!project || d.line === null) return;
      const target = d.file ?? main;
      const f = files.find((x) => x.path === target);
      if (f && (f.path !== editorPath || selected !== f.path)) await openFile(project, f);
      setReveal({ line: d.line, nonce: Date.now() });
    },
    [project, main, files, editorPath, selected, openFile],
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

  const selectedFile = files.find((f) => f.path === selected);
  const previewing = selectedFile?.type === 'binary';
  const fileDiagnostics = result?.diagnostics.filter((d) => d.file === editorPath) ?? [];
  const pdfUrl = project && main && pdfVersion > 0 ? api.pdfUrl(project, main, pdfVersion) : null;

  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">
          Syn<b>TeX</b>
        </span>
        <select value={project ?? ''} onChange={(e) => switchProject(e.target.value)} title="Proje">
          {projects.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <button onClick={newProject} title="Yeni proje">
          ＋ Proje
        </button>
        <span className="sep" />
        <button className="primary" onClick={saveAndCompile} disabled={compiling || !main}>
          {compiling ? 'Derleniyor…' : 'Kaydet ve derle'} <kbd>Ctrl+S</kbd>
        </button>
        <label className="toggle" title="Yazarken otomatik derle">
          <input
            type="checkbox"
            checked={autoCompile}
            onChange={(e) => {
              setAutoCompile(e.target.checked);
              localStorage.setItem('syntex.auto', e.target.checked ? '1' : '0');
            }}
          />
          <span className="label">Otomatik derle</span>
          <span className="short">Oto</span>
        </label>
        <button onClick={addFromDoi} disabled={!project} title="DOI'den BibTeX girdisi ekle">
          📚<span className="label"> Kaynak ekle (DOI)</span>
        </button>
        <button onClick={openConvert} disabled={!project || !main} title="Taslağı dergi formatına dönüştür">
          ⇄<span className="label"> Dergiye dönüştür</span>
        </button>
        <button onClick={assist} disabled={!editorDoc || previewing} title="Seçili metni AI ile düzenle (Ctrl+Shift+A)">
          ✨<span className="label"> Yazım asistanı</span>
        </button>
        <span className="spacer" />
        <button
          className={`ai-status ${aiSource ? 'on' : 'off'}`}
          onClick={openAiSettings}
          title={aiSource ? 'Claude API bağlı' : 'Claude API bağlı değil: ayarlamak için tıkla'}
        >
          AI {aiSource ? '●' : '○'}
        </button>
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
          {project && (
            <FileTree
              files={files}
              openPath={selected}
              main={main}
              dirty={dirty}
              onOpen={(f) => openFile(project, f)}
              onNewFile={newFile}
              onUpload={upload}
              onRename={renameFile}
              onDelete={deleteFile}
              onSetMain={setMainFile}
            />
          )}
        </aside>

        <div className="panes" style={{ gridTemplateColumns: `${split}% 6px 1fr` }}>
          <section className="editor-pane">
            <div className="pane-title">
              <span className="grow">{selected ?? 'Dosya seçilmedi'}</span>
              {editorPath?.endsWith('.tex') && !previewing && pdfUrl && (
                <button className="sync-btn" onClick={syncToPdf} title="İmlecin bulunduğu satırı PDF'te göster (Alt+Enter)">
                  PDF'te göster →
                </button>
              )}
            </div>
            {previewing && project && selectedFile && (
              <FilePreview
                file={selectedFile}
                url={api.rawUrl(project, selectedFile.path, fileVersion)}
                canInsert={!!(lastTex.current ?? main)}
                onInsert={insertIntoTex}
              />
            )}
            <div className="editor-host" hidden={previewing}>
              <Editor
                ref={editor}
                docId={editorDoc?.id ?? null}
                content={editorDoc?.content ?? null}
                diagnostics={fileDiagnostics}
                reveal={reveal}
                onChange={onChange}
                getCompletionData={getCompletionData}
                onAssist={assist}
                onSyncToPdf={syncToPdf}
              />
            </div>
            <LogPanel result={result} compiling={compiling} onJump={jumpTo} onAiFix={aiFix} />
          </section>
          <div className="divider" onMouseDown={startDrag} />
          <section className="pdf-pane">
            <PdfViewer ref={pdfViewer} url={pdfUrl} onInverse={syncFromPdf} />
          </section>
        </div>
      </div>
      {dialog}
    </div>
  );
}
