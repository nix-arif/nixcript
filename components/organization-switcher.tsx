"use client";

import * as React from "react";
import { useCallback, useEffect } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { ChevronsUpDownIcon, PlusIcon, CheckIcon } from "lucide-react";
import Image from "next/image";
import CreateOrganizationForm from "./dialog-forms/create-organization-form";
import { authClient } from "@/lib/auth-client";
import { Spinner } from "./ui/spinner";
import { useRouter } from "next/navigation";
import { useAppStore } from "@/lib/store/use-app-store";
import { setTabOrg, markOrgSwitch } from "@/lib/tab-org";

const ORG_COLORS = [
  "bg-blue-500",
  "bg-violet-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-rose-500",
  "bg-cyan-500",
  "bg-pink-500",
  "bg-indigo-500",
];

function orgAvatarColor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return ORG_COLORS[Math.abs(hash) % ORG_COLORS.length];
}

function OrgAvatar({ name, logo, size = "md" }: { name: string; logo?: string | null; size?: "sm" | "md" }) {
  const px = size === "sm" ? 24 : 32;
  const dim = size === "sm" ? "size-6" : "size-8";
  const text = size === "sm" ? "text-[11px]" : "text-sm";
  if (logo) {
    return (
      <Image src={logo} alt={name} width={px} height={px} className={`${dim} rounded-md object-contain`} />
    );
  }
  return (
    <div className={`${dim} rounded-md ${orgAvatarColor(name)} flex items-center justify-center shrink-0`}>
      <span className={`${text} font-semibold text-white leading-none`}>{name[0].toUpperCase()}</span>
    </div>
  );
}

