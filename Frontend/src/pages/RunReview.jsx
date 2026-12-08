import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { errMsg, getKnownProfiles, getPlatformMatches, getRelevantMatches, getRun, getRunPlatforms, pushRunToSheet, recheckRun, reviewBgvRun, reviewMatch, searchRun } from "../api/client";
import useAsync from "../components/useAsync";
import Icon from "../components/Icon";
import { Avatar, Badge, Empty, ErrorBox, Loading, Notice, PageHeader, Stat, fmtDate } from "../components/ui";
import { AddProfileForm, KnownProfilesPanel } from "../components/KnownProfiles";

const SIGNALS = ["name", "company", "jobTitle", "location", "education", "profileUrl", "username"];
const SIGNAL_LABEL = { name: "Name", company: "Company", jobTitle: "Job title", location: "Location", education: "Education", profileUrl: "Profile URL", username: "Username" };

const PLATFORM_LABEL = { LINKEDIN: "LinkedIn", GITHUB: "GitHub", TWITTER: "X / Twitter", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", YOUTUBE: "YouTube", MEDIUM: "Medium", STACKOVERFLOW: "Stack Overflow", QUORA: "Quora", REDDIT: "Reddit", DEVTO: "DEV", ABOUT_ME: "about.me", HUGGINGFACE: "Hugging Face", LEETCODE: "LeetCode", HACKERRANK: "HackerRank", CODECHEF: "CodeChef", CODEPEN: "CodePen", RESEARCHGATE: "ResearchGate", SCHOLAR: "Google Scholar", ORCID: "ORCID", THREADS: "Threads", PINTEREST: "Pinterest", NAUKRI: "Naukri", LINKTREE: "Linktree", GITLAB: "GitLab", BITBUCKET: "Bitbucket", HASHNODE: "Hashnode", PEERLIST: "Peerlist", KAGGLE: "Kaggle", BEHANCE: "Behance", DRIBBBLE: "Dribbble" };
const labelOf = (k) => PLATFORM_LABEL[k] || k;

function MatchCard({ match, onReviewed }) {
  const sr = match.searchResult || {};
  const [notes, setNotes] = useState(match.reviewerNotes || "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const loc = [sr.location?.city, sr.location?.state, sr.location?.country].filter(Boolean).join(", ");
  const why = match.rankingEvidence?.summary || match.explanation;
  const kb = sr.rawData?.knowledgeBase;
  const comp = match.rankingEvidence?.completeness;
  const enr = sr.enrichment;
  const FIELD_LABEL = { headline: "headline", company: "company", jobTitle: "job title", location: "location", education: "education", bio: "bio", previousEmployers: "previous employers", linkedProfiles: "linked profiles", username: "username", profileImage: "image" };
  const missing = (comp?.missingFields || []).map((f) => FIELD_LABEL[f] || f);
  const sources = (enr?.sources || []).filter((x) => x.ok).map((x) => x.type.replace(/_/g, " ").toLowerCase());
  const LIMIT_TEXT = { PLATFORM_RESTRICTED_NO_LOGINLESS_FETCH: "Platform needs login – only search-result data available", ONLY_SEARCH_RESULT_DATA: "No structured profile data retrieved", GITHUB_RATE_LIMITED: "GitHub rate limit – profile not enriched", GITHUB_USER_NOT_FOUND: "GitHub user not found" };
  const limits = (enr?.limitations || []).filter((l) => LIMIT_TEXT[l]).map((l) => LIMIT_TEXT[l]);
  const img = sr.profileImageUrl || sr.profileImageUrls?.[0];
  const edu = (Array.isArray(sr.education) ? sr.education : [])
    .map((e) => (typeof e === "string" ? e : [e?.institution || e?.school, e?.degree].filter(Boolean).join(" – ")))
    .filter(Boolean).join("; ");

  const decide = async (status) => {
    setSaving(true); setErr("");
    try { onReviewed(await reviewMatch(match._id, status, notes)); }
    catch (e) { setErr(errMsg(e)); }
    setSaving(false);
  };

  const score = Math.round(match.similarityScore ?? 0);
  const ringColor = score >= 75 ? "var(--green)" : score >= 50 ? "var(--blue)" : score >= 30 ? "var(--amber)" : "var(--red)";
  const decided = match.reviewStatus === "APPROVED" ? "decided-approved" : match.reviewStatus === "REJECTED" ? "decided-rejected" : "";

  return (
    <div className={`card match ${decided}`}>
      <div className="match-head">
        <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap", gap: 14, flex: 1, minWidth: 0 }}>
          {img ? (
            <img className="match-photo" src={img} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = "none"; }} />
          ) : <Avatar name={sr.name || sr.username || "?"} size={56} />}
          <div className="grow">
            <h3>{sr.name || sr.username || "Unnamed profile"} <Badge value={sr.platform} label={labelOf(sr.platform)} tone="violet" /></h3>
            <div className="match-lines">
              <span className="muted">{[sr.jobTitle, sr.company].filter(Boolean).join(" at ") || sr.headline || "No role information"}{loc && ` · ${loc}`}</span>
              {edu && <span className="muted"><Icon name="graduation" size={14} /> {edu}</span>}
              {sr.username && <span className="muted">@{sr.username}</span>}
              {sr.bio && <span className="muted">“{sr.bio}”</span>}
              {sr.linkedProfiles?.length > 0 && (
                <span className="muted">Links: {sr.linkedProfiles.slice(0, 4).map((l, i) => <span key={l.url}>{i > 0 && " · "}<a href={l.url} target="_blank" rel="noreferrer">{l.platform || "link"}</a></span>)}</span>
              )}
              {sr.profileUrl && <a href={sr.profileUrl} target="_blank" rel="noreferrer">{sr.profileUrl} <Icon name="external" size={12} /></a>}
            </div>
          </div>
        </div>
        <div className="score">
          <div className="ring" style={{ "--p": Math.min(Math.max(score, 0), 100), "--c": ringColor }}><b>{score}</b></div>
          <div className="ring-label">match score</div>
          {match.matchDetails?.identity?.maxAchievable < 100 && (
            <div className="ring-label" title="Some details are missing on the candidate or the profile, so this is the highest score possible with the data available.">
              max {match.matchDetails.identity.maxAchievable} with this data
            </div>
          )}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Badge value={match.matchStatus} />
            {match.reviewPriority && <Badge value={String(match.reviewPriority).toUpperCase()} />}
          </div>
        </div>
      </div>

      {match.matchDetails?.previouslyVerified && <Notice tone="success">Previously verified by {match.matchDetails.previouslyVerified.verifiedByLabel || "a reviewer"} – not asked again.</Notice>}
      {match.matchDetails?.needsReReview && <Notice tone="warn">Differs from the verified profile ({(match.matchDetails.needsReReview.reasons || []).join(", ").replace(/_/g, " ").toLowerCase()}) – please confirm again.</Notice>}
      {kb && !sr.rawData?.verifiedIdentity && <Notice tone="info">Confirmed by a reviewer in an earlier run — please verify again (not auto-approved).</Notice>}

      <div className="chips">
        {SIGNALS.map((k) => {
          const sig = match.matchedSignals?.[k];
          return <span key={k} className={`chip ${sig?.matched ? "yes" : ""}`}>{sig?.matched ? <Icon name="check" size={13} strokeWidth={2.4} /> : "–"} {SIGNAL_LABEL[k]}</span>;
        })}
      </div>

      {why && <p className="why">{why}</p>}

      {comp && (
        <div className="evidence">
          <div><b>Information available:</b> {comp.available}/{comp.total} fields
            {sources.length > 0 && <> · source: {sources.join(", ")}</>}
            {missing.length > 0 && <> · <b>Unknown:</b> {missing.join(", ")}</>}</div>
          {limits.length > 0 && <div><Icon name="alert" size={13} /> {limits.join("; ")}</div>}
          <div>A photo or a detailed profile is not proof of identity – confirm with the signals above.</div>
        </div>
      )}

      {match.conflictingSignals?.length > 0 && (
        <div className="conflicts">
          <b><Icon name="alert" size={15} /> Conflicts</b>
          {match.conflictingSignals.map((c, i) => (
            <div key={i}>• <b>{c.field}</b>: candidate “{c.candidateValue}” vs found “{c.searchResultValue}” {c.reason && <span className="muted">({c.reason})</span>}</div>
          ))}
        </div>
      )}

      <div className="review">
        <input placeholder="Reviewer notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Reviewer notes" />
        <button className="btn approve" disabled={saving} onClick={() => decide("APPROVED")}><Icon name="check" size={15} strokeWidth={2.2} />Same person</button>
        <button className="btn reject" disabled={saving} onClick={() => decide("REJECTED")}><Icon name="x" size={15} strokeWidth={2.2} />Not them</button>
        <Badge value={match.reviewStatus} />
      </div>
      {err && <div className="mt"><Notice tone="error">{err}</Notice></div>}
    </div>
  );
}


