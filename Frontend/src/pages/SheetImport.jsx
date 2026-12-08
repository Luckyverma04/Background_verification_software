import { api, pushCandidateToSheet } from "../api/client";
import GoogleSheetsConnection from "../components/GoogleSheetsConnection";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  cancelSheetQueue, confirmSheetCandidates, errMsg, getSheetItems, getSheetStatus,
  getSheetSyncLogs, getVerificationJobs, retrySheetFailed, retryVerificationJobs,
  startSheetQueue, syncSheet, unconfirmSheetCandidates,
} from "../api/client";
import Icon from "../components/Icon";
import { Avatar, Badge, Empty, ErrorBox, Loading, Notice, PageHeader, Stat, fmtDate } from "../components/ui";

const LEVEL = { COMPLETE: "Complete", SEARCHABLE: "Searchable (some details missing)", INCOMPLETE: "Incomplete" };
const QUEUE = { REVIEW: "Waiting for review", QUEUED: "In queue", RUNNING: "Searching now…", DONE: "Search done", FAILED: "Search failed" };

export default function SheetImport() {
  const [status, setStatus] = useState(null);
  const [items, setItems] = useState(null);
  const [syncLogs, setSyncLogs] = useState([]);
  const [expandedLog, setExpandedLog] = useState(null);
  const [jobsData, setJobsData] = useState({ summary: { pending: 0, running: 0, completed: 0, failed: 0, total: 0 }, jobs: [] });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [pushingId, setPushingId] = useState("");
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(new Set());

  const load = useCallback(async () => {
    try {
      const [s, i, logsRes, jRes] = await Promise.all([
        getSheetStatus(),
        getSheetItems(),
        getSheetSyncLogs(1, 10).catch(() => ({ logs: [] })),
        getVerificationJobs(50).catch(() => ({ summary: { pending: 0, running: 0, completed: 0, failed: 0, total: 0 }, jobs: [] })),
      ]);
      setStatus(s);
      setItems(i);
      setSyncLogs(logsRes?.logs || []);
      if (jRes) setJobsData(jRes);
      setError("");
    } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const active = (items || []).some((i) => ["QUEUED", "RUNNING"].includes(i.queueStatus));
  const jobActive = (jobsData?.summary?.pending || 0) > 0 || (jobsData?.summary?.running || 0) > 0;
  useEffect(() => {
    if (!active && !jobActive && !status?.syncing) return undefined;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [active, jobActive, status?.syncing, load]);

  const act = async (name, fn) => {
    setBusy(name); setNotice(""); setError("");
    try { await fn(); await load(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };

  const reviewable = useMemo(() => (items || []).filter((i) => i.candidateId && i.queueStatus === "REVIEW"), [items]);
  const chosen = useMemo(() => (items || []).filter((i) => sel.has(i.candidateId)), [items, sel]);
  const chosenReview = chosen.filter((i) => i.queueStatus === "REVIEW");
  const chosenIncomplete = chosenReview.filter((i) => i.completeness?.level === "INCOMPLETE" || i.completeness?.invalid?.length);
  const readyConfirmed = (items || []).filter((i) => i.queueStatus === "REVIEW" && i.confirmed);
  const failed = (items || []).filter((i) => i.queueStatus === "FAILED");
  const queued = (items || []).filter((i) => i.queueStatus === "QUEUED");

  const toggle = (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selectAllReview = () => setSel(new Set(reviewable.map((i) => i.candidateId)));

  const doSync = () => act("sync", async () => {
    const r = await syncSheet();
    const skipped = r.skipped?.length ? `, ${r.skipped.length} row(s) skipped (${r.skipped.slice(0, 3).map((x) => `row ${x.row}: ${x.reason}`).join("; ")})` : "";
    const queuedMsg = r.queuedJobs ? ` ${r.queuedJobs} queued for background verification.` : "";
    setNotice(`Synced: ${r.imported} new, ${r.updated} updated, ${r.alreadyImported} already imported, ${r.linkedExisting} duplicates linked${skipped}.${queuedMsg}`);
  });

  const confirm = (acknowledge) => act("confirm", async () => {
    const ids = [...sel];
    const r = await confirmSheetCandidates(ids, acknowledge);
    setNotice(`${r.confirmed.length} confirmed.${r.needsAcknowledgement.length ? ` ${r.needsAcknowledgement.length} incomplete/invalid not confirmed — use "Search with incomplete data" if you really want them.` : ""}`);
  });

  const confirmIncomplete = () => {
    const names = chosenIncomplete.map((i) => i.name).join(", ");
    if (!window.confirm(`Search with incomplete data?\n\n${names}\n\nThese candidates have missing or invalid details. Results may be weaker or less certain. Continue?`)) return;
    confirm(true);
  };

  const start = () => {
    if (!window.confirm(`Start the sequential search for ${readyConfirmed.length} confirmed candidate(s)? They are searched one at a time and this uses your search providers.`)) return;
    act("start", async () => {
      const r = await startSheetQueue();
      setNotice(`${r.queued} candidate(s) queued. They are searched one at a time.`);
    });
  };

  const pushRowStatus = async (candidateId, name) => {
    setPushingId(candidateId);
    setNotice("");
    setError("");
    try {
      const res = await pushCandidateToSheet(candidateId);
      setNotice(res.message || `Pushed status for ${name} to Google Sheet.`);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setPushingId("");
    }
  };

  if (!status && !error) return <Loading />;
  const q = status?.queue;
  const doneCount = q ? q.done : 0;
  const jq = jobsData?.summary || { pending: 0, running: 0, completed: 0, failed: 0, total: 0 };

  return (
    <>
      <PageHeader title="Google Sheet" subtitle="Rows are imported with duplicate protection, post-import verification queue, and status write-back.">
        <button className="btn primary" onClick={doSync} disabled={busy === "sync" || !status?.configured}><Icon name="refresh" size={15} />{busy === "sync" ? "Syncing…" : "Sync now"}</button>
      </PageHeader>

      <GoogleSheetsConnection onSync={load} />
      {error && <ErrorBox message={error} onRetry={load} />}
      {notice && <Notice tone="success" onClose={() => setNotice("")}>{notice}</Notice>}

      {status && (
        <div className="card">
          <div className="card-head">
            <h3><Icon name="sheet" size={17} />Connection</h3>
            <span className={`pill ${status.configured ? "ok" : "bad"}`}><i />{status.configured ? "Connected" : "Not connected"}</span>
          </div>
          {!status.configured ? (
            <Notice tone="error">Not connected: {status.problem}. See the setup steps in the README / .env.example.</Notice>
          ) : (
            <>
              <div>Tab <b>{status.tab || "(first tab)"}</b> · checked every {status.pollingMinutes > 0 ? `${status.pollingMinutes} min` : "— (manual only)"} (polling, not instant)</div>
              <div className="muted">Last successful sync: {status.lastSuccessAt ? fmtDate(status.lastSuccessAt) : "never"} · Searching is {status.searchEnabled ? "enabled" : "DISABLED"} · one-by-one, {Math.round(status.queueDelayMs / 100) / 10}s between candidates</div>
              {status.lastError && <div className="mt"><Notice tone="error">Last sync problem: {status.lastError}</Notice></div>}
            </>
          )}
        </div>
      )}

      {jq.total > 0 && (
        <div className="card">
          <div className="card-head">
            <h3>
              <Icon name="sparkle" size={17} />
              Sequential Verification Queue
              <span className="badge blue"><i />Concurrency: {jobsData?.config?.concurrency || 1} (1-by-1)</span>
            </h3>
            {jq.failed > 0 && (
              <button className="btn small" disabled={busy === "retry-jobs"} onClick={() => act("retry-jobs", async () => {
                const r = await retryVerificationJobs();
                setNotice(`${r.retried} background verification job(s) re-queued.`);
              })}>Retry failed jobs ({jq.failed})</button>
            )}
          </div>
          <div className="stats" style={{ marginBottom: 14 }}>
            <Stat icon="clock" tone="amber" label="Pending" value={jq.pending} />
            <Stat icon="play" tone="blue" label="Running" value={jq.running} />
            <Stat icon="check" tone="green" label="Completed" value={jq.completed} />
            <Stat icon="alert" tone="red" label="Failed" value={jq.failed} />
          </div>
          <progress max={jq.total || 1} value={jq.completed} aria-label="Background verification progress" />
          {jobsData.jobs?.length > 0 && (
            <div className="table-wrap sticky-head mt">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Candidate</th>
                    <th>Status</th>
                    <th>Row Pipeline</th>
                    <th>Attempts</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {jobsData.jobs.slice(0, 25).map((j, idx) => {
                    const stepStatus = (k) => j.steps?.[k]?.status || "PENDING";
                    const seqLabel = j.sequenceNumber ? `#${j.sequenceNumber}` : `#${idx + 1}`;
                    return (
                      <tr key={j._id}>
                        <td>
                          <span className="seq-pill" title={`Sequential queue position ${seqLabel}`}>{seqLabel}</span>
                          {j.rowNumber ? <div className="muted small">Row #{j.rowNumber}</div> : null}
                        </td>
                        <td>
                          {j.candidate?._id
                            ? <Link to={`/candidates/${j.candidate._id}`}><b>{j.candidate.fullName || "Candidate"}</b></Link>
                            : <b>—</b>}
                          {j.candidate?.email && (
                            <div className="muted small truncate" title={j.candidate.email}>{j.candidate.email}</div>
                          )}
                        </td>
                        <td><Badge value={j.status} /></td>
                        <td>
                          <div className="step-pills">
                            <span
                              className={`step-chip is-${stepStatus("documentCheck").toLowerCase()}`}
                              title={j.steps?.documentCheck?.message || stepStatus("documentCheck")}
                            >
                              Doc: {stepStatus("documentCheck")}
                            </span>
                            <span
                              className={`step-chip is-${stepStatus("faceVerification").toLowerCase()}`}
                              title={j.steps?.faceVerification?.message || stepStatus("faceVerification")}
                            >
                              Face: {stepStatus("faceVerification")}
                            </span>
                            <span
                              className={`step-chip is-${stepStatus("bgvRun").toLowerCase()}`}
                              title={j.steps?.bgvRun?.message || stepStatus("bgvRun")}
                            >
                              BGV: {stepStatus("bgvRun")}
                            </span>
                            <span
                              className={`step-chip is-${stepStatus("sheetWriteBack").toLowerCase()}`}
                              title={j.steps?.sheetWriteBack?.message || stepStatus("sheetWriteBack")}
                            >
                              Sheet: {stepStatus("sheetWriteBack")}
                            </span>
                          </div>
                        </td>
                        <td className="muted small">{j.attempts}/{j.maxAttempts}</td>
                        <td className="small">
                          {j.lastError
                            ? <span className="truncate" title={j.lastError} style={{ color: "var(--red)" }}>{j.lastError}</span>
                            : <span className="muted">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {q && q.review > 0 && (
        <Notice tone="warn">Candidate data imported. Please review completeness before starting searches.</Notice>
      )}

      {q && q.total > 0 && (
        <div className="card">
          <div className="card-head"><h3><Icon name="list" size={17} />Search queue</h3></div>
          <div className="stats" style={{ marginBottom: 14 }}>
            <Stat icon="eye" tone="amber" label={`To review (${q.reviewConfirmed} confirmed)`} value={q.review} />
            <Stat icon="clock" tone="blue" label="Waiting / running" value={`${q.queued} / ${q.running}`} />
            <Stat icon="check" tone="green" label="Done" value={doneCount} />
            <Stat icon="alert" tone="red" label="Failed" value={q.failed} />
          </div>
          {q.current?.length > 0 && <p className="row"><span className="spinner" />Now searching: <b>{q.current.map((c) => c.name).join(", ")}</b>{queued.length ? ` · ${queued.length} waiting after it` : ""}</p>}
          <progress max={q.total || 1} value={doneCount} aria-label="Queue progress" />
          <div className="row mt">
            <button className="btn primary" disabled={!readyConfirmed.length || !status?.searchEnabled || busy === "start"} onClick={start}>
              <Icon name="play" size={14} />Start sequential search ({readyConfirmed.length})
            </button>
            {failed.length > 0 && <button className="btn" disabled={busy === "retry"} onClick={() => act("retry", async () => { const r = await retrySheetFailed(); setNotice(`${r.retried} re-queued.`); })}>Retry failed ({failed.length})</button>}
            {queued.length > 0 && <button className="btn" onClick={() => act("cancel", async () => { const r = await cancelSheetQueue(); setNotice(`${r.cancelled} taken out of the queue.`); })}>Cancel waiting ({queued.length})</button>}
          </div>
        </div>
      )}

      <div className="card flush">
        <div className="toolbar">
          <button className="btn small" onClick={selectAllReview}>Select all awaiting review</button>
          <button className="btn small" onClick={() => setSel(new Set())}>Clear</button>
          <span className="muted small">{chosen.length} selected</span>
          <input aria-label="Search imported candidates" placeholder="Search name or email" value={query} onChange={event => setQuery(event.target.value)} />
          <button className="btn small" disabled={!sel.size || sel.size > 25 || Boolean(busy)} onClick={() => act("documents", async () => {
            const response = await api.post("/documents/batch", { candidateIds: [...sel] }, { timeout: 1800000 });
            const failedDocs = response.data.data.filter(item => item.result.status === "MISSING_DOCUMENTS" || item.result.face?.status !== "MATCH").length;
            setNotice("Checked " + response.data.data.length + " candidates. " + failedDocs + " require review.");
          })}>Verify selected documents</button>
          <span className="grow" />
          <button className="btn small primary" disabled={!chosenReview.length || busy === "confirm"} onClick={() => confirm(false)}><Icon name="check" size={14} />Confirm data is complete</button>
          <button className="btn small" disabled={!chosenIncomplete.length || busy === "confirm"} onClick={confirmIncomplete}>Search with incomplete data…</button>
          <button className="btn small" disabled={!chosenReview.length} onClick={() => act("unconfirm", async () => { await unconfirmSheetCandidates([...sel]); })}>Un-confirm</button>
        </div>
        {!items ? <Loading /> : items.length === 0 ? (
          <Empty icon="sheet" title="No rows imported yet">Press “Sync now” to pull candidates from your Google Sheet.</Empty>
        ) : (
          <div className="table-wrap sticky-head">
          <table>
            <thead><tr><th /><th>Row / Job</th><th>Candidate</th><th>Import / Face</th><th>Completeness</th><th>Missing / invalid</th><th>Search</th><th /></tr></thead>
            <tbody>
              {items.filter(item => [item.name, item.email].some(value => String(value || "").toLowerCase().includes(query.toLowerCase()))).map((i, idx) => (
                <tr key={i.id || i.candidateId || `row-${i.rowNumber ?? idx}-${idx}`}>
                  <td><input type="checkbox" disabled={!i.candidateId} checked={sel.has(i.candidateId)} onChange={() => toggle(i.candidateId)} /></td>
                  <td>
                    <span className="seq-pill">#{i.rowNumber}</span>
                    <div className="muted small truncate" title={i.jobId || ""}>{i.jobId || "—"}</div>
                  </td>
                  <td>
                    <div className="person">
                      <Avatar name={i.name} size={32} />
                      <div className="stack" style={{ gap: 0, minWidth: 0 }}>
                        {i.candidateId ? <Link to={`/candidates/${i.candidateId}`}><b>{i.name}</b></Link> : <b>{i.name || "—"}</b>}
                        <span className="sub truncate" title={i.email || ""}>{i.email}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <Badge value={i.importStatus} />
                    <div className="muted small">Face: {i.faceStatus}{i.reviewerDecision?.status ? ` · Review: ${i.reviewerDecision.status}` : ""}</div>
                    {i.duplicateReason && <div className="muted small">{i.duplicateReason}</div>}
                    {i.sheetWriteBack?.status && <div className="muted small">Sheet: {i.sheetWriteBack.status} ({i.sheetWriteBack.outcome || "—"})</div>}
                  </td>
                  <td>{i.completeness ? <span title={LEVEL[i.completeness.level]}><Badge value={i.completeness.level} /></span> : "—"}</td>
                  <td style={{ maxWidth: 280 }} className="small">
                    {i.completeness?.missing?.length > 0 && <div>Missing: {i.completeness.missing.join(", ")}</div>}
                    {i.completeness?.invalid?.length > 0 && <div className="muted">Invalid: {i.completeness.invalid.map((x) => `${x.field} (${x.reason})`).join("; ")}</div>}
                    {i.completeness?.identifiers?.length > 0 && <div className="muted">Can search by: {i.completeness.identifiers.join(", ")}</div>}
                    {i.candidateId && <Link className="btn small mt" to={`/candidates/${i.candidateId}`}><Icon name="edit" size={13} />Edit details</Link>}
                  </td>
                  <td>
                    <Badge value={i.queueStatus} />
                    <div className="muted small">{QUEUE[i.queueStatus]}{i.queuePosition ? ` · #${i.queuePosition}` : ""}{i.confirmed && i.queueStatus === "REVIEW" ? " · confirmed" : ""}{i.incompleteOverride ? " · incomplete override" : ""}</div>
                    {i.error && <div className="small" style={{ color: "var(--red)" }}>{i.error}</div>}
                  </td>
                  <td className="actions-cell">
                    {i.candidateId && (
                      <button className="btn small" disabled={pushingId === i.candidateId} onClick={() => pushRowStatus(i.candidateId, i.name)}>
                        {pushingId === i.candidateId ? "Pushing…" : "Push Status to Sheet"}
                      </button>
                    )}
                    {i.bgvRun && <Link className="btn small" to={`/runs/${i.bgvRun}`}>Results<Icon name="arrowRight" size={13} /></Link>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {syncLogs.length > 0 && (
        <div className="card flush">
          <div className="card-head"><h3><Icon name="list" size={17} />Sheet Sync Audit Log</h3></div>
          <div className="table-wrap sticky-head">
            <table>
              <thead>
                <tr><th>Started</th><th>Trigger</th><th>Tab</th><th>Status</th><th>Imported</th><th>Updated</th><th>Duplicates / Skipped</th><th>Failed</th><th /></tr>
              </thead>
              <tbody>
                {syncLogs.map((log) => (
                  <Fragment key={log._id}>
                    <tr>
                      <td className="nowrap">{fmtDate(log.startedAt)}</td>
                      <td>{log.triggerType}{log.triggeredByLabel ? <div className="muted small">{log.triggeredByLabel}</div> : null}</td>
                      <td>{log.tab || "—"}</td>
                      <td><Badge value={log.status} /></td>
                      <td>{log.importedCount}</td>
                      <td>{log.updatedCount}</td>
                      <td>{log.skippedDuplicateCount}</td>
                      <td>{log.failedCount}</td>
                      <td className="actions-cell">
                        {log.rowEvents?.length > 0 && (
                          <button className="btn small" onClick={() => setExpandedLog(expandedLog === log._id ? null : log._id)}>
                            {expandedLog === log._id ? "Hide rows" : `Rows (${log.rowEvents.length})`}
                          </button>
                        )}
                      </td>
                    </tr>
                    {expandedLog === log._id && (
                      <tr>
                        <td colSpan={9} style={{ background: "var(--card-2)", padding: 12 }}>
                          {log.error && <Notice tone="error">{log.error}</Notice>}
                          <table style={{ marginTop: 6 }}>
                            <thead><tr><th>Row</th><th>Job ID</th><th>Candidate</th><th>Outcome</th><th>Reason / Errors</th></tr></thead>
                            <tbody>
                              {log.rowEvents.map((ev, idx) => (
                                <tr key={`${log._id}-row-${ev.rowNumber ?? idx}-${idx}`}>
                                  <td>#{ev.rowNumber || "?"}</td>
                                  <td>{ev.jobId || "—"}</td>
                                  <td>{ev.candidateName || ev.email || "—"}</td>
                                  <td><Badge value={ev.outcome} /></td>
                                  <td className="small">
                                    {ev.reason && <div>{ev.reason}</div>}
                                    {ev.errors?.length > 0 && <div style={{ color: "var(--red)" }}>{ev.errors.join("; ")}</div>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
