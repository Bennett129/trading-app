import type { FastifyBaseLogger } from "fastify";
import { Resend } from "resend";
import type { Config } from "../config.js";

export interface Mailer {
  sendMagicLink(to: string, url: string): Promise<void>;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function magicLinkEmail(url: string) {
  const href = escapeHtml(url);
  return {
    subject: "Your Papertrade sign-in link",
    text: `Sign in to Papertrade:\n\n${url}\n\nThe link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:system-ui,-apple-system,Segoe UI,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#fff;border-radius:12px;padding:32px">
<tr><td style="font-size:18px;font-weight:600;color:#18181b">Sign in to Papertrade</td></tr>
<tr><td style="padding:12px 0 24px;font-size:14px;line-height:1.5;color:#52525b">Click the button to sign in. The link works once and expires in 15&nbsp;minutes.</td></tr>
<tr><td><a href="${href}" style="display:inline-block;background:#6366f1;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px">Sign in</a></td></tr>
<tr><td style="padding-top:24px;font-size:12px;line-height:1.5;color:#a1a1aa">If you didn't ask for this email, you can ignore it. Papertrade is a simulated trading app; no real money is involved.</td></tr>
</table></td></tr></table></body></html>`,
  };
}

export function createMailer(config: Config, log: FastifyBaseLogger): Mailer {
  if (!config.RESEND_API_KEY) {
    // Development fallback: no email provider, so print the link where the developer can see it.
    return {
      async sendMagicLink(to, url) {
        log.warn({ to }, "RESEND_API_KEY not set; magic link printed instead of emailed");
        console.log(`\n  Magic link for ${to}:\n  ${url}\n`);
      },
    };
  }

  const resend = new Resend(config.RESEND_API_KEY);
  return {
    async sendMagicLink(to, url) {
      const { error } = await resend.emails.send({
        from: config.EMAIL_FROM,
        to,
        ...magicLinkEmail(url),
      });
      if (error) {
        log.error({ err: error, to }, "failed to send magic link");
        throw new Error("Could not send the sign-in email");
      }
    },
  };
}
