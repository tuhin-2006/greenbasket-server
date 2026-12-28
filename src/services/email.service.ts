export interface SendResetEmailInput {
  to: string;
  name: string;
  resetUrl: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendPasswordResetEmail({
  to,
  name,
  resetUrl,
}: SendResetEmailInput): Promise<{ sent: boolean; provider: string }> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || 'GreenBasket <onboarding@resend.dev>';

  if (!apiKey || apiKey === 'your_resend_api_key') {
    return { sent: false, provider: 'none' };
  }

  const safeName = escapeHtml(name);
  const safeResetUrl = escapeHtml(resetUrl);

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: 'Reset your GreenBasket password',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #1b2a22;">
          <h2 style="color: #104a32;">Reset your GreenBasket password</h2>
          <p>Hi ${safeName},</p>
          <p>We received a request to reset your password. Click the button below within 30 minutes to choose a new password:</p>
          <p style="margin: 24px 0;">
            <a href="${safeResetUrl}" style="background: #176b45; color: #ffffff; padding: 12px 22px; text-decoration: none; border-radius: 999px; font-weight: bold;">
              Reset Password
            </a>
          </p>
          <p style="font-size: 13px; color: #5b6961;">If you did not request this change, you can safely ignore this email.</p>
          <p style="font-size: 12px; color: #7a8880; word-break: break-all;">Direct link: ${safeResetUrl}</p>
        </div>
      `,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.error('Resend email delivery failed:', response.status, errText);
    return { sent: false, provider: 'resend' };
  }

  return { sent: true, provider: 'resend' };
}
