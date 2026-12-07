import { useState, useRef } from 'react';
import { useTheme } from '@emotion/react';
import { X, FileSpreadsheet, Download, CheckCircle2 } from 'lucide-react';
import { importApi } from '../api/projectApi';
import { apiErrorMessage } from '../hooks/toastStore';

// "Import from Excel" / "Update from Excel". An empty project is filled from the file. A project that already
// has phases is MERGED: new phases/activities/tasks are added and, if chosen, the ones matching by name are
// updated. The file is always checked first (a preview, nothing is changed); only a clean file can be applied.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const fmtW = (n) => (n == null ? '—' : `${Math.round(n * 100) / 100}%`);

export default function ImportExcelModal({ projectId, hasPhases = false, onClose, onImported }) {
  const theme = useTheme();
  const c = theme.colors;
  const [file, setFile] = useState(null);
  const [update, setUpdate] = useState(false);        // merge mode: also update matching items
  const [preview, setPreview] = useState(null);       // the server's preview
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');               // '' | 'checking' | 'importing'
  const [done, setDone] = useState(null);             // the server's result
  const [showWeights, setShowWeights] = useState(false);
  const input = useRef(null);

  const check = async (f, upd) => {
    setBusy('checking'); setError(''); setPreview(null);
    try { setPreview(await importApi.preview(projectId, f, upd)); }
    catch (err) { setError(apiErrorMessage(err, 'Could not read the file.')); }
    finally { setBusy(''); }
  };

  const choose = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setFile(f); setPreview(null); setError('');
    if (!/\.xlsx$/i.test(f.name)) { setError('Please choose an Excel file in .xlsx format.'); return; }
    await check(f, update);
  };

  const changeMode = async (upd) => {
    setUpdate(upd);
    if (file && /\.xlsx$/i.test(file.name) && !busy) await check(file, upd);   // same file, checked again under the other mode
  };

  const download = async (kind) => {
    try { await (kind === 'current' ? importApi.downloadCurrent(projectId) : importApi.downloadFormat(projectId)); }
    catch (err) { setError(apiErrorMessage(err, 'Could not download the file.')); }
  };

  const run = async () => {
    if (!file || busy) return;
    setBusy('importing'); setError('');
    try { const r = await importApi.run(projectId, file, update); setDone(r); onImported?.(); }
    catch (err) {
      const problems = err?.response?.data?.meta?.problems;
      if (problems) setPreview(p => ({ ...(p || {}), ok: false, problems, outline: [] }));
      setError(apiErrorMessage(err, 'The import failed.'));
    } finally { setBusy(''); }
  };

  const small = { fontSize: 12, color: c.ash };
  const btn = { borderRadius: theme.radius.sm, padding: '8px 16px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
  const link = { background: 'none', border: 'none', padding: 0, color: c.espresso, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textDecoration: 'underline' };
  const isMerge = preview?.mode === 'merge';
  const m = preview?.merge;
  const counts = preview?.counts;
  const title = hasPhases ? 'Update from Excel' : 'Import from Excel';
  const canApply = preview?.ok && !(isMerge && m.nothingToDo);

  const list = (rows, render, max = 6) => (
    <div style={{ border: `1px solid ${c.border}`, borderRadius: theme.radius.sm, maxHeight: max * 36, overflowY: 'auto' }}>
      {rows.map((r, i) => <div key={i} style={{ padding: '6px 10px', fontSize: 12.5, borderBottom: i < rows.length - 1 ? `1px solid ${c.border}` : 'none' }}>{render(r)}</div>)}
    </div>
  );
  const badge = (state) => {
    if (state === 'new') return <span style={{ fontSize: 10, fontWeight: 800, color: c.success, background: `${c.success}1f`, borderRadius: 8, padding: '1px 6px', marginLeft: 6 }}>NEW</span>;
    if (state === 'update') return <span style={{ fontSize: 10, fontWeight: 800, color: c.warning, background: `${c.warning}24`, borderRadius: 8, padding: '1px 6px', marginLeft: 6 }}>UPDATE</span>;
    return null;
  };

  return (
    <div onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div role="dialog" aria-label={title} onClick={e => e.stopPropagation()}
        style={{ background: c.white, border: `1px solid ${c.border}`, borderRadius: theme.radius.lg, width: '100%', maxWidth: 680, maxHeight: '90vh', overflowY: 'auto', padding: 22, boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: c.onyx }}>{title}</div>
          <button type="button" onClick={onClose} disabled={!!busy} title="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: c.ash, display: 'flex' }}><X size={18} /></button>
        </div>

        {done ? (
          <div style={{ textAlign: 'center', padding: '24px 8px 8px' }}>
            <CheckCircle2 size={40} color={c.success} strokeWidth={1.8} />
            <div style={{ fontSize: 16, fontWeight: 800, color: c.onyx, margin: '10px 0 4px' }}>{done.mode === 'merge' ? 'Project updated' : 'Imported'}</div>
            {done.mode === 'merge' ? (
              <div style={{ ...small, fontSize: 13, lineHeight: 1.7 }}>
                Added {plural(done.added.phases, 'phase', 'phases')}, {plural(done.added.activities, 'activity', 'activities')} and {plural(done.added.tasks, 'task', 'tasks')}.
                {' '}Updated {plural(done.updated.phases + done.updated.activities + done.updated.tasks, 'existing item', 'existing items')}
                {done.weightsChanged ? `; weights changed on ${plural(done.weightsChanged, 'item', 'items')}` : ''}.
              </div>
            ) : (
              <div style={{ ...small, fontSize: 13, lineHeight: 1.6 }}>
                {done.counts.phases} phases, {done.counts.activities} activities and {done.counts.tasks} tasks were created.
                People named as task assignees have received their assignment requests.
              </div>
            )}
            {done.warnings?.length > 0 && (
              <div style={{ textAlign: 'left', marginTop: 14 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: c.warning, marginBottom: 4 }}>Worth a look</div>
                {list(done.warnings, w => w.message, 5)}
              </div>
            )}
            <button type="button" onClick={onClose} style={{ ...btn, marginTop: 16, background: c.onyx, color: c.white, border: 'none' }}>Done</button>
          </div>
        ) : (
          <>
            <ol style={{ margin: '12px 0 14px', paddingLeft: 18, fontSize: 13, color: c.onyx, lineHeight: 1.7 }}>
              {hasPhases ? (
                <>
                  <li>
                    Download what is in the project now, edit it in Excel (add rows, change values), and upload it again.{' '}
                    <button type="button" onClick={() => download('current')} style={link}><Download size={12} style={{ verticalAlign: '-1px' }} /> Download current project</button>
                    <span style={small}> · or start from the </span>
                    <button type="button" onClick={() => download('format')} style={{ ...link, fontWeight: 600 }}>blank format</button>
                  </li>
                  <li>Rows are matched to the project <strong>by name</strong>, inside the same parent — keep existing names unchanged. A new name is added as a new item.</li>
                  <li>Choose the file and pick what to do. It is checked first — nothing changes until you confirm.</li>
                </>
              ) : (
                <>
                  <li>
                    Download the format (it holds a filled-in sample and a "How to fill" sheet).{' '}
                    <button type="button" onClick={() => download('format')} style={link}><Download size={12} style={{ verticalAlign: '-1px' }} /> Download format</button>
                  </li>
                  <li>Replace the sample rows with your own phases, activities and tasks.</li>
                  <li>Choose the file here. It is checked first — nothing is created until you confirm.</li>
                </>
              )}
            </ol>

            {hasPhases && (
              <div role="radiogroup" aria-label="What to do" style={{ border: `1px solid ${c.border}`, borderRadius: theme.radius.sm, padding: '8px 12px', marginBottom: 12 }}>
                {[[false, 'Add new items only', 'Phases, activities and tasks that are not in the project yet are added. Items that match by name stay exactly as they are.'],
                  [true, 'Add new items and update matching ones', 'Also applies the values filled in the file to matching items: dates, priority, status, description, owner, assignees and weights. A blank cell never erases anything.']].map(([val, label, hint]) => (
                  <label key={String(val)} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '5px 0', cursor: busy ? 'default' : 'pointer' }}>
                    <input type="radio" name="import-mode" checked={update === val} disabled={!!busy} onChange={() => changeMode(val)} style={{ marginTop: 3 }} />
                    <span><strong style={{ fontSize: 13, color: c.onyx }}>{label}</strong><br /><span style={small}>{hint}</span></span>
                  </label>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => input.current?.click()} disabled={!!busy}
                style={{ ...btn, background: c.white, color: c.onyx, border: `1px solid ${c.border}`, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FileSpreadsheet size={15} /> {file ? 'Choose another file' : 'Choose Excel file'}
              </button>
              {file && <span style={{ ...small, fontSize: 12.5, wordBreak: 'break-all' }}>{file.name}</span>}
              <input ref={input} type="file" accept=".xlsx" onChange={choose} style={{ display: 'none' }} />
            </div>

            {busy === 'checking' && <div style={{ ...small, marginTop: 14 }}>Checking the file…</div>}
            {error && <div role="alert" style={{ color: c.danger, fontSize: 12.5, marginTop: 12 }}>{error}</div>}

            {preview && !preview.ok && preview.problems?.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: c.danger, marginBottom: 6 }}>
                  {plural(preview.problems.length + (preview.moreProblems || 0), 'problem', 'problems')} to fix — nothing was changed
                </div>
                <div style={{ border: `1px solid ${c.border}`, borderRadius: theme.radius.sm, maxHeight: 240, overflowY: 'auto' }}>
                  {preview.problems.map((p, i) => (
                    <div key={i} style={{ display: 'flex', gap: 10, padding: '7px 10px', fontSize: 12.5, borderBottom: i < preview.problems.length - 1 ? `1px solid ${c.border}` : 'none' }}>
                      <span style={{ flexShrink: 0, width: 52, color: c.ash, fontWeight: 700 }}>Row {p.row}</span>
                      <span style={{ flexShrink: 0, width: 110, color: c.ash }}>{p.column}</span>
                      <span style={{ color: c.onyx }}>{p.message}</span>
                    </div>
                  ))}
                </div>
                {preview.moreProblems > 0 && <div style={{ ...small, marginTop: 6 }}>…and {preview.moreProblems} more. Fix these first, then upload again.</div>}
                <div style={{ ...small, marginTop: 8 }}>Fix the file in Excel, then choose it again.</div>
              </div>
            )}

            {isMerge && preview.ok && (
              <div style={{ marginTop: 14 }}>
                {m.nothingToDo ? (
                  <div style={{ fontSize: 13, fontWeight: 700, color: c.ash }}>
                    Nothing to change — everything in the file is already in the project.
                    {!update && <span style={{ ...small, fontWeight: 400 }}> "Add new items only" leaves matching items as they are; choose "Add new items and update matching ones" to apply changed values.</span>}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: c.onyx, lineHeight: 1.7 }}>
                    <div style={{ fontWeight: 700, color: c.success }}>
                      Will add: {plural(m.add.phases, 'phase', 'phases')}, {plural(m.add.activities, 'activity', 'activities')}, {plural(m.add.tasks, 'task', 'tasks')}
                    </div>
                    {update && (
                      <div style={{ fontWeight: 700, color: c.warning }}>
                        Will update: {plural(m.updated.phases, 'phase', 'phases')}, {plural(m.updated.activities, 'activity', 'activities')}, {plural(m.updated.tasks, 'task', 'tasks')}
                      </div>
                    )}
                    <div style={small}>
                      Already in the project and matched: {plural(m.matched.phases, 'phase', 'phases')}, {plural(m.matched.activities, 'activity', 'activities')}, {plural(m.matched.tasks, 'task', 'tasks')}.
                      Not in the file, left as they are: {plural(m.untouched.phases, 'phase', 'phases')}, {plural(m.untouched.activities, 'activity', 'activities')}, {plural(m.untouched.tasks, 'task', 'tasks')}. Nothing is deleted.
                    </div>
                  </div>
                )}

                {m.weightChanges.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <button type="button" onClick={() => setShowWeights(v => !v)} style={link}>
                      {showWeights ? 'Hide' : 'Show'} weight changes ({m.weightChanges.length + (m.moreWeightChanges || 0)})
                    </button>
                    <span style={small}> — every group of siblings must total 100%, so existing items give up a proportional share to make room.</span>
                    {showWeights && (
                      <div style={{ marginTop: 6 }}>
                        {list(m.weightChanges, w => (
                          <span><span style={small}>{w.level}{w.parent ? ` in ${w.parent}` : ''}:</span> <strong>{w.name}</strong> {fmtW(w.before)} → <strong>{fmtW(w.after)}</strong></span>
                        ), 7)}
                      </div>
                    )}
                  </div>
                )}

                {update && m.changes.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: c.onyx, marginBottom: 4 }}>What will change on existing items</div>
                    {list(m.changes, ch => (<span><span style={small}>{ch.level}{ch.parent ? ` in ${ch.parent}` : ''}:</span> <strong>{ch.name}</strong> — {ch.fields.join(', ')}</span>), 6)}
                    {m.moreChanges > 0 && <div style={{ ...small, marginTop: 4 }}>…and {m.moreChanges} more.</div>}
                  </div>
                )}

                {m.warnings.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: c.warning, marginBottom: 4 }}>{plural(m.warnings.length + (m.moreWarnings || 0), 'note', 'notes')} (these do not stop the import)</div>
                    {list(m.warnings, w => (<span><span style={small}>Row {w.row} · {w.column}:</span> {w.message}</span>), 5)}
                  </div>
                )}

                {preview.outline?.length > 0 && !m.nothingToDo && (
                  <div style={{ border: `1px solid ${c.border}`, borderRadius: theme.radius.sm, maxHeight: 220, overflowY: 'auto', padding: '8px 12px', marginTop: 10 }}>
                    {preview.outline.map((p, i) => (
                      <div key={i} style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: c.onyx }}>{p.name}{badge(p.state)} <span style={{ ...small, fontWeight: 400 }}>· {fmtW(p.weightage)}</span></div>
                        {p.activities.map((a, j) => (
                          <div key={j} style={{ fontSize: 12.5, color: c.onyx, paddingLeft: 14 }}>
                            {a.name}{badge(a.state)} <span style={small}>· {fmtW(a.weightage)} · {plural(a.tasks, 'task', 'tasks')} in the file{a.newTasks ? ` (${a.newTasks} new)` : ''}{update && a.updatedTasks ? ` (${a.updatedTasks} updated)` : ''}</span>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!isMerge && preview?.ok && (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: c.success, marginBottom: 8 }}>
                  The file is ready: {plural(counts.phases, 'phase', 'phases')}, {plural(counts.activities, 'activity', 'activities')}, {plural(counts.tasks, 'task', 'tasks')}
                </div>
                <div style={{ border: `1px solid ${c.border}`, borderRadius: theme.radius.sm, maxHeight: 230, overflowY: 'auto', padding: '8px 12px' }}>
                  {preview.outline.map((p, i) => (
                    <div key={i} style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: c.onyx }}>{p.name} <span style={{ ...small, fontWeight: 400 }}>· {p.weightage}%</span></div>
                      {p.activities.map((a, j) => (
                        <div key={j} style={{ fontSize: 12.5, color: c.onyx, paddingLeft: 14 }}>
                          {a.name} <span style={small}>· {a.weightage}% · {plural(a.tasks, 'task', 'tasks')}{a.owner ? ` · owner ${a.owner}` : ''}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {preview?.ok && (
              <div style={{ display: 'flex', gap: 10, marginTop: 14, justifyContent: 'flex-end' }}>
                <button type="button" onClick={onClose} disabled={!!busy} style={{ ...btn, background: c.white, color: c.onyx, border: `1px solid ${c.border}` }}>Cancel</button>
                <button type="button" onClick={run} disabled={!!busy || !canApply}
                  style={{ ...btn, background: c.onyx, color: c.white, border: 'none', opacity: busy || !canApply ? 0.5 : 1, cursor: busy || !canApply ? 'default' : 'pointer' }}>
                  {busy === 'importing' ? 'Working…' : hasPhases ? 'Apply to this project' : 'Import to this project'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
