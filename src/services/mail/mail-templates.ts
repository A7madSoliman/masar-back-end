import type {
  CorporateRole,
  InquiryTopic,
} from "../../generated/prisma/enums.js";
import {
  escapeHtml,
  escapeHtmlMultiline,
  sanitizeEmailHeader,
} from "../../utils/email-sanitize.js";
import type { SupportedEmailLocale } from "../../utils/email-sanitize.js";

export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

const FONT_STACK =
  "'Inter','Segoe UI',Tahoma,Arial,'Helvetica Neue',sans-serif";

function getMinutesUntil(expiresAt: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 60_000));
}

function getSafeHref(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Template link must use http or https");
  }
  return escapeHtml(parsed.toString());
}

function renderLayout(params: {
  locale: SupportedEmailLocale;
  title: string;
  bodyHtml: string;
  footerNote: string;
}): string {
  const dir = params.locale === "ar" ? "rtl" : "ltr";
  const align = params.locale === "ar" ? "right" : "left";
  const safeTitle = escapeHtml(params.title);
  const safeFooter = escapeHtml(params.footerNote);

  return [
    "<!doctype html>",
    `<html lang="${params.locale}" dir="${dir}">`,
    '<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>',
    `<body style="margin:0;padding:24px 12px;background:#f4f2ee;font-family:${FONT_STACK};color:#171717;direction:${dir};">`,
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5dfd5;border-radius:12px;overflow:hidden;">',
    '<tr><td style="background:#090909;padding:20px 28px;border-bottom:3px solid #81603c;">',
    `<p style="margin:0;font-size:18px;font-weight:700;letter-spacing:0.14em;color:#f5efe6;text-align:${align};">MASAR</p>`,
    "</td></tr>",
    `<tr><td style="padding:28px;text-align:${align};direction:${dir};">`,
    `<h1 style="margin:0 0 16px;font-size:20px;line-height:1.35;color:#090909;">${safeTitle}</h1>`,
    params.bodyHtml,
    "</td></tr>",
    `<tr><td style="padding:16px 28px;background:#f8f6f2;border-top:1px solid #e5dfd5;text-align:${align};direction:${dir};">`,
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#606568;">${safeFooter}</p>`,
    "</td></tr>",
    "</table>",
    "</body></html>",
  ].join("");
}

function renderOtpCodeBlock(code: string): string {
  const safeCode = escapeHtml(code);
  return `<div dir="ltr" style="margin:20px 0;padding:16px 20px;background:#f8f6f2;border:1px solid #d9cbb8;border-radius:10px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:28px;font-weight:700;letter-spacing:0.28em;color:#090909;">${safeCode}</div>`;
}

function getFooterCopy(locale: SupportedEmailLocale): string {
  if (locale === "ar") {
    return "هذه رسالة تلقائية من منصة مسار (MASAR). يُرجى عدم مشاركة رموز التحقق أو روابط الدعوة مع أي شخص.";
  }
  if (locale === "fr") {
    return "Ceci est un message automatique de MASAR. Ne partagez jamais vos codes de vérification ni vos liens d'invitation.";
  }
  return "This is an automated message from MASAR. Never share verification codes or invitation links with anyone.";
}

function getRoleLabel(
  role: CorporateRole,
  locale: SupportedEmailLocale,
): string {
  if (locale === "ar") return role === "admin" ? "مسؤول" : "موظف";
  if (locale === "fr") return role === "admin" ? "Administrateur" : "Employé";
  return role === "admin" ? "Admin" : "Employee";
}

function getTopicLabel(
  topic: InquiryTopic,
  locale: SupportedEmailLocale,
): string {
  if (locale === "ar") return topic === "corporate" ? "الشركات" : "عام";
  if (locale === "fr") return topic === "corporate" ? "Entreprise" : "Général";
  return topic === "corporate" ? "Corporate" : "General";
}

