import crypto from "node:crypto";
import nodemailer from "nodemailer";
import type Mail from "nodemailer/lib/mailer/index.js";
import { resolveSmtpConfig } from "../../shared/providers.js";
import type {
  MailAccount,
  SendEmailInput,
  SendEmailResult,
} from "../../shared/types.js";
import type { ImapConnector } from "./imapConnector.js";

const MAX_TOTAL_ATTACHMENT_BYTES = 18 * 1024 * 1024;

function parseAddressList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function validateBasicEmailAddress(raw: string): boolean {
  // Accept "Display Name <user@host>" or "user@host"
  const angleMatch = raw.match(/<([^<>]+)>/);
  const addr = (angleMatch ? angleMatch[1] : raw).trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr);
}

export async function sendAccountEmail(params: {
  account: MailAccount;
  connector: ImapConnector;
  input: SendEmailInput;
}): Promise<SendEmailResult> {
  const { account, connector, input } = params;

  const toList = parseAddressList(input.to);
  const ccList = parseAddressList(input.cc);
  const bccList = parseAddressList(input.bcc);

  if (!toList.length) {
    throw new Error("Indique au moins un destinataire dans le champ À.");
  }
  for (const addr of [...toList, ...ccList, ...bccList]) {
    if (!validateBasicEmailAddress(addr)) {
      throw new Error(`Adresse email invalide : ${addr}`);
    }
  }

  const secret = await connector.resolveAccountAuth(account);
  const smtp = resolveSmtpConfig(account);
  if (!smtp.host) {
    throw new Error(
      "Serveur SMTP manquant pour ce compte. Modifie le compte pour indiquer le serveur SMTP.",
    );
  }

  const attachments: NonNullable<Mail.Options["attachments"]> = [];
  let totalAttachmentBytes = 0;
  for (const att of input.attachments ?? []) {
    const cleanB64 = att.contentBase64.replace(/^data:[^;]+;base64,/, "").trim();
    const buf = Buffer.from(cleanB64, "base64");
    totalAttachmentBytes += buf.length;
    if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error("Taille totale des pièces jointes limitée à 18 Mo.");
    }
    attachments.push({
      filename: att.filename || "piece-jointe",
      content: buf,
      contentType: att.contentType || undefined,
    });
  }

  const senderDomain = account.email.split("@")[1] || "sortbox.local";
  const messageId = `<${crypto.randomUUID()}@${senderDomain}>`;
  const fromHeader =
    account.label && account.label.toLowerCase() !== account.email.toLowerCase()
      ? `"${account.label.replace(/"/g, "")}" <${account.email}>`
      : account.email;

  const mailOptions: Mail.Options = {
    from: fromHeader,
    to: toList,
    ...(ccList.length ? { cc: ccList } : {}),
    ...(bccList.length ? { bcc: bccList } : {}),
    subject: input.subject.trim() || "(Sans objet)",
    text: input.textBody,
    messageId,
    ...(input.inReplyTo?.trim() ? { inReplyTo: input.inReplyTo.trim() } : {}),
    ...(input.references?.trim() ? { references: input.references.trim() } : {}),
    ...(attachments.length ? { attachments } : {}),
  };

  const auth =
    account.authMode === "imap_password"
      ? { user: account.email, pass: secret.password || "" }
      : {
          type: "OAuth2" as const,
          user: account.email,
          accessToken: secret.accessToken || "",
        };

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure,
    auth,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });

  try {
    await transporter.sendMail(mailOptions);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      account.authMode === "microsoft_oauth" &&
      /(535|5\.7\.|auth|xoauth2|scope|unauthorized)/i.test(msg)
    ) {
      throw new Error(
        "L'envoi SMTP Microsoft nécessite de ré-autoriser l'accès « Envoi SMTP » : ouvre « Gérer mes comptes » → Modifier ce compte Outlook → Reconnecter avec Microsoft.",
      );
    }
    throw new Error(`Échec d'envoi SMTP (${smtp.host}:${smtp.port}) : ${msg}`);
  }

  // Gmail & Microsoft automatically store a copy in Sent; custom/French ISPs often require IMAP APPEND.
  let appendedToSent = false;
  if (account.provider !== "gmail" && account.provider !== "microsoft") {
    try {
      const builder = nodemailer.createTransport({
        streamTransport: true,
        buffer: true,
        newline: "windows",
      });
      const built = await builder.sendMail(mailOptions);
      if (Buffer.isBuffer(built.message)) {
        appendedToSent = await connector.appendSentMessage(
          account,
          built.message,
        );
      }
    } catch {
      // Non-fatal: email was already delivered by SMTP
    }
  }

  return {
    ok: true,
    messageId,
    appendedToSent,
  };
}
