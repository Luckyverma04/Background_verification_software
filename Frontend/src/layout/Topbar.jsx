import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { api, errMsg } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import Icon from "../components/Icon";
import { Avatar } from "../components/ui";

const SECTIONS = [
  ["/candidates/new", "Add candidate"],
  ["/candidates", "Candidates"],
  ["/runs", "Verification runs"],
  ["/sheet-import", "Google Sheet"],
  ["/users", "Users"],
  ["/account", "My account"],
];

export default function Topbar({ onMenu, theme = "light", onToggleTheme }) {
  const { user, companies, switchCompany, logout } = useAuth();
  const { pathname } = useLocation();
  const [online, setOnline] = useState(null);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    const ping = () =>
      api.get("/health").then(() => setOnline(true)).catch(() => setOnline(false));
    ping();
    const t = setInterval(ping, 30000);
    return () => clearInterval(t);
  }, []);

  const section = SECTIONS.find(([p]) => pathname.startsWith(p))?.[1] || "Dashboard";
  const canSwitch = (companies?.length > 1) || user?.isSuperAdmin;

  const onSwitch = async (e) => {
    const next = e.target.value;
    if (!next || next === user?.companyId) return;
    setSwitching(true);
    try {
      await switchCompany(next);
    } catch (err) {
      window.alert(errMsg(err));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <header className="topbar">
      <div className="row">
        <button className="icon-btn menu-btn" onClick={onMenu} aria-label="Open menu"><Icon name="menu" /></button>
        <span className="crumb">{section}</span>
      </div>
      <div className="row">
        {onToggleTheme && (
          <button
            type="button"
            className="theme-toggle"
            onClick={onToggleTheme}
            title={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
            aria-label={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={15} />
            <span className="hide-sm">{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
        )}
        {user?.companyId && (
          canSwitch ? (
            <label className="row small" style={{ gap: 6, margin: 0 }}>
              <span className="muted hide-sm">Company:</span>
              <select
                aria-label="Active company"
                value={user.companyId}
                disabled={switching}
                onChange={onSwitch}
                style={{ width: "auto", padding: "4px 8px", fontSize: 12.5 }}
              >
                {[...new Set([user.companyId, ...(companies || [])])].map((cid) => (
                  <option key={cid} value={cid}>{cid}</option>
                ))}
              </select>
            </label>
          ) : (
            <span className="badge violet" title="Active company workspace"><i />{user.companyId}</span>
          )
        )}
        <span className={`pill ${online === null ? "" : online ? "ok" : "bad"}`} title="Backend API status">
          <i /> <span className="hide-sm">{online === null ? "Checking API…" : online ? "API connected" : "API offline"}</span>
        </span>
        <Link to="/account" className="row" title={user?.email} style={{ color: "inherit", textDecoration: "none" }}>
          <Avatar name={user?.name} size={30} />
          <span className="hide-sm" style={{ fontWeight: 550 }}>{user?.name}</span>
        </Link>
        <button className="btn small ghost" onClick={logout}><Icon name="logout" size={15} /><span className="hide-sm">Log out</span></button>
      </div>
    </header>
  );
}
