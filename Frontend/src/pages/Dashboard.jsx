import { Link } from "react-router-dom";
import { useState } from "react";
import { getCandidates, getRecentVerificationLogs, getRuns, getSheetStatus, getStats } from "../api/client";
import { BarChart, CircleChart, HBarList, Legend } from "../components/Charts";
import { useAuth } from "../auth/AuthContext";
import Icon from "../components/Icon";
import useAsync from "../components/useAsync";
import { Avatar, Badge, Empty, ErrorBox, Loading, PageHeader, Stat, fmtDate } from "../components/ui";

const PANELS_KEY = "bgv.dashboardPanels";

function getInitialPanels() {
  try {
    const raw = localStorage.getItem(PANELS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        review: Boolean(parsed.review),
        recent: Boolean(parsed.recent),
        footsteps: Boolean(parsed.footsteps),
      };
    }
  } catch {
    /* ignore */
  }
  return { review: false, recent: false, footsteps: false };
}

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

const STATUS_LABEL = {
  PENDING: "Not started", SEARCHING: "Searching", MATCHING: "Matching", REVIEW_REQUIRED: "Needs review",
  COMPLETED: "Completed", FAILED: "Failed", INPUT_REVIEW: "Input review", CONFIRMED: "Confirmed",
};
const RESULT_LABEL = { CLEAR: "Clear", ISSUE_FOUND: "Issue found", INCONCLUSIVE: "Inconclusive", NONE: "No result yet" };
const DECISIONS = [
  { key: "approved", label: "Same person", color: "var(--chart-ok)" },
  { key: "rejected", label: "Not them", color: "var(--chart-bad)" },
];
const RUNS = [{ key: "runs", label: "Runs started", color: "var(--chart-1)" }];
const COUNT = [{ key: "count", label: "Runs", color: "var(--chart-1)" }];

const dayLabels = (day) => {
  const d = new Date(`${day}T12:00:00`);
  return {
    label: d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
    full: d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
  };
};

