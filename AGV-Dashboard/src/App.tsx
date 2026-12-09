import { useEffect, useState } from "react";
import { SerialMonitor } from "./components/SerialMonitor";
import { Sidebar, type Page } from "./components/Sidebar";
import { useKeyboardDrive } from "./hooks/useKeyboardDrive";
import { Dashboard } from "./pages/Dashboard";
import { PidPage } from "./pages/PidPage";

const pageFromHash = (): Page => (window.location.hash === "#/pid" ? "pid" : "home");

export default function App() {
  const [page, setPage] = useState<Page>(pageFromHash);
  useKeyboardDrive(); // panah / WASD berfungsi di halaman mana pun

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (p: Page) => {
    window.location.hash = p === "pid" ? "#/pid" : "#/";
  };

  return (
    <div className="app">
      <Sidebar page={page} onNavigate={navigate} />
      <main className="main">
        <div className="content">{page === "home" ? <Dashboard /> : <PidPage />}</div>
        <SerialMonitor />
      </main>
    </div>
  );
}