export function buildEmailVerificationOtpEmail(params: {
  code: string;
  expiresAt: Date;
  locale: SupportedEmailLocale;
}): RenderedEmailTemplate {
  const minutes = getMinutesUntil(params.expiresAt);
  const { locale, code } = params;

  const copy =
    locale === "ar"
      ? {
          subject: "رمز التحقق من بريدك الإلكتروني في مسار",
          title: "تحقق من بريدك الإلكتروني",
          intro: "استخدم الرمز التالي لتأكيد عنوان بريدك الإلكتروني في مسار:",
          expiry: `ينتهي هذا الرمز خلال ${minutes} دقيقة.`,
          ignore:
            "إذا لم تقم بإنشاء هذا الحساب، يمكنك تجاهل هذه الرسالة بأمان.",
        }
      : locale === "fr"
        ? {
            subject: "Votre code de vérification MASAR",
            title: "Vérifiez votre adresse e-mail",
            intro:
              "Utilisez le code ci-dessous pour confirmer votre adresse e-mail MASAR :",
            expiry: `Ce code expire dans ${minutes} minutes.`,
            ignore:
              "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
          }
        : {
            subject: "Your MASAR verification code",
            title: "Verify your email address",
            intro: "Use the code below to confirm your MASAR email address:",
            expiry: `This code expires in ${minutes} minutes.`,
            ignore:
              "If you did not create this account, you can safely ignore this email.",
          };

  return {
    subject: sanitizeEmailHeader(copy.subject),
    text: `${copy.title}\n\n${copy.intro}\n\n${code}\n\n${copy.expiry}\n${copy.ignore}\n\n${getFooterCopy(locale)}`,
    html: renderLayout({
      locale,
      title: copy.title,
      bodyHtml: [
        `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${escapeHtml(copy.intro)}</p>`,
        renderOtpCodeBlock(code),
        `<p style="margin:0 0 12px;font-size:14px;color:#4a4f52;">${escapeHtml(copy.expiry)}</p>`,
        `<p style="margin:0;font-size:14px;color:#606568;">${escapeHtml(copy.ignore)}</p>`,
      ].join(""),
      footerNote: getFooterCopy(locale),
    }),
  };
}

export function buildPasswordResetOtpEmail(params: {
  code: string;
  expiresAt: Date;
  locale: SupportedEmailLocale;
}): RenderedEmailTemplate {
  const minutes = getMinutesUntil(params.expiresAt);
  const { locale, code } = params;

  const copy =
    locale === "ar"
      ? {
          subject: "رمز إعادة تعيين كلمة المرور في مسار",
          title: "إعادة تعيين كلمة المرور",
          intro: "استخدم الرمز التالي لإعادة تعيين كلمة مرور حسابك في مسار:",
          expiry: `ينتهي هذا الرمز خلال ${minutes} دقيقة.`,
          ignore:
            "إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة ولن يتغير حسابك.",
        }
      : locale === "fr"
        ? {
            subject: "Réinitialisation de votre mot de passe MASAR",
            title: "Réinitialisez votre mot de passe",
            intro:
              "Utilisez le code ci-dessous pour réinitialiser votre mot de passe MASAR :",
            expiry: `Ce code expire dans ${minutes} minutes.`,
            ignore:
              "Si vous n'avez pas demandé cette réinitialisation, ignorez cet e-mail ; votre compte reste inchangé.",
          }
        : {
            subject: "Your MASAR password reset code",
            title: "Reset your password",
            intro: "Use the code below to reset your MASAR account password:",
            expiry: `This code expires in ${minutes} minutes.`,
            ignore:
              "If you did not request a password reset, you can safely ignore this email.",
          };

  return {
    subject: sanitizeEmailHeader(copy.subject),
    text: `${copy.title}\n\n${copy.intro}\n\n${code}\n\n${copy.expiry}\n${copy.ignore}\n\n${getFooterCopy(locale)}`,
    html: renderLayout({
      locale,
      title: copy.title,
      bodyHtml: [
        `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${escapeHtml(copy.intro)}</p>`,
        renderOtpCodeBlock(code),
        `<p style="margin:0 0 12px;font-size:14px;color:#4a4f52;">${escapeHtml(copy.expiry)}</p>`,
        `<p style="margin:0;font-size:14px;color:#606568;">${escapeHtml(copy.ignore)}</p>`,
      ].join(""),
      footerNote: getFooterCopy(locale),
    }),
  };
}