// Everything that is stored but NOT in the review list, with the recorded reason.
function ExcludedList({ load, deps, local, onReviewed }) {
  const [page, setPage] = useState(1);
  const res = useAsync(() => load(page), [...deps, page]);
  const d = res.data;
  const list = (d?.data || []).map((m) => ({ ...m, ...(local[m._id] || {}) }));
  if (res.loading) return <Loading />;
  if (res.error) return <ErrorBox message={res.error} onRetry={res.reload} />;
  if (!list.length) return <div className="card"><Empty icon="eye" title="Nothing hidden">Every stored profile is in the review list.</Empty></div>;
  const pg = d.pagination || {};
  return (
    <div>
      <p className="muted"><Icon name="info" size={14} /> These {pg.total} profile(s) are stored but not in the review list. Each shows why; none was deleted.
        {d.excludedByReason && Object.keys(d.excludedByReason).length > 0 && <> Reasons: {Object.entries(d.excludedByReason).map(([k, v]) => `${k.replace(/_/g, " ").toLowerCase()} (${v})`).join(", ")}.</>}
      </p>
      {list.map((m) => (
        <div key={m._id}>
          <div className="excluded-note">
            <Icon name="eye" size={14} /><b>Not in review list</b> · matcher: {m.matchStatus} · {(m.exclusion?.reasonText || []).join("; ") || "no reason recorded"}
          </div>
          <MatchCard match={m} onReviewed={onReviewed(m._id)} />
        </div>
      ))}
      <div className="pager">
        <button className="btn small" disabled={!pg.hasPreviousPage} onClick={() => setPage((x) => Math.max(x - 1, 1))}><Icon name="arrowLeft" size={14} />Previous</button>
        <span className="muted">Page {pg.page} of {pg.totalPages}</span>
        <button className="btn small" disabled={!pg.hasNextPage} onClick={() => setPage((x) => x + 1)}>Next<Icon name="arrowRight" size={14} /></button>
      </div>
    </div>
  );
}


