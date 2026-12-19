import { getSession, isAdmin, isLead, userLabel } from "@/lib/auth";
import { getActions, getBrandRollup, getPersonRollup, ageDays } from "@/lib/data";
import { BrandRollupStrip } from "@/components/BrandRollupStrip";
import { PeopleStrip } from "@/components/PeopleStrip";
import { AppBadge } from "@/components/AppBadge";
import { logout } from "../actions";
import { Board } from "@/components/Board";
import { NavBar } from "@/components/NavBar";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { CATEGORIES, isAssignedTo } from "@/lib/types";
import { listActiveBrands } from "@/lib/brands-db";
import { listActiveProjects } from "@/lib/projects";
import { computeForecast } from "@/lib/forecast";
import { ForecastWidget } from "@/components/ForecastWidget";
import { FocusWidget } from "@/components/FocusWidget";
import { computeTopFive } from "@/lib/focus";
import { SlaGridChip } from "@/components/SlaGridChip";
import { getDependencyCounts } from "@/lib/dependencies";
import { CockpitBrief } from "@/components/CockpitBrief";
import {
  computeDoFirst,
  computeNeedsYou,
  computeOpenPRs,
  computeIdeaInbox,
  computeStale,
} from "@/lib/cockpit";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function BoardPage({
  searchParams,
}: {
  searchParams: Promise<{ brand?: string; project?: string; cockpit?: string }>;
}) {
  const { brand: rawBrand, project: rawProject, cockpit } = await searchParams;
  const user = await getSession();
  if (!user) redirect("/");

  const [navBrands, activeProjects] = await Promise.all([
    listActiveBrands(),
    listActiveProjects().catch(() => []),
  ]);
  const brandNames = navBrands.map((b) => b.name);
  const urlBrand = rawBrand && brandNames.includes(rawBrand) ? rawBrand : null;
  const urlProjectSlug = rawProject
    ? activeProjects.find((p) => p.slug === rawProject)?.slug ?? null
    : null;
  const urlProject = urlProjectSlug
    ? activeProjects.find((p) => p.slug === urlProjectSlug) ?? null
    : null;

  const [doc, forecast, depCounts, brandRollup, personRollup] = await Promise.all([
    getActions(),
    computeForecast(urlBrand),
    getDependencyCounts(),
    // Scoped 4-column aggregate, not another full-board read.
    getBrandRollup(),
    getPersonRollup(),
  ]);

  // Actionable = overdue + at-risk on the signed-in user's own queue. Derived
  // from the rollup already fetched above - no extra query.
  const mine = personRollup.find((p) => p.slug === user.toLowerCase());
  const myActionable = mine ? mine.overdue + mine.atRisk : 0;

  const portalItems = doc.items;
  const totalAll = portalItems.length;
  const scoped = portalItems.filter((x) => {
    if (urlBrand && !(x.brands ?? []).includes(urlBrand)) return false;
    if (urlProject && x.projectId !== urlProject.id) return false;
    return true;
  });

  const active = scoped.filter((x) => !x.archivedAt && x.status !== "TRIAGE");

  const open = active.filter((x) => x.status !== "DONE");
  const openMine = open.filter((x) => isAssignedTo(x, user)).length;
  const openUnowned = open.filter((x) => {
    const o = String(x.owner ?? "").trim();
    return !o || o === "Open";
  }).length;
  const wipMine = active.filter((x) => x.status === "WIP" && isAssignedTo(x, user)).length;
  const blocked = active.filter((x) => x.status === "BLOCKED").length;
  const aging = active.filter((x) => x.status !== "DONE" && ageDays(x.createdAt) > 14).length;
  const done7d = active.filter((x) => {
    if (x.status !== "DONE") return false;
    const d = new Date(x.updatedAt).getTime();
    return Date.now() - d < 7 * 24 * 60 * 60 * 1000;
  }).length;

  const userLabelStr = userLabel(user);

  // CockpitBrief gate: show if ?cockpit=1 (opt-in), or auto-show for leads/admins
  // Allow ?cockpit=0 to force-hide it
  const shouldShowCockpit =
    cockpit === "0" ? false : cockpit === "1" || (await isAdmin(user)) || isLead(user);

  return (
    <main className="min-h-screen relative text-white px-4 bg-[#041225] overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(59,130,246,0.18),transparent_55%),radial-gradient(ellipse_at_bottom,rgba(14,165,233,0.10),transparent_60%)]" />
      <div className="relative max-w-7xl mx-auto py-6 space-y-4">
        <header className="flex flex-col gap-3 rounded-2xl bg-white/[0.06] backdrop-blur-xl border border-white/10 px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Board</h1>
              <p className="text-white/50 text-xs md:text-sm">
                Updated {new Date(doc.updatedAt).toLocaleString()}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <PWAInstallButton />
              <UserBadge name={userLabelStr} />
              <form action={logout}>
                <button className="text-xs rounded-lg border border-white/10 px-2.5 py-1.5 hover:bg-white/5 text-white/70">
                  Sign out
                </button>
              </form>
            </div>
          </div>
          <NavBar isAdmin={await isAdmin(user)} isLead={isLead(user)} brands={navBrands} />
        </header>

        <section className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat
            label={urlBrand ? `${urlBrand} open` : "Open"}
            value={open.length}
            hint={urlBrand ? `of ${totalAll} all-brand total` : `${openMine} mine, ${openUnowned} unowned`}
          />
          <Stat label="My WIP" value={wipMine} tone={wipMine > 5 ? "warn" : "ok"} hint="target <= 5" />
          <Stat label="Blocked" value={blocked} tone={blocked > 0 ? "red" : "ok"} />
          <Stat label="Aging > 14d" value={aging} tone={aging > 0 ? "red" : "ok"} />
          <Stat label="Done 7d" value={done7d} tone="ok" />
        </section>

        <FocusWidget entries={computeTopFive(scoped, user, { isLead: isLead(user) })} user={user} />

        <ForecastWidget forecast={forecast} brand={urlBrand} />

        {shouldShowCockpit && (
          <CockpitBrief
            items={portalItems}
            currentUser={user}
            sections={{
              doFirst: computeDoFirst(scoped),
              needsYou: computeNeedsYou(scoped, user),
              openPRs: computeOpenPRs(scoped),
              ideaInbox: computeIdeaInbox(scoped),
              stale: computeStale(scoped),
            }}
          />
        )}

        <div className="rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/10 p-4 md:p-5">
          <div className="mb-4 flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-blue-400" />
            <span className="text-sm font-semibold text-white/80">{urlBrand ? urlBrand : "Board"}</span>
            <span className="text-xs text-white/40">
              {urlBrand ? `filtered to ${urlBrand}` : "every task, filter by owner or category"}
            </span>
          </div>
          {/* Overview strip: three-second read of where to unblock first,
              before the 300-row list. Hidden when already filtered to one
              brand - the strip's whole job is cross-brand comparison. */}
          {/* PWA icon badge: work that needs YOU today (overdue + at-risk).
              Not the total - a permanent 238 on the app icon is wallpaper. */}
          <AppBadge count={myActionable} label={`${myActionable} need you`} />
          {!urlBrand && <BrandRollupStrip rollup={brandRollup} />}
          {!urlBrand && <PeopleStrip people={personRollup} />}
          <Board
            items={portalItems}
            currentUser={user}
            portalCategories={CATEGORIES}
            defaultCategory="ZAO CreatorZ"
            urlBrand={urlBrand}
            urlProjectId={urlProject?.id ?? null}
            urlProjectSlug={urlProjectSlug}
            urlProjectName={urlProject?.name ?? null}
            projects={activeProjects}
            depCounts={depCounts}
          />
        </div>
      </div>
      <SlaGridChip />
    </main>
  );
}

