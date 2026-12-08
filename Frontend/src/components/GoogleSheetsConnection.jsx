import { useEffect, useState } from "react";
import { api, errMsg } from "../api/client";
export default function GoogleSheetsConnection({ onSync }) {
  const [connection, setConnection] = useState(null);
  const [sheetId, setSheetId] = useState("");
  const [tab, setTab] = useState("");
  const [tabs, setTabs] = useState([]);
  const [autoSync, setAutoSync] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    const { data } = await api.get("/google/status");
    setConnection(data.data);
    if (data.data) {
      setSheetId(data.data.sheetId || "");
      setTab(data.data.tab || "");
      setAutoSync(data.data.autoSync);
    }
  }
  useEffect(() => { load().catch(error => setMessage(errMsg(error))); }, []);
  async function run(action) {
    setBusy(true); setMessage("");
    try { await action(); } catch (error) { setMessage(errMsg(error)); }
    finally { setBusy(false); }
  }
  async function saveAndSync() {
    await api.post("/google/source", { sheetId, tab, autoSync });
    const { data } = await api.post("/google/sync");
    setMessage(`Imported ${data.data.imported}; updated ${data.data.updated}.`);
    await load();
    onSync();
  }
  return <section className="card">
    <h2>Google account connection</h2>
    <p>{connection?.connected ? "Google connected" : "Connect your account to import a spreadsheet"}</p>
    <div className="row">
      <button className="btn" disabled={busy} onClick={() => run(async () => {
        const { data } = await api.post("/google/connect");
        window.location.assign(data.data.url);
      })}>Connect Google</button>
      {connection && <button className="btn" disabled={busy} onClick={() => run(async () => {
        await api.delete("/google"); setConnection(null);
      })}>Disconnect</button>}
    </div>
    <div className="grid-form">
      <label>Spreadsheet URL or ID<input value={sheetId} onChange={event => setSheetId(event.target.value)} /></label>
      <label>Tab<input value={tab} list="google-sheet-tabs" onChange={event => setTab(event.target.value)} />
        <datalist id="google-sheet-tabs">{tabs.map(item => <option key={item.sheetId} value={item.title} />)}</datalist>
      </label>
    </div>
    <label><input type="checkbox" checked={autoSync} onChange={event => setAutoSync(event.target.checked)} /> Sync every five minutes</label>
    <div className="row mt">
      <button className="btn" disabled={busy || !sheetId} onClick={() => run(async () => {
        const id = sheetId.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || sheetId;
        const { data } = await api.get("/google/tabs", { params: { sheetId: id } });
        setTabs(data.data);
        if (data.data.length && !tab) setTab(data.data[0].title);
      })}>Load tabs</button>
      <button className="btn primary" disabled={busy || !sheetId || !tab} onClick={() => run(saveAndSync)}>{busy ? "Working…" : "Save and sync"}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {connection?.error && <p role="alert">{connection.error}</p>}
  </section>;
}