function PlatformPanel({ runId, platform, summary, local, onReviewed, known }) {
  const matches = useAsync(() => getPlatformMatches(runId, platform), [runId, platform, summary?.relevant]);
  const knownIds = new Set([...(known?.data?.previouslyVerified || []), ...(known?.data?.addedByReviewer || []), ...(known?.data?.needsReReview || [])].map((m) => String(m._id)));
  const list = (matches.data?.data || []).filter((m) => !knownIds.has(String(m._id))).map((m) => ({ ...m, ...(local[m._id] || {}) }));
  const s = summary || {};
  const [showHidden, setShowHidden] = useState(false);
  const c = matches.data?.counts;
  return (
    <div>
      <div className="card platform-panel">
        <div className="row"><h3 style={{ margin: 0 }}>{labelOf(platform)}</h3><Badge value={s.status} /><Badge value={s.relevanceStatus} /></div>
        <div className="grid">
          <div><span className="muted">Discovered</span><b>{s.discovered ?? 0}</b></div>
          <div><span className="muted">Unique URLs</span><b>{s.uniqueUrls ?? 0}</b></div>
          <div title="URL looks like a person's profile page. This is NOT a live check."><span className="muted">Profile-shaped URLs</span><b>{s.profileShapedUrls ?? 0}/{s.target}</b></div>
          <div><span className="muted">Stored</span><b>{s.stored ?? 0}</b></div>
          <div><span className="muted">Enriched</span><b>{s.enriched ?? 0}</b></div>
          <div><span className="muted">Relevant</span><b>{s.relevant ?? "–"}/{s.target}</b></div>
        </div>
        {s.discoveryShortfall > 0 && <p className="muted">Discovery shortfall: found {s.profileShapedUrls} of {s.target} profile-shaped URLs ({s.stoppedBecause ? String(s.stoppedBecause).replace(/_/g, " ").toLowerCase() : "search finished"}).</p>}
        {s.relevanceShortfall > 0 && s.relevant !== undefined && <p className="muted">Only {s.relevant} genuinely relevant profile(s); the list is not padded with unrelated profiles.</p>}
        {s.reachability && (
          <p className="muted">Reachability (only where a real request was made): {s.reachability.reachable} reachable · {s.reachability.notFound} not found · {s.reachability.unreachable} unreachable · {s.reachability.notChecked} not checked. A profile-shaped URL is not proof that the page is live.</p>
        )}
        {s.hasConfirmedProfile && <p className="muted">A previously confirmed / supplied profile exists on this platform. It is kept; fresh discovery still ran.</p>}
        {s.retryAttempts > 0 && <p className="muted">{s.providerCalls} request(s), {s.providerAttempts} provider attempt(s) including {s.retryAttempts} retr{s.retryAttempts === 1 ? "y" : "ies"}.</p>}
        {s.invalidUrls > 0 && <p className="muted">{s.invalidUrls} URL(s) were not person profile pages (search, post, article …) and are not counted.</p>}
        {c && <p className="muted">Matching: {c.matched} matched · {c.reviewRequired} need review · {c.weak} weak · {c.rejectedConflicting} rejected/conflicting · {c.inReviewList} in this list · {c.notInList} not listed.</p>}
        {s.errors?.length > 0 && <p className="muted">⚠ {s.errors.join("; ")}</p>}
        {s.queries?.length > 0 && <details><summary className="muted">{s.queriesRun} platform-specific quer{s.queriesRun === 1 ? "y" : "ies"}</summary>{s.queries.map((q, i) => <div key={i} className="muted"><code>{q}</code></div>)}</details>}
      </div>
      {matches.loading ? <Loading /> : matches.error ? <ErrorBox message={matches.error} onRetry={matches.reload} /> :
        list.length === 0 ? <div className="card"><Empty icon="search" title={`No ${labelOf(platform)} profiles to review`}>Nothing relevant was found on this platform.</Empty></div> :
        list.map((m) => <MatchCard key={m._id} match={m} onReviewed={onReviewed(m._id)} />)}
      {c?.notInList > 0 && (
        <p><button className="btn small" onClick={() => setShowHidden((v) => !v)}><Icon name="eye" size={14} />{showHidden ? "Hide" : "Show"} {c.notInList} not-listed {labelOf(platform)} result(s) and why</button></p>
      )}
      {showHidden && <ExcludedList load={(pg) => getPlatformMatches(runId, platform, { view: "excluded", page: pg, limit: 25 })} deps={[runId, platform]} local={local} onReviewed={onReviewed} />}
    </div>
  );
}

