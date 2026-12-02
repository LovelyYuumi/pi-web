import { useCallback, useEffect, useState } from "preact/hooks";

const WORKBENCH_OPEN_KEY = "pi-web-workbench-open";
const DRAWER_QUERY = "(max-width: 1180px)";
const PHONE_QUERY = "(max-width: 760px)";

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

function readWorkbenchPreference() {
  try {
    const value = localStorage.getItem(WORKBENCH_OPEN_KEY);
    if (value !== null) return value === "1";
  } catch {
    // Storage is optional in private browsing.
  }
  return !window.matchMedia(DRAWER_QUERY).matches;
}

export function useWorkspaceLayout() {
  const sidebarIsDrawer = useMediaQuery(DRAWER_QUERY);
  const phoneLayout = useMediaQuery(PHONE_QUERY);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [desktopWorkbenchOpen, setDesktopWorkbenchOpen] = useState(readWorkbenchPreference);
  const [phoneWorkbenchOpen, setPhoneWorkbenchOpen] = useState(false);

  useEffect(() => {
    if (!sidebarIsDrawer) setDrawerOpen(false);
    if (!phoneLayout) setPhoneWorkbenchOpen(false);
  }, [sidebarIsDrawer, phoneLayout]);

  const setWorkbenchOpen = useCallback((open: boolean) => {
    if (phoneLayout) {
      setPhoneWorkbenchOpen(open);
    } else {
      setDesktopWorkbenchOpen(open);
      try {
        localStorage.setItem(WORKBENCH_OPEN_KEY, open ? "1" : "0");
      } catch {
        // Layout still works with in-memory preferences.
      }
    }
    if (open) setDrawerOpen(false);
  }, [phoneLayout]);

  return {
    sidebarIsDrawer,
    phoneLayout,
    sidebarOpen: sidebarIsDrawer ? drawerOpen : desktopSidebarOpen,
    setSidebarOpen: sidebarIsDrawer ? setDrawerOpen : setDesktopSidebarOpen,
    closeDrawer: () => setDrawerOpen(false),
    workbenchOpen: phoneLayout ? phoneWorkbenchOpen : desktopWorkbenchOpen,
    setWorkbenchOpen
  };
}
