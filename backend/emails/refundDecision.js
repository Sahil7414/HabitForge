function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAmountDisplay(amount, currency = 'INR') {
  if (amount === null || amount === undefined || amount === '') return null;
  const num = Number(amount);
  const formatted = Number.isFinite(num) ? num.toFixed(2) : String(amount);
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${formatted} ${currency}`;
}

export function getRefundDecisionEmailHtml({
  userName = 'HabitForge User',
  requestId = 'N/A',
  decision = 'approved',
  adminResponse = '',
  amount = null,
  currency = 'INR',
  razorpayPaymentId = '',
  decidedDateStr = '',
  appUrl = process.env.CLIENT_URL || 'http://localhost:5173',
  supportEmail = process.env.SUPPORT_EMAIL || process.env.BREVO_SENDER_EMAIL || '',
}) {
  const isApproved = String(decision).toLowerCase() === 'approved';
  const statusLabel = isApproved ? 'Approved' : 'Rejected';
  const badgeColor = isApproved ? '#34d399' : '#f87171';
  const badgeBg = isApproved ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)';
  const badgeBorder = isApproved ? 'rgba(16,185,129,0.35)' : 'rgba(239,68,68,0.35)';

  const safeName = escapeHtml(userName);
  const safeReqId = escapeHtml(requestId);
  const safeAdminResp = adminResponse ? escapeHtml(adminResponse) : '';
  const safePayId = razorpayPaymentId ? escapeHtml(razorpayPaymentId) : '';
  const safeDate = escapeHtml(decidedDateStr || new Date().toISOString().slice(0, 10));
  const amountText = formatAmountDisplay(amount, currency);
  const safeAmount = amountText ? escapeHtml(amountText) : null;
  const cleanAppUrl = String(appUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const safeSupport = supportEmail ? escapeHtml(supportEmail) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>HabitForge Refund Request ${statusLabel}</title>
</head>
<body style="margin:0; padding:0; background-color:#0f0f13; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#e4e1e6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0f0f13; padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; width:100%; background-color:#18181d; border:1px solid #2e2c38; border-radius:16px; overflow:hidden;">
          <tr>
            <td style="height:5px; background:linear-gradient(90deg, #6d28d9 0%, #a078ff 50%, #d0bcff 100%); font-size:0; line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px 32px 22px; border-bottom:1px solid #272530;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <span style="font-size:20px; font-weight:800; color:#ffffff;">HabitForge</span>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block; padding:4px 12px; background-color:${badgeBg}; border:1px solid ${badgeBorder}; border-radius:999px; font-size:11px; font-weight:700; color:${badgeColor}; text-transform:uppercase;">${statusLabel}</span>
                  </td>
                </tr>
              </table>
              <h1 style="margin:18px 0 6px; font-size:21px; font-weight:800; color:#ffffff;">
                Refund Request ${statusLabel}
              </h1>
              <p style="margin:0; font-size:13px; color:#a9a2b8;">
                Request ID: <strong style="color:#d0bcff; font-family:monospace;">${safeReqId}</strong>
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:26px 32px;">
              <p style="margin:0 0 16px; font-size:15px; line-height:1.6; color:#d7d2e0;">
                Hi <strong style="color:#ffffff;">${safeName}</strong>,
              </p>
              <p style="margin:0 0 20px; font-size:14px; line-height:1.6; color:#b9b2c7;">
                ${
                  isApproved
                    ? 'An administrator has <strong style="color:#34d399;">approved</strong> your HabitForge refund request. As part of this administrative entitlement decision, your Premium access has been revoked and your account is now on the <strong style="color:#ffffff;">Free tier</strong>.'
                    : 'An administrator has reviewed your HabitForge refund request and marked it as <strong style="color:#f87171;">Rejected</strong>. Your existing subscription access remains unchanged.'
                }
              </p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#131317; border:1px solid #272530; border-radius:12px; margin-bottom:20px;">
                <tr>
                  <td style="padding:16px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px; line-height:1.5;">
                      <tr>
                        <td style="padding:6px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Decision Status</td>
                        <td align="right" style="padding:6px 0; color:${badgeColor}; font-weight:700; border-bottom:1px solid #22202a;">${statusLabel}</td>
                      </tr>
                      <tr>
                        <td style="padding:6px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Decision Date</td>
                        <td align="right" style="padding:6px 0; color:#e4e1e6; border-bottom:1px solid #22202a;">${safeDate}</td>
                      </tr>
                      ${
                        safeAmount
                          ? `<tr>
                        <td style="padding:6px 0; color:#9e97ab; border-bottom:1px solid #22202a;">Referenced Amount</td>
                        <td align="right" style="padding:6px 0; color:#ffffff; font-weight:600; border-bottom:1px solid #22202a;">${safeAmount}</td>
                      </tr>`
                          : ''
                      }
                      ${
                        safePayId
                          ? `<tr>
                        <td style="padding:6px 0; color:#9e97ab;">Payment Reference</td>
                        <td align="right" style="padding:6px 0; color:#cbd5e1; font-family:monospace; font-size:12px;">${safePayId}</td>
                      </tr>`
                          : ''
                      }
                    </table>
                  </td>
                </tr>
              </table>

              ${
                safeAdminResp
                  ? `<div style="margin:0 0 20px; padding:14px 16px; background-color:rgba(160,120,255,0.08); border:1px solid rgba(160,120,255,0.22); border-radius:10px;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:#d0bcff; margin-bottom:6px;">Admin Response</div>
                <p style="margin:0; font-size:13px; line-height:1.5; color:#e4e1e6;">${safeAdminResp}</p>
              </div>`
                  : ''
              }

              <div style="margin:0 0 24px; padding:12px 14px; background-color:rgba(255,185,95,0.08); border:1px solid rgba(255,185,95,0.25); border-radius:10px; font-size:12.5px; line-height:1.5; color:#fde68a;">
                <strong>Administrative Notice:</strong> ${
                  isApproved
                    ? 'This email communicates an administrative entitlement decision only. No money transfer, Razorpay refund, or payment reversal was performed. Your Premium access has been revoked and your account is now on the Free tier.'
                    : 'This email communicates an administrative decision only. No money transfer, Razorpay refund, or payment reversal has been executed, and your existing subscription access remains unchanged.'
                }
              </div>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center">
                    <a href="${cleanAppUrl}/premium" style="display:inline-block; padding:12px 26px; background:linear-gradient(135deg, #8b5cf6 0%, #a078ff 100%); color:#ffffff; font-size:13px; font-weight:700; text-decoration:none; border-radius:10px;">
                      View Membership Status
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:18px 32px 24px; background-color:#131317; border-top:1px solid #272530; text-align:center;">
              <p style="margin:0 0 4px; font-size:12px; color:#8a8494;">HabitForge Support &amp; Administration</p>
              ${
                safeSupport
                  ? `<p style="margin:0; font-size:11.5px; color:#8a8494;">Questions? Contact <a href="mailto:${safeSupport}" style="color:#d0bcff; text-decoration:none;">${safeSupport}</a></p>`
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

export function getRefundDecisionEmailText({
  userName = 'HabitForge User',
  requestId = 'N/A',
  decision = 'approved',
  adminResponse = '',
  amount = null,
  currency = 'INR',
  razorpayPaymentId = '',
  decidedDateStr = '',
  appUrl = process.env.CLIENT_URL || 'http://localhost:5173',
  supportEmail = process.env.SUPPORT_EMAIL || process.env.BREVO_SENDER_EMAIL || '',
}) {
  const isApproved = String(decision).toLowerCase() === 'approved';
  const statusLabel = isApproved ? 'Approved' : 'Rejected';
  const amountText = formatAmountDisplay(amount, currency);
  const cleanAppUrl = String(appUrl || 'http://localhost:5173').replace(/\/+$/, '');

  const lines = [
    `HabitForge — Refund Request ${statusLabel}`,
    '========================================',
    '',
    `Hi ${userName},`,
    '',
    `An administrator has reviewed your refund request (${requestId}) and marked it as ${statusLabel}.`,
    `Decision Date: ${decidedDateStr || new Date().toISOString().slice(0, 10)}`,
  ];

  if (amountText) lines.push(`Referenced Amount: ${amountText}`);
  if (razorpayPaymentId) lines.push(`Payment Reference: ${razorpayPaymentId}`);
  if (adminResponse) lines.push('', `Admin Response: ${adminResponse}`);

  lines.push(
    '',
    isApproved
      ? 'Administrative Notice: Your refund request was approved as an administrative entitlement decision. No money transfer, Razorpay refund, or payment reversal was performed. Your Premium access has been revoked and your account is now on the Free tier.'
      : 'Administrative Notice: This email communicates an administrative decision only. No money transfer, Razorpay refund, or payment reversal has been executed, and your existing subscription access remains unchanged.',
    '',
    `View Membership Status: ${cleanAppUrl}/premium`
  );

  if (supportEmail) lines.push(`Support: ${supportEmail}`);

  return lines.join('\n');
}
