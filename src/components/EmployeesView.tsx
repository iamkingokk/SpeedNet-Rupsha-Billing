import { Edit3, Plus, Shield, Trash2, UserCog, X } from 'lucide-react';
import { useState } from 'react';
import type {
  EmployeePublic,
  EmployeeRole,
  NavSection,
  SectionPermissions,
} from '../types/portal';

interface EmployeesViewProps {
  employees: EmployeePublic[];
  currentEmployeeId: string;
  onCreateEmployee: (payload: {
    name: string;
    mobile: string;
    pin: string;
    role: EmployeeRole;
    active: boolean;
    permissions: SectionPermissions;
  }) => Promise<void>;
  onUpdateEmployee: (
    id: string,
    payload: {
      name: string;
      mobile: string;
      pin?: string;
      role: EmployeeRole;
      active: boolean;
      permissions: SectionPermissions;
    }
  ) => Promise<void>;
  onDeleteEmployee: (id: string) => Promise<void>;
}

const SECTION_LABELS: Array<{ key: NavSection; label: string; desc: string }> = [
  { key: 'dashboard', label: 'Dashboard', desc: 'KPI filters, lookup & expiry list' },
  { key: 'dueAlert', label: 'Due Alert', desc: 'Expiry categories, WhatsApp & bulk list' },
  { key: 'notifications', label: 'Notifications', desc: 'Live alerts, push and notification settings' },
  { key: 'paidCustomers', label: 'Paid Customers', desc: 'Paid list, running month bills, PDF & confirmations' },
  { key: 'customers', label: 'Customers', desc: 'View, add, edit & delete customers' },
  { key: 'pon', label: 'PON & Area', desc: 'Manage PON groups, Areas & assignments' },
  { key: 'networkDiagram', label: 'Network Diagram', desc: 'Manual fiber topology, power dBm & core colors' },
  { key: 'mikrotik', label: 'MikroTik API', desc: 'RouterOS PPPoE online/offline, IP, uptime & bandwidth' },
  { key: 'olt', label: 'OLT Dashboard', desc: 'SNMP OLT management, ONU dBm, distance & optical health' },
  { key: 'dataUpload', label: 'Data Upload', desc: 'Upload 29-col Excel/CSV & sync' },
  { key: 'appsScript', label: 'Apps Script', desc: 'Google Sheet API setup & live sync' },
  { key: 'discord', label: 'Discord', desc: 'Discord webhook & 10:00 AM auto-reminders' },
  { key: 'employees', label: 'Employee', desc: 'Manage staff & role permissions' },
];

const ROLE_PRESETS: Record<Exclude<EmployeeRole, 'Custom'>, SectionPermissions> = {
  Admin: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: false,
    paidCustomers: true,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: true,
    olt: true,
    dataUpload: true,
    appsScript: true,
    discord: true,
    employees: true,
  },
  Accounts: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: false,
    paidCustomers: true,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: false,
    olt: false,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
  Collector: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: false,
    paidCustomers: true,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: false,
    olt: false,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
  Support: {
    dashboard: true,
    dueAlert: true,
    notifications: true,
    accounts: false,
    paidCustomers: false,
    customers: true,
    pon: true,
    networkDiagram: true,
    mikrotik: true,
    olt: true,
    dataUpload: false,
    appsScript: false,
    discord: false,
    employees: false,
  },
};