function UserBadge({ name }: { name: string }) {
  const initial = name.charAt(0).toUpperCase();
  const tone =
    name === "Zaal"
      ? "bg-blue-500/30 border-blue-400/50"
      : name === "Iman"
      ? "bg-purple-500/30 border-purple-400/50"
      : "bg-emerald-500/30 border-emerald-400/50";
  return (
    <div className={`flex items-center gap-2 rounded-full border ${tone} px-2.5 py-1`}>
      <span className="h-5 w-5 rounded-full bg-black/40 flex items-center justify-center text-xs font-bold">
        {initial}
      </span>
      <span className="text-xs">{name}</span>
    </div>
  );
}

function Stat({
  label,
  value,
  tone = "ok",
  hint,
}: {
  label: string;
  value: number;
  tone?: "ok" | "warn" | "red";
  hint?: string;
}) {
  const toneCls =
    tone === "red"
      ? "text-red-200 border-red-500/25"
      : tone === "warn"
      ? "text-amber-200 border-amber-500/25"
      : "text-white border-white/10";
  return (
    <div className={`rounded-2xl bg-white/[0.06] backdrop-blur-xl border ${toneCls} px-4 py-3`}>
      <div className="text-[10px] uppercase tracking-wider text-white/50">{label}</div>
      <div className="mt-1 text-2xl font-bold leading-none">{value}</div>
      {hint && <div className="text-[11px] text-white/55 mt-1">{hint}</div>}
    </div>
  );
}
