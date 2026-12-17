import { useEffect, useState, type ComponentType } from "react";
import { SerialMonitor } from "./components/SerialMonitor";
import { Sidebar, type Page } from "./components/Sidebar";
import { useKeyboardDrive } from "./hooks/useKeyboardDrive";
import { Dashboard } from "./pages/Dashboard";
import { PidPage } from "./pages/PidPage";

// Hanya 2 halaman: Kendali mobil (#/) dan Pengujian & data mentah (#/pid).
// Link lama (#/tes, #/uji, dll.) diarahkan ke Kendali mobil.
const HASH: Record<Page, string> = { home: "#/", pid: "#/pid" };
const pageFromHash = (): Page => {
  const found = (Object.keys(HASH) as Page[]).find((p) => p !== "home" && HASH[p] === window.location.hash);
  if (!found && window.location.hash && window.location.hash !== HASH.home) {
    window.history.replaceState(null, "", HASH.home);
  }
  return found ?? "home";
};

const PAGES: Record<Page, ComponentType> = {
  home: Dashboard,
  pid: PidPage,
};

export default function App() {
  const [page, setPage] = useState<Page>(pageFromHash);
  useKeyboardDrive(); // panah / WASD berfungsi di halaman mana pun

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (p: Page) => {
    window.location.hash = HASH[p];
  };

  const Current = PAGES[page];

  return (
    <div className="app">
      <Sidebar page={page} onNavigate={navigate} />
      <main className="main">
        <div className="content">
          <Current />
        </div>
        <SerialMonitor />
      </main>
    </div>
  );
}