export default function RunReview() {
  const { id } = useParams();
  const run = useAsync(() => getRun(id), [id]);
  const matches = useAsync(() => getRelevantMatches(id), [id]);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");
  const [local, setLocal] = useState({}); // optimistic review updates by match id
  const platforms = useAsync(() => getRunPlatforms(id), [id]);
  const [tab, setTab] = useState("SHORTLIST");
  const known = useAsync(() => getKnownProfiles(id), [id]);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [overrideNote, setOverrideNote] = useState("");
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  if (run.loading) return <Loading />;
  if (run.error) return <ErrorBox message={run.error} onRetry={run.reload} />;
  const r = run.data;

  const runSearch = async () => {
    setRunning(true); setRunError("");
    try { await searchRun(id); setLocal({}); } catch (e) { setRunError(errMsg(e)); }
    setRunning(false);
    run.reload(); matches.reload(); platforms.reload(); known.reload();
  };

  const recheck = async () => {
    setRunning(true); setRunError(""); setNotice("");
    try { await recheckRun(id); setLocal({}); setNotice("Matches re-checked with the latest matching rules. Your review decisions were kept."); }
    catch (e) { setRunError(errMsg(e)); }
    setRunning(false);
    run.reload(); matches.reload(); platforms.reload(); known.reload();
  };

  const refreshAll = () => { run.reload(); matches.reload(); platforms.reload(); known.reload(); };

  const submitOverride = async (action) => {
    setRunError(""); setNotice("");
    if (overrideNote.trim().length < 3) {
      setRunError("A reviewer note (min 3 characters) is required for final override.");
      return;
    }
    setOverrideBusy(true);
    try {
      await reviewBgvRun(id, { action, note: overrideNote.trim() });
      setNotice(`Final reviewer decision (${action}) recorded.`);
      refreshAll();
    } catch (e) { setRunError(errMsg(e)); }
    setOverrideBusy(false);
  };

  const pushToSheet = async () => {
    setRunError(""); setNotice("");
    setPushBusy(true);
    try {
      const res = await pushRunToSheet(id);
      setNotice(res.message || "Status pushed to Google Sheet.");
      refreshAll();
    } catch (e) { setRunError(errMsg(e)); }
    setPushBusy(false);
  };
  const openMatch = (matchId) => {
    setAdding(false); setTab("SHORTLIST");
    setTimeout(() => {
      const el = document.getElementById(`match-${matchId}`);
      if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 2500); }
      else setNotice("That profile is listed under “Previously verified / Added by reviewer” above or in the Not listed tab.");
    }, 150);
  };

  const list = (matches.data?.data || []).map((m) => ({ ...m, ...(local[m._id] || {}) }));
  const reviewed = list.filter((m) => m.reviewStatus && m.reviewStatus !== "PENDING").length;

  const counts = matches.data?.counts || {};

  return (
    <>
      <div className="eyebrow" style={{ marginBottom: 14 }}>
        {r.candidate?._id ? <Link to={`/candidates/${r.candidate._id}`}><Icon name="arrowLeft" size={14} /> {r.candidate?.fullName || "Candidate"}</Link> : <Link to="/runs"><Icon name="arrowLeft" size={14} /> Runs</Link>}
      </div>
      <PageHeader title={r.candidate?.fullName || "Verification"} subtitle="Search the web, then confirm which profiles really belong to this person.">
        <Badge value={r.status} />{r.finalResult && <Badge value={r.finalResult} />}
        {r.status !== "PENDING" && (
          <Link className="btn" to={`/runs/${id}/report`} title="Printable report; use Print → Save as PDF">
            <Icon name="list" size={15} />Report
          </Link>
        )}
        <button className="btn" disabled={pushBusy} onClick={pushToSheet}><Icon name="sheet" size={15} />{pushBusy ? "Pushing…" : "Push Status to Sheet"}</button>
        <button className="btn" onClick={() => setAdding((a) => !a)}><Icon name="plus" size={15} />Add profile</button>
        {r.status !== "PENDING" && (
          <button className="btn" disabled={running || r.status === "SEARCHING"} onClick={recheck}
            title="Re-read the stored results and score them again with the latest rules. No new web search.">
            <Icon name="sparkle" size={15} />Re-check matches
          </button>
        )}
        <button className="btn primary" disabled={running || r.status === "SEARCHING"} onClick={runSearch}>
          <Icon name={r.status === "PENDING" ? "play" : "refresh"} size={15} />
          {running ? "Searching & matching…" : r.status === "PENDING" ? "Run search & match" : "Re-run search"}
        </button>
      </PageHeader>
      {adding && (
        <AddProfileForm runId={id} candidateName={r.candidate?.fullName} onAdded={refreshAll}
          onClose={(openId) => (openId ? openMatch(openId) : setAdding(false))} />
      )}
      {notice && <Notice tone="info" onClose={() => setNotice("")}>{notice}</Notice>}
      {running && <div className="state loading"><span className="spinner" />Searching external sources and scoring matches. This can take a minute or two…</div>}
      {runError && <Notice tone="error" onClose={() => setRunError("")}>{runError}</Notice>}
      {r.error?.message && <Notice tone="error">Last run failed: {r.error.message}</Notice>}

      {r.finalResult && r.finalResultReasons?.length > 0 && (
        <Notice tone={r.finalResult === "CLEAR" ? "success" : r.finalResult === "ISSUE_FOUND" ? "error" : "info"}>
          <div><b>Final result: {String(r.finalResult).replace(/_/g, " ").toLowerCase()}</b></div>
          {r.finalResultReasons.map((x, i) => <div key={i}>• {x}</div>)}
        </Notice>
      )}

      <div className="stats">
        <Stat icon="search" tone="gray" label="Discovered" value={counts.discovered ?? r.totalSearchResults ?? 0} hint="Everything stored for this run" />
        <Stat icon="check" tone="green" label="Matched" value={counts.matched ?? r.matchedResults ?? 0} hint="Name + independent evidence (STRONG / POSSIBLE)" />
        <Stat icon="clock" tone="amber" label="Needs review" value={counts.reviewRequired ?? r.reviewRequired ?? 0} hint="Plausible but uncertain: a human must decide" />
        <Stat icon="alert" tone="red" label="Conflicting" value={counts.rejectedConflicting ?? "–"} hint="Contradicting identity data (kept, not deleted)" />
        <Stat icon="eye" tone="blue" label="Reviewed" value={`${reviewed}/${list.length}`} hint={`Weak (name-only) results: ${counts.weak ?? "–"}`} />
      </div>

      <KnownProfilesPanel known={known.data} />

      <div className="card">
        <div className="card-head">
          <h3><Icon name="shield" size={17} />Final reviewer override &amp; sign-off</h3>
          {r.reviewerDecision?.status && <Badge value={r.reviewerDecision.status} />}
        </div>
        {r.reviewerDecision && (
          <p className="muted small">
            Last override: <b>{r.reviewerDecision.status}</b> by <b>{r.reviewerDecision.reviewedByName || "Reviewer"}</b> on {fmtDate(r.reviewerDecision.reviewedAt)} — “{r.reviewerDecision.note}”
          </p>
        )}
        <label>Reviewer notes (required for manual override / edge cases)
          <textarea
            rows={2}
            placeholder="Reason for manual override (e.g., confirmed identity despite glare/partial web footprint, discrepancy found)…"
            value={overrideNote}
            onChange={(e) => setOverrideNote(e.target.value)}
            disabled={overrideBusy}
          />
        </label>
        <div className="row mt">
          <button type="button" className="btn approve" disabled={overrideBusy} onClick={() => submitOverride("APPROVE")}>Approve (Clear)</button>
          <button type="button" className="btn reject" disabled={overrideBusy} onClick={() => submitOverride("REJECT")}>Reject (Issue Found)</button>
          <button type="button" className="btn" disabled={overrideBusy} onClick={() => submitOverride("NEEDS_REVIEW")}>Needs Review</button>
        </div>
      </div>

      <h2><Icon name="shield" size={18} />Review</h2>
      <div className="tabs">
        <button className={`tab ${tab === "SHORTLIST" ? "active" : ""}`} onClick={() => setTab("SHORTLIST")}>Shortlist (top 15)</button>
        <button className={`tab ${tab === "EXCLUDED" ? "active" : ""}`} onClick={() => setTab("EXCLUDED")} title="Stored but not in the review list, with the reason"><Icon name="eye" size={13} />Not listed <small>{matches.data?.counts?.notInList ?? ""}</small></button>
        {(platforms.data?.platforms || []).map((p) => (
          <button key={p.platform} className={`tab ${tab === p.platform ? "active" : ""} ${p.profileShapedUrls === 0 ? "dim" : ""}`} onClick={() => setTab(p.platform)} title={p.status}>
            {labelOf(p.platform)} <small>{p.profileShapedUrls}/{p.target}{p.relevant !== undefined ? ` · ${p.relevant} relevant` : ""}</small>
          </button>
        ))}
      </div>
      {tab === "EXCLUDED" && (
        <ExcludedList load={(pg) => getRelevantMatches(id, 50, { view: "excluded", page: pg })} deps={[id]} local={local}
          onReviewed={(mid) => (u) => setLocal((l) => ({ ...l, [mid]: { reviewStatus: u.reviewStatus, reviewerNotes: u.reviewerNotes } }))} />
      )}
      {tab !== "SHORTLIST" && tab !== "EXCLUDED" && (
        <PlatformPanel runId={id} platform={tab} known={known} summary={(platforms.data?.platforms || []).find((p) => p.platform === tab)} local={local}
          onReviewed={(mid) => (u) => setLocal((l) => ({ ...l, [mid]: { reviewStatus: u.reviewStatus, reviewerNotes: u.reviewerNotes } }))} />
      )}
      {tab === "SHORTLIST" && matches.data?.totalBeforeCap > list.length && (
        <p className="muted small">Showing the top {list.length} of {matches.data.totalBeforeCap} relevant profiles. All results remain stored.</p>
      )}
      {tab === "SHORTLIST" && (matches.loading ? <Loading /> : matches.error ? <ErrorBox message={matches.error} onRetry={matches.reload} /> :
        list.length === 0 ? (
          <div className="card">
            <Empty icon="search" title="No matches to review yet"
              action={r.status === "PENDING" && <button className="btn small primary" onClick={runSearch} disabled={running}><Icon name="play" size={13} />Run search & match</button>}>
              {r.status === "PENDING" ? "Run the search to find this person's public profiles." : "The search found nothing that needs a decision."}
            </Empty>
          </div>
        ) :
        list.map((m) => (
          <MatchCard key={m._id} match={m} onReviewed={(u) => { setLocal((l) => ({ ...l, [m._id]: { reviewStatus: u.reviewStatus, reviewerNotes: u.reviewerNotes } })); known.reload(); }} />
        )))}
    </>
  );
}