export function EmployeesView({
  employees,
  currentEmployeeId,
  onCreateEmployee,
  onUpdateEmployee,
  onDeleteEmployee,
}: EmployeesViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeePublic | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<EmployeeRole>('Collector');
  const [active, setActive] = useState(true);
  const [permissions, setPermissions] = useState<SectionPermissions>({
    ...ROLE_PRESETS.Collector,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openCreateModal() {
    setEditing(null);
    setName('');
    setMobile('');
    setPin('');
    setRole('Collector');
    setActive(true);
    setPermissions({ ...ROLE_PRESETS.Collector });
    setError(null);
    setModalOpen(true);
  }

  function openEditModal(emp: EmployeePublic) {
    setEditing(emp);
    setName(emp.name);
    setMobile(emp.mobile);
    setPin('');
    setRole(emp.role);
    setActive(emp.active);
    setPermissions({ ...emp.permissions });
    setError(null);
    setModalOpen(true);
  }

  function handleRoleChange(newRole: EmployeeRole) {
    setRole(newRole);
    if (newRole !== 'Custom') {
      setPermissions({ ...ROLE_PRESETS[newRole] });
    }
  }

  function togglePermission(key: NavSection) {
    setPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
    setRole('Custom');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!editing && pin.trim().length < 4) {
      setError('Please enter at least a 4-digit login PIN for this employee.');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await onUpdateEmployee(editing.id, {
          name: name.trim(),
          mobile: mobile.trim(),
          pin: pin.trim() || undefined,
          role,
          active,
          permissions,
        });
      } else {
        await onCreateEmployee({
          name: name.trim(),
          mobile: mobile.trim(),
          pin: pin.trim(),
          role,
          active,
          permissions,
        });
      }
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save employee.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
            <UserCog className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
              <span className="sm:hidden">Employee & Permissions</span>
              <span className="hidden sm:inline">Employee Management & Section Permissions (কর্মচারী ও পারমিশন)</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5 truncate sm:whitespace-normal">
              <span className="sm:hidden">Mobile + PIN login ও সেকশন পারমিশন</span>
              <span className="hidden sm:inline">
                Employees sign in using their Mobile Number and PIN. Control individual access for every portal section.
              </span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Add Employee
        </button>
      </section>

      {/* Employees Table (Desktop) & Cards (Mobile) */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="md:hidden divide-y divide-slate-200/70 dark:divide-slate-800/80">
          {employees.map((emp) => {
            const allowedLabels = SECTION_LABELS.filter((s) => emp.permissions[s.key]).map(
              (s) => s.label
            );
            const isSelf = emp.id === currentEmployeeId;
            return (
              <div key={emp.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                      {emp.name}
                      {isSelf && (
                        <span className="ml-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                          (You)
                        </span>
                      )}
                    </p>
                    <p className="font-mono-num text-xs text-slate-600 dark:text-slate-300 mt-0.5 truncate whitespace-nowrap">
                      {emp.mobile} · {emp.role}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-bold whitespace-nowrap shrink-0 ${
                      emp.active
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {emp.active ? 'Active' : 'Disabled'}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {allowedLabels.length > 0 ? allowedLabels.join(' · ') : 'No section access'}
                </p>

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => openEditModal(emp)}
                    aria-label={`Edit permissions for ${emp.name}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  {!isSelf &&
                    (confirmDeleteId === emp.id ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteEmployee(emp.id);
                          setConfirmDeleteId(null);
                        }}
                        className="rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-bold text-white whitespace-nowrap"
                      >
                        Confirm
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(emp.id)}
                        aria-label={`Delete ${emp.name}`}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/70 dark:border-slate-800 text-xs font-bold text-slate-500 dark:text-slate-400 bg-slate-900/[0.02] dark:bg-white/[0.02]">
                <th className="py-3.5 px-4">Employee Name</th>
                <th className="py-3.5 px-4">Login Mobile</th>
                <th className="py-3.5 px-4">Role & Status</th>
                <th className="py-3.5 px-4">Allowed Sections</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/80 text-sm">
              {employees.map((emp) => {
                const allowedLabels = SECTION_LABELS.filter((s) => emp.permissions[s.key]).map(
                  (s) => s.label
                );
                const isSelf = emp.id === currentEmployeeId;
                return (
                  <tr
                    key={emp.id}
                    className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]"
                  >
                    <td className="py-3.5 px-4">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {emp.name}
                        {isSelf && (
                          <span className="ml-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                            (You)
                          </span>
                        )}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 font-mono-num font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {emp.mobile}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {emp.role}
                      </span>
                      <span className="mx-1.5 text-slate-400">·</span>
                      <span
                        className={`text-xs font-bold ${
                          emp.active
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {emp.active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-md">
                      {allowedLabels.length > 0 ? allowedLabels.join(' · ') : 'No section access'}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(emp)}
                          aria-label={`Edit permissions for ${emp.name}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        {!isSelf &&
                          (confirmDeleteId === emp.id ? (
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteEmployee(emp.id);
                                setConfirmDeleteId(null);
                              }}
                              className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1.5 text-xs font-bold text-white"
                            >
                              Confirm
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(emp.id)}
                              aria-label={`Delete ${emp.name}`}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Add / Edit Employee Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="employee-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="glass-panel w-full max-w-xl rounded-2xl overflow-hidden shadow-2xl max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 shrink-0">
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                <h2
                  id="employee-form-title"
                  className="text-base font-extrabold text-slate-900 dark:text-white"
                >
                  {editing ? `Edit Employee — ${editing.name}` : 'Add New Employee'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close employee modal"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="emp-name"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Employee Name
                  </label>
                  <input
                    id="emp-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    placeholder="e.g. Hasan Collector"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="emp-mobile"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Login Mobile Number
                  </label>
                  <input
                    id="emp-mobile"
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    required
                    placeholder="017XXXXXXXX"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="emp-pin"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {editing ? 'Reset PIN (leave blank to keep current)' : 'Login PIN (min 4 chars)'}
                  </label>
                  <input
                    id="emp-pin"
                    type="password"
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    required={!editing}
                    minLength={editing ? undefined : 4}
                    placeholder="****"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label
                    htmlFor="emp-role"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Role Preset
                  </label>
                  <select
                    id="emp-role"
                    value={role}
                    onChange={(e) => handleRoleChange(e.target.value as EmployeeRole)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                  >
                    <option value="Admin">Admin (Full Access)</option>
                    <option value="Accounts">Accounts Desk</option>
                    <option value="Collector">Bill Collector</option>
                    <option value="Support">Customer Support</option>
                    <option value="Custom">Custom Permissions</option>
                  </select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="h-4 w-4 rounded accent-emerald-600"
                />
                Account Active (allow mobile login)
              </label>

              {/* Individual Section Permissions */}
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800">
                <p className="text-xs font-extrabold text-slate-800 dark:text-slate-200 mb-2.5">
                  Individual Section Permissions (প্রতিটি সেকশনের আলাদা অনুমতি)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {SECTION_LABELS.map((sec) => (
                    <label
                      key={sec.key}
                      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition-colors ${
                        permissions[sec.key]
                          ? 'border-emerald-500/45 bg-emerald-500/10'
                          : 'border-slate-200/80 dark:border-slate-800 bg-white/50 dark:bg-slate-900/40'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={permissions[sec.key]}
                        onChange={() => togglePermission(sec.key)}
                        className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                      />
                      <div>
                        <span className="block text-xs font-bold text-slate-900 dark:text-white">
                          {sec.label}
                        </span>
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          {sec.desc}
                        </span>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {error && (
                <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2 text-sm font-bold text-white"
                >
                  {saving ? 'Saving...' : editing ? 'Update Employee' : 'Create Employee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