function Activity() {
  const [days, setDays] = useState(14);
  const { data, loading, error, reload } = useAsync(() => getStats(days), [days]);

  const daily = (data?.daily || []).map((d) => ({ ...dayLabels(d.day), values: d }));
  const statusRows = Object.entries(data?.runsByStatus || {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => ({ label: STATUS_LABEL[k] || k, values: { count: v } }));
  const resultRows = Object.entries(data?.runsByResult || {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => ({ label: RESULT_LABEL[k] || k, values: { count: v } }));
  const reviewerRows = (data?.reviewers || []).slice(0, 8).map((r) => ({ label: r.name, values: r }));
  const totalDecisions = daily.reduce((n, d) => n + d.values.approved + d.values.rejected, 0);

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", margin: "28px 0 12px" }}>
        <h2 style={{ margin: 0 }}><Icon name="list" size={18} />Data Analysis &amp; Activity</h2>
        <div className="segmented" role="group" aria-label="Time range">
          {[14, 30, 90].map((n) => (
            <button key={n} className={days === n ? "on" : ""} onClick={() => setDays(n)} aria-pressed={days === n}>{n} days</button>
          ))}
        </div>
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          {data?.analytics?.footstepsFunnel && (
            <div className="card">
              <div className="card-head">
                <h3><Icon name="sparkle" size={17} />End-to-End Pipeline Footsteps &amp; Data Analysis</h3>
                <span className="muted small">Live via <code>GET /api/stats</code></span>
              </div>
              <div className="funnel-grid">
                {data.analytics.footstepsFunnel.map((f) => (
                  <div className="funnel-step" key={f.key}>
                    <div className="funnel-step-head">
                      <span>Step {f.step}</span>
                      <span>{f.pct}%</span>
                    </div>
                    <div className="funnel-step-val">{f.count}</div>
                    <div className="small muted">{f.label}</div>
                    <div className="funnel-bar"><i style={{ width: `${Math.min(100, Math.max(4, f.pct))}%` }} /></div>
                  </div>
                ))}
              </div>
              <hr className="divider" />
              <div className="analysis-kpis" style={{ marginBottom: 0 }}>
                <Stat icon="check" label="Face match rate" value={`${data.analytics.rates?.faceMatchRatePct ?? 0}%`} tone="green" />
                <Stat icon="shield" label="Clear run rate" value={`${data.analytics.rates?.clearRunRatePct ?? 0}%`} tone="blue" />
                <Stat icon="sheet" label="Sheet duplicates caught" value={data.analytics.sheetSyncStats?.skippedDuplicates ?? 0} tone="amber" />
                <Stat icon="list" label="Sheet write-backs pushed" value={data.analytics.sheetSyncStats?.writeBackPushed ?? 0} tone="brand" />
              </div>
            </div>
          )}
          <div className="chart-grid">
            <div className="card">
              <div className="card-head"><h3>Runs started</h3><span className="muted small">{daily.reduce((n, d) => n + d.values.runs, 0)} in {days} days</span></div>
              <BarChart data={daily} series={RUNS} title={`Runs started per day, last ${days} days`} />
            </div>
            <div className="card">
              <div className="card-head"><h3>Review decisions</h3><Legend series={DECISIONS} /></div>
              {totalDecisions === 0
                ? <Empty icon="check" title="No decisions yet">Approvals and rejections from the review page appear here.</Empty>
                : <BarChart data={daily} series={DECISIONS} title={`Review decisions per day, last ${days} days`} />}
            </div>
          </div>
          <div className="chart-grid">
            <div className="card">
              <div className="card-head"><h3>Runs by status</h3><span className="muted small">all time</span></div>
              <HBarList rows={statusRows} series={COUNT} title="Runs by status" />
              <hr className="divider" />
              <div className="card-head" style={{ marginBottom: 10 }}><h3>Final results</h3></div>
              <HBarList rows={resultRows} series={COUNT} title="Runs by final result" />
            </div>
            <div className="card">
              <div className="card-head"><h3>Reviewer activity</h3><Legend series={DECISIONS} /></div>
              <HBarList rows={reviewerRows} series={DECISIONS} title={`Decisions per reviewer, last ${days} days`}
                emptyText={`No review decisions in the last ${days} days.`} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [panels, setPanels] = useState(getInitialPanels);
  const [burgerOpen, setBurgerOpen] = useState(false);
  const { data, loading, error, reload } = useAsync(async () => {
    const [candidates, runs, auditLogs, sheetStatus] = await Promise.all([
      getCandidates(),
      getRuns(),
      getRecentVerificationLogs(25).catch(() => []),
      getSheetStatus().catch(() => null),
    ]);
    return { candidates, runs, auditLogs: auditLogs || [], sheetStatus };
  });

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const togglePanel = (key) => {
    setPanels((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const setAllPanels = (open) => {
    const next = { review: open, recent: open, footsteps: open };
    setPanels(next);
    setBurgerOpen(false);
    try {
      localStorage.setItem(PANELS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const { candidates, runs, auditLogs, sheetStatus } = data;
  const isAdmin = user?.role === "ADMIN";
  const needsReview = runs.filter((r) => r.status === "REVIEW_REQUIRED");
  const done = runs.filter((r) => r.status === "COMPLETED").length;
  const firstName = String(user?.name || "").split(" ")[0];

  const faceMatched = candidates.filter((c) => c.faceVerification?.status === "MATCH").length;
  const faceMismatch = candidates.filter((c) => c.faceVerification?.status === "MISMATCH").length;
  const docReview = candidates.filter((c) => c.documentVerification?.status === "REVIEW_REQUIRED").length;
  const pendingChecks = Math.max(0, candidates.length - faceMatched - faceMismatch - docReview);

  const runClear = runs.filter((r) => r.finalResult === "CLEAR").length;
  const runIssue = runs.filter((r) => r.finalResult === "ISSUE_FOUND").length;
  const runInconclusive = runs.filter((r) => r.finalResult === "INCONCLUSIVE").length;
  const runInProgress = Math.max(0, runs.length - runClear - runIssue - runInconclusive);

  const pieSlices = [
    { key: "clear", label: "Clear", value: runClear, color: "var(--chart-ok)" },
    { key: "issue", label: "Issue found", value: runIssue, color: "var(--chart-bad)" },
    { key: "inconclusive", label: "Inconclusive", value: runInconclusive, color: "var(--amber)" },
    { key: "progress", label: "Pending / Review", value: runInProgress, color: "var(--chart-1)" },
  ];

  const donutSlices = [
    { key: "face-match", label: "Face matched", value: faceMatched, color: "var(--chart-ok)" },
    { key: "face-mismatch", label: "Face mismatch", value: faceMismatch, color: "var(--chart-bad)" },
    { key: "doc-review", label: "Doc review", value: docReview, color: "var(--amber)" },
    { key: "other", label: "Pending / Other", value: pendingChecks, color: "var(--blue)" },
  ];

  return (
    <>
      <PageHeader title={`${greeting()}${firstName ? `, ${firstName}` : ""}`} subtitle="Here is where your verifications stand today.">
        <Link className="btn" to="/runs"><Icon name="shield" size={16} />All runs</Link>
        <Link className="btn primary" to="/candidates/new"><Icon name="plus" size={16} />Add candidate</Link>
      </PageHeader>

      {panels.footsteps && (
        <div className="card flush collapsible-card is-open" style={{ marginBottom: 16 }}>
          <div className="card-head" onClick={() => togglePanel("footsteps")}>
            <h3>
              <Icon name="shield" size={17} />
              {isAdmin ? "Admin Verification Footsteps & API Audit Trail" : "Verification Footsteps"}
              {sheetStatus?.verificationQueue && (
                <Badge
                  value={`Queue: ${sheetStatus.verificationQueue.pending || 0}P / ${sheetStatus.verificationQueue.running || 0}R / ${sheetStatus.verificationQueue.completed || 0}D`}
                  tone="blue"
                />
              )}
            </h3>
            <div className="row">
              <span className="muted small"><code>GET /api/verification-logs/recent</code></span>
              <button
                type="button"
                className="btn small ghost"
                onClick={(e) => { e.stopPropagation(); togglePanel("footsteps"); }}
                aria-label="Hide Verification Footsteps"
              >
                Hide
              </button>
            </div>
          </div>
          {auditLogs.length === 0 ? (
            <Empty icon="clock" title="No footsteps recorded yet">
              Actions across document checks, face matching, web searches, reviewer decisions, and sheet write-backs appear here.
            </Empty>
          ) : (
            <div className="table-wrap sticky-head collapsible-body">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Step / Action</th>
                    <th>Candidate</th>
                    <th>Transition</th>
                    <th>Performed By</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log._id}>
                      <td className="nowrap small muted">{fmtDate(log.createdAt)}</td>
                      <td><Badge value={log.action} /></td>
                      <td>
                        {log.candidate?._id
                          ? <Link to={`/candidates/${log.candidate._id}`}><b>{log.candidate.fullName || "Candidate"}</b></Link>
                          : <b>—</b>}
                      </td>
                      <td className="small">
                        {log.previousStatus || log.newStatus
                          ? `${log.previousStatus || "—"} → ${log.newStatus || "—"}`
                          : "—"}
                      </td>
                      <td className="small">
                        {log.performedBy?.name || "System"}
                        {log.performedBy?.role ? <span className="muted"> ({log.performedBy.role})</span> : null}
                      </td>
                      <td className="small"><span className="truncate" title={log.description || ""}>{log.description || "—"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="stats">
        <Stat icon="users" label="Candidates" value={candidates.length} tone="brand" />
        <Stat icon="shield" label="Verification runs" value={runs.length} tone="blue" />
        <Stat icon="clock" label="Awaiting review" value={needsReview.length} tone="amber" />
        <Stat icon="check" label="Completed" value={done} tone="green" />
      </div>

      <div className="panel-controls">
        <div className="row">
          <div className="burger-menu-wrap">
            <button
              type="button"
              className="btn small"
              aria-expanded={burgerOpen}
              onClick={() => setBurgerOpen((o) => !o)}
            >
              <Icon name="menu" size={15} />
              Quick panels
              <Badge value={`${(panels.review ? 1 : 0) + (panels.recent ? 1 : 0) + (panels.footsteps ? 1 : 0)}/3 open`} tone="blue" />
            </button>
            {burgerOpen && (
              <div className="burger-popover" role="menu">
                <button type="button" className="burger-item" onClick={() => togglePanel("review")}>
                  <span>Needs your review ({needsReview.length})</span>
                  <Badge value={panels.review ? "ON" : "OFF"} tone={panels.review ? "green" : "gray"} />
                </button>
                <button type="button" className="burger-item" onClick={() => togglePanel("recent")}>
                  <span>Recent runs ({runs.length})</span>
                  <Badge value={panels.recent ? "ON" : "OFF"} tone={panels.recent ? "green" : "gray"} />
                </button>
                <button type="button" className="burger-item" onClick={() => togglePanel("footsteps")}>
                  <span>API Footsteps log ({auditLogs.length})</span>
                  <Badge value={panels.footsteps ? "ON" : "OFF"} tone={panels.footsteps ? "green" : "gray"} />
                </button>
                <hr className="divider" style={{ margin: "4px 0" }} />
                <div className="row" style={{ justifyContent: "space-between", padding: "0 4px" }}>
                  <button type="button" className="btn small ghost" onClick={() => setAllPanels(true)}>Open all</button>
                  <button type="button" className="btn small ghost" onClick={() => setAllPanels(false)}>Close all</button>
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className={`btn small ${panels.review ? "primary" : ""}`}
            onClick={() => togglePanel("review")}
          >
            <Icon name="clock" size={14} />
            Needs review ({needsReview.length})
          </button>
          <button
            type="button"
            className={`btn small ${panels.recent ? "primary" : ""}`}
            onClick={() => togglePanel("recent")}
          >
            <Icon name="list" size={14} />
            Recent runs ({runs.length})
          </button>
          <button
            type="button"
            className={`btn small ${panels.footsteps ? "primary" : ""}`}
            onClick={() => togglePanel("footsteps")}
          >
            <Icon name="shield" size={14} />
            {isAdmin ? "Admin Footsteps" : "Audit Footsteps"} ({auditLogs.length})
          </button>
        </div>
        {(panels.review || panels.recent || panels.footsteps) && (
          <button type="button" className="btn small ghost" onClick={() => setAllPanels(false)}>
            Collapse all
          </button>
        )}
      </div>

      {(panels.review || panels.recent) && (
        <div className={panels.review && panels.recent ? "two-col" : ""} style={{ marginBottom: 16 }}>
          {panels.review && (
            <div className="card flush collapsible-card is-open">
              <div className="card-head" onClick={() => togglePanel("review")}>
                <h3><Icon name="clock" size={17} />Needs your review</h3>
                <div className="row">
                  {needsReview.length > 0 && <Badge value={`${needsReview.length} waiting`} tone="amber" />}
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={(e) => { e.stopPropagation(); togglePanel("review"); }}
                    aria-label="Hide Needs your review"
                  >
                    Hide
                  </button>
                </div>
              </div>
              {needsReview.length === 0 ? (
                <Empty icon="check" title="All caught up">No verification is waiting for a decision.</Empty>
              ) : (
                <div className="table-wrap sticky-head collapsible-body">
                  <table>
                    <tbody>
                      {needsReview.slice(0, 8).map((r) => (
                        <tr key={r._id}>
                          <td>
                            <div className="person">
                              <Avatar name={r.candidate?.fullName} size={34} />
                              <div className="stack" style={{ gap: 0 }}>
                                <b>{r.candidate?.fullName || "—"}</b>
                                <span className="sub">{r.matchedResults ?? 0} relevant matches · {fmtDate(r.updatedAt)}</span>
                              </div>
                            </div>
                          </td>
                          <td className="actions-cell"><Link className="btn small primary" to={`/runs/${r._id}`}>Review<Icon name="arrowRight" size={14} /></Link></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {panels.recent && (
            <div className="card flush collapsible-card is-open">
              <div className="card-head" onClick={() => togglePanel("recent")}>
                <h3><Icon name="list" size={17} />Recent runs</h3>
                <div className="row">
                  <Link to="/runs" className="small" onClick={(e) => e.stopPropagation()}>View all</Link>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={(e) => { e.stopPropagation(); togglePanel("recent"); }}
                    aria-label="Hide Recent runs"
                  >
                    Hide
                  </button>
                </div>
              </div>
              {runs.length === 0 ? (
                <Empty icon="shield" title="No runs yet" action={<Link className="btn small primary" to="/candidates">Start from Candidates</Link>}>
                  Start a verification from a candidate's page.
                </Empty>
              ) : (
                <div className="table-wrap sticky-head collapsible-body">
                  <table>
                    <tbody>
                      {runs.slice(0, 6).map((r) => (
                        <tr key={r._id}>
                          <td>
                            <div className="person">
                              <Avatar name={r.candidate?.fullName} size={34} />
                              <div className="stack" style={{ gap: 0 }}>
                                <Link to={`/runs/${r._id}`}><b>{r.candidate?.fullName || "—"}</b></Link>
                                <span className="sub">{fmtDate(r.startedAt || r.createdAt)}</span>
                              </div>
                            </div>
                          </td>
                          <td className="actions-cell"><Badge value={r.finalResult || r.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {panels.footsteps && (
        <div className="card flush collapsible-card is-open" style={{ marginBottom: 16 }}>
          <div className="card-head" onClick={() => togglePanel("footsteps")}>
            <h3>
              <Icon name="shield" size={17} />
              {isAdmin ? "Admin Verification Footsteps & API Audit Trail" : "Verification Footsteps"}
              {sheetStatus?.verificationQueue && (
                <Badge
                  value={`Queue: ${sheetStatus.verificationQueue.pending || 0}P / ${sheetStatus.verificationQueue.running || 0}R / ${sheetStatus.verificationQueue.completed || 0}D`}
                  tone="blue"
                />
              )}
            </h3>
            <div className="row">
              <span className="muted small"><code>GET /api/verification-logs/recent</code></span>
              <button
                type="button"
                className="btn small ghost"
                onClick={(e) => { e.stopPropagation(); togglePanel("footsteps"); }}
                aria-label="Hide Verification Footsteps"
              >
                Hide
              </button>
            </div>
          </div>
          {auditLogs.length === 0 ? (
            <Empty icon="clock" title="No footsteps recorded yet">
              Actions across document checks, face matching, web searches, reviewer decisions, and sheet write-backs appear here.
            </Empty>
          ) : (
            <div className="table-wrap sticky-head collapsible-body">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Step / Action</th>
                    <th>Candidate</th>
                    <th>Transition</th>
                    <th>Performed By</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log._id}>
                      <td className="nowrap small muted">{fmtDate(log.createdAt)}</td>
                      <td><Badge value={log.action} /></td>
                      <td>
                        {log.candidate?._id
                          ? <Link to={`/candidates/${log.candidate._id}`}><b>{log.candidate.fullName || "Candidate"}</b></Link>
                          : <b>—</b>}
                      </td>
                      <td className="small">
                        {log.previousStatus || log.newStatus
                          ? `${log.previousStatus || "—"} → ${log.newStatus || "—"}`
                          : "—"}
                      </td>
                      <td className="small">
                        {log.performedBy?.name || "System"}
                        {log.performedBy?.role ? <span className="muted"> ({log.performedBy.role})</span> : null}
                      </td>
                      <td className="small"><span className="truncate" title={log.description || ""}>{log.description || "—"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="stats">
        <Stat icon="check" label="Face matched" value={faceMatched} tone="green" />
        <Stat icon="shield" label="Face mismatch" value={faceMismatch} tone="red" />
        <Stat icon="list" label="Document review" value={docReview} tone="brand" />
      </div>

      <Activity />

      <div className="row" style={{ justifyContent: "space-between", margin: "28px 0 12px" }}>
        <h2 style={{ margin: 0 }}><Icon name="sparkle" size={18} />Charts</h2>
        <span className="muted small">Circular verification distribution</span>
      </div>
      <div className="chart-grid">
        <div className="card">
          <div className="card-head">
            <h3>Pie Chart · Run Outcomes</h3>
            <span className="muted small">{runs.length} runs</span>
          </div>
          <CircleChart
            variant="pie"
            slices={pieSlices}
            title="Pie chart of verification run outcomes"
            emptyText="Run outcomes will appear here once verifications run."
          />
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Donut Chart · Identity &amp; Doc Checks</h3>
            <span className="muted small">{candidates.length} candidates</span>
          </div>
          <CircleChart
            variant="donut"
            slices={donutSlices}
            centerLabel="Candidates"
            title="Donut chart of candidate identity and document checks"
            emptyText="Candidate verification checks will appear here."
          />
        </div>
      </div>
    </>
  );
}
