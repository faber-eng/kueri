import { useEffect } from "react";
import { ClockCounterClockwise, Database, MagnifyingGlass, PlugsConnected, Rows, SidebarSimple, TerminalWindow, WarningCircle } from "@phosphor-icons/react";
import { cancelRun, explain, flushSaves, newConsole, openDialog, requestCloseTab, showHistory } from "./actions";
import { ClearHistoryDialog } from "./components/ClearHistoryDialog";
import { CloseTabDialog } from "./components/CloseTabDialog";
import { ConfirmRunDialog } from "./components/ConfirmRunDialog";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { ConsoleView } from "./components/ConsoleView";
import { DatabasesDialog } from "./components/DatabasesDialog";
import { DdlView } from "./components/DdlView";
import { ErdView } from "./components/ErdView";
import { Explorer } from "./components/Explorer";
import { ExportDialog } from "./components/ExportDialog";
import { ImportDialog } from "./components/ImportDialog";
import { IconButton } from "./components/IconButton";
import { QuitDialog } from "./components/QuitDialog";
import { RelatedDialog } from "./components/RelatedDialog";
import { SearchDialog } from "./components/SearchDialog";
import { Splitter } from "./components/Splitter";
import { SubmitDialog } from "./components/SubmitDialog";
import { StatusBar } from "./components/StatusBar";
import { TabBar } from "./components/TabBar";
import { TableView } from "./components/TableView";
import { setLayout, useApp, type Tab } from "./store";
import { cancelTableWork, watchUnsubmitted } from "./tableActions";

export function App() {
  const status = useApp((state) => state.status);
  const layout = useApp((state) => state.layout);
  const dialog = useApp((state) => state.dialog);
  const hasConnections = useApp((state) => state.connections.length > 0);
  const tab = useApp((state) => state.tabs.find((item) => item.id === state.activeTab));
  const environment = useApp(
    (state) => state.connections.find((connection) => connection.id === tab?.connectionId)?.environment,
  );

  useEffect(watchUnsubmitted, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey || useApp.getState().dialog) return;
      if (event.key === "t") {
        event.preventDefault();
        newConsole();
      } else if (event.key === "e") {
        event.preventDefault();
        const active = useApp.getState().activeTab;
        if (active) void explain(active);
      } else if (event.key === "y") {
        event.preventDefault();
        showHistory();
      } else if (event.key === "w") {
        event.preventDefault();
        const active = useApp.getState().activeTab;
        if (active) requestCloseTab(active);
      } else if (event.key === ".") {
        event.preventDefault();
        const active = useApp.getState().activeTab;
        // Hanya salah satu yang cocok dengan jenis tabnya, yang lain tidak melakukan apa-apa.
        if (active) void Promise.all([cancelRun(active), cancelTableWork(active)]);
      }
    };
    // Shift dua kali membuka pencarian. Tombol atau klik lain di antaranya membatalkan hitungan,
    // supaya mengetik huruf besar tidak ikut membukanya.
    let lastShift = -Infinity;
    const onShift = (event: Event) => {
      const alone = event instanceof KeyboardEvent && event.key === "Shift" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!alone) return void (lastShift = -Infinity);
      if (event.repeat) return;
      if (event.timeStamp - lastShift < 400 && useApp.getState().status === "ready" && !useApp.getState().dialog) {
        lastShift = -Infinity;
        return openDialog({ kind: "search" });
      }
      lastShift = event.timeStamp;
    };
    window.addEventListener("keydown", onShift, true);
    window.addEventListener("mousedown", onShift, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", flushSaves);
    return () => {
      window.removeEventListener("keydown", onShift, true);
      window.removeEventListener("mousedown", onShift, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", flushSaves);
    };
  }, []);

  return (
    <div className="app" data-env={environment}>
      <div className="body">
        <div className="rail" role="toolbar" aria-label="Panel" aria-orientation="vertical">
          <IconButton
            icon={SidebarSimple}
            label="Tampilkan explorer"
            aria-pressed={layout.tree}
            onClick={() => setLayout({ tree: !layout.tree })}
          />
          <IconButton
            icon={Rows}
            label="Tampilkan panel hasil"
            aria-pressed={layout.results}
            disabled={!!tab && tab.kind !== "console"}
            onClick={() => setLayout({ results: !layout.results })}
          />
          <IconButton
            icon={MagnifyingGlass}
            label="Cari apa saja (Shift dua kali)"
            onClick={() => openDialog({ kind: "search" })}
          />
          <IconButton
            icon={ClockCounterClockwise}
            label="Riwayat query (Cmd+Y)"
            disabled={!hasConnections}
            onClick={showHistory}
          />
        </div>
        {layout.tree && (
          <>
            <Explorer width={layout.treeWidth} />
            <Splitter
              label="Lebar explorer"
              direction="vertical"
              size={layout.treeWidth}
              min={180}
              max={520}
              onResize={(treeWidth) => setLayout({ treeWidth })}
            />
          </>
        )}
        <main className="work">
          <TabBar />
          {tab ? <TabContent key={tab.id} tab={tab} /> : status === "ready" ? <NoTab /> : <Starting />}
        </main>
      </div>
      <StatusBar />
      {dialog?.kind === "connection" && <ConnectionDialog key={dialog.id ?? "baru"} id={dialog.id} />}
      {dialog?.kind === "closeTab" && <CloseTabDialog id={dialog.id} />}
      {dialog?.kind === "confirmRun" && <ConfirmRunDialog {...dialog} />}
      {dialog?.kind === "submit" && <SubmitDialog tabId={dialog.tabId} />}
      {dialog?.kind === "clearHistory" && <ClearHistoryDialog connectionId={dialog.connectionId} />}
      {dialog?.kind === "export" && <ExportDialog tabId={dialog.tabId} />}
      {dialog?.kind === "import" && <ImportDialog tabId={dialog.tabId} />}
      {dialog?.kind === "related" && <RelatedDialog {...dialog} />}
      {dialog?.kind === "databases" && <DatabasesDialog key={dialog.connectionId} connectionId={dialog.connectionId} />}
      {dialog?.kind === "search" && <SearchDialog />}
      {dialog?.kind === "quit" && <QuitDialog />}
    </div>
  );
}

function TabContent({ tab }: { tab: Tab }) {
  if (tab.kind === "console") return <ConsoleView tab={tab} />;
  if (tab.kind === "table") return <TableView tab={tab} />;
  if (tab.kind === "ddl") return <DdlView tab={tab} />;
  return <ErdView tab={tab} />;
}

function Starting() {
  const { status, startError } = useApp.getState();
  if (status === "loading") return <div className="message">Membuka data tersimpan…</div>;
  return (
    <div className="message" role="alert">
      <WarningCircle className="big" aria-hidden />
      <p>{startError}</p>
    </div>
  );
}

function NoTab() {
  const hasConnections = useApp((state) => state.connections.length > 0);
  if (hasConnections) {
    return (
      <div className="message">
        <TerminalWindow className="big" aria-hidden />
        <p>Tidak ada console yang terbuka. Buat console baru untuk mulai menulis query.</p>
        <button className="bordered" onClick={() => newConsole()}>
          <TerminalWindow aria-hidden />
          Console baru
        </button>
      </div>
    );
  }
  return (
    <div className="message">
      <PlugsConnected className="big" aria-hidden />
      <p>Hubungkan database PostgreSQL atau MySQL pertamamu. Password disimpan di Keychain, bukan di file config.</p>
      <button className="primary" onClick={() => openDialog({ kind: "connection", id: null })}>
        <Database aria-hidden />
        Tambah koneksi
      </button>
    </div>
  );
}
