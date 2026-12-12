import { useCallback, useEffect, useState } from "preact/hooks";

export const WORKBENCH_OPEN_KEY = "pi-web-workbench-open";
const DRAWER_QUERY = "(max-width: 1100px)";
const PHONE_QUERY = "(max-width: 760px)";
// Matches the workbench drawer breakpoint in styles/shell.css.
const WORKBENCH_DRAWER_WITH_SIDEBAR_QUERY = "(max-width: 1228px)";

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Reads the persisted workbench open preference; defaults to closed (`false`) on first visit. */
export function readWorkbenchPreference(
  storage?: Pick<Storage, "getItem"> | null
): boolean {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    return store?.getItem(WORKBENCH_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function useWorkspaceLayout() {
  const sidebarIsDrawer = useMediaQuery(DRAWER_QUERY);
  const phoneLayout = useMediaQuery(PHONE_QUERY);
  const workbenchNeedsSidebarSpace = useMediaQuery(WORKBENCH_DRAWER_WITH_SIDEBAR_QUERY);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [desktopWorkbenchOpen, setDesktopWorkbenchOpen] = useState(() => readWorkbenchPreference());
  const [phoneWorkbenchOpen, setPhoneWorkbenchOpen] = useState(false);

  useEffect(() => {
    if (!sidebarIsDrawer) setDrawerOpen(false);
    if (!phoneLayout) setPhoneWorkbenchOpen(false);
  }, [sidebarIsDrawer, phoneLayout]);

  const setWorkbenchOpen = useCallback((open: boolean, { preserveSidebarDrawer = false }: {
    preserveSidebarDrawer?: boolean;
  } = {}) => {
    // Route restoration depends on this callback. A layout change must not restart workspace boot.
    if (window.matchMedia(PHONE_QUERY).matches) {
      setPhoneWorkbenchOpen(open);
    } else {
      setDesktopWorkbenchOpen(open);
      try {
        localStorage.setItem(WORKBENCH_OPEN_KEY, open ? "1" : "0");
      } catch {
        // Layout still works with in-memory preferences.
      }
    }
    if (open && !preserveSidebarDrawer) setDrawerOpen(false);
  }, []);

  return {
    sidebarIsDrawer,
    phoneLayout,
    workbenchOverlaysChat: sidebarIsDrawer || (desktopSidebarOpen && workbenchNeedsSidebarSpace),
    sidebarOpen: sidebarIsDrawer ? drawerOpen : desktopSidebarOpen,
    setSidebarOpen: sidebarIsDrawer ? setDrawerOpen : setDesktopSidebarOpen,
    closeDrawer: () => setDrawerOpen(false),
    workbenchOpen: phoneLayout ? phoneWorkbenchOpen : desktopWorkbenchOpen,
    setWorkbenchOpen
  };
}