export function OrganizationSwitcher() {
  const { isMobile } = useSidebar();
  const [isCreateOrgOpen, setIsCreateOrgOpen] = React.useState(false);
  const [pendingOrgId, setPendingOrgId] = React.useState<string | null>(null);
  const router = useRouter();
  const { clearPermissions, fetchPermissions, setOrgSwitching } = useAppStore();

  const {
    data: activeOrganization,
    isPending: isActivePending,
    refetch: refetchActive,
  } = authClient.useActiveOrganization();

  const {
    data: organizationList,
    isPending: isListPending,
    refetch: refetchList,
  } = authClient.useListOrganizations();

  // ✅ ALL hooks before any conditional return
  React.useEffect(() => {
    // ── pageshow (bfcache restore) ────────────────────────────────────────
    // Fires when the browser restores a frozen page from the back/forward cache.
    // The session/org may have changed in other tabs while the page was cached,
    // so a refetch is genuinely needed here.
    //
    // NOTE: popstate (browser back/forward) is intentionally omitted.
    // This is an SPA — client-side navigation via Next.js Link or router.push
    // does NOT reload the JS heap, so nanostores data remains valid across pops.
    // Firing refetchAll() on every popstate caused an unnecessary round-trip on
    // the very first back-button press after mount (because lastPopStateRefetch
    // starts at 0, which is always past any cooldown threshold).
    //
    // NOTE: visibilitychange is also intentionally omitted — better-auth already
    // handles tab-focus refetching internally via its WindowFocusManager
    // (session-refresh.mjs). That is disabled by sessionOptions.refetchOnWindowFocus:false
    // in authClient to avoid the cross-tab cascade. Adding a manual listener here
    // would duplicate the request.
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        refetchActive();
        refetchList();
      }
    };

    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, [refetchActive, refetchList]);

  // Only auto-set once — when the user has NEVER had an active org this session.
  // hasBootstrappedRef — goes false→true once BOTH queries have returned real
  // data. After that point the loading spinner is permanently suppressed so that
  // transient null states (HMR re-init, 401, component remount before re-fetch)
  // fall through to the displayOrg fallback instead of flashing a spinner.
  const hasBootstrappedRef = React.useRef(false);

  // hasEverHadOrgRef — prevents the auto-set effect from re-firing when
  // activeOrganization briefly goes null during a refetch (e.g. after
  // router.refresh() or switching orgs).
  //
  // IMPORTANT: wait for both pending states to resolve first.
  // On hard reload, organizationList can finish before useActiveOrganization —
  // without the pending guard the effect fires while activeOrganization is still
  // loading (null) and resets the active org to organizationList[0].
  const hasEverHadOrgRef = React.useRef(false);
  const autoSettingRef = React.useRef(false);
  React.useEffect(() => {
    // Still loading — don't make any decisions yet
    if (isActivePending || isListPending) return;

    if (activeOrganization) {
      hasEverHadOrgRef.current = true;
      autoSettingRef.current = false;
      return;
    }
    if (hasEverHadOrgRef.current) return; // transient null during refetch — ignore
    if (!organizationList || organizationList.length === 0) return;
    if (autoSettingRef.current) return;

    autoSettingRef.current = true;
    setTabOrg(organizationList[0].id);
    authClient.organization
      .setActive({ organizationId: organizationList[0].id })
      .then(() => refetchActive())
      .catch(() => {
        autoSettingRef.current = false;
      });
  }, [activeOrganization, organizationList, isActivePending, isListPending]);

  // Clear optimistic state + org-switch loading once the real activeOrganization has caught up
  React.useEffect(() => {
    if (pendingOrgId && activeOrganization?.id === pendingOrgId) {
      setPendingOrgId(null);
      setOrgSwitching(false); // signals NavigationLoader to dismiss the skeleton
    }
  }, [activeOrganization?.id, pendingOrgId, setOrgSwitching]);

  const handleSwitchOrg = useCallback((organizationId: string) => {
    if (!activeOrganization) return;
    if (organizationId === activeOrganization.id) return;
    if (pendingOrgId === organizationId) return;

    setPendingOrgId(organizationId);
    fetchPermissions(organizationId);
    setOrgSwitching(true);
    setTabOrg(organizationId); // this tab now works in the new company; other tabs keep theirs
    markOrgSwitch(); // a record of the old company is "not found" here: the 404 page then goes to its list quietly

    authClient.organization.setActive({ organizationId }).then(() => {
      // After setActive, the proxy's atomListeners automatically toggle $activeOrgSignal
      // (10 ms setTimeout in proxy.mjs), which triggers useActiveOrganization to refetch.
      // A manual refetchActive() here would create a second concurrent request — omitted.
      //
      // router.replace triggers loading.tsx + re-renders server components with the
      // new active org session. router.refresh() bypasses Suspense boundaries entirely
      // and never shows the loading skeleton.
      const url = window.location.pathname + window.location.search;
      router.replace(url);
    }).catch((err) => {
      console.error("Failed to switch organization", err);
      setTabOrg(activeOrganization.id);
      clearPermissions();
      setPendingOrgId(null);
      setOrgSwitching(false);
    });
  }, [activeOrganization, pendingOrgId, router, fetchPermissions, clearPermissions]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.target as HTMLElement)?.isContentEditable) return;
      const num = parseInt(e.key, 10);
      if (isNaN(num) || num < 1 || num > 9) return;
      const org = organizationList?.[num - 1];
      if (!org) return;
      e.preventDefault();
      handleSwitchOrg(org.id);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [organizationList, handleSwitchOrg]);

  // ✅ Conditional returns only after ALL hooks
  //
  // Advance the bootstrap guard synchronously during render (valid: monotonic
  // false→true, refs don't cause re-renders).
  if (organizationList && activeOrganization) {
    hasBootstrappedRef.current = true;
  }

  const hasData = !!organizationList && !!activeOrganization;
  if (!hasBootstrappedRef.current && !hasData && (isListPending || isActivePending)) {
    return (
      <SidebarMenu>
        <SidebarMenuButton size="lg">
          <Spinner /> Loading...
        </SidebarMenuButton>
      </SidebarMenu>
    );
  }

  if (!organizationList || organizationList.length === 0) {
    return (
      <>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              onClick={() => setIsCreateOrgOpen(true)}
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <PlusIcon className="size-4" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">
                  Create Organization
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <CreateOrganizationForm
          isOpen={isCreateOrgOpen}
          onOpenChange={setIsCreateOrgOpen}
        />
      </>
    );
  }

  // Only show "Setting up..." on first arrival (never had an org yet).
  // If we previously had an org and it's momentarily null during a background
  // refetch, fall through to render with the last displayOrg instead of
  // flashing the spinner.
  if (!activeOrganization && !hasEverHadOrgRef.current) {
    return (
      <SidebarMenu>
        <SidebarMenuButton size="lg">
          <Spinner /> Setting up...
        </SidebarMenuButton>
      </SidebarMenu>
    );
  }

  // Optimistic display — show the pending org immediately while setActive runs.
  // Fall back to organizationList[0] when activeOrganization is transiently null
  // during a background refetch (we've been here before, so pick the last known entry).
  const fallbackOrg = organizationList?.find((o) => o.id === activeOrganization?.id)
    ?? organizationList?.[0]
    ?? activeOrganization;
  const displayOrg = pendingOrgId
    ? (organizationList?.find((o) => o.id === pendingOrgId) ?? activeOrganization ?? fallbackOrg)
    : (activeOrganization ?? fallbackOrg);

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground gap-3"
              >
                {displayOrg && <OrgAvatar name={displayOrg.name} logo={displayOrg.logo} size="md" />}
                <div className="grid flex-1 text-left leading-tight">
                  <span className="truncate text-sm font-semibold">{displayOrg?.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">Workspace</span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4 text-muted-foreground" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>

            <DropdownMenuContent
              className="w-(--radix-dropdown-menu-trigger-width) min-w-60 rounded-xl p-1.5"
              align="start"
              side={isMobile ? "bottom" : "right"}
              sideOffset={6}
            >
              <p className="px-2 py-1.5 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                Workspaces
              </p>

              {organizationList.map((org, index) => {
                const isActive = org.id === (pendingOrgId ?? activeOrganization?.id);
                return (
                  <DropdownMenuItem
                    key={org.id}
                    onClick={() => handleSwitchOrg(org.id)}
                    className="flex items-center gap-2.5 px-2 py-2 rounded-lg cursor-pointer"
                  >
                    <OrgAvatar name={org.name} logo={org.logo} size="sm" />
                    <span className={`flex-1 truncate text-sm ${isActive ? "font-semibold" : "font-medium"}`}>
                      {org.name}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isActive && <CheckIcon className="size-3.5 text-primary" />}
                      <span className="text-[10px] text-muted-foreground tabular-nums opacity-50">⌘{index + 1}</span>
                    </div>
                  </DropdownMenuItem>
                );
              })}

              <DropdownMenuSeparator className="my-1.5" />

              <DropdownMenuItem
                className="flex items-center gap-2.5 px-2 py-2 rounded-lg cursor-pointer text-muted-foreground hover:text-foreground"
                onClick={() => setIsCreateOrgOpen(true)}
              >
                <div className="size-6 rounded-md border border-dashed border-border flex items-center justify-center shrink-0">
                  <PlusIcon className="size-3.5" />
                </div>
                <span className="text-sm">New workspace</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <CreateOrganizationForm
        isOpen={isCreateOrgOpen}
        onOpenChange={setIsCreateOrgOpen}
      />
    </>
  );
}
