import type { Metadata } from "next";
import { AccountBookPage } from "@/components/account/AccountBookPage";
import { languageAlternates } from "@/lib/hreflang";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Aparta tu fecha",
  alternates: { canonical: "/es/cuenta/reservar", languages: languageAlternates("/account/book", "/es/cuenta/reservar") },
  robots: { index: false, follow: false },
};

export default async function Page({ searchParams }: { searchParams: Promise<{ collection?: string }> }) {
  const { collection } = await searchParams;
  return <AccountBookPage lang="es" collection={collection} />;
}
