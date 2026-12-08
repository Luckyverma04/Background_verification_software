import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, errMsg } from "../api/client";
import Icon from "./Icon";
import { Badge, Notice, fmtDate } from "./ui";

export default function GoogleSheetsConnection({ onSync }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [connection, setConnection] = useState(null);
  const [diagnostics, setDiagnostics] = useState(null);
  const [sheetId, setSheetId] = useState("");
  const [tab, setTab] = useState("");
  const [writeBackTab, setWriteBackTab] = useState("");
  const [tabs, setTabs] = useState([]);
  const [autoSync, setAutoSync] = useState(false);
  const [autoVerify, setAutoVerify] = useState(false);
  const [autoWriteBack, setAutoWriteBack] = useState(false);
  const [pollIntervalMin, setPollIntervalMin] = useState("5");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const load = useCallback(async () => {
    const [statusRes, diagRes] = await Promise.all([
      api.get("/google/status"),
      api.get("/google/diagnostics").catch(() => ({ data: { data: null } })),
    ]);
    const conn = statusRes.data.data;
    setConnection(conn);
    setDiagnostics(diagRes?.data?.data || null);
    if (conn) {
      setSheetId(conn.sheetId || "");
      setTab(conn.tab || "");
      setWriteBackTab(conn.writeBackTab || "");
      setAutoSync(Boolean(conn.autoSync));
      setAutoVerify(Boolean(conn.autoVerify));
      setAutoWriteBack(Boolean(conn.autoWriteBack));
      setPollIntervalMin(String(conn.pollIntervalMin || conn.effectiveIntervalMin || 5));
    } else {
      setTabs([]);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const gErr = searchParams.get("google_error");
    const gOk = searchParams.get("google_connected");
    if (gErr || gOk) {
      const next = new URLSearchParams(searchParams);
      next.delete("google_error");
      next.delete("google_connected");
      setSearchParams(next, { replace: true });
    }
    (async () => {
      try {
        await load();
        if (!alive) return;
        if (gErr) setErrorMsg(gErr);
        else if (gOk) setMessage("Google account connected with Sheets read & write access.");
      } catch (error) {
        if (alive) setErrorMsg(gErr || errMsg(error));
      }
    })();
    return () => { alive = false; };
  }, [load, searchParams, setSearchParams]);

  async function run(action) {
    setBusy(true);
    setMessage("");
    setErrorMsg("");
    try {
      await action();
    } catch (error) {
      setErrorMsg(errMsg(error));
      if (error?.response?.status === 409 || error?.response?.status === 401) {
        await load().catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  }

  async function connectGoogle() {
    const { data } = await api.post("/google/connect");
    window.location.assign(data.data.url);
  }

  async function disconnectGoogle() {
    await api.delete("/google");
    setConnection(null);
    setSheetId("");
    setTab("");
    setWriteBackTab("");
    setTabs([]);
    setAutoSync(false);
    setAutoVerify(false);
    setAutoWriteBack(false);
    setMessage("Google account disconnected.");
    await load();
    onSync?.();
  }

  async function saveAndSync() {
    if (!connection?.connected) {
      setErrorMsg("Connect your Google account first before saving and syncing a spreadsheet.");
      return;
    }
    const saveRes = await api.post("/google/source", {
      sheetId,
      tab,
      writeBackTab,
      autoSync,
      autoVerify,
      autoWriteBack,
      pollIntervalMin: Number(pollIntervalMin) || 5,
    });
    const { data } = await api.post("/google/sync");
    const prefix = saveRes.data?.reused ? "Sheet source updated. " : "";
    setMessage(`${prefix}Imported ${data.data.imported}; updated ${data.data.updated}.`);
    await load();
    onSync?.();
  }

  async function saveSettingsOnly() {
    if (!connection?.connected) {
      setErrorMsg("Connect your Google account first before saving settings.");
      return;
    }
    const res = await api.post("/google/source", {
      sheetId,
      tab,
      writeBackTab,
      autoSync,
      autoVerify,
      autoWriteBack,
      pollIntervalMin: Number(pollIntervalMin) || 5,
    });
    setMessage(res.data?.message || "Google Sheets settings saved.");
    await load();
  }

  async function quickToggleAutoSync(nextEnabled) {
    setAutoSync(nextEnabled);
    if (!connection?.connected) return;
    await api.patch("/google/auto-sync", {
      autoSync: nextEnabled,
      pollIntervalMin: Number(pollIntervalMin) || 5,
    });
    setMessage(nextEnabled ? `Auto-sync enabled (every ${pollIntervalMin} min).` : "Auto-sync paused.");
    await load();
    onSync?.();
  }

  const connected = Boolean(connection?.connected);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Google account connection</h2>
        <span className={`pill ${connected ? "ok" : "bad"}`}>
          <i />{connected ? "Google connected" : "Not connected"}
        </span>
      </div>
      <p className="muted">
        {connected
          ? "Your Google account is connected for importing and writing back verification outcomes."
          : "Connect your Google account first to browse tabs, import rows, and write verification status back."}
      </p>

      {diagnostics && !diagnostics.configured && (
        <Notice tone="warn">
          Google OAuth server configuration incomplete: {diagnostics.problems.join("; ")}.
        </Notice>
      )}

      {connection?.needsReauth && (
        <Notice tone="warn">
          Your Google connection only has read-only permission. Click <b>Reconnect Google</b> below to grant write-back access.
        </Notice>
      )}

      <div className="row">
        <button className="btn" disabled={busy} onClick={() => run(connectGoogle)}>
          {connected ? "Reconnect Google" : "Connect Google"}
        </button>
        {connection && (
          <button className="btn" disabled={busy} onClick={() => run(disconnectGoogle)}>
            Disconnect
          </button>
        )}
      </div>

      {connected && (
        <div className="auto-sync-bar mt">
          <div className="stack" style={{ gap: 2 }}>
            <div className="row">
              <Badge value={autoSync ? "RUNNING" : "PENDING"} label={autoSync ? "Auto-sync ON" : "Auto-sync OFF"} />
              <span className="small muted">
                Interval: <b>{pollIntervalMin} min</b>
                {connection?.lastSync ? ` · Last synced ${fmtDate(connection.lastSync)}` : ""}
                {autoSync && connection?.nextSync ? ` · Next check ${fmtDate(connection.nextSync)}` : ""}
              </span>
            </div>
            {connection?.sheetId && (
              <div className="small muted">
                Source ID: <span className="truncate" title={connection.sheetId}><code>{connection.sheetId}</code></span>
                {connection.tab ? ` · Tab: ${connection.tab}` : ""}
              </div>
            )}
          </div>
          <div className="row">
            <button
              type="button"
              className={`btn small ${autoSync ? "approve" : ""}`}
              disabled={busy}
              onClick={() => run(() => quickToggleAutoSync(!autoSync))}
            >
              <Icon name={autoSync ? "clock" : "play"} size={14} />
              {autoSync ? "Pause auto-sync" : "Enable auto-sync"}
            </button>
          </div>
        </div>
      )}

      <div className="grid-form mt">
        <label>Spreadsheet URL or ID
          <input
            value={sheetId}
            placeholder="https://docs.google.com/spreadsheets/d/..."
            onChange={event => setSheetId(event.target.value)}
          />
        </label>
        <label>Source tab
          <input value={tab} list="google-sheet-tabs" onChange={event => setTab(event.target.value)} />
          <datalist id="google-sheet-tabs">
            {tabs.map((item, idx) => <option key={item.sheetId ?? item.title ?? idx} value={item.title} />)}
          </datalist>
        </label>
        <label>Write-back tab (optional, defaults to source tab)
          <input
            value={writeBackTab}
            list="google-sheet-tabs"
            placeholder={tab || "Source tab"}
            onChange={event => setWriteBackTab(event.target.value)}
          />
        </label>
        <label>Auto-fetch interval
          <select value={pollIntervalMin} onChange={event => setPollIntervalMin(event.target.value)}>
            <option value="1">Every 1 minute</option>
            <option value="2">Every 2 minutes</option>
            <option value="5">Every 5 minutes</option>
            <option value="10">Every 10 minutes</option>
            <option value="30">Every 30 minutes</option>
          </select>
        </label>
      </div>

      <div className="stack mt" style={{ gap: 6 }}>
        <label className="row"><input type="checkbox" checked={autoSync} onChange={event => setAutoSync(event.target.checked)} /> Automatically poll Google Sheet for new rows</label>
        <label className="row"><input type="checkbox" checked={autoVerify} onChange={event => setAutoVerify(event.target.checked)} /> Auto-enqueue sequential (#1 → #2 → #3) verification on import</label>
        <label className="row"><input type="checkbox" checked={autoWriteBack} onChange={event => setAutoWriteBack(event.target.checked)} /> Auto write-back verification outcomes to Google Sheet when finished</label>
      </div>

      <div className="row mt">
        <button
          className="btn"
          disabled={busy || !connected || !sheetId}
          onClick={() => run(async () => {
            const id = sheetId.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || sheetId;
            const { data } = await api.get("/google/tabs", { params: { sheetId: id } });
            setTabs(data.data);
            if (data.data.length && !tab) setTab(data.data[0].title);
          })}
        >
          Load tabs
        </button>
        <button className="btn" disabled={busy || !connected || !sheetId || !tab} onClick={() => run(saveSettingsOnly)}>
          Save settings
        </button>
        <button className="btn primary" disabled={busy || !connected || !sheetId || !tab} onClick={() => run(saveAndSync)}>
          {busy ? "Working…" : "Save and sync"}
        </button>
      </div>

      {!connected && (
        <p className="muted small mt">
          Connect Google first. OAuth callback URI: <code>{diagnostics?.redirectUri || "http://localhost:5000/api/google/callback"}</code>
        </p>
      )}
      {message && <div className="mt"><Notice tone="success" onClose={() => setMessage("")}>{message}</Notice></div>}
      {errorMsg && <div className="mt"><Notice tone="error" onClose={() => setErrorMsg("")}>{errorMsg}</Notice></div>}
      {connection?.error && <div className="mt"><Notice tone="error">{connection.error}</Notice></div>}
    </section>
  );
}
