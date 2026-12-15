import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { resolvePayLink } from "@/lib/pay-link";
import { site } from "@/content/site";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Payment — ${site.brand}`,
  robots: { index: false, follow: false },
};

export default async function ShortPayRedirect({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind, id } = await params;
  const resolved = await resolvePayLink(kind, id);

  if (resolved.action === "redirect") {
    redirect(resolved.url);
  }
  if (resolved.action === "not_found") {
    notFound();
  }

  const es = resolved.lang === "es";
  const isPaid = resolved.action === "paid";
  const heading = isPaid
    ? es
      ? "Pago recibido"
      : "Payment already received"
    : es
      ? "Este enlace de pago venció"
      : "This payment link has expired";
  const body = isPaid
    ? es
      ? "Este pago ya fue registrado en TX Quince. Puedes ver tu recibo y saldo en tu cuenta."
      : "This payment is already on record with TX Quince. You can view your receipt and remaining balance in your account."
    : es
      ? "Por seguridad, los enlaces de pago vencen después de 24 horas. Escríbenos y te enviamos uno nuevo al instante."
      : "For your security, payment links expire after 24 hours. Text or message us and we will send a fresh link right away.";

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center px-6 py-16 text-center">
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-[var(--tq-ink-mute)]">
        {site.brand}
      </p>
      <h1 className="mt-3 font-serif text-3xl font-normal text-[var(--tq-ink)]">
        {heading}
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-[var(--tq-ink-mute)]">
        {body}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        {isPaid ? (
          <Link
            href={es ? "/es/cuenta" : "/account"}
            className="rounded-full bg-[var(--tq-ink)] px-5 py-2.5 text-sm font-medium text-white no-underline"
          >
            {es ? "Ir a mi cuenta" : "Open my account"}
          </Link>
        ) : (
          <a
            href={`sms:${site.contact.phoneE164}`}
            className="rounded-full bg-[var(--tq-ink)] px-5 py-2.5 text-sm font-medium text-white no-underline"
          >
            {es ? `Escribir a ${site.contact.phone}` : `Text ${site.contact.phone}`}
          </a>
        )}
        <Link
          href={es ? "/es" : "/"}
          className="rounded-full border border-[var(--tq-surface-2)] px-5 py-2.5 text-sm font-medium text-[var(--tq-ink)] no-underline"
        >
          {es ? "Ir al inicio" : "Back to TX Quince"}
        </Link>
      </div>
    </main>
  );
}
