import { Screen } from "@/components/layout/Screen";
import { FeatureReel } from "@/components/landing/FeatureReel";
import { SignInForm } from "@/components/auth/forms";
import { LegalLinks } from "@/components/legal/LegalPage";
import { safeNext } from "@/lib/auth/paths";

export const metadata = { title: "Log in · Orca" };

const NOTICES: Record<string, string> = {
  link: "That link didn't work here. If you were confirming your email, try logging in. If you were resetting your password, ask for a new link.",
};

/**
 * Log in (owner, 2026-12-01): a compact form on the left; the welcome and the feature reel on the
 * right. On a phone the welcome comes first, then the form, and the reel is left out.
 */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === "string" ? sp.next : undefined);
  const notice = typeof sp.notice === "string" ? NOTICES[sp.notice] : undefined;
  return (
    <Screen bg="alice" className="overflow-y-auto">
      <div className="mx-auto grid w-full max-w-[1194px] flex-1 grid-cols-1 content-center gap-x-[72px] gap-y-[28px] px-[24px] py-[40px] md:grid-cols-[minmax(0,380px)_minmax(0,1fr)] md:px-[96px] md:py-[48px]">
        <header className="flex flex-col gap-[8px] md:col-start-2 md:row-start-1">
          <h1 className="text-[40px] font-bold leading-[1.05] text-prussian md:text-[48px]">Welcome back</h1>
          <p className="text-[19px] text-prussian">Turn every class into an island.</p>
        </header>
        <section className="flex w-full flex-col md:col-start-1 md:row-span-2 md:row-start-1 md:self-center gap-[24px]">
          <SignInForm next={next} notice={notice} />
          <LegalLinks />
        </section>
        <aside className="hidden md:col-start-2 md:row-start-2 md:flex">
          <FeatureReel compact />
        </aside>
      </div>
    </Screen>
  );
}
