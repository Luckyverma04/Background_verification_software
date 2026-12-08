import { NavLink } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import Icon from "../components/Icon";
import { Avatar } from "../components/ui";

const links = [
  { to: "/", label: "Dashboard", icon: "dashboard", end: true },
  { to: "/candidates", label: "Candidates", icon: "users", end: true },
  { to: "/candidates/new", label: "Add candidate", icon: "userPlus" },
  { to: "/runs", label: "Verification runs", icon: "shield" },
  { to: "/sheet-import", label: "Google Sheet", icon: "sheet" },
];

export default function Sidebar({
  collapsed = false,
  hoverExpanded = false,
  onMouseEnter,
  onMouseLeave,
  onNavigate,
}) {
  const { user, logout } = useAuth();
  const items = user?.role === "ADMIN" ? [...links, { to: "/users", label: "Users", icon: "settings" }] : links;

  return (
    <aside
      className={`sidebar ${collapsed ? "is-collapsed" : ""} ${hoverExpanded ? "is-hover-expanded" : ""}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="brand-row">
        <div className="brand" title="BGV Automation">
          <span className="logo"><Icon name="shield" size={19} strokeWidth={2} /></span>
          <div className="brand-text">BGV Automation<small>Verification console</small></div>
        </div>
      </div>
      <div className="nav-label">{collapsed ? "Nav" : "Workspace"}</div>
      <nav>
        {items.map((l) => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.end}
            title={l.label}
            aria-label={l.label}
            onClick={onNavigate}
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            <span className="nav-icon"><Icon name={l.icon} /></span>
            <span className="nav-text">{l.label}</span>
          </NavLink>
        ))}
      </nav>
      {user && (
        <div className="side-user">
          <NavLink to="/account" onClick={onNavigate} title={`My account (${user.name})`}>
            <Avatar name={user.name} size={34} />
          </NavLink>
          <div className="who">
            <b>{user.name}</b>
            <span>{user.role === "ADMIN" ? "Admin" : "Reviewer"}{user.companyId ? ` · ${user.companyId}` : ""}</span>
          </div>
          <button className="icon-btn side-logout" onClick={logout} title="Log out" aria-label="Log out">
            <Icon name="logout" />
          </button>
        </div>
      )}
    </aside>
  );
}
