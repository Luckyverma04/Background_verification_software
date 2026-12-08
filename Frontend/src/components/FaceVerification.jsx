import { useEffect, useState } from "react";
import { api, errMsg, pushCandidateToSheet, reviewCandidate } from "../api/client";
import { Badge, Notice, fmtDate } from "./ui";

export default function FaceVerification({ candidate, onSaved }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [images, setImages] = useState({});
  const [zoom, setZoom] = useState(null);
  const [reviewNote, setReviewNote] = useState(candidate.reviewerDecision?.note || "");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const result = candidate.faceVerification;

  useEffect(() => {
    let active = true;
    const urls = [];
    async function load() {
      if (!candidate.documentVersion) return;
      const pairs = await Promise.all(["id", "selfie"].map(async kind => {
        const response = await api.get(`/documents/${candidate._id}/image/${kind}`, { responseType: "blob" });
        const url = URL.createObjectURL(response.data);
        urls.push(url);
        return [kind, url];
      }));
      if (active) setImages(Object.fromEntries(pairs));
      else urls.forEach(url => URL.revokeObjectURL(url));
    }
    load().catch(() => { if (active) setMessage("Stored image preview unavailable"); });
    return () => { active = false; urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [candidate._id, candidate.documentVersion]);

  async function verify(event) {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    setNotice("");
    try {
      await api.post(`/documents/${candidate._id}`, body, { timeout: 180000 });
      onSaved();
    } catch (error) {
      setMessage(error.response?.data?.message || "Verification could not complete");
    } finally { setBusy(false); }
  }

  async function submitOverride(action) {
    setMessage("");
    setNotice("");
    if (reviewNote.trim().length < 3) {
      setMessage("Please enter a reviewer note (at least 3 characters) explaining your decision.");
      return;
    }
    setReviewBusy(true);
    try {
      await reviewCandidate(candidate._id, { action, note: reviewNote.trim() });
      setNotice(`Reviewer decision (${action}) saved to audit trail.`);
      onSaved();
    } catch (error) {
      setMessage(errMsg(error));
    } finally {
      setReviewBusy(false);
    }
  }

  async function pushToSheet() {
    setMessage("");
    setNotice("");
    setPushBusy(true);
    try {
      const res = await pushCandidateToSheet(candidate._id);
      setNotice(res.message || "Status pushed to Google Sheet.");
      onSaved();
    } catch (error) {
      setMessage(errMsg(error));
    } finally {
      setPushBusy(false);
    }
  }

  async function exportResult(format) {
    try {
      const response = await api.get(`/documents/${candidate._id}/export`, { params: { format }, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `candidate-verification.${format}`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setMessage("Export failed. Please retry."); }
  }

  const rd = candidate.reviewerDecision;
  const wb = candidate.sheetWriteBack;

  return (
    <section className="card verification-workspace">
      <div className="card-head">
        <h2>Document verification</h2>
        <div className="row">
          <span className="pill">{result?.status || "PENDING"}</span>
          {rd?.status && <Badge value={rd.status} />}
          <button type="button" className="btn small" disabled={pushBusy} onClick={pushToSheet}>
            {pushBusy ? "Pushing…" : "Push Status to Sheet"}
          </button>
        </div>
      </div>

      <div className="verification-columns">
        <div>
          <h3>Submitted evidence</h3>
          <form onSubmit={verify}>
            <label>ID document<input name="id_document" type="file" accept="image/jpeg,image/png,image/webp" required disabled={busy} /></label>
            <label>Selfie<input name="selfie" type="file" accept="image/jpeg,image/png,image/webp" required disabled={busy} /></label>
            <button className="btn primary mt" disabled={busy}>{busy ? "Verifying…" : "Verify and save"}</button>
          </form>
          {candidate.documentVerification && <>
            <h3 className="mt">Document text review</h3>
            <p>{candidate.documentVerification.status}</p>
            <table><thead><tr><th>Field</th><th>Submitted value</th><th>Found in OCR</th></tr></thead><tbody>
              {candidate.documentVerification.comparisons?.map(item => <tr key={item.field}><td>{item.field}</td><td>{item.submitted}</td><td>{item.foundInDocument ? "Yes" : "Review"}</td></tr>)}
            </tbody></table>
            <details><summary>Extracted text</summary><pre className="ocr-text">{candidate.documentVerification.text || candidate.documentVerification.errors?.join("; ")}</pre></details>
          </>}
        </div>

        <div>
          <h3>Face comparison</h3>
          <div className="evidence-images">
            {["id", "selfie"].map(kind => <figure key={kind}><figcaption>{kind === "id" ? "ID document" : "Selfie"}</figcaption>
              {images[kind] ? <button type="button" className="image-preview" onClick={() => setZoom(images[kind])} aria-label={`Zoom ${kind}`}><span className="face-frame" style={{ aspectRatio: result?.face_boxes?.[kind === "id" ? "ID document" : "selfie"] ? result.face_boxes[kind === "id" ? "ID document" : "selfie"].image_width / result.face_boxes[kind === "id" ? "ID document" : "selfie"].image_height : undefined }}>
                <img src={images[kind]} alt={kind === "id" ? "Candidate ID document" : "Candidate selfie"} />
                {result?.face_boxes?.[kind === "id" ? "ID document" : "selfie"] && (() => {
                  const box = result.face_boxes[kind === "id" ? "ID document" : "selfie"];
                  return <span className="face-box" style={{ left: box.x * 100 + "%", top: box.y * 100 + "%", width: box.width * 100 + "%", height: box.height * 100 + "%" }} />;
                })()}
              </span></button> : <div className="image-placeholder">Awaiting image</div>}
            </figure>)}
          </div>
          {result && <>
            <p>Distance {result.distance == null ? "unavailable" : result.distance.toFixed(4)} · Threshold {result.threshold_used == null ? "unavailable" : result.threshold_used.toFixed(4)}</p>
            {result.confidence_score != null && <label>Face similarity {result.confidence_score.toFixed(1)}%<meter min="0" max="100" value={result.confidence_score} /></label>}
            {result.threshold_source === "synthetic_evaluation" && <p className="muted">Evaluation threshold · government ID accuracy unvalidated</p>}
            <p className="muted">Last checked {result.checkedAt ? new Date(result.checkedAt).toLocaleString() : "unknown"}</p>
          </>}
          {result?.errors?.length > 0 && <p role="status">{result.errors.join("; ")}</p>}
          <div className="row mt">{["pdf", "csv", "json"].map(format => <button type="button" key={format} className="btn" onClick={() => exportResult(format)}>Export {format.toUpperCase()}</button>)}</div>
        </div>
      </div>

      <hr className="divider" />
      <div>
        <h3>Reviewer override &amp; final sign-off</h3>
        {rd && (
          <p className="muted small">
            Current decision: <b>{rd.status}</b> by <b>{rd.reviewedByName || "Reviewer"}</b> on {fmtDate(rd.reviewedAt)} — “{rd.note}”
          </p>
        )}
        {wb?.lastPushedAt && (
          <p className="muted small">
            Last Google Sheet write-back: <Badge value={wb.status} /> ({wb.outcome}) to tab <b>{wb.tab}</b> at {fmtDate(wb.lastPushedAt)}
          </p>
        )}
        {wb?.error && <Notice tone="warn">Sheet write-back issue: {wb.error}</Notice>}
        <label>Reviewer notes (required for override, low-confidence, glare, or edge cases)
          <textarea
            rows={2}
            placeholder="Explain manual verification decision (e.g., glare on ID hologram, visual match confirmed, document mismatch)…"
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            disabled={reviewBusy}
          />
        </label>
        <div className="row mt">
          <button type="button" className="btn approve" disabled={reviewBusy} onClick={() => submitOverride("APPROVE")}>Approve</button>
          <button type="button" className="btn reject" disabled={reviewBusy} onClick={() => submitOverride("REJECT")}>Reject</button>
          <button type="button" className="btn" disabled={reviewBusy} onClick={() => submitOverride("NEEDS_REVIEW")}>Needs Review</button>
        </div>
      </div>

      {notice && <div className="mt"><Notice tone="success" onClose={() => setNotice("")}>{notice}</Notice></div>}
      {message && <div className="mt"><Notice tone="error" onClose={() => setMessage("")}>{message}</Notice></div>}
      {zoom && <dialog open className="evidence-dialog"><button className="btn" onClick={() => setZoom(null)}>Close preview</button><img src={zoom} alt="Enlarged candidate evidence" /></dialog>}
    </section>
  );
}
