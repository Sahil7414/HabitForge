function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAmountDisplay(amount, currency = 'INR') {
  const num = Number(amount);
  const formatted = Number.isFinite(num) ? num.toFixed(2) : String(amount || '99.00');
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${formatted} ${currency}`;
}

export function getPremiumActivatedEmailHtml({
  userName = 'HabitForge Champion',
  receiptNumber = 'HF-2026',
  amount = 99,
  currency = 'INR',
  planName = 'HabitForge Pro — 30 Days',
  razorpayPaymentId = 'N/A',
  razorpayOrderId = 'N/A',
  paymentDateStr = '',
  startedDateStr = '',
  expiresDateStr = '',
  appUrl = process.env.CLIENT_URL || 'http://localhost:5173',
  supportEmail = process.env.SUPPORT_EMAIL || process.env.BREVO_SENDER_EMAIL || '',
}) {
  const safeName = escapeHtml(userName);
  const safeReceipt = escapeHtml(receiptNumber);
  const safePlan = escapeHtml(planName);
  const safePayId = escapeHtml(razorpayPaymentId);
  const safeOrderId = escapeHtml(razorpayOrderId);
  const safePayDate = escapeHtml(paymentDateStr);
  const safeStart = escapeHtml(startedDateStr);
  const safeExpiry = escapeHtml(expiresDateStr);
  const safeAmount = escapeHtml(formatAmountDisplay(amount, currency));
  const cleanAppUrl = String(appUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const safeSupport = supportEmail ? escapeHtml(supportEmail) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>Your HabitForge Pro payment receipt</title>
  <style>
    @media only screen and (max-width: 620px) {
      .email-container { width: 100% !important; border-radius: 12px !important; }
      .content-pad { padding: 24px 18px !important; }
      .header-pad { padding: 24px 18px !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#0f0f13; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#e4e1e6; -webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0f0f13; padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" class="email-container" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; width:100%; background-color:#18181d; border:1px solid #2e2c38; border-radius:16px; overflow:hidden;">

          <!-- Top Purple Accent Bar -->
          <tr>
            <td style="height:5px; background:linear-gradient(90deg, #6d28d9 0%, #a078ff 50%, #d0bcff 100%); font-size:0; line-height:0;">&nbsp;</td>
          </tr>

          <!-- Branded Header -->
          <tr>
            <td class="header-pad" style="padding:28px 32px 22px; border-bottom:1px solid #272530;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <span style="display:inline-block; font-size:20px; font-weight:800; color:#ffffff; letter-spacing:-0.3px;">HabitForge</span>
                    <span style="display:inline-block; margin-left:8px; padding:3px 9px; background-color:#2a1f45; border:1px solid #6d3bd7; border-radius:999px; font-size:10px; font-weight:700; color:#d0bcff; letter-spacing:0.6px; text-transform:uppercase; vertical-align:middle;">PRO</span>
                  </td>
                  <td align="right" valign="middle">
                    <span style="font-size:11px; font-weight:600; color:#9e97ab; text-transform:uppercase; letter-spacing:0.8px;">Payment Receipt</span>
                  </td>
                </tr>
              </table>
              <h1 style="margin:18px 0 6px; font-size:22px; line-height:1.3; font-weight:800; color:#ffffff;">
                Payment Confirmed
              </h1>
              <p style="margin:0; font-size:13px; color:#a9a2b8;">
                Receipt # <strong style="color:#d0bcff; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;">${safeReceipt}</strong>
              </p>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td class="content-pad" style="padding:26px 32px;">
              <p style="margin:0 0 18px; font-size:15px; line-height:1.6; color:#d7d2e0;">
                Hi <strong style="color:#ffffff;">${safeName}</strong>,
              </p>
              <p style="margin:0 0 22px; font-size:14px; line-height:1.6; color:#b9b2c7;">
                Thank you for upgrading to <strong style="color:#ffffff;">HabitForge Pro</strong>. Your payment has been confirmed and your Pro subscription is now active. Your PDF payment receipt is attached to this email for your records.
              </p>

              <!-- Amount Highlight Box -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#131317; border:1px solid #352c4d; border-radius:12px; margin-bottom:20px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td align="left" valign="middle">
                          <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.7px; color:#9e97ab;">Amount Paid</div>
                          <div style="margin-top:4px; font-size:24px; font-weight:800; color:#ffffff;">${safeAmount}</div>
                        </td>
                        <td align="right" valign="middle">
                          <span style="display:inline-block; padding:5px 12px; background-color:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.35); border-radius:999px; font-size:11px; font-weight:700; color:#34d399; text-transform:uppercase; letter-spacing:0.5px;">Paid</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Receipt Summary Table -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#131317; border:1px solid #272530; border-radius:12px; margin-bottom:22px;">
                <tr>
                  <td style="padding:16px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px; line-height:1.5;">
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab; border-bottom:1px solid #22202a; width:42%;">Receipt Number</td>
                        <td align="right" style="padding:7px 0; color:#d0bcff; font-weight:700; border-bottom:1px solid #22202a; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; word-break:break-all;">${safeReceipt}</td>
                      </tr>
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Plan &amp; Duration</td>
                        <td align="right" style="padding:7px 0; color:#ffffff; font-weight:600; border-bottom:1px solid #22202a;">${safePlan}</td>
                      </tr>
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Validity Period</td>
                        <td align="right" style="padding:7px 0; color:#ffffff; font-weight:600; border-bottom:1px solid #22202a;">${safeStart} – ${safeExpiry}</td>
                      </tr>
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Payment Date</td>
                        <td align="right" style="padding:7px 0; color:#e4e1e6; border-bottom:1px solid #22202a;">${safePayDate}</td>
                      </tr>
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Payment ID</td>
                        <td align="right" style="padding:7px 0; color:#cbd5e1; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size:12px; border-bottom:1px solid #22202a; word-break:break-all;">${safePayId}</td>
                      </tr>
                      <tr>
                        <td style="padding:7px 0; color:#9e97ab;">Order ID</td>
                        <td align="right" style="padding:7px 0; color:#cbd5e1; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size:12px; word-break:break-all;">${safeOrderId}</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Attachment Notice -->
              <p style="margin:0 0 24px; padding:12px 14px; background-color:rgba(160,120,255,0.08); border:1px solid rgba(160,120,255,0.22); border-radius:10px; font-size:12.5px; line-height:1.5; color:#d7d2e0;">
                <strong style="color:#d0bcff;">PDF Receipt Attached:</strong> <span style="font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;">HabitForge-Payment-Receipt-${safeReceipt}.pdf</span>
              </p>

              <!-- Primary CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="padding:4px 0 8px;">
                    <a href="${cleanAppUrl}/dashboard" class="cta-btn" style="display:inline-block; padding:13px 28px; background:linear-gradient(135deg, #8b5cf6 0%, #a078ff 100%); color:#ffffff; font-size:14px; font-weight:700; text-decoration:none; border-radius:10px; letter-spacing:0.2px;">
                      Go to HabitForge Dashboard
                    </a>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top:10px;">
                    <a href="${cleanAppUrl}/settings" style="font-size:12.5px; color:#b8a5e3; text-decoration:underline;">
                      View Billing &amp; Receipt History
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 32px 26px; background-color:#131317; border-top:1px solid #272530; text-align:center;">
              <p style="margin:0 0 6px; font-size:12px; color:#8a8494;">
                HabitForge — Build lasting habits, one day at a time.
              </p>
              ${
                safeSupport
                  ? `<p style="margin:0; font-size:11.5px; color:#8a8494;">Need help with your receipt? Contact <a href="mailto:${safeSupport}" style="color:#d0bcff; text-decoration:none;">${safeSupport}</a></p>`
                  : ''
              }
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function getPremiumActivatedEmailText({
  userName = 'HabitForge Champion',
  receiptNumber = 'HF-2026',
  amount = 99,
  currency = 'INR',
  planName = 'HabitForge Pro — 30 Days',
  razorpayPaymentId = 'N/A',
  razorpayOrderId = 'N/A',
  paymentDateStr = '',
  startedDateStr = '',
  expiresDateStr = '',
  appUrl = process.env.CLIENT_URL || 'http://localhost:5173',
  supportEmail = process.env.SUPPORT_EMAIL || process.env.BREVO_SENDER_EMAIL || '',
}) {
  const cleanAppUrl = String(appUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const amountDisplay = formatAmountDisplay(amount, currency);

  const lines = [
    'HabitForge Pro — Payment Receipt',
    '================================',
    '',
    `Hi ${userName},`,
    '',
    'Thank you for upgrading to HabitForge Pro. Your payment has been confirmed and your Pro subscription is now active.',
    '',
    `Receipt Number:  ${receiptNumber}`,
    `Plan & Duration: ${planName}`,
    `Amount Paid:     ${amountDisplay}`,
    `Validity Period: ${startedDateStr} to ${expiresDateStr}`,
    `Payment Date:    ${paymentDateStr}`,
    `Payment ID:      ${razorpayPaymentId}`,
    `Order ID:        ${razorpayOrderId}`,
    '',
    `Your PDF payment receipt (HabitForge-Payment-Receipt-${receiptNumber}.pdf) is attached to this email.`,
    '',
    `Open HabitForge: ${cleanAppUrl}/dashboard`,
    `Billing History: ${cleanAppUrl}/settings`,
  ];

  if (supportEmail) {
    lines.push('', `Support: ${supportEmail}`);
  }

  return lines.join('\n');
}
