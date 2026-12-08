import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { errMsg, getRecentCompanies } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import Icon from "../components/Icon";
import { Notice } from "../components/ui";

export default function Login() {
  const { user, login, signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mode, setMode] = useState("login"); // "login" | "signup"
  const [name, setName] = useState("");
  const [companyId, setCompanyId] = useState(() => getRecentCompanies()[0] || "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const recentCompanies = getRecentCompanies();

  const from = location.state?.from || "/";
  if (user) return <Navigate to={from} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const normalizedCompany = companyId.trim().toUpperCase();
      if (mode === "signup") {
        await signup({ name: name.trim(), email: email.trim(), password, companyId: normalizedCompany || "DEFAULT" });
      } else {
        await login(email.trim(), password, normalizedCompany);
      }
      navigate(from, { replace: true });
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <section className="login-art">
        <div className="brand"><span className="logo"><Icon name="shield" size={19} strokeWidth={2} /></span>BGV Automation</div>
        <div>
          <h2>Verify candidates with confidence.</h2>
          <p>Search the public web for a candidate's profiles, score every match on independent evidence, and let a human make the final call.</p>
          <ul className="login-points">
            <li><Icon name="search" />Discovery across 30+ platforms</li>
            <li><Icon name="sparkle" />Evidence-based identity scoring</li>
            <li><Icon name="check" />Multi-company isolation &amp; full audit trail</li>
          </ul>
        </div>
        <small>Private workspace · company-scoped data isolation</small>
      </section>

      <section className="login-side">
        <form className="login-card" onSubmit={submit}>
          <div className="brand"><span className="logo"><Icon name="shield" size={19} strokeWidth={2} /></span>BGV Automation</div>
          <div>
            <h1>{mode === "signup" ? "Create workspace account" : "Welcome back"}</h1>
            <p className="muted" style={{ margin: "6px 0 0" }}>
              {mode === "signup"
                ? "Join an existing Company ID or start a new company workspace."
                : "Sign in with your Company ID to access your isolated workspace."}
            </p>
          </div>

          <div className="segmented" role="group" aria-label="Authentication mode" style={{ alignSelf: "flex-start" }}>
            <button type="button" className={mode === "login" ? "on" : ""} onClick={() => { setMode("login"); setErr(""); }}>Sign in</button>
            <button type="button" className={mode === "signup" ? "on" : ""} onClick={() => { setMode("signup"); setErr(""); }}>Sign up</button>
          </div>

          <label>Company ID {mode === "signup" ? "*" : "(optional for single-company accounts)"}
            <input
              type="text"
              list="recent-company-ids"
              placeholder="e.g. ACME-CORP or DEFAULT"
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value.toUpperCase())}
              required={mode === "signup"}
            />
            <datalist id="recent-company-ids">
              {recentCompanies.map((c) => <option key={c} value={c} />)}
              {!recentCompanies.includes("DEFAULT") && <option value="DEFAULT" />}
            </datalist>
          </label>

          {mode === "signup" && (
            <label>Full name *
              <input type="text" placeholder="Jane Doe" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
          )}

          <label>Email
            <input type="email" autoComplete="username" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
          </label>
          <label>Password {mode === "signup" ? "(min 8 characters)" : ""}
            <div className="pw">
              <input type={show ? "text" : "password"} autoComplete={mode === "signup" ? "new-password" : "current-password"} placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} minLength={mode === "signup" ? 8 : undefined} required />
              <button type="button" className="icon-btn" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}><Icon name="eye" size={17} /></button>
            </div>
          </label>
          {err && <Notice tone="error">{err}</Notice>}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy
              ? <><span className="spinner" />{mode === "signup" ? "Creating account…" : "Signing in…"}</>
              : <>{mode === "signup" ? "Create account" : "Sign in"}<Icon name="arrowRight" size={16} /></>}
          </button>
          <p className="muted small" style={{ margin: 0, textAlign: "center" }}>
            <Icon name="lock" size={13} /> Data is strictly isolated per Company ID.
          </p>
        </form>
      </section>
    </div>
  );
}
