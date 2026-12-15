import { NextResponse } from "next/server";
import { getActiveAppUser, isAdminLike } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatCertificateCode } from "@/lib/certificateCode";
import { certificateFileName, certificateTemplateFor } from "@/lib/certificateTemplate";
import { buildCertificatePdf } from "@/lib/certificatePdf";
import { momentDay } from "@/lib/dates";

// Скачать готовый к печати сертификат: /api/admin/certificates/<id>/pdf.
// Только админ (решение David 15.12.2026). /api не проходит через proxy.ts,
// поэтому роль проверяем здесь, через getActiveAppUser: старая сессия
// уволенного сотрудника бланк не получит.
//
// Таблица certificates закрыта RLS наглухо (0059), читаем служебным ключом
// уже после проверки роли.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getActiveAppUser();
  if (!user || !isAdminLike(user.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const { data, error } = await createAdminClient()
    .from("certificates")
    .select("code, recipient_name, expires_at, services(code)")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("[certificates] pdf read error:", error.message);
    return NextResponse.json({ error: "db_error" }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const row = data as unknown as {
    code: string;
    recipient_name: string | null;
    expires_at: string;
    services: { code: string | null } | null;
  };
  const template = certificateTemplateFor(row.services?.code);
  if (!template) {
    return NextResponse.json({ error: "no_template" }, { status: 404 });
  }

  const code = formatCertificateCode(row.code);
  const pdf = await buildCertificatePdf({
    template,
    recipient: row.recipient_name,
    // Срок это момент времени: дата по Нячангу, как и в списке сертификатов.
    validUntil: momentDay(row.expires_at),
    code,
  });

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${certificateFileName(code)}"`,
      // Номер это документ на предъявителя: никаких копий в кэшах.
      "Cache-Control": "private, no-store",
    },
  });
}
