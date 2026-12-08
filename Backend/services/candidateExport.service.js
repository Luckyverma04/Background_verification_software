"use strict";

const PDFDocument = require("pdfkit");
const BgvRun = require("../models/BgvRun");
const VerificationLog = require("../models/VerificationLog");

async function exportCandidate(candidate, format, res) {
  const runs = await BgvRun.find({ candidate: candidate._id })
    .populate("reviewedBy", "name email")
    .sort({ createdAt: -1 })
    .lean();
  const audit = await VerificationLog.find({ candidate: candidate._id })
    .populate("performedBy", "name email")
    .sort({ createdAt: -1 })
    .lean();

  const latestReviewedRun = runs.find((r) => r.reviewedBy || r.notes || r.reviewerDecision);
  const rd = candidate.reviewerDecision || latestReviewedRun?.reviewerDecision || null;
  const reviewerSignOff = {
    decision: rd?.action || null,
    status: rd?.status || candidate.verificationStatus || null,
    previousStatus: rd?.previousStatus || null,
    reviewerName: rd?.reviewedByName || latestReviewedRun?.reviewedBy?.name || null,
    reviewerEmail: rd?.reviewedByEmail || latestReviewedRun?.reviewedBy?.email || null,
    reviewedAt: rd?.reviewedAt || latestReviewedRun?.reviewedAt || null,
    remarks: rd?.note || latestReviewedRun?.notes || null,
    history: candidate.reviewHistory || [],
  };

  const safeCandidate = { ...candidate };
  delete safeCandidate.documentImages;

  const report = {
    exportedAt: new Date(),
    candidate: safeCandidate,
    reviewerSignOff,
    runs,
    audit,
  };

  if (format === "pdf") {
    res.type("pdf").attachment("candidate-verification.pdf");
    const doc = new PDFDocument({ margin: 48 });
    doc.pipe(res);
    doc.fontSize(20).text("Candidate Verification Report");
    doc.moveDown(0.5).fontSize(12).text(`${safeCandidate.fullName} (${safeCandidate.companyId || "DEFAULT"})`);
    doc.fontSize(10).text("Generated " + report.exportedAt.toISOString());

    doc.moveDown().fontSize(14).text("Reviewer Sign-Off & Remarks");
    doc.fontSize(10).text([
      `Decision: ${reviewerSignOff.decision || "Pending"}`,
      `Status: ${reviewerSignOff.status || "PENDING"}`,
      `Reviewer: ${reviewerSignOff.reviewerName || "—"}${reviewerSignOff.reviewerEmail ? ` (${reviewerSignOff.reviewerEmail})` : ""}`,
      `Timestamp: ${reviewerSignOff.reviewedAt ? new Date(reviewerSignOff.reviewedAt).toISOString() : "—"}`,
      `Remarks: ${reviewerSignOff.remarks || "—"}`,
    ].join("\n"));

    if (reviewerSignOff.history.length > 0) {
      doc.moveDown(0.5).fontSize(11).text("Reviewer Override History:");
      for (const h of reviewerSignOff.history) {
        doc.fontSize(9).text(
          `- ${h.reviewedAt ? new Date(h.reviewedAt).toISOString() : "—"} | ${h.action} (${h.previousStatus || "?"} -> ${h.newStatus || "?"}) by ${h.reviewedByName || "Reviewer"}: ${h.note || ""}`
        );
      }
    }

    for (const [label, data] of Object.entries({
      "Candidate details": safeCandidate,
      "BGV runs": runs,
      "Audit history": audit.map((a) => ({
        at: a.createdAt,
        action: a.action,
        previousStatus: a.previousStatus || null,
        newStatus: a.newStatus || null,
        reviewer: a.performedBy ? `${a.performedBy.name} (${a.performedBy.email})` : a.metadata?.reviewerName || null,
        description: a.description || null,
      })),
    })) {
      doc.moveDown().fontSize(14).text(label);
      doc.fontSize(9).text(JSON.stringify(data, null, 2));
    }
    doc.end();
    return;
  }

  if (format === "csv") {
    const quote = (value) => '"' + String(value ?? "").replace(/^[\s]*[=+@-]/, "'$&").replace(/"/g, '""') + '"';
    const rows = [["Section", "Field", "Value"]];
    rows.push(["Export", "exportedAt", report.exportedAt.toISOString()]);
    rows.push(["Reviewer Sign-Off", "decision", reviewerSignOff.decision || ""]);
    rows.push(["Reviewer Sign-Off", "status", reviewerSignOff.status || ""]);
    rows.push(["Reviewer Sign-Off", "previousStatus", reviewerSignOff.previousStatus || ""]);
    rows.push(["Reviewer Sign-Off", "reviewerName", reviewerSignOff.reviewerName || ""]);
    rows.push(["Reviewer Sign-Off", "reviewerEmail", reviewerSignOff.reviewerEmail || ""]);
    rows.push(["Reviewer Sign-Off", "reviewedAt", reviewerSignOff.reviewedAt ? new Date(reviewerSignOff.reviewedAt).toISOString() : ""]);
    rows.push(["Reviewer Sign-Off", "remarks", reviewerSignOff.remarks || ""]);
    if (reviewerSignOff.history.length) {
      rows.push(["Reviewer Sign-Off", "history", JSON.stringify(reviewerSignOff.history)]);
    }

    for (const [field, value] of Object.entries(safeCandidate)) {
      rows.push(["Candidate", field, typeof value === "object" && value !== null ? JSON.stringify(value) : value]);
    }
    for (const r of runs) {
      rows.push(["BGV Run", String(r._id), JSON.stringify(r)]);
    }
    for (const a of audit) {
      rows.push([
        "Audit Log",
        `${a.action} (${a.createdAt ? new Date(a.createdAt).toISOString() : ""})`,
        JSON.stringify({
          previousStatus: a.previousStatus || null,
          newStatus: a.newStatus || null,
          performedBy: a.performedBy || a.metadata?.reviewerName || null,
          description: a.description || null,
          note: a.metadata?.note || null,
        }),
      ]);
    }
    return res
      .type("text/csv")
      .attachment("candidate-verification.csv")
      .send(rows.map((row) => row.map(quote).join(",")).join("\r\n"));
  }

  return res.attachment("candidate-verification.json").json(report);
}

module.exports = { exportCandidate };