export function buildCorporateInviteEmail(params: {
  organizationName: string;
  role: CorporateRole;
  inviteUrl: string;
  expiresAt: Date;
  isResend: boolean;
  locale: SupportedEmailLocale;
}): RenderedEmailTemplate {
  const { locale, isResend } = params;
  const safeOrgText = sanitizeEmailHeader(params.organizationName, 160);
  const safeOrgHtml = escapeHtml(safeOrgText);
  const roleLabel = getRoleLabel(params.role, locale);
  const safeHref = getSafeHref(params.inviteUrl);
  const expiryIso = params.expiresAt.toISOString();

  const copy =
    locale === "ar"
      ? {
          subject: isResend
            ? `تذكير: دعوة للانضمام إلى ${safeOrgText} على مسار`
            : `دعوة للانضمام إلى ${safeOrgText} على مسار`,
          title: isResend
            ? "تذكير بدعوتك للشركات"
            : "انضم إلى مساحة عمل الشركة",
          intro: `لقد تمت دعوتك للانضمام إلى ${safeOrgHtml} بصفة ${escapeHtml(roleLabel)} في منصة مسار.`,
          textIntro: `لقد تمت دعوتك للانضمام إلى ${safeOrgText} بصفة ${roleLabel} في منصة مسار.`,
          cta: "قبول الدعوة",
          fallback: "أو انسخ الرابط التالي وافتحه في متصفحك:",
          expiry: `تنتهي صلاحية هذه الدعوة في: ${expiryIso}`,
        }
      : locale === "fr"
        ? {
            subject: isResend
              ? `Rappel : invitation à rejoindre ${safeOrgText} sur MASAR`
              : `Invitation à rejoindre ${safeOrgText} sur MASAR`,
            title: isResend
              ? "Rappel d'invitation entreprise"
              : "Rejoignez votre espace entreprise",
            intro: `Vous avez été invité(e) à rejoindre ${safeOrgHtml} en tant que ${escapeHtml(roleLabel)} sur MASAR.`,
            textIntro: `Vous avez été invité(e) à rejoindre ${safeOrgText} en tant que ${roleLabel} sur MASAR.`,
            cta: "Accepter l'invitation",
            fallback: "Ou copiez ce lien dans votre navigateur :",
            expiry: `Cette invitation expire le : ${expiryIso}`,
          }
        : {
            subject: isResend
              ? `Reminder: Invitation to join ${safeOrgText} on MASAR`
              : `Invitation to join ${safeOrgText} on MASAR`,
            title: isResend
              ? "Corporate invitation reminder"
              : "Join your corporate workspace",
            intro: `You have been invited to join ${safeOrgHtml} as ${escapeHtml(roleLabel)} on MASAR.`,
            textIntro: `You have been invited to join ${safeOrgText} as ${roleLabel} on MASAR.`,
            cta: "Accept invitation",
            fallback: "Or copy and paste this link into your browser:",
            expiry: `This invitation expires at: ${expiryIso}`,
          };

  return {
    subject: sanitizeEmailHeader(copy.subject, 200),
    text: `${copy.title}\n\n${copy.textIntro}\n\n${copy.cta}: ${params.inviteUrl}\n\n${copy.expiry}\n\n${getFooterCopy(locale)}`,
    html: renderLayout({
      locale,
      title: copy.title,
      bodyHtml: [
        `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;">${copy.intro}</p>`,
        `<p style="margin:0 0 20px;"><a href="${safeHref}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#81603c;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">${escapeHtml(copy.cta)}</a></p>`,
        `<p style="margin:0 0 8px;font-size:13px;color:#4a4f52;">${escapeHtml(copy.fallback)}</p>`,
        `<p dir="ltr" style="margin:0 0 16px;font-size:12px;word-break:break-all;color:#606568;background:#f8f6f2;padding:10px 12px;border-radius:8px;">${safeHref}</p>`,
        `<p dir="ltr" style="margin:0;font-size:12px;color:#606568;">${escapeHtml(copy.expiry)}</p>`,
      ].join(""),
      footerNote: getFooterCopy(locale),
    }),
  };
}

