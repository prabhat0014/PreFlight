import PDFDocument from 'pdfkit';

const COLORS = { PASS: '#1a7f37', FAIL: '#cf222e', WARNING: '#9a6700', ERROR: '#57606a' };
const MAX_FINDINGS_PER_TEST = 25;

// The built-in PDF fonts cover Latin-1 only. Text from the scanned app is cleaned before it is drawn.
const safe = (value, max = 300) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .slice(0, max);

// Returns the finished PDF as a Buffer.
export function buildReport({ reportId, targetUrl, scannedAt, agentVersion, results, summary }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      bufferPages: true,
      info: { Title: 'PreFlight Security Report', Producer: 'PreFlight' }
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const keyValue = (label, value) => {
      doc.font('Helvetica-Bold').fillColor('#333').text(`${label}: `, { continued: true });
      doc.font('Helvetica').fillColor('#333').text(safe(value, 400));
    };

    doc.font('Helvetica-Bold').fontSize(22).fillColor('#0b1f3a').text('PreFlight Security Report');
    doc.moveDown(0.5).fontSize(10);
    keyValue('Target', targetUrl);
    keyValue('Scanned at', scannedAt.toISOString());
    keyValue('Report ID', reportId);
    if (agentVersion) keyValue('Agent version', agentVersion);

    doc.moveDown(1).font('Helvetica-Bold').fontSize(14).fillColor('#0b1f3a').text('Summary');
    doc.moveDown(0.3).font('Helvetica').fontSize(10).fillColor('#333').text(
      `${summary.totalTests} tests: ${summary.passed} passed, ${summary.failed} failed, ` +
      `${summary.warnings} warnings, ${summary.errors} errors.`
    );

    for (const r of results) {
      if (doc.y > doc.page.height - 170) doc.addPage();
      doc.moveDown(1);
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0b1f3a').text(safe(r.name), { continued: true });
      doc.fillColor(COLORS[r.status] || '#333').text(`   ${r.status}`, { continued: true });
      doc.font('Helvetica').fontSize(9).fillColor('#555').text(`   Severity: ${r.severity}`);
      doc.moveDown(0.2).fontSize(9).fillColor('#555').text(safe(r.description, 400));
      if (r.details) doc.moveDown(0.3).fontSize(10).fillColor('#222').text(safe(r.details, 500));

      for (const f of r.findings.slice(0, MAX_FINDINGS_PER_TEST)) {
        doc.moveDown(0.3).fontSize(10).fillColor('#222').text(`- ${safe(f.issue)}`, { indent: 10 });
        for (const key of ['payload', 'evidence', 'current', 'expected', 'recommendation']) {
          if (f[key]) doc.fontSize(9).fillColor('#555').text(`${key}: ${safe(f[key])}`, { indent: 24 });
        }
      }
      if (r.findings.length > MAX_FINDINGS_PER_TEST) {
        doc.moveDown(0.3).fontSize(9).fillColor('#555')
          .text(`...and ${r.findings.length - MAX_FINDINGS_PER_TEST} more.`, { indent: 10 });
      }
    }

    doc.moveDown(1.5).fontSize(8).fillColor('#777').text(
      'Automated results are a starting point and do not replace a manual security review.'
    );

    // Footer with page numbers on every page.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // otherwise text this low would open a new page
      doc.font('Helvetica').fontSize(8).fillColor('#777').text(
        `PreFlight  |  Page ${i + 1} of ${range.count}`,
        50, doc.page.height - 30, { align: 'center', width: doc.page.width - 100 }
      );
      doc.page.margins.bottom = bottom;
    }

    doc.end();
  });
}
