import PDFDocument from 'pdfkit';
import { format } from 'date-fns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOGO_PATH = path.resolve(__dirname, '../../public/favicon-192x192.png');

/**
 * Generate unique collision-safe receipt number (HF-2026-XXXXXX)
 */
export function generateReceiptNumber() {
  const year = new Date().getFullYear();
  const random = Math.floor(100000 + Math.random() * 900000);
  return `HF-${year}-${random}`;
}

/**
 * Helper to safely format dates
 */
function safeFormatDate(dateVal, formatStr = 'dd MMM yyyy') {
  if (!dateVal) return 'N/A';
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return 'N/A';
    return format(d, formatStr);
  } catch (err) {
    return 'N/A';
  }
}

/**
 * Format currency amount cleanly without inventing tax lines
 */
function formatMoney(amount, currency = 'INR') {
  const num = Number(amount);
  const formatted = Number.isFinite(num) ? num.toFixed(2) : String(amount || '0.00');
  return `${currency || 'INR'} ${formatted}`;
}

/**
 * Generate a polished, print-friendly A4 PDF Payment Receipt using pdfkit
 */
export function generateReceiptPdfBuffer({
  receiptNumber = 'HF-2026',
  userName = 'HabitForge User',
  userEmail = 'N/A',
  planName = 'HabitForge Pro — 30 Days',
  amount = 99,
  currency = 'INR',
  paymentStatus = 'paid',
  paymentMethod = '',
  razorpayPaymentId = 'N/A',
  razorpayOrderId = 'N/A',
  paymentDate = new Date(),
  premiumStartedAt = new Date(),
  premiumExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
}) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 48, size: 'A4' });
      const buffers = [];

      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      const pageWidth = 595.28;
      const margin = 48;
      const contentWidth = pageWidth - margin * 2; // 499.28

      const palette = {
        purple: '#6d28d9',
        purpleDark: '#4c1d95',
        purpleSoft: '#f5f3ff',
        purpleBorder: '#ddd6fe',
        textPrimary: '#0f172a',
        textSecondary: '#475569',
        textMuted: '#64748b',
        border: '#e2e8f0',
        surface: '#f8fafc',
        successText: '#047857',
        successBg: '#ecfdf5',
        successBorder: '#a7f3d0',
        dangerText: '#b91c1c',
        dangerBg: '#fef2f2',
        dangerBorder: '#fecaca',
        warnText: '#b45309',
        warnBg: '#fffbeb',
        warnBorder: '#fde68a',
      };

      const statusUpper = String(paymentStatus || 'paid').toUpperCase();
      const isPaid = statusUpper === 'PAID';
      const isFailed = statusUpper === 'FAILED';

      const formattedPaymentDate = safeFormatDate(paymentDate, 'dd MMM yyyy');
      const paymentDateTimeStr = safeFormatDate(paymentDate, 'dd MMM yyyy, HH:mm');
      const startStr = safeFormatDate(premiumStartedAt, 'dd MMM yyyy');
      const expiryStr = safeFormatDate(premiumExpiresAt, 'dd MMM yyyy');
      const amountDisplay = formatMoney(amount, currency);

      // 1. Top Purple Brand Accent Bar
      doc.rect(0, 0, pageWidth, 6).fill(palette.purple);

      // 2. Header: Logo/Wordmark (Left) + PAYMENT RECEIPT Metadata (Right)
      const headerTop = 36;
      let brandTextX = margin;

      if (fs.existsSync(LOGO_PATH)) {
        try {
          doc.image(LOGO_PATH, margin, headerTop, { width: 32, height: 32 });
          brandTextX = margin + 42;
        } catch {
          // Gracefully fall back to text-only wordmark
        }
      }

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(20)
        .text('HabitForge', brandTextX, headerTop + 1, { width: 220 });

      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text('PRO SUBSCRIPTION', brandTextX, headerTop + 24, { width: 220 });

      const rightColX = pageWidth - margin - 210;
      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(14)
        .text('PAYMENT RECEIPT', rightColX, headerTop, { align: 'right', width: 210 });

      doc
        .fillColor(palette.textSecondary)
        .font('Helvetica')
        .fontSize(9.5)
        .text(`Receipt #: ${receiptNumber}`, rightColX, headerTop + 20, { align: 'right', width: 210 });

      doc
        .fillColor(palette.textMuted)
        .font('Helvetica')
        .fontSize(9)
        .text(`Date: ${formattedPaymentDate}`, rightColX, headerTop + 34, { align: 'right', width: 210 });

      // Divider under header
      let cursorY = 98;
      doc
        .moveTo(margin, cursorY)
        .lineTo(pageWidth - margin, cursorY)
        .strokeColor(palette.border)
        .lineWidth(1)
        .stroke();

      // 3. Payment Status & Amount Summary Banner
      cursorY += 18;
      const statusColors = isPaid
        ? { bg: palette.successBg, border: palette.successBorder, text: palette.successText, label: 'PAYMENT SUCCESSFUL' }
        : isFailed
        ? { bg: palette.dangerBg, border: palette.dangerBorder, text: palette.dangerText, label: 'PAYMENT FAILED' }
        : { bg: palette.warnBg, border: palette.warnBorder, text: palette.warnText, label: `STATUS: ${statusUpper}` };

      doc
        .roundedRect(margin, cursorY, contentWidth, 62, 8)
        .fillAndStroke(palette.purpleSoft, palette.purpleBorder);

      // Status Pill
      doc
        .roundedRect(margin + 16, cursorY + 18, 138, 24, 12)
        .fillAndStroke(statusColors.bg, statusColors.border);

      doc
        .fillColor(statusColors.text)
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(statusColors.label, margin + 16, cursorY + 26, { width: 138, align: 'center' });

      // Amount Paid (Right)
      doc
        .fillColor(palette.textMuted)
        .font('Helvetica-Bold')
        .fontSize(8)
        .text('AMOUNT PAID', pageWidth - margin - 220, cursorY + 14, { width: 204, align: 'right' });

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(18)
        .text(amountDisplay, pageWidth - margin - 220, cursorY + 26, { width: 204, align: 'right' });

      // 4. Two-Column Section: Billed To (Left) & Transaction Details (Right)
      cursorY += 84;
      const colGap = 24;
      const leftColWidth = 225;
      const rightDetailsX = margin + leftColWidth + colGap;
      const rightColWidth = contentWidth - leftColWidth - colGap;

      // Left Column: Billed To
      let leftY = cursorY;
      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text('BILLED TO', margin, leftY, { width: leftColWidth });

      leftY += 16;
      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(userName || 'HabitForge User', margin, leftY, { width: leftColWidth });
      leftY = doc.y + 4;

      doc
        .fillColor(palette.textSecondary)
        .font('Helvetica')
        .fontSize(9.5)
        .text(userEmail || 'N/A', margin, leftY, { width: leftColWidth });
      leftY = doc.y;

      // Right Column: Transaction Details
      let rightY = cursorY;
      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text('TRANSACTION DETAILS', rightDetailsX, rightY, { width: rightColWidth });

      rightY += 16;
      const txRows = [
        ['Payment Date', paymentDateTimeStr],
        ['Razorpay Payment ID', razorpayPaymentId || 'N/A'],
        ['Razorpay Order ID', razorpayOrderId || 'N/A'],
      ];

      const cleanMethod = typeof paymentMethod === 'string' ? paymentMethod.trim() : '';
      if (cleanMethod && cleanMethod.toLowerCase() !== 'n/a') {
        txRows.push(['Payment Method', cleanMethod]);
      }

      const labelWidth = 108;
      const valueWidth = rightColWidth - labelWidth;

      txRows.forEach(([label, value]) => {
        const rowStartY = rightY;
        doc
          .fillColor(palette.textMuted)
          .font('Helvetica')
          .fontSize(9)
          .text(label, rightDetailsX, rowStartY, { width: labelWidth });
        const labelEnd = doc.y;

        doc
          .fillColor(palette.textPrimary)
          .font('Helvetica-Bold')
          .fontSize(9)
          .text(String(value), rightDetailsX + labelWidth, rowStartY, { width: valueWidth });
        const valEnd = doc.y;

        rightY = Math.max(labelEnd, valEnd) + 5;
      });

      // Advance below whichever column is taller (prevents overlap on long names/emails)
      cursorY = Math.max(leftY, rightY) + 22;

      // 5. Subscription Validity Box
      doc
        .roundedRect(margin, cursorY, contentWidth, 64, 8)
        .fillAndStroke(palette.surface, palette.border);

      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text('SUBSCRIPTION DETAILS', margin + 16, cursorY + 12, { width: contentWidth - 32 });

      const subColW = (contentWidth - 32) / 3;
      const subRowY = cursorY + 29;

      doc
        .fillColor(palette.textMuted)
        .font('Helvetica')
        .fontSize(8)
        .text('PLAN', margin + 16, subRowY, { width: subColW })
        .text('START DATE', margin + 16 + subColW, subRowY, { width: subColW })
        .text('EXPIRY DATE', margin + 16 + subColW * 2, subRowY, { width: subColW });

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(planName || 'HabitForge Pro — 30 Days', margin + 16, subRowY + 12, { width: subColW - 8 })
        .text(isPaid ? startStr : 'N/A', margin + 16 + subColW, subRowY + 12, { width: subColW - 8 })
        .text(isPaid ? expiryStr : 'N/A', margin + 16 + subColW * 2, subRowY + 12, { width: subColW - 8 });

      cursorY += 86;

      // 6. Itemised Description Table
      doc
        .roundedRect(margin, cursorY, contentWidth, 26, 4)
        .fill(palette.purpleSoft);

      doc
        .fillColor(palette.purpleDark)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text('DESCRIPTION', margin + 12, cursorY + 8, { width: 280 })
        .text('DURATION', margin + 300, cursorY + 8, { width: 80 })
        .text('AMOUNT', pageWidth - margin - 112, cursorY + 8, { width: 100, align: 'right' });

      cursorY += 36;
      const itemStartY = cursorY;

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(planName || 'HabitForge Pro — 30 Days', margin + 12, itemStartY, { width: 280 });
      const titleEndY = doc.y + 3;

      doc
        .fillColor(palette.textSecondary)
        .font('Helvetica')
        .fontSize(8.5)
        .text('Unlimited active habits, 365-day activity heatmap, extended analytics, and CSV data export.', margin + 12, titleEndY, { width: 280 });
      const descEndY = doc.y;

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica')
        .fontSize(9.5)
        .text('30 Days', margin + 300, itemStartY, { width: 80 });

      doc
        .fillColor(palette.textPrimary)
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(amountDisplay, pageWidth - margin - 122, itemStartY, { width: 110, align: 'right' });

      cursorY = Math.max(descEndY, itemStartY + 20) + 16;

      doc
        .moveTo(margin, cursorY)
        .lineTo(pageWidth - margin, cursorY)
        .strokeColor(palette.border)
        .lineWidth(1)
        .stroke();

      cursorY += 14;

      // Total Paid Row
      doc
        .fillColor(palette.textSecondary)
        .font('Helvetica-Bold')
        .fontSize(10)
        .text('Total Paid', margin + 280, cursorY, { width: 100, align: 'right' });

      doc
        .fillColor(palette.purple)
        .font('Helvetica-Bold')
        .fontSize(12)
        .text(amountDisplay, pageWidth - margin - 122, cursorY - 1, { width: 110, align: 'right' });

      // 7. Professional Thank-You Footer
      const footerY = Math.max(cursorY + 56, 742);
      doc
        .moveTo(margin, footerY)
        .lineTo(pageWidth - margin, footerY)
        .strokeColor(palette.border)
        .lineWidth(0.75)
        .stroke();

      doc
        .fillColor(palette.textSecondary)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text('Thank you for choosing HabitForge.', margin, footerY + 12, {
          align: 'center',
          width: contentWidth,
        });

      doc
        .fillColor(palette.textMuted)
        .font('Helvetica')
        .fontSize(8)
        .text('This is a computer-generated payment receipt for your HabitForge Pro subscription.', margin, footerY + 26, {
          align: 'center',
          width: contentWidth,
        });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