export function buildInquiryOpsNotificationEmail(params: {
  reference: string;
  topic: InquiryTopic;
  fullName: string;
  email: string;
  phone: string;
  message: string;
  locale: SupportedEmailLocale;
}): RenderedEmailTemplate {
  const topicLabel = params.topic === "corporate" ? "Corporate" : "General";
  const safeFullName = sanitizeEmailHeader(params.fullName, 80);
  const subject = sanitizeEmailHeader(
    `[MASAR ${topicLabel}] ${params.reference} — ${safeFullName}`,
    200,
  );
  const text = [
    `New MASAR ${topicLabel} Inquiry`,
    `Reference: ${params.reference}`,
    `Topic: ${topicLabel}`,
    `Locale: ${params.locale}`,
    `Name: ${safeFullName}`,
    `Email: ${params.email}`,
    `Phone: ${params.phone}`,
    "",
    "Message:",
    params.message,
  ].join("\n");

  const row = (label: string, valueHtml: string) =>
    `<tr><td style="padding:8px 10px;border-bottom:1px solid #ece7df;font-size:13px;color:#606568;width:120px;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:8px 10px;border-bottom:1px solid #ece7df;font-size:14px;color:#090909;vertical-align:top;">${valueHtml}</td></tr>`;

  const bodyHtml = [
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 18px;">',
    row("Reference", `<code>${escapeHtml(params.reference)}</code>`),
    row("Topic", escapeHtml(topicLabel)),
    row("Locale", escapeHtml(params.locale.toUpperCase())),
    row("Name", `<span dir="auto">${escapeHtml(safeFullName)}</span>`),
    row("Email", `<span dir="ltr">${escapeHtml(params.email)}</span>`),
    row("Phone", `<span dir="ltr">${escapeHtml(params.phone)}</span>`),
    "</table>",
    '<p style="margin:0 0 6px;font-size:13px;font-weight:600;color:#4a4f52;">Message</p>',
    `<div dir="auto" style="padding:14px 16px;background:#f8f6f2;border:1px solid #e5dfd5;border-radius:8px;font-size:14px;line-height:1.65;color:#171717;">${escapeHtmlMultiline(params.message)}</div>`,
  ].join("");

  return {
    subject,
    text,
    html: renderLayout({
      locale: "en",
      title: `New ${topicLabel} Inquiry (${params.reference})`,
      bodyHtml,
      footerNote:
        "Reply directly to this email to respond to the customer. Persisted in PostgreSQL inquiries table.",
    }),
  };
}

/**
 * Customer confirmation auto-reply containing ONLY static localized copy,
 * the inquiry reference, and topic label — never reflecting raw user input
 * (prevents unverified-recipient spam/phishing reflection).
 */
export function buildInquiryAutoReplyEmail(params: {
  reference: string;
  topic: InquiryTopic;
  locale: SupportedEmailLocale;
}): RenderedEmailTemplate {
  const { locale, reference, topic } = params;
  const topicLabel = getTopicLabel(topic, locale);

  const copy =
    locale === "ar"
      ? {
          subject: `تم استلام استفسارك في مسار (${reference})`,
          title: "شكرًا لتواصلك مع مسار",
          intro: "تم استلام استفسارك بنجاح، وسيقوم فريقنا بالرد عليك قريبًا.",
          refLabel: "رقم المرجع",
          topicLabel: "الموضوع",
          ignore: "إذا لم تقم بإرسال هذا الطلب، يمكنك تجاهل هذه الرسالة.",
        }
      : locale === "fr"
        ? {
            subject: `Votre demande MASAR a bien été reçue (${reference})`,
            title: "Merci d'avoir contacté MASAR",
            intro:
              "Votre demande a bien été enregistrée. Notre équipe vous répondra prochainement.",
            refLabel: "Référence",
            topicLabel: "Sujet",
            ignore:
              "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
          }
        : {
            subject: `We received your MASAR inquiry (${reference})`,
            title: "Thank you for contacting MASAR",
            intro:
              "Your inquiry has been received and our team will respond shortly.",
            refLabel: "Reference",
            topicLabel: "Topic",
            ignore:
              "If you did not submit this inquiry, you can safely ignore this email.",
          };

  return {
    subject: sanitizeEmailHeader(copy.subject, 200),
    text: `${copy.title}\n\n${copy.intro}\n\n${copy.refLabel}: ${reference}\n${copy.topicLabel}: ${topicLabel}\n\n${copy.ignore}\n\n${getFooterCopy(locale)}`,
    html: renderLayout({
      locale,
      title: copy.title,
      bodyHtml: [
        `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${escapeHtml(copy.intro)}</p>`,
        '<div style="margin:0 0 16px;padding:14px 18px;background:#f8f6f2;border:1px solid #d9cbb8;border-radius:10px;">',
        `<p style="margin:0 0 6px;font-size:13px;color:#4a4f52;">${escapeHtml(copy.refLabel)}: <strong dir="ltr" style="color:#090909;">${escapeHtml(reference)}</strong></p>`,
        `<p style="margin:0;font-size:13px;color:#4a4f52;">${escapeHtml(copy.topicLabel)}: <strong style="color:#090909;">${escapeHtml(topicLabel)}</strong></p>`,
        "</div>",
        `<p style="margin:0;font-size:13px;color:#606568;">${escapeHtml(copy.ignore)}</p>`,
      ].join(""),
      footerNote: getFooterCopy(locale),
    }),
  };
}
