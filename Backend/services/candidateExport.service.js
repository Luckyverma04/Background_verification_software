const PDFDocument = require("pdfkit");
const BgvRun = require("../models/BgvRun");
const VerificationLog = require("../models/VerificationLog");

async function exportCandidate(candidate, format, res) {
  const runs = await BgvRun.find({ candidate: candidate._id }).sort({ createdAt: -1 }).lean();
  const audit = await VerificationLog.find({ candidate: candidate._id }).sort({ createdAt: -1 }).lean();
  const report = { exportedAt: new Date(), candidate, runs, audit };
  if (format === "pdf") {
    res.type("pdf").attachment("candidate-verification.pdf");
    const doc = new PDFDocument({ margin: 48 });
    doc.pipe(res);
    doc.fontSize(20).text("Candidate verification report");
    doc.moveDown().fontSize(12).text(candidate.fullName);
    doc.fontSize(10).text("Generated " + report.exportedAt.toISOString());
    for (const [label, data] of Object.entries({
      "Candidate details": candidate, "BGV runs": runs, "Audit history": audit,
    })) {
      doc.moveDown().fontSize(14).text(label);
      doc.fontSize(9).text(JSON.stringify(data, null, 2));
    }
    doc.end();
    return;
  }
  if (format === "csv") {
    const quote = value => '"' + String(value ?? "").replace(/^[\s]*[=+@-]/, "'$&").replace(/"/g, '""') + '"';
    const rows = [["Section", "Field", "Value"]];
    for (const [section, object] of Object.entries(report)) {
      if (typeof object !== "object" || object instanceof Date) rows.push([section, "", String(object)]);
      else for (const [field, value] of Object.entries(object)) rows.push([section, field, typeof value === "object" ? JSON.stringify(value) : value]);
    }
    return res.type("text/csv").attachment("candidate-verification.csv").send(rows.map(row => row.map(quote).join(",")).join("\r\n"));
  }
  return res.attachment("candidate-verification.json").json(report);
}
module.exports = { exportCandidate };
